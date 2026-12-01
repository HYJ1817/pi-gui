import fs from 'node:fs';
import path from 'node:path';

const failure = code => Object.assign(Error(code), { code });
const within = (a, b) => { const p = path.relative(a, b); return !p || p !== '..' && !p.startsWith('..' + path.sep) && !path.isAbsolute(p); };
const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
const directory = value => {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw failure('stale_workspace');
  const identity = fs.statSync(value);
  if (!identity.isDirectory()) throw failure('stale_workspace');
  return { path: value, root: key(fs.realpathSync.native(value)), identity };
};
const validateDirectory = d => {
  const st = fs.statSync(d.path), real = key(fs.realpathSync.native(d.path));
  if (st.dev !== d.identity.dev || st.ino !== d.identity.ino || st.birthtimeMs !== d.identity.birthtimeMs || real !== d.root) throw failure('stale_workspace');
};

// One queue owns both tool-period and task-period leases. This coordinates
// cooperating GUI dispatch, not external processes, arbitrary cwd escape or an OS
// sandbox. Native common-dir coordination is opt-in and MUST remain disabled until
// the composition root has accounted for all ordinary/parent/child/background IO.
export function createSessionToolScheduler({ admission = null } = {}) {
  const channels = new Set(), tasks = new Set(), waiting = [], groups = new Set();
  const taskBindings = new WeakMap(), scopes = new WeakMap();
  let disposed = false;
  const overlap = (a, b) => within(a, b) || within(b, a);
  const conflicts = (a, b) => a.some(x => b.some(y => x.kind === y.kind && (x.kind === 'common' ? x.root === y.root : overlap(x.root, y.root))));
  const activeItems = () => [...tasks, ...[...channels].flatMap(c => [...c.calls.values()])].filter(item => item.granted);
  const ownsResources = owner => activeItems().some(item => item.owner === owner && item.resources.length);
  const notify = (item, pending) => { try { item.onState?.({ callId: item.id, waiting: pending }); } catch { /* display only */ } };
  function validate(c) { validateDirectory(c); if (c.common) validateDirectory(c.common); }
  function grant(item) {
    validate(item.channel || item);
    if (item.task && (item.task.closed || !item.task.granted)) throw failure('tool_wait_cancelled');
    item.releaseWriter = item.resources.length && !item.task ? admission?.enterWriter((item.channel || item).path) : null;
    item.granted = true; notify(item, false); item.resolve();
  }
  function forget(item) {
    if (item.channel) item.channel.calls.delete(item.id); else tasks.delete(item);
  }
  function pump() {
    for (let i = 0; i < waiting.length;) {
      const item = waiting[i];
      const blocked = activeItems().some(other => other.owner !== item.owner && conflicts(item.resources, other.resources));
      const earlier = waiting.slice(0, i).some(other => other.owner !== item.owner && conflicts(item.resources, other.resources));
      // An already admitted owner may finish its nested calls ahead of a waiter;
      // otherwise FIFO among conflicting resource sets, not a global queue lock.
      if (blocked || earlier && !ownsResources(item.owner)) { i++; continue; }
      waiting.splice(i, 1);
      try { grant(item); } catch (e) { forget(item); item.reject(e.code ? e : failure('stale_workspace')); }
    }
    // Last native task may finish while an ordinary shell is still draining.
    for (const g of groups) if (g.closing && groupIdle(g)) closeGroup(g);
  }
  function closeGroup(group) {
    if (!groups.delete(group)) return;
    try { group.onClose?.(); } catch { /* Lifecycle observer only. */ }
  }
  function groupIdle(g) {
    return ![...tasks].some(t => t.common.root === g.root)
      && !activeItems().some(item => item.resources.some(r => r.kind === 'common' && r.root === g.root))
      && !waiting.some(item => item.resources.some(r => r.kind === 'common' && r.root === g.root));
  }
  function remove(item, cancelOnly = false) {
    if (!item || cancelOnly && item.granted) return false;
    forget(item);
    const index = waiting.indexOf(item); if (index >= 0) waiting.splice(index, 1);
    if (!item.granted) item.reject(failure('tool_wait_cancelled'));
    item.releaseWriter?.(); item.releaseWriter = null; notify(item, false);
    return true;
  }
  function closeChannel(c, confirmed) {
    c.closed = true;
    for (const call of [...c.calls.values()]) remove(call, !confirmed);
    // A task child is not reusable just because it currently has no tool calls.
    // Only the backend's confirmed process cleanup retires that child binding.
    if (c.task && confirmed && c.task.child === c) c.task.child = null;
    if (!c.calls.size && (!c.task || confirmed)) channels.delete(c);
  }
  function resources(c, readOnly, kind) {
    if (readOnly) return [];
    const g = [...groups].find(group => group.root === c.common?.root);
    const common = g && kind !== 'native-write' ? [{kind:'common',root:g.root}] : [];
    // Acquire the entire ordered set at once. Never hold workspace while waiting
    // for common-dir; no lock upgrade or partial admission is allowed.
    return [...common, {kind:'workspace',root:c.root}];
  }
  function preventUpgrade(c, required) {
    if (!required.some(r => r.kind === 'common')) return;
    const own = activeItems().filter(item => item.owner === (c.task || c));
    if (own.some(item => item.resources.some(r => r.kind === 'workspace'))
      && !own.some(item => item.resources.some(r => r.kind === 'common' && r.root === c.common.root))) throw failure('tool_lease_upgrade');
  }
  function channel(root, options = {}) {
    if (disposed) throw failure('tool_guard_unavailable');
    const commonKnown = Object.hasOwn(options, 'commonDir');
    if (groups.size && !commonKnown) throw failure('tool_coordination_unproven');
    const common = options.commonDir == null ? null : directory(options.commonDir);
    const task = options.taskLease == null ? null : taskBindings.get(options.taskLease);
    if (options.taskLease != null && (!task || !task.granted || task.closed || task.child)) throw failure('invalid_task_lease');
    const c = { ...directory(root), common, commonKnown, task, calls:new Map(), paused:false, closed:false, onState:options.onState };
    if (task && (c.root !== task.root || common?.root !== task.common.root)) throw failure('invalid_task_lease');
    if (task) task.child = c;
    channels.add(c);
    return {
      async acquire(id, { readOnly = false, kind = 'unknown' } = {}) {
        if (disposed || c.closed || c.paused || c.task?.closed) throw failure('tool_wait_cancelled');
        if (typeof id !== 'string' || !id || id.length > 256 || c.calls.has(id) || c.calls.size >= 128) throw failure('invalid_tool_call');
        validate(c);
        const required = resources(c, readOnly, kind); preventUpgrade(c, required);
        return new Promise((resolve, reject) => {
          const call = {channel:c,task:c.task,owner:c.task || c,id,resources:required,resolve,reject,granted:false,onState:c.onState};
          c.calls.set(id, call);
          if (!required.length) { try { grant(call); } catch (e) { c.calls.delete(id); reject(e); } }
          else { waiting.push(call); notify(call, true); pump(); }
        });
      },
      release(id) { remove(c.calls.get(id)); pump(); },
      cancel(id) { remove(c.calls.get(id), true); pump(); },
      pause() { c.paused = true; for (const call of [...c.calls.values()]) remove(call, true); pump(); },
      resume() { if (!c.closed && !c.task?.closed) c.paused = false; },
      settle() { for (const call of [...c.calls.values()]) remove(call); pump(); },
      close(confirmed = false) { closeChannel(c, confirmed); pump(); },
    };
  }
  return {
    busy: () => tasks.size > 0 || [...channels].some(c => c.calls.size > 0),
    coordinating: () => groups.size > 0,
    channel,
    // Backend-only scope. Every scheduler channel must declare its actual Git
    // common-dir (or proven non-Git null), and all existing IO must be drained.
    // participantsReady also covers writers outside this scheduler; there is no
    // production default proof and this API is not exposed by any HTTP route.
    coordinateCommonDir(commonDir, { participantsReady, onClose } = {}) {
      const d = directory(commonDir);
      const ready = typeof participantsReady === 'function' ? participantsReady() : false;
      if (ready instanceof Promise) void ready.catch(() => {});
      if (disposed || ready !== true
        || [...channels].some(c => !c.commonKnown || c.common?.root === d.root && [...c.calls.values()].some(call => call.resources.length))
        || [...tasks].some(t => t.common.root === d.root)) throw failure('tool_coordination_unproven');
      if ([...groups].some(g => g.root === d.root)) throw failure('tool_coordination_active');
      const g = {...d, onClose}; groups.add(g);
      const scope = Object.freeze({
        close() { if (!groupIdle(g)) return false; closeGroup(g); return true; },
        keepOpen() { g.closing = false; return groups.has(g); },
        closeWhenIdle() { g.closing = true; pump(); return !groups.has(g); },
      });
      scopes.set(scope, g); return scope;
    },
    requestTaskLease(scope, root, { onState } = {}) {
      const common = scopes.get(scope);
      if (disposed || !common || !groups.has(common)) throw failure('tool_coordination_unproven');
      validateDirectory(common);
      const t = {...directory(root),common,owner:null,id:'task',resources:[],granted:false,closed:false,child:null,onState};
      t.owner = t;
      t.resources = [{kind:'common',root:common.root},{kind:'workspace',root:t.root}];
      const binding = Object.freeze({}); taskBindings.set(binding, t);
      const ready = new Promise((resolve, reject) => { t.resolve = resolve; t.reject = reject; });
      tasks.add(t); waiting.push(t); notify(t, true); pump();
      return Object.freeze({
        binding, ready,
        status: () => tasks.has(t) ? t.granted ? t.closed ? 'cleanup_pending' : 'active' : 'waiting' : 'released',
        cancel() {
          t.closed = true;
          if (t.child) { t.child.paused = true; for (const call of [...t.child.calls.values()]) remove(call, true); }
          remove(t, true); pump();
        },
        release(confirmed = false) {
          if (!tasks.has(t)) return false;
          t.closed = true;
          if (!t.granted) { remove(t); pump(); return true; }
          // Ending a tool, settling a turn, Stop accepted, timeout or disposal is
          // not evidence that the task's process/background resources are gone.
          if (!confirmed || t.child) return false;
          remove(t); pump(); return true;
        },
      });
    },
    dispose() {
      disposed = true;
      for (const c of [...channels]) closeChannel(c, groups.size === 0);
      for (const t of [...tasks]) { t.closed = true; remove(t, true); }
      pump();
    },
  };
}
