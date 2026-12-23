import { uiText } from './ui-language.js';
import { interruptPendingRun, markPendingRun, captureRecoveredInputs, recoveredInputTexts, runtimePromptId,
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
  host.prepend(list);
  let revision = 0, rendered, scope, recovered;
  const storageWindow = host.ownerDocument.defaultView;
  const onStorage = event => {
    if (event.storageArea && event.storageArea !== storageWindow.localStorage) return;
    const journal = scope?.key + ':unsettled';
    if (event.key !== null && event.key !== journal && !event.key.startsWith(journal + ':discarded:')) return;
    if (scope) scope.runs = -1;
    refresh();
  };
  storageWindow.addEventListener('storage', onStorage);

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

  function interrupt(target, stopping = null) {
    const cancelled = [];
    for (const row of held) {
      if (target && row.target !== target) continue;
      // Keep the durable copy through an unconfirmed Stop. Only a matching
      // bridge confirmation may retire these exact local queue entries.
      if (stopping && row.record === stopping && row.turn === stopping.activeTurnInput
        && row.branch === stopping.branchEpoch && row.key === textDraftKey(stopping)
        && Object.keys(row.owner).every(key => row.owner[key] === stopping.owner?.[key])) {
        cancelled.push({ id: row.id, sending: row.sending === true });
      }
      remove(row, true);
    }
    return cancelled;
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
    const sent = visible ? view.queuedInput?.rows : null;
    if (rendered?.revision !== revision || rendered.view !== view || rendered.language !== language
      || rendered.sent !== sent || rendered.visible !== visible || rendered.size !== pending.length) {
      rendered = { revision, view, language, sent, visible, size: pending.length };
      list.replaceChildren();
      for (const row of pending) {
        const item = node('div', 'rtc-queue-item');
        item.append(node('span', 'rtc-queue-text', row.text));
        if (row.type === 'follow_up') item.append(node('span', '', uiText('本轮结束后', 'After this turn')));
        if (row.sending) item.append(node('span', '', uiText('正在交给 Pi', 'Sending to Pi')));
        else {
          const now = node('button', 'btn ghost tiny rtc-queue-now', uiText('现在交给 Pi', 'Send to Pi now'));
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
      for (const row of sent || []) {
        const item = node('div', 'rtc-queue-item');
        item.append(node('span', 'rtc-queue-text', row.text), node('span', '', row.type === 'follow_up'
          ? uiText('已交给 Pi · 本轮结束后', 'With Pi · After this turn') : uiText('已交给 Pi', 'With Pi')));
        list.append(item);
      }
    }
    // Re-read only on a scope change or a change to the local queue, never
    // for every streamed token. Keep copies separate from the Pi transcript.
    const key = visible && record && !record.item.draftUnavailable && textDraftKey(record);
    const runs = pendingRunRevision();
    if (scope?.key !== key || scope?.backend !== backend || scope?.runs !== runs || scope?.language !== language) {
      const snapshot = key ? captureRecoveredInputs(record, backend) : null;
      // Unknown is not empty. Keep this conversation's displayed copy while
      // storage is unreadable, but never carry it across a session/backend.
      if (snapshot === undefined && scope?.key === key && scope?.backend === backend) return recovered;
      // A fresh view has no cached copy: marker failure still permits showing
      // readable journal text, while capture continues to refuse a discard.
      const next = snapshot === undefined ? recoveredInputTexts(record, backend) : snapshot?.texts || [];
      const unchanged = scope?.key === key && scope?.backend === backend && scope?.language === language
        && recovered.length === next.length && recovered.every((text, i) => text === next[i]);
      scope = { key, backend, runs, language };
      if (unchanged) return recovered;
      recovered = next;
    }
    return recovered;
  }

  return { enqueue, interrupt, render, has: row => held.has(row), dispose() {
    storageWindow.removeEventListener('storage', onStorage);
    interrupt();
  } };
}
