import { uiText as t } from './ui-language.js';
import { createIcon } from './ui/icons.js';
import { openModal } from './ui/modal.js';
import { readCompactionSummary } from './api.js';
import { extractStableLocator, sameStableLocator } from './runtime-draft.js';
import { isRuntimeCompacting, runtimeCompactionId } from './runtime-store.js';
import { boundedHistoryRead } from './runtime-history-reading.js';
import { buildTaskCheckpoint, checkpointFromHistory, checkpointText } from './task-checkpoint-model.js';
import { mountTaskRecap, checkpointSuggestion } from './task-checkpoint-view.js';

const IDLE_MS = 5 * 60 * 1000;

function checkpointOf(record) {
  // A plan start paints optimistically. Only use the previous projection
  // until the corresponding result has replaced or rolled back that card.
  const pending = record.planCalls.values().next().value;
  return buildTaskCheckpoint(record.timeline, {
    partial: record.timelineTruncated || record.truncated,
    approvals: record.approvals.length, settledAt: record.settledAt,
    pendingPlan: pending ? record.planBlock : null, priorPlan: pending?.plan,
  });
}

function liveKey(record, store) {
  const owner = record?.owner, item = record?.item;
  if (!owner?.sessionId || !owner.runtimeId || !owner.runtimeGeneration || !owner.backendInstance
    || !['project', 'worktree'].includes(item.kind) || !extractStableLocator(item, owner)
    || store.backendInstance() !== owner.backendInstance || item.workspace?.repoId && item.workspace.repoId !== owner.repoId
    || !Number.isSafeInteger(record.branchEpoch) || record.branchEpoch < 0
    || item.execution?.branchEpoch !== record.branchEpoch) return null;
  return JSON.stringify([store.backendEpoch(), record.branchEpoch, Object.keys(owner).sort().map(k => [k, owner[k]])]);
}

function idle(record) {
  return record.item.lifecycle === 'ready' && record.item.activity === 'idle' && !record.item.error
    && record.settled && !record.activeTurnInput && !record.activePromptId && !record.waitingForOutput
    && !record.approvals.length && !record.pendingEdit && !record.item.stop?.pending && !record.retry
    && !isRuntimeCompacting(record) && !record.item.compactionUnconfirmed && !record.queueCount
    && !record.needsNativeHistory && !record.planCalls.size && !record.thinkingActive
    && !record.tools.some(tool => ['running', 'waiting'].includes(tool.state));
}

// The registry record is the lifetime boundary, not just the conversation ID.
// In particular the same record can be re-used across backend or branch changes.
export function createTaskCheckpoints({ store, transport, selection, historyPages, presented, busy, notify }) {
  const states = new WeakMap();
  let visit = null, dialog = null, disposed = false;
  const shortcut = document.createElement('button');
  shortcut.type = 'button';
  shortcut.className = 'icon-btn task-recap-open';
  shortcut.append(createIcon('book', { size: 16 }));
  const banner = document.createElement('div');
  banner.className = 'task-recap-banner';
  shortcut.hidden = banner.hidden = true;
  const brief = document.createElement('div');
  brief.setAttribute('role', 'status');
  const details = document.createElement('button');
  const hide = document.createElement('button');
  details.className = hide.className = 'btn micro ghost';
  details.type = hide.type = 'button';
  banner.append(brief, details, hide);
  hide.onclick = () => {
    banner.hidden = true;
    brief.textContent = '';
    shortcut.focus({ preventScroll: true });
  };
  shortcut.onclick = details.onclick = () => open();

  function stateFor(record) {
    const key = liveKey(record, store);
    if (!key) return null;
    let state = states.get(record);
    if (state?.key !== key) {
      // A branch event advances the epoch without necessarily replacing the
      // Store's array. Never re-label those rows under the successor identity.
      const blocked = state?.timeline === record.timeline;
      state = { key, timeline: record.timeline, blocked, revision: -1 };
      states.set(record, state);
    } else if (state.timeline !== record.timeline) {
      state.timeline = record.timeline;
      state.blocked = false;
      state.native = null;
    }
    return state;
  }
  function currentData(record, state) {
    if (state.native?.cursor === record.cursor && idle(record)) return state.native.data;
    return state.blocked || record.needsNativeHistory ? null : checkpointOf(record);
  }
  function observe(frame) {
    const event = frame?.event;
    if (frame?.type === 'runtime_event' && !['compaction_start', 'compaction_end', 'execution_branch'].includes(event?.type)
      && !(event?.type === 'response' && event.command === 'compact')) return;
    const record = store.get(frame?.owner?.conversationId);
    if (!record || frame._replay || event?._replay) return;
    const state = stateFor(record);
    if (!state || state.blocked || record.needsNativeHistory || record.item.lifecycle !== 'ready') return;
    if (isRuntimeCompacting(record) && state.revision !== record.compactionRevision) {
      state.revision = record.compactionRevision;
      const data = checkpointOf(record);
      state.pending = { id: runtimeCompactionId(record), data: data.hasEvidence ? data : null };
    }
    const pending = state.pending;
    if (!pending || state.revision !== record.compactionRevision) return;
    if (event?.type === 'compaction_end' || event?.type === 'response' && event.command === 'compact') {
      const id = event.compactionId || event.id;
      if (pending.id && pending.id !== id) return;
      if (event.aborted || event.success === false || event.errorMessage || event.compactionCode) state.pending = null;
      else if (event.success === true) {
        state.before = pending.data;
        state.pending = null;
        state.compactedAt = Date.now();
      }
    }
  }

  // Use the already authorized branch recovery before considering a separate
  // read. Record only the bounded projection, never a second transcript.
  const unsubscribe = store.onRecoveredHistory(record => {
    const key = liveKey(record, store);
    if (!key) return null;
    return packet => {
      if (disposed || liveKey(record, store) !== key || store.get(record.item.conversationId) !== record) return;
      const state = stateFor(record);
      state.native = { cursor: record.cursor, data: checkpointFromHistory(packet) };
    };
  });

  function capture() {
    if (disposed || !presented()) return null;
    const { id, view } = selection();
    const record = store.get(id), item = record?.item;
    const connection = transport();
    if (!connection.online || connection.recovering || !['project', 'worktree'].includes(item?.kind)) return null;
    if (!record.owner && item.lifecycle === 'dormant') {
      const history = view.history, locator = extractStableLocator(item);
      if (!history || !locator || history.sessionId !== locator.nativeSessionId
        || !sameStableLocator(view.historyLocator, locator) || record !== view.historyRecord
        || history.origin?.backend !== store.backendEpoch()
        || (history.transport ?? history.origin?.transport) !== connection.epoch
        || history.origin?.instance || history.source === 'frozen') return null;
      return { record, view, history, epoch: connection.epoch, id };
    }
    const state = stateFor(record);
    if (!state || item.lifecycle !== 'ready') return null;
    return { record, view, state, epoch: connection.epoch, id };
  }
  function valid(cut) {
    const now = capture();
    return now && now.record === cut.record && now.state === cut.state && now.history === cut.history
      && now.epoch === cut.epoch && now.id === cut.id && now.view === cut.view;
  }
  const available = cut => idle(cut.record) && !busy(cut.id, cut.view);
  async function readBranch(cut, signal) {
    if (!valid(cut) || cut.history || !available(cut)) return null;
    const { record } = cut;
    const locator = extractStableLocator(record.item, record.owner);
    const cursor = record.cursor;
    const packet = await historyPages.readBranch(record, locator, { signal });
    return !signal.aborted && valid(cut) && available(cut) && cursor === record.cursor && packet?.ok ? packet : null;
  }

  function offer(cut, data) {
    const { state } = cut;
    const time = Math.max(data?.lastAt || 0, state.compactedAt || 0);
    if (!data?.hasEvidence || !time || Date.now() - time < IDLE_MS || time === state.shown) return;
    state.shown = time;
    const goal = data.goals[0]?.text;
    const progress = data.plan ? t('已完成 ', 'Completed ') + data.plan.completed + '/' + data.plan.total : '';
    brief.textContent = [t('任务回顾', 'Task recap'), checkpointText(goal, 72), progress,
      data.next && !data.laterInput ? t('待核对 ', 'Review ') + checkpointText(data.next.title, 48)
        : checkpointSuggestion(data)].filter(Boolean).join(' · ');
    banner.hidden = false;
  }
  function leave() {
    visit = null;
    dialog?.close();
    banner.hidden = shortcut.hidden = true;
    brief.textContent = '';
  }
  function update() {
    if (dialog && !dialog.current()) dialog.close();
    const cut = capture();
    if (!cut) {
      leave();
      return;
    }
    if (visit?.record !== cut.record || visit?.state !== cut.state || visit?.history !== cut.history) {
      leave();
      visit = { ...cut, considered: false };
    }
    const { record, view, history, state } = cut;
    shortcut.hidden = !history && !state.blocked && !record.timeline.length && !state.before && !record.item.hasHistory;
    shortcut.title = t('任务回顾', 'Task recap');
    shortcut.setAttribute('aria-label', shortcut.title);
    details.textContent = t('查看详情', 'Details');
    hide.textContent = t('收起', 'Dismiss');
    if (history || view.historyOnly || view.history?.match || view.history?.page) return;
    if (!available(cut)) {
      banner.hidden = true;
      brief.textContent = '';
      if (!idle(record) && !record.needsNativeHistory || busy(cut.id, view)) visit.considered = true;
      return;
    }
    if (visit.considered || view.pendingHistory) return;
    visit.considered = true;
    // Reconnection and selection must not trigger a second history read.
    // Only the explicit recap action may fill missing branch evidence.
    if (!dialog) offer(cut, currentData(record, state));
  }

  function open(expectedId) {
    const cut = capture();
    if (!cut || expectedId && cut.id !== expectedId) {
      notify(t('暂时无法核对当前会话。', 'The current conversation could not be verified.'));
      return;
    }
    const { record, state, history } = cut;
    const life = new AbortController();
    const data = history ? checkpointFromHistory(history) : currentData(record, state);
    const owner = record.owner && { ...record.owner }, branchEpoch = record.branchEpoch;
    const cursor = record.cursor;
    const current = () => !life.signal.aborted && valid(cut);
    const canRead = !history && available(cut);
    if (visit) visit.considered = true;
    if (state && data?.lastAt) state.shown = Math.max(data.lastAt, state.compactedAt || 0);
    openModal((card, close) => {
      dialog = { current, close };
      const title = document.createElement('h3');
      title.textContent = t('任务回顾', 'Task recap');
      title.id = 'taskRecapTitle';
      card.append(title);
      const paint = (snapshot, error = false) => {
        if (!current()) return close();
        mountTaskRecap({
          card, close, signal: life.signal, current, data: snapshot, before: state?.before, initialError: error,
          historyLabel: history ? t('已保存快照', 'Saved snapshot') : canRead ? t('当前分支', 'Current branch')
            : t('打开时的记录', 'Snapshot at opening'),
          readHistory: signal => readBranch(cut, signal),
          readSummary: canRead ? async signal => {
            if (!current() || !available(cut) || cursor !== record.cursor) return null;
            const result = await boundedHistoryRead(signal, inner => readCompactionSummary({ owner, branchEpoch }, { signal: inner }));
            return current() && available(cut) && cursor === record.cursor ? result : null;
          } : null,
        });
      };
      if (canRead && (!data?.hasEvidence || state.blocked)) {
        const loading = document.createElement('div');
        loading.textContent = t('正在核对当前分支…', 'Checking the current branch…');
        loading.setAttribute('role', 'status');
        card.append(loading);
        void readBranch(cut, life.signal).then(packet => {
          if (!current()) return close();
          loading.remove();
          const native = packet && checkpointFromHistory(packet);
          if (native) state.native = { cursor, data: native };
          paint(native, !packet);
        });
      } else paint(data);
    }, () => {
      life.abort();
      dialog = null;
    }, { className: 'wide task-recap-dialog', labelledBy: 'taskRecapTitle' });
  }
  const workspaceChanged = event => { if (event.detail?.view !== 'runtime') leave(); };
  document.addEventListener('pi-gui:workspace-view', workspaceChanged);
  return { observe, update, leave, open, shortcut, banner, dispose() {
    disposed = true;
    unsubscribe();
    leave();
    document.removeEventListener('pi-gui:workspace-view', workspaceChanged);
  } };
}
