import { isDeepStrictEqual as same } from 'node:util';
import { check, fields, digest } from './contract.js';
import { freeze } from './coordinator.js';

// Only the original server process owns these controllers and Registry leases.
// The durable command/member IDs identify the work. A restored journal alone
// never authorizes interrupting a new process or removing a directory.
export function reviewControls(shared, binding) {
  const active = shared.reviewActive ??= new Map();
  const pending = shared.reviewCleanup ??= new Map();

  function begin(run, scope) {
    check(!active.has(run.id), 'conflict');
    const controller = new AbortController();
    const job = { controller, binding, commandId: run.commandId, scope, generation: run.coordination?.generation };
    active.set(run.id, job);
    return {
      signal: controller.signal,
      retain(memberId, retry) {
        pending.set(memberId, { binding, scope, commandId: run.commandId, runId: run.id, retry });
      },
      finish() {
        if (active.get(run.id) === job) active.delete(run.id);
      },
    };
  }

  function assertOwner(run) {
    const job = active.get(run.id);
    check(!job || job.commandId === run.commandId && same(job.binding, binding), 'denied');
  }

  function cancel(scope, run) {
    assertOwner(run);
    check(run.taskId === scope.taskId && run.coordination.state === 'stopped', 'conflict');
    const job = active.get(run.id);
    if (!job) return;
    check(same(job.scope, scope) && job.generation + 1 === run.coordination.generation, 'denied');
    job.controller.abort();
  }

  // The private writer can lose its acknowledgement after publishing. A
  // readback must prove this stop before signalling the original controller.
  function stopBatch(scope, store, transition, confirmed) {
    let published;
    try {
      published = store.change(scope.projectId, transition);
    } catch (error) {
      published = store.read(scope.projectId).runs.find(r => r.taskId === scope.taskId &&
        r.coordination?.state === 'stopped' && confirmed(r));
      if (!published) throw error;
    }
    cancel(scope, published);
  }

  function describe(run) {
    const job = active.get(run.id);
    const visible = !run.sealed && job && job.commandId === run.commandId && same(job.binding, binding);
    // A failed seal leaves only unknown placeholders. Once the dispatch
    // finishes, its exact retained lease is still safe to release.
    const cleanup = !job ? run.members.filter(member => {
      const entry = pending.get(member.commandId);
      return entry && entry.runId === run.id && entry.commandId === run.commandId && same(entry.binding, binding);
    }).map(member => member.commandId) : [];
    return { ...(visible && { canStop: !job.controller.signal.aborted, stopRequested: job.controller.signal.aborted }),
      ...(cleanup.length && { cleanup }) };
  }

  function boundScope(command) {
    const matches = entry => entry && entry.commandId === command.commandId &&
      same(entry.binding, binding) && command.scopeKey === digest(entry.scope);
    const entry = command.type === 'stopReview' ? [...active.values()].find(matches) : pending.get(command.memberId);
    check(matches(entry), 'not_found');
    return entry.scope;
  }

  async function control(scope, command, store) {
    const stop = command.type === 'stopReview';
    fields(command, ['type', 'scopeKey', 'commandId', 'revision', ...(stop ? [] : ['memberId'])]);
    check(command.scopeKey === digest(scope), 'stale_parent');
    const run = store.read(scope.projectId).runs.find(r => r.mode === 'review' &&
      r.taskId === scope.taskId && r.commandId === command.commandId);
    check(run, 'not_found');
    if (stop) {
      const job = active.get(run.id);
      check(job && job.commandId === command.commandId && same(job.binding, binding) && same(job.scope, scope), 'not_found');
      if (run.coordination?.state === 'stopped') return cancel(scope, run);
      check(!run.sealed, 'not_found');
      if (run.coordination) {
        const original = r => r.id === run.id && r.taskId === scope.taskId && r.commandId === run.commandId;
        return stopBatch(scope, store, state => {
          const target = state.runs.find(original);
          check(target && !target.sealed && target.coordination.generation === job.generation, 'conflict');
          freeze(target);
          return target;
        }, original);
      }
      job.controller.abort();
      return;
    }
    const memberId = command.memberId;
    check(describe(run).cleanup?.includes(memberId), 'not_found');
    const entry = pending.get(memberId);
    check(!entry.busy, 'conflict');
    entry.busy = true;
    try {
      await entry.retry();
      store.change(scope.projectId, state => {
        const current = state.runs.find(r => r.id === run.id && r.taskId === scope.taskId &&
          r.commandId === command.commandId);
        const member = current?.members.find(m => m.commandId === memberId);
        check(member, 'conflict');
        delete member.cleanupPending;
        member.cleanupConfirmed = true;
      });
      pending.delete(memberId);
    } finally { entry.busy = false; }
  }
  return { begin, describe, control, boundScope, assertOwner, active: run => active.has(run.id), cancel, stopBatch };
}
