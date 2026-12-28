import { uiText } from './ui-language.js';
import { foldPreviousInputs } from './runtime-recovery-cards.js';
import { beginQueuedDelivery, interruptPendingRun, markPendingRun, captureRecoveredInputs, recoveredInputTexts,
  runtimePromptId, pendingRunRevision, settlePendingRun, textDraftKey, sameRecoveredInputs } from './runtime-draft.js';

// Pi has no per-message removal. Hold plain text before handing it to Pi.
// Timers belong to this renderer only. Stored copies are never scheduled.
const HOLD_MS = 8000;
const WAIT_MS = 15000;
const MAX_HELD = 12;

// After a short turn the backend can be idle while this window still owes
// a delivery. Read the existing timers, never the persisted recovery cards.
const queueFor = new WeakMap();
export function localQueueVersion(record) {
  return queueFor.get(record)?.pendingIds(record) || '';
}

// Retire the confirmed timers before the restart request can yield. A
// rejected or lost response must not turn saved input back into a send.
export function retainLocalQueueForRestart(record, version) {
  const queue = queueFor.get(record);
  if (!version || queue?.pendingIds(record) !== version) return false;
  queue.retain(record);
  return true;
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function createRuntimeQueue({ host, owns, current, deliver, refresh }) {
  const held = new Set();
  const list = node('div', 'rtc-queue-items');
  host.prepend(list);
  let revision = 0, rendered, scope, recovered;
  const storageWindow = host.ownerDocument.defaultView;
  const onStorage = event => {
    if (event.storageArea && event.storageArea !== storageWindow.localStorage) return;
    const journal = scope?.key + ':unsettled';
    if (event.key !== null && event.key !== journal && !event.key.startsWith(journal + ':')) return;
    if (scope) scope.runs = -1;
    refresh();
  };
  storageWindow.addEventListener('storage', onStorage);

  function pendingRows(record) {
    // A temporary read can block dispatch without cancelling the timer.
    // Restart covers all unsent rows still owned by this runtime.
    return [...held].filter(row => row.record === record && !row.dispatched && owns(row));
  }
  const localQueue = {
    pendingIds: record => pendingRows(record).map(row => row.id).join(','),
    retain(record) {
      for (const row of pendingRows(record)) remove(row, true);
      queueMicrotask(refresh);
    },
  };

  function remove(row, retain, transferred = false) {
    if (!held.delete(row)) return;
    if (queueFor.get(row.record) === localQueue && ![...held].some(other => other.record === row.record)) {
      queueFor.delete(row.record);
    }
    clearTimeout(row.timer);
    clearTimeout(row.waitTimer);
    // A restored entry already owns a durable copy. Cancelling only detaches
    // the timer. Its exact original is retired by a confirmed submission.
    if (retain && !row.restored) interruptPendingRun(row.origin, row.promptId || row.id);
    else if (!retain && !row.restored && !transferred && !settlePendingRun(row.origin, row.id)) {
      row.view.notice = uiText('排队已结束，但未能清除本地副本。重启后可能仍显示在暂存输入中。',
        'No longer queued. The local copy could not be cleared and may appear in saved inputs after restart.');
    }
    revision++;
  }

  // A missing predecessor is not permission to send later instructions. An
  // explicit cancellation, unlike a timeout, only removes the selected item.
  function retainFrom(row) {
    if (!held.has(row)) return;
    let reached = false;
    for (const next of held) {
      if (next === row) reached = true;
      if (reached && next.record === row.record && next.turn === row.turn) remove(next, true);
    }
  }

  function armWaitTimer(row) {
    if (row.waitTimer != null) return;
    row.waitDeadline = performance.now() + WAIT_MS;
    row.waitTimer = setTimeout(() => {
      row.waitTimer = null;
      retainFrom(row);
      refresh();
    }, WAIT_MS);
  }

  async function dispatch(row) {
    if (!held.has(row) || row.sending) return;
    clearTimeout(row.timer);
    // A receipt can wake this continuation before an overdue timeout task.
    if (!current(row) || row.waitDeadline != null && performance.now() >= row.waitDeadline) {
      retainFrom(row);
      refresh();
      return;
    }
    // The submission lease is released just before deliver() returns. Wait
    // for the queue to finish processing that result as well, so a failed
    // predecessor cannot accidentally release the next message.
    if ([...held].some(other => other.record === row.record && other.sending)) {
      row.waiting = true;
      armWaitTimer(row);
      return;
    }
    row.waiting = false;
    const submission = row.view.submission;
    if (submission) {
      // A direct click has no held row. Its receipt and the eventual idle
      // snapshot share the same deadline as any queued predecessor.
      armWaitTimer(row);
      if (row.waitingFor === submission) return;
      row.waitingFor = submission;
      await submission.done;
      if (row.waitingFor !== submission) return;
      row.waitingFor = null;
      return dispatch(row);
    }
    // The terminal event precedes the idle summary. A successor's admission
    // can likewise precede its first user block. Never guess across either gap.
    if (row.successor || row.after && row.record.item.activity !== 'idle') {
      armWaitTimer(row);
      return;
    }
    clearTimeout(row.waitTimer);
    row.waitTimer = null;
    row.waitDeadline = null;
    const after = row.after;
    row.sending = true;
    // Establish ordering before model/storage checks and before a prompt ID
    // exists. A failed preflight must not release a dependent instruction.
    let later = false;
    for (const next of held) {
      if (next === row) later = true;
      else if (later && next.record === row.record && next.turn === row.turn) next.predecessor = row.id;
    }
    revision++;
    let accepted = false;
    try { accepted = await deliver(row); }
    finally {
      // The turn can end during the asynchronous model preflight. Only an
      // unsent row can change from an in-turn command to a new prompt here.
      if (!row.dispatched && !row.preflightFailed && !after && row.after && held.has(row)) {
        row.sending = false;
        void dispatch(row);
      } else {
        remove(row, !accepted, Boolean(row.promptId));
        if (!accepted) for (const next of held) if (next.predecessor === row.id) remove(next, true);
        for (const next of held) if (next.waiting && next.record === row.record) void dispatch(next);
      }
      refresh();
    }
  }

  function beginDelivery(row, promptId) {
    if (!held.has(row) || row.dispatched || !current(row)
      || !row.restored && !beginQueuedDelivery(row.origin, row.id, row.text, promptId || row.id)) return false;
    row.dispatched = true;
    row.promptId = promptId;
    if (promptId) {
      // Later messages may follow this exact continuation, never a different
      // prompt submitted by another composer while the original turn was idle.
      for (const next of held) if (next !== row && next.record === row.record && next.after && next.turn === row.turn) {
        next.predecessor = row.id;
        next.successor = promptId;
      }
    }
    return true;
  }

  // Snapshot only cards that predate this live request. A new copy appearing
  // during the turn, or a held input with no attempt, must stay in sight.
  const continuations = new WeakMap();
  function observeContinuation(record, { event, eventSequence }) {
    if (!event || event._replay) return;
    const backend = record.owner?.backendInstance;
    if (event.type === 'execution_submission' && event.command === 'prompt') {
      continuations.delete(record);
      const snapshot = event.id && captureRecoveredInputs(record, backend);
      if (snapshot?.entries.some(entry => !entry.held)) continuations.set(record, {
        request: event.id, snapshot, owner: record.owner, branch: record.branchEpoch, sequence: eventSequence,
      });
      return;
    }
    const prior = continuations.get(record);
    if (!prior) return;
    if (prior.sequence + 1 !== eventSequence || prior.branch !== record.branchEpoch
      || Object.keys(prior.owner).some(key => prior.owner[key] !== record.owner?.[key])
      || ['execution_branch', 'stop_state', 'execution_stop', 'bridge_status'].includes(event.type)
      || event.type === 'response' && event.id === prior.request && event.success === false) {
      continuations.delete(record);
      return;
    }
    prior.sequence = eventSequence;
    if (event.type !== 'agent_settled') return;
    continuations.delete(record);
    if (event.aborted || event.generationResult?.outcome !== 'success'
      || event.generationResult.requestId !== prior.request
      || event.generationRequestId && event.generationRequestId !== prior.request) return;
    // If a concurrent interruption changed the set under review, keep the
    // whole set visible. Ordinary in-flight backups are not recovery cards.
    const latest = captureRecoveredInputs(record, backend);
    if (latest?.key !== prior.snapshot.key || latest.entries.length !== prior.snapshot.entries.length
      || latest.entries.some((entry, i) => entry.source !== prior.snapshot.entries[i].source
        || entry.index !== prior.snapshot.entries[i].index || entry.held !== prior.snapshot.entries[i].held)) return;
    foldPreviousInputs(prior.snapshot);
    if (scope?.key === textDraftKey(record)) { scope.runs = -1; recovered = null; }
  }

  function observe(record, frame) {
    observeContinuation(record, frame);
    for (const row of held) {
      if (row.record !== record || row.dispatched) continue;
      const event = frame.event;
      if (event) {
        if (frame.eventSequence !== row.sequence + 1 || event._replay || event.type === 'stop_state'
          || event.type === 'agent_start' && (row.after ? !row.successor || event.generationRequestId !== row.successor
            : event.generationRequestId && event.generationRequestId !== row.request)
          || event.type === 'execution_submission' && event.command === 'prompt' && event.id !== row.successor) {
          remove(row, true);
          continue;
        }
        row.sequence = frame.eventSequence;
        if (row.successor && record.activeTurnInput && record.activePromptId === row.successor
          && event.type === 'message_start' && event.message?.role === 'user' && event.generationRequestId === row.successor) {
          row.turn = record.activeTurnInput;
          row.request = row.successor;
          row.after = row.successor = null;
        }
        if (event.type === 'agent_settled') {
          const attempt = record.turnStates.get(row.turn);
          // Both delivery modes still belong to this window until dispatch.
          // A successful short turn leaves the original undo timer in charge.
          if (!['steer', 'follow_up'].includes(row.type) || row.successor || row.after || !row.request || event.aborted
            || event.generationResult?.outcome !== 'success' || event.generationResult.requestId !== row.request
            || event.generationRequestId && event.generationRequestId !== row.request
            || !attempt?.settled || attempt.stopped || attempt.failure || attempt.branchEpoch !== row.branch) {
            remove(row, true);
            continue;
          }
          row.after = true;
        }
      }
      if (row.waitTimer) queueMicrotask(() => dispatch(row));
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
        cancelled.push({ id: row.promptId || row.id, sending: row.sending === true });
      }
      remove(row, true);
    }
    return cancelled;
  }

  function enqueue(binding, text) {
    const row = { ...binding, id: runtimePromptId(), text, sequence: binding.record.cursor, request: binding.record.activePromptId,
      origin: { item: binding.record.item, owner: binding.record.owner } };
    if (held.size >= MAX_HELD || !current(row) || (row.restored
      ? holdsEntry(row.restored) : !markPendingRun(row.origin, text, row.id, { held: true }))) return false;
    row.predecessor = [...held].find(other => other.sending && other.record === row.record && other.turn === row.turn)?.id;
    held.add(row);
    queueFor.set(row.record, localQueue);
    row.timer = setTimeout(() => dispatch(row), HOLD_MS);
    revision++;
    return true;
  }

  function holdsEntry(entry) {
    for (const row of held) if (row.restored?.key === entry.key && row.restored?.source === entry.source
      && row.restored?.index === entry.index) return true;
    return false;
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
      const previous = scope?.key === key && scope?.backend === backend ? recovered : null;
      // A fresh view has no cached copy: marker failure still permits showing
      // readable journal text, while capture continues to refuse a discard.
      const next = snapshot === undefined ? { entries: previous?.entries.map(({ text }) => ({ text }))
        || recoveredInputTexts(record, backend).map(text => ({ text })) } : snapshot;
      const unchanged = scope?.key === key && scope?.backend === backend && scope?.language === language
        && (next === recovered || sameRecoveredInputs(recovered, next));
      scope = { key, backend, runs: snapshot === undefined ? -1 : runs, language };
      if (unchanged) return recovered;
      recovered = next;
    }
    return recovered;
  }

  return { enqueue, interrupt, observe, beginDelivery, holdsEntry, render, has: row => held.has(row), dispose() {
    storageWindow.removeEventListener('storage', onStorage);
    interrupt();
  } };
}
