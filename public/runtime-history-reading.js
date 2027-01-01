// A native GET proves the saved snapshot only. Its runtime observation can
// invalidate the read, but can never confer authority over the active branch.
import { sameStableLocator } from './runtime-draft.js';
import { fetchRuntimeHistory, runtimeSessionAction } from './api.js';
import { setFileBlockOpen } from './ui/user-message-body.js';
import { boundText, boundUserText, MAX_BLOCK_TEXT } from './runtime-timeline.js';

export const HISTORY_PAGE_SIZE = 20;

function completeHistoryMessages(packet) {
  return packet.execution?.p5 ? packet.messagesComplete === true : packet.truncated === false;
}

// Own only the lifetime of a displayed page, not a parallel session cache.
export function createHistoryPages({ store, getTransport, selected, visit, redraw, retire }) {
  const observe = record => runtimeObservation(record, store.backendEpoch());
  // A retained page can outlive a connection. Its evidence about the disk
  // must keep the scope of the GET, even when sync updates the displayed page.
  function savedReadScope(record) {
    const transport = getTransport();
    return transport.online && !transport.recovering ? { ...observe(record), transport: transport.epoch } : null;
  }
  function currentProof(scope, record) {
    return scope && scope.transport === getTransport().epoch && !observationChange(scope, observe(record));
  }
  function savedSnapshot(packet, scope) {
    return completeHistoryMessages(packet) ? scope : null;
  }
  // Remember a witnessed fork even after the visible page is gone. Agreement
  // with the disk only holds for the connection and branch that proved it.
  function noteFork(view) {
    view.historyConflict = { locator: view.historyLocator };
  }
  function needsActiveBranch(view, record, locator) {
    const conflict = view.historyConflict;
    if (!record?.owner || !sameStableLocator(locator, conflict?.locator)) return false;
    return !currentProof(conflict.aligned, record);
  }
  function begin(view, record, verified = false) {
    const history = view.history;
    const transport = getTransport();
    view.historyRecord = record;
    history.source = !transport.online || transport.recovering ? 'frozen'
      : verified ? 'verified' : record.owner ? 'snapshot' : 'saved';
    history.origin = observe(record);
    history.transport = transport.epoch;
    history.returnToLive ||= Boolean(record.owner && !record.needsNativeHistory);
    if (!verified && record.needsNativeHistory && view.hydrationFailed && record === view.hydrationRecord
      && view.hydrationCursor === record.cursor && view.hydrationTransport === transport.epoch) fail(history);
  }
  function fail(history) {
    history.failed = true;
    history.source = 'frozen';
    history.page = { ...history.page }; // Revoke detached controls as well.
  }
  function cancel(history) {
    history?.check?.abort();
    if (history) history.check = null;
  }
  function installVerified(view, record, packet, page, scope = null) {
    const prior = view.history;
    if (view.returnToLiveIntent) page = { from: Math.max(0, packet.messages.length - HISTORY_PAGE_SIZE) };
    const next = { origin: observe(record), transport: getTransport().epoch, source: record.owner ? 'verified' : 'saved',
      page, returnToLive: Boolean(record.owner), messages: packet.messages, sessionId: packet.sessionId,
      execution: packet.execution, truncated: packet.truncated, messagesTruncated: packet.messagesTruncated,
      toolSummary: packet.toolSummary };
    if (!record.owner) next.completeSnapshot = savedSnapshot(packet, scope);
    view.history = next;
    view.nativeHistory = record.owner ? null : { record, payload: next, locator: view.historyLocator };
    if (view.historyPosition?.history === prior) view.historyPosition.history = next;
    return next;
  }
  function installCurrentBranch(view, record, packet) {
    const locator = view.historyLocator;
    const expected = record?.owner && { owner: { ...record.owner }, cursor: record.cursor,
      branchEpoch: record.item.execution?.branchEpoch };
    if (!locator || !expected || !canVerify(record) || !matchesBranchRead(packet, expected, locator)) return false;
    installVerified(view, record, packet, { from: 0 });
    return true;
  }
  function sync(view, record) {
    const history = view.history;
    if (!history?.page) return false;
    const locator = view.historyLocator;
    const item = record?.item;
    const origin = observe(record);
    const change = observationChange(history.origin, origin);
    if (!item || !locator || item.conversationId !== locator.conversationId
      || item.nativeSessionId !== locator.nativeSessionId
      || ['projectId', 'workspaceId', 'workspaceEpoch'].some(key => item.workspace?.[key] !== locator[key])
      || record.owner?.sessionId && record.owner.sessionId !== locator.nativeSessionId || change === 'branch') {
      cancel(history);
      if (change === 'branch') noteFork(view);
      retire(view, change === 'branch');
      return false;
    }
    const transport = getTransport();
    if (change || transport.epoch !== history.transport || record !== view.historyRecord) {
      cancel(history);
      history.source = change === 'starting' && history.source === 'saved' && history.transport === transport.epoch
        ? 'snapshot' : 'frozen';
      history.transport = transport.epoch;
      history.origin = origin;
      history.failed = false;
      history.page = { ...history.page }; // Detached controls cannot act under the new identity.
      view.historyRecord = record;
    }
    if (record.owner && !record.needsNativeHistory) history.returnToLive = true;
    // get_messages can publish a current live window without supplying a
    // branch proof for the saved page. Only explicit Latest may switch to it.
    if (view.returnToLiveIntent && record.owner && !record.needsNativeHistory && (record.timeline?.length || record.text)) {
      cancel(history);
      view.historyOnly = false;
      view.history = view.historyPosition = view.nativeHistory = null;
      return false;
    }
    return true;
  }
  function compareAligned(view, record, messages, page, snapshot, packet) {
    const window = compareHistoryWindow(messages, packet.messages, page,
      packet.execution?.p5 ? packet.messagesTruncated : packet.truncated);
    // Paging accepts a sliding window or normalized text. Only matching
    // complete transcripts from the same runtime can lift a known conflict.
    if (window && record.owner && sameStableLocator(view.historyLocator, view.historyConflict?.locator)
      && currentProof(snapshot, record) && completeHistoryMessages(packet)
      && messages.length === packet.messages.length
      && messages.every((row, i) => row.text === packet.messages[i].text)) {
      view.historyConflict.aligned = snapshot;
    }
    return window;
  }
  function comparePage(view, record, history, packet) {
    return compareAligned(view, record, history.messages, history.page || { from: 0 },
      history.completeSnapshot, packet);
  }
  function compareSaved(view, record, packet, scope, branch) {
    return compareAligned(view, record, packet.messages, { from: 0 }, savedSnapshot(packet, scope), branch);
  }
  function accept(view, record, packet, scope = null) {
    const history = view.history;
    cancel(history);
    const window = comparePage(view, record, history, packet);
    if (window === false) {
      // Replacing the displayed window leaves the saved snapshot unchanged.
      if (record.owner) noteFork(view);
      if (record.owner && !record.needsNativeHistory && (record.timeline?.length || record.text)) return retire(view, true);
      // A proved fork with no Store body must replace, never splice or
      // discard, the only readable window.
      if (record.owner) return installCurrentBranch(view, record, packet) || fail(history);
      return installVerified(view, record, packet, { from: 0 }, scope);
    }
    if (!window) return fail(history);
    // All rows, attachments, tool positions and future pages now come from the
    // newly witnessed branch. Never splice together a GET and a runtime cut.
    return installVerified(view, record, packet, window, scope);
  }
  function canVerify(record) {
    const transport = getTransport();
    return transport.online && !transport.recovering && record?.owner?.sessionId && record.item.lifecycle === 'ready'
      && record.item.activity === 'idle' && Number.isSafeInteger(record.item.execution?.branchEpoch)
      && !record.approvals.length && !record.pendingEdit && !record.item.stop?.pending && !record.item.compacting;
  }
  // An authoritative Store refresh may finish in the background. Present it
  // only to the visit which witnessed the start of that read, even for A→B→A.
  const unsubscribe = store.onRecoveredHistory(record => {
    const view = selected(), epoch = visit(), transport = getTransport().epoch;
    if (!view || view.historyLocator?.conversationId !== record.item.conversationId) return null;
    const token = view.historyToken;
    return packet => {
      if (selected() !== view || epoch !== visit() || token !== view.historyToken || transport !== getTransport().epoch
        || !view.history?.page || view.pendingHistory || store.get(record.item.conversationId) !== record
        || !canVerify(record)) return;
      if (sync(view, record)) accept(view, record, packet);
    };
  });
  async function readBranch(record, locator, controller) {
    const transport = getTransport().epoch;
    const unavailable = { ok: false, code: 'history_unavailable' };
    // Focus/title acknowledgements can race a slow proof without moving the
    // branch or the event cursor. Discard that proof and allow one fresh cut.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (controller.signal.aborted || !canVerify(record)) return unavailable;
      const expected = { owner: { ...record.owner }, cursor: record.cursor, branchEpoch: record.item.execution.branchEpoch,
        revision: record.item.revision };
      const packet = await boundedHistoryRead(controller.signal, signal =>
        runtimeSessionAction({ action: 'branch-history', owner: expected.owner }, { signal }));
      if (packet.aborted || controller.signal.aborted || getTransport().epoch !== transport || !canVerify(record)) return unavailable;
      if (store.canRecoverExecutionHistory(record, expected)) {
        return matchesBranchRead(packet, expected, locator) ? packet : unavailable;
      }
      if (record.item.revision === expected.revision
        || !store.canRecoverExecutionHistory(record, { ...expected, revision: record.item.revision })) break;
    }
    return unavailable;
  }
  function canRefreshSaved(record) {
    const transport = getTransport();
    return transport.online && !transport.recovering && !record?.owner && record?.item.lifecycle === 'dormant'
      && record.item.hasHistory !== false;
  }
  async function verify(view, record, retry = false) {
    const history = view.history;
    const saved = canRefreshSaved(record);
    if (!history?.page || ['verified', 'saved'].includes(history.source) || history.check || view.pendingHistory || selected() !== view
      || !saved && !canVerify(record) || !retry && (history.failed || !saved && record.needsNativeHistory)) return;
    const locator = view.historyLocator;
    const controller = history.check = new AbortController();
    redraw();
    const scope = saved ? savedReadScope(record) : null;
    const packet = saved ? await boundedHistoryRead(controller.signal, signal => fetchRuntimeHistory(locator.conversationId, { signal }))
      : await readBranch(record, locator, controller);
    if (history.check !== controller || view.history !== history) return;
    const latest = store.get(locator.conversationId);
    const branchChanged = observationChange(history.origin, observe(latest)) === 'branch';
    const synced = sync(view, latest);
    if (!synced) {
      // A failed hydration can leave a readable saved page while the runtime
      // proves a new active branch. Retire the old page, then present the
      // newly proved branch as a fresh read-only window instead of dropping
      // the proof and leaving the user with a blank conversation.
      if (branchChanged && installCurrentBranch(view, latest, packet)) {
        history.check = null;
        redraw();
      }
      return;
    }
    if (history.check !== controller) return;
    history.check = null;
    if (selected() !== view) return;
    if (saved && latest === record && canRefreshSaved(latest) && packet?.ok && sameStableLocator(locator, packet.locator)
      && packet.sessionId === locator.nativeSessionId && Array.isArray(packet.messages) && Array.isArray(packet.execution?.timeline)) {
      accept(view, latest, packet, scope);
    } else if (!saved && packet?.ok && canVerify(latest)) accept(view, latest, packet);
    else fail(history);
    redraw();
  }
  return { begin, sync, verify, canVerify, canRefreshSaved, readBranch, savedReadScope, savedSnapshot,
    needsActiveBranch, compareSaved, cancel, fail, dispose: unsubscribe };
}

// Keep endpoints only across this synchronous redraw. The toolbar and tool
// summary can both change, so offsets relative to the entire page are unsafe.
export function capturePageInteraction(output) {
  const doc = output.ownerDocument, selection = doc.getSelection();
  const rowSelector = '[data-history-message-id]';
  const bodySelector = '.rtc-markdown, .rtc-history-user-text';
  const active = doc.activeElement;
  const files = [];
  for (const card of output.querySelectorAll('.msg-file')) {
    const row = card.closest(rowSelector), head = card.querySelector('.msg-file-head');
    if (!row || !head || head !== active && head.getAttribute('aria-expanded') !== 'true') continue;
    files.push({ id: row.dataset.historyMessageId, index: [...row.querySelectorAll('.msg-file')].indexOf(card),
      text: card.textContent, open: head.getAttribute('aria-expanded') === 'true', focused: head === active,
      top: card.querySelector('.msg-file-body').scrollTop });
  }
  const copyId = output.contains(active) && active.matches('.message-copy')
    ? active.closest(rowSelector)?.dataset.historyMessageId : null;
  function endpoint(node, offset) {
    if (!node || !output.contains(node)) return null;
    const body = (node.nodeType === 1 ? node : node.parentElement)?.closest(bodySelector);
    const id = body?.closest(rowSelector)?.dataset.historyMessageId;
    if (!id) return null;
    const range = doc.createRange();
    range.selectNodeContents(body);
    range.setEnd(node, offset);
    const row = body.closest(rowSelector);
    const bodies = row ? [...row.querySelectorAll(bodySelector)] : [];
    const bodyIndex = bodies.indexOf(body);
    if (bodyIndex < 0) return null;
    return { id, bodyIndex, offset: range.toString().length };
  }
  const anchor = selection && !selection.isCollapsed && endpoint(selection.anchorNode, selection.anchorOffset);
  const focus = anchor && endpoint(selection.focusNode, selection.focusOffset);
  if (!copyId && !focus && !files.length) return null;
  return () => {
    const rows = [...output.querySelectorAll(rowSelector)];
    const row = id => rows.find(node => node.dataset.historyMessageId === id);
    for (const file of files) {
      const card = row(file.id)?.querySelectorAll('.msg-file')[file.index];
      if (!card || card.textContent !== file.text) continue;
      const head = card.querySelector('.msg-file-head');
      if (file.open) setFileBlockOpen(card, true);
      card.querySelector('.msg-file-body').scrollTop = file.top;
      if (file.focused) head.focus({ preventScroll: true });
    }
    if (copyId) row(copyId)?.querySelector('.message-copy')?.focus({ preventScroll: true });
    if (!focus) return;
    const point = ({ id, bodyIndex = 0, offset }) => {
      const bodies = row(id)?.querySelectorAll(bodySelector);
      const body = Number.isSafeInteger(bodyIndex) && bodyIndex >= 0 ? bodies?.[bodyIndex] : null;
      if (!body) return null;
      const walker = doc.createTreeWalker(body, 4); // SHOW_TEXT, UTF-16 offsets.
      while (walker.nextNode()) {
        if (offset <= walker.currentNode.length) return [walker.currentNode, offset];
        offset -= walker.currentNode.length;
      }
      return null;
    };
    const a = point(anchor), f = point(focus);
    if (a && f) selection.setBaseAndExtent(...a, ...f);
  };
}

export function runtimeObservation(record, backend) {
  const o = record?.owner;
  return {
    backend,
    instance: o && JSON.stringify([o.backendInstance, o.runtimeId, o.runtimeGeneration, o.repoId]),
    bound: o?.sessionId,
    ready: record?.item?.lifecycle === 'ready',
    branch: record?.item?.execution?.branchEpoch,
    eventBranch: record?.branchEpoch,
  };
}

export function observationChange(previous, next) {
  if (previous.backend !== next.backend || previous.instance && previous.instance !== next.instance) return 'handoff';
  if (!previous.instance) return next.instance ? 'starting' : null;
  // Epochs are local to a single runtime. A default zero in the Store is not
  // evidence about a dormant file or about a replacement runtime.
  if (Number.isSafeInteger(previous.branch) && Number.isSafeInteger(next.branch) && previous.branch !== next.branch
    || previous.eventBranch !== next.eventBranch) return 'branch';
  if (previous.bound && previous.bound !== next.bound || previous.ready && !next.ready
    || Number.isSafeInteger(previous.branch) && !Number.isSafeInteger(next.branch)) return 'handoff';
  return null;
}

export function matchesBranchRead(packet, expected, locator) {
  const owner = expected.owner;
  return packet?.ok === true && packet.sessionId === owner.sessionId && packet.sessionId === locator.nativeSessionId
    && sameStableLocator(locator, packet.locator) && packet.branchEpoch === expected.branchEpoch
    && packet.cursor === expected.cursor && packet.owner && Object.keys(owner).length === Object.keys(packet.owner).length
    && Object.keys(owner).every(key => packet.owner[key] === owner[key])
    && Array.isArray(packet.messages) && Array.isArray(packet.execution?.timeline);
}

// Compare the whole retained interval, not just the visible page. A fork can
// share every node on page one and replace the first node of page two.
export function compareHistoryWindow(previous, current, page, truncated = false) {
  const index = new Map();
  for (const [i, row] of current.entries()) {
    if (!validRow(row) || index.has(row.messageId)) return null;
    index.set(row.messageId, i);
  }
  const seen = new Set();
  let shift;
  for (const [i, row] of previous.entries()) {
    if (!validRow(row) || seen.has(row.messageId)) return null;
    seen.add(row.messageId);
    const at = index.get(row.messageId);
    // The retained window can slide forward at the byte/message cap. Only
    // an omitted prefix can be explained by that shift, never an interior gap.
    if (at === undefined && shift === undefined && truncated) continue;
    if (at === undefined || shift === undefined && i && at) return false;
    if (shift === undefined) shift = at - i;
    const next = current[at];
    if (at !== i + shift || row.role !== next.role || !sameImages(row.imageRefs, next.imageRefs)) return false;
    // GET may have the original body, while the execution projection bounds
    // user text (including widget summaries) and very long assistant replies.
    if (row.text !== next.text) {
      if (row.role === 'user' && boundUserText(row.text).text === boundUserText(next.text).text) continue;
      if (row.role === 'assistant' && boundText(row.text, MAX_BLOCK_TEXT).text === boundText(next.text, MAX_BLOCK_TEXT).text) return null;
      return false;
    }
  }
  if (shift === undefined) return truncated ? null : false;
  return page.from + shift < 0 ? null : { ...page, from: page.from + shift };
}

function sameImages(a = [], b = []) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((ref, i) =>
    ref?.digest === b[i]?.digest && ref?.index === b[i]?.index && ref?.mimeType === b[i]?.mimeType);
}

function validRow(row) {
  return typeof row?.messageId === 'string' && row.messageId.length > 0
    && (row.role === 'user' || row.role === 'assistant') && typeof row.text === 'string';
}

// Some transports can finish parsing a response even after abort. Settle the
// UI separately. A timeout cancels this request while the caller retains
// ownership of the read, including any subsequent snapshot fallback.
export async function boundedHistoryRead(ownerSignal, read) {
  const request = new AbortController();
  const signal = AbortSignal.any([ownerSignal, request.signal]);
  if (signal.aborted) return { ok: false, aborted: true };
  let finish;
  const cancelled = new Promise(resolve => { finish = () => resolve({ ok: false, aborted: true }); });
  signal.addEventListener('abort', finish, { once: true });
  const timer = setTimeout(() => request.abort(), 15000);
  try { return await Promise.race([read(signal), cancelled]); }
  catch { return { ok: false }; }
  finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', finish);
  }
}
