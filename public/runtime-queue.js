import { uiText } from './ui-language.js';
import { interruptPendingRun, markPendingRun, recoveredInputTexts, runtimePromptId,
  pendingRunRevision, settlePendingRun, textDraftKey } from './runtime-draft.js';

// Pi has no per-message removal. Hold plain text before handing it to Pi.
// Timers belong to this renderer only. Stored copies are never scheduled.
const HOLD_MS = 8000;
const MAX_HELD = 12;

function node(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function createRuntimeQueue({ host, current, deliver, refresh }) {
  const held = new Set();
  const list = node('div', 'rtc-queue-items');
  const recovery = node('details', 'rtc-recovered-inputs');
  const summary = node('summary', '');
  const copies = node('div', 'rtc-input-copies');
  recovery.append(summary, copies);
  host.prepend(recovery, list);
  let revision = 0, rendered, scope, recovered;
  recovery.ontoggle = () => {
    copies.replaceChildren();
    if (recovery.open && !recovery.hidden) {
      for (const text of recovered) copies.append(node('div', 'rtc-queue-text', text));
    }
  };

  function remove(row, retain) {
    if (!held.delete(row)) return;
    clearTimeout(row.timer);
    if (retain) interruptPendingRun(row.origin, row.id);
    else if (!settlePendingRun(row.origin, row.id)) {
      row.view.notice = uiText('排队已结束，但未能清除本地副本。重启后可能仍显示在暂存输入中。',
        'No longer queued. The local copy could not be cleared and may appear in saved inputs after restart.');
    }
    revision++;
  }

  async function dispatch(row) {
    if (!held.has(row) || row.sending) return;
    clearTimeout(row.timer);
    if (!current(row)) {
      remove(row, true);
      refresh();
      return;
    }
    // Another row may still be waiting for Pi's acknowledgement.
    if (row.view.submission) {
      await row.view.submission.done;
      return dispatch(row);
    }
    row.sending = true;
    revision++;
    let accepted = false;
    try { accepted = await deliver(row); }
    finally {
      remove(row, !accepted);
      refresh();
    }
  }

  function interrupt(target) {
    for (const row of held) {
      if (!target || row.target === target) remove(row, true);
    }
  }

  function enqueue(binding, text) {
    const row = { ...binding, id: runtimePromptId(), text,
      origin: { item: binding.record.item, owner: binding.record.owner } };
    if (held.size >= MAX_HELD || !current(row) || !markPendingRun(row.origin, text, row.id)) return false;
    held.add(row);
    row.timer = setTimeout(() => dispatch(row), HOLD_MS);
    revision++;
    return true;
  }

  function render(record, view, backend, language, visible) {
    const target = record?.item.conversationId;
    const pending = visible ? [...held].filter(row => row.target === target && current(row)) : [];
    const sent = visible ? view.queuedInput?.texts : null;
    if (rendered?.revision !== revision || rendered.view !== view || rendered.language !== language
      || rendered.sent !== sent || rendered.visible !== visible || rendered.size !== pending.length) {
      rendered = { revision, view, language, sent, visible, size: pending.length };
      list.replaceChildren();
      for (const row of pending) {
        const item = node('div', 'rtc-queue-item');
        item.append(node('span', 'rtc-queue-text', row.text));
        if (row.sending) item.append(node('span', '', uiText('正在追加', 'Sending')));
        else {
          const now = node('button', 'btn ghost tiny rtc-queue-now', uiText('立即追加', 'Send now'));
          const cancel = node('button', 'btn ghost tiny rtc-queue-cancel', uiText('取消排队', 'Cancel'));
          now.type = cancel.type = 'button';
          now.onclick = () => { if (list.contains(item)) void dispatch(row); };
          cancel.onclick = () => {
            if (!list.contains(item) || row.sending) return;
            remove(row, false);
            refresh();
          };
          item.append(now, cancel);
        }
        list.append(item);
      }
      for (const text of sent || []) {
        const item = node('div', 'rtc-queue-item');
        item.append(node('span', 'rtc-queue-text', text), node('span', '', uiText('已交给 Pi', 'With Pi')));
        list.append(item);
      }
    }
    // Re-read only on a scope change or a change to the local queue, never
    // for every streamed token. Keep copies separate from the Pi transcript.
    const key = visible && record && !record.item.draftUnavailable && textDraftKey(record);
    const runs = pendingRunRevision();
    if (scope?.key !== key || scope?.backend !== backend || scope?.runs !== runs || scope?.language !== language) {
      const next = key ? recoveredInputTexts(record, backend) : [];
      const unchanged = scope?.key === key && scope?.backend === backend && scope?.language === language
        && recovered.length === next.length && recovered.every((text, i) => text === next[i]);
      scope = { key, backend, runs, language };
      if (unchanged) return recovered;
      recovery.open = false;
      copies.replaceChildren();
      recovered = next;
      recovery.hidden = !recovered.length;
      summary.textContent = uiText(`暂存输入（${recovered.length}）· 执行状态未确认，未自动重发`,
        `Saved inputs (${recovered.length}) · Delivery unconfirmed, not resent`);
    }
    return recovered;
  }

  return { enqueue, interrupt, render, has: row => held.has(row) };
}
