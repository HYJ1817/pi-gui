/* Local, per Runtime and branch. One wake-up for all deadlines. No prompt,
 * error text or project path is retained, and no timer can submit a command. */
import { safeFallbackFailure } from './model-fallback.js';
import { reminderLabel } from './task-reminder-dialog.js';

const minute = 60_000;
const ownerKeys = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch',
  'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
const sameOwner = (a, b) => a && b && ownerKeys.every(key => Object.hasOwn(a, key) && a[key] === b[key]);
const progress = new Set(['agent_start', 'message_start', 'message_update', 'message_end', 'tool_execution_start',
  'tool_execution_update', 'tool_execution_end', 'turn_end', 'compaction_end']);
const valid = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
// model-generation.js already replaced provider errors with a closed reason.
const limitReason = safeFallbackFailure({ class: 'rate_limited' }).reason;

export function createTaskReminders({ store, subscribe, transport, announce = () => {}, navigate = async () => true, now = Date.now }) {
  const settings = new Map(), retries = new Map(), listeners = new Set();
  let timer, scheduled = Infinity, disposed = false;
  function online() {
    const t = transport();
    return !disposed && t.online && !t.recovering && !t.failed && !t.readOnly;
  }
  function capture(id) {
    const r = store.get(id);
    if (!r?.owner?.sessionId || r.owner.backendInstance !== store.backendInstance() || r.owner.conversationId !== id
        || r.item.kind === 'subagent' || r.item.lifecycle !== 'ready'
        || r.item.nativeSessionId && r.item.nativeSessionId !== r.owner.sessionId) return null;
    return { id, owner: { ...r.owner }, branch: r.branchEpoch, backend: store.backendEpoch() };
  }
  function current(key) {
    const r = store.get(key.id);
    return key.backend === store.backendEpoch() && r?.branchEpoch === key.branch
      && sameOwner(key.owner, r?.owner) && Boolean(capture(key.id));
  }
  function changed() { for (const fn of listeners) fn(); }
  function raise(task, kind) {
    const entry = { id: task.id, kind, label: reminderLabel(kind), open: async () => {
      const stillDue = () => online() && current(task) && settings.get(task.id) === task && task.alerts.get(kind) === entry;
      if (!stillDue() || await navigate(task.id, { isCurrent: stillDue }) === false || !stillDue()) return;
      task.alerts.delete(kind);
      if (!task.due && !task.stall && task.limit == null && !task.pause && !task.alerts.size) settings.delete(task.id);
      changed();
    } };
    task.alerts.set(kind, entry);
    changed();
    announce(kind, entry.open);
  }
  function schedule() {
    let at = Infinity;
    if (online()) for (const t of settings.values()) at = Math.min(at, t.due ?? Infinity, t.idleDue ?? Infinity);
    if (scheduled === at) return;
    clearTimeout(timer);
    scheduled = at;
    if (at !== Infinity) timer = setTimeout(() => { scheduled = Infinity; wake(); }, Math.max(0, at - now()));
  }
  function wake() {
    if (!online()) return;
    const time = now();
    for (const [id, t] of settings) {
      if (!current(t)) { settings.delete(id); changed(); continue; }
      if (t.due != null && time >= t.due) { t.due = null; raise(t, 'reminder'); }
      if (t.idleDue != null && time >= t.idleDue) {
        t.idleDue = null;
        if (store.get(id).item.activity === 'running') { t.warned = true; raise(t, 'stall'); }
      }
    }
    schedule();
  }
  function save(key, { pause = false, limit = null, stall = null, minutes = null, clear = false }) {
    if (!online() || !key || !current(key) || typeof pause !== 'boolean'
        || limit !== null && !valid(limit, 0, 20) || stall !== null && !valid(stall, 1, 1440)
        || minutes !== null && !valid(minutes, 1, 10080)) return false;
    const prior = settings.get(key.id);
    const task = prior && current(prior) ? prior : { ...key, alerts: new Map() };
    if (clear) settings.delete(key.id);
    else {
      // Retain the entry object. Outstanding bell and toast callbacks check
      // object identity, including when the deadline fires inside the dialog.
      if (minutes !== null) {
        task.due = now() + minutes * minute;
        task.alerts.delete('reminder');
      }
      if (stall !== task.stall) {
        task.idleDue = stall && store.get(key.id).item.activity === 'running' ? now() + stall * minute : null;
        task.warned = false;
        task.alerts.delete('stall');
      }
      Object.assign(task, { pause, limit, stall });
      if (task.due == null && !pause && limit === null && !stall && !task.alerts.size) settings.delete(key.id);
      else settings.set(key.id, task);
    }
    schedule();
    changed();
    return true;
  }
  function observe(frame) {
    const id = frame?.owner?.conversationId || frame?.conversationId;
    const live = online();
    const event = live && frame?.type === 'runtime_event' && !frame._replay && !frame.event?._replay ? frame.event : null;
    if (event?.type === 'auto_retry_start') {
      const key = capture(id), r = store.get(id);
      if (key && sameOwner(key.owner, frame.owner) && r.retry?.waiting && r.retry.attempt === event.attempt
          && valid(event.attempt, 1, Number.MAX_SAFE_INTEGER) && valid(event.delayMs, 1, 86400000)
          && retries.get(id)?.retry !== r.retry) {
        const limited = event.errorMessage === limitReason;
        retries.set(id, { ...key, retry: r.retry, at: now() + event.delayMs, limited });
      }
    }
    if (!settings.size && !retries.size) return;
    if (id && !settings.has(id) && !retries.has(id)) return;
    for (const cid of id ? [id] : new Set([...settings.keys(), ...retries.keys()])) {
      const t = settings.get(cid), retry = retries.get(cid), r = store.get(cid);
      if (retry && (!live || !current(retry) || r.retry !== retry.retry || !r.retry?.waiting)) retries.delete(cid);
      if (!t) continue;
      if (!current(t)) { settings.delete(cid); changed(); continue; }
      if (!t.stall) continue;
      if (!live || r.item.activity !== 'running') {
        t.idleDue = null;
        if (live) t.warned = false;
      } else if (!t.warned && (t.idleDue == null || progress.has(event?.type))) t.idleDue = now() + t.stall * minute;
    }
    if (frame?.type === 'runtime_transport') changed();
    schedule();
  }
  const unsubscribe = subscribe(observe);
  return {
    capture, save, wake,
    available: key => Boolean(key && online() && current(key)),
    read(key) {
      if (!key || !online() || !current(key)) return null;
      const t = settings.get(key.id), retry = retries.get(key.id);
      const r = store.get(key.id);
      return { pause: t?.pause ?? false, limit: t?.limit, stall: t?.stall, due: t?.due,
        retryAt: retry?.at, waiting: Boolean(r.retry?.waiting),
        limited: retry?.limited || r.generationFailure?.class === 'rate_limited' };
    },
    entries: () => online() ? [...settings.values()].filter(current).flatMap(t => [...t.alerts.values()]) : [],
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    allowFallback(id, failure, ordinal) {
      if (!online()) return false;
      const t = settings.get(id);
      if (!t || !current(t)) return true;
      const reason = t.pause && failure.class === 'rate_limited' ? 'limited'
        : t.limit !== null && ordinal > t.limit ? 'budget' : null;
      if (reason) raise(t, reason);
      return !reason;
    },
    dispose() { disposed = true; unsubscribe(); clearTimeout(timer); settings.clear(); retries.clear(); listeners.clear(); },
  };
}
