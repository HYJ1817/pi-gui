import { createHash, randomUUID } from 'node:crypto';
import { taskCreationSettled } from '../worktree-task-scope.js';
import { isRejectedPrompt, TERMINAL_TASK_STATES } from './protocol.js';
import { isSubagentRequestId, sameReservationWorkspace, validateSubagentExecutionProfile } from '../runtime-subagent-reservation.js';

const fail = code => { throw Object.assign(Error('Child conversation unavailable.'), { code }); };
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const sameOwner = (a,b) => a && b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const digest = text => createHash('sha256').update(text).digest('hex');
const active = row => !['completed','failed','cancelled'].includes(row.state) || row.cleanup !== 'confirmed';
const readOnly = type => /^(get_state|get_messages|get_entries|get_tree|get_session_stats|get_available_models|get_available_thinking_levels|get_commands)$/.test(type);

// Parent and follow-up factories share the same Registry. Expose only a
// read-only view of its live attempts, never a second inventory or a journal scan.
const liveAttempts = new WeakMap();
// Runtime follow-ups belong to the launch that accepted them. Classic still
// selects by native anchor and pins the original object for cleanup retries.
function selectedByParent(run, anchor, scope) {
  if (run.finished) return false;
  if (run.parentScope) return run.parentScope === scope;
  return anchor && (run.stopAnchor ? run.stopAnchor === anchor : same(run.task.parentAnchor, anchor));
}
export function appendConversationImpact(registry, impact, owned, anchor) {
  const runs = liveAttempts.get(registry);
  if (!runs) return;
  for (const run of runs.values()) {
    const owner = run.parentScope || run.stopAnchor;
    if (!run.work || !(owner ? owned.has(owner) : selectedByParent(run, anchor))) continue;
    impact.tasks.push(run.scope);
    if (run.row.cleanup === 'unknown' || run.stopAnchor || run.finishing && !run.cleanup) impact.unknown = true;
  }
}

// Explicit user follow-ups are separate executions, not a transition of the
// original terminal task. Registry remains the sole process/session owner and
// the existing workspace coordinator remains the sole resource scheduler.
export function createSubagentConversations({ journal, getRegistry, prepareWorkspace, toolOptions, getLease = () => null, publish = () => {} } = {}) {
  const runs = new Map(), allowedCommands = new WeakSet(), waiters = new Set();
  let disposed = false;
  const registry = () => getRegistry();
  function target(task) {
    const ownerRegistry = registry();
    const reservation = ownerRegistry.findByRequestId(task.taskId), history = ownerRegistry.historyTarget(task.childConversationId);
    if (!reservation || reservation.conversationId !== task.childConversationId || !history?.sessionId
      || history.locator?.conversationId !== task.childConversationId
      || task.workspaceRef?.id !== reservation.item?.workspace?.workspaceId
      || task.workspaceRef?.epoch !== reservation.item?.workspace?.workspaceEpoch) fail('history_unavailable');
    return { ownerRegistry, reservation, history, workspace: reservation.item.workspace };
  }
  function pending(taskId) { return journal.list().find(row => row.taskId === taskId && active(row)) || null; }
  function canStopAttempt(task, row, run) {
    if (!row || row.conversationId !== task.childConversationId) return false;
    const owner = registry().getOwner(row.conversationId);
    if (!run) return !owner && row.nativeSessionId === target(task).history.sessionId;
    return !owner || (run.launchStarted && (!run.owner || sameOwner(run.owner, owner)));
  }
  function project(task) {
    const row = pending(task.taskId), run = row && runs.get(row.attemptId);
    const terminal = TERMINAL_TASK_STATES.includes(task.state);
    const eligible = terminal && task.cleanup === 'confirmed';
    const hasPolicy = task.executionPolicy?.builtinTools?.length > 0;
    return { ok: true, version: 1, taskId: task.taskId, conversationId: task.childConversationId,
      state: row ? (run && row.cleanup !== 'unknown' ? row.state : 'cleanup_pending')
        : eligible ? hasPolicy ? 'idle' : 'execution_unavailable' : terminal ? 'cleanup_pending' : 'task_running',
      canSend: !disposed && hasPolicy && eligible && !row && !registry().getOwner(task.childConversationId),
      canStop: canStopAttempt(task, row, run), attemptId: row?.attemptId || null };
  }
  function update(run, values) {
    const row = journal.read(run.row.attemptId);
    run.row = journal.save({ ...row, ...values, revision: row.revision + 1 }, row.revision);
    publish({ type: 'subagent_conversation', taskId: row.taskId, conversationId: row.conversationId });
  }
  function check(run) {
    if (disposed || run.controller.signal.aborted || run.finishing) fail('stale_parent_scope');
    if (run.assertCurrent() !== true) fail('stale_parent_scope');
    const now = target(run.task);
    if (!sameReservationWorkspace(run.workspace, now.workspace) || now.history.sessionId !== run.row.nativeSessionId
      || now.history.sessionLocator !== run.locator || !same(now.history.sessionIdentity, run.identity)) fail('stale_workspace');
  }
  async function finish(run, state) {
    if (run.cleanup) return run.cleanup;
    if (run.finished) return;
    // A retry confirms cleanup only. Keep a definite outcome in the journal
    // even if the process is gone when this attempt is next opened.
    if (run.row.state === 'failed' || run.row.state === 'completed') state = run.row.state;
    run.finishing = true; run.permit = false; run.controller.abort();
    run.cleanup = (async () => {
      try {
        const owner = registry().getOwner(run.row.conversationId);
        if (owner) {
          if (!run.launchStarted || run.owner && !sameOwner(run.owner, owner)) fail('cleanup_pending');
          await registry().close(owner);
        } else if (registry().findByRequestId(run.row.taskId)?.conversationId !== run.row.conversationId) fail('cleanup_pending');
        if (run.preparationUnknown) fail('cleanup_pending');
        run.lease ||= getLease(run.row.attemptId);
        if (run.lease && run.lease.release({ confirmed: true }) !== true && run.lease.status() !== 'released') fail('cleanup_pending');
        update(run, { state, cleanup: 'confirmed' }); run.finished = true;
        if (runs.get(run.row.attemptId) === run) runs.delete(run.row.attemptId);
      } catch {
        update(run, { state: state === 'cancelled' ? 'cleanup_pending' : state, cleanup: 'unknown' });
      } finally { for (const wake of [...waiters]) wake(); }
    })().finally(() => { run.cleanup = null; });
    return run.cleanup;
  }
  function ready(run) {
    const owner = registry().getOwner(run.row.conversationId);
    if (!owner?.sessionId) return null;
    const adapter = registry().getAdapter(owner);
    return adapter.getState().state === 'ready' ? { owner, adapter } : null;
  }
  async function awaitReady(run) {
    check(run);
    const now = ready(run); if (now) return now;
    return new Promise((resolve,reject) => {
      let timer;
      const done = (error,value) => { clearTimeout(timer); waiters.delete(wake); run.controller.signal.removeEventListener('abort',abort); error ? reject(error) : resolve(value); };
      const abort = () => done(Object.assign(Error('cancelled'),{code:'cancelled'}));
      const wake = () => { try { check(run); const value = ready(run); if (value) done(null,value); } catch(error) { done(error); } };
      timer = setTimeout(() => done(Object.assign(Error('child_not_ready'),{code:'child_not_ready'})),30000);
      waiters.add(wake); run.controller.signal.addEventListener('abort',abort,{once:true}); wake();
    });
  }
  async function execute(run, message) {
    try {
      check(run); update(run, { state:'preparing' });
      const parent = { workspace: run.workspace, valid: () => { try { check(run); return true; } catch { return false; } }, check: () => check(run) };
      const workspace = await prepareWorkspace(run.scope, { taskId:run.row.attemptId, access:run.task.access, isolation:'shared' },
        { parent, signal:run.controller.signal });
      run.lease = workspace.taskLease; check(run);
      if (!sameReservationWorkspace(run.workspace, workspace)) fail('stale_workspace');
      if (registry().getOwner(run.row.conversationId)) fail('cleanup_pending');
      update(run, { state:'starting', cleanup:'pending' });
      run.permit = true; run.launchStarted = true;
      try { await registry().launchReserved({ requestId:run.row.taskId, conversationId:run.row.conversationId }); }
      finally { run.permit = false; }
      check(run);
      const child = await awaitReady(run); run.owner = child.owner; check(run);
      if (child.owner.sessionId !== run.row.nativeSessionId) fail('stale_session');
      const actual = await child.adapter.configureTaskSelection(run.task.requestedModel, { isCurrent: () => {
        try { check(run); return sameOwner(child.owner, registry().getOwner(run.row.conversationId)); } catch { return false; }
      } });
      check(run);
      if (['provider','modelId','thinkingLevel'].some(key => actual?.[key] !== run.task.requestedModel?.[key])) fail('child_model_mismatch');
      update(run, { state:'running' }); run.prompted = true;
      run.promptId = randomUUID();
      const command = { type:'prompt', id:run.promptId, message };
      allowedCommands.add(command);
      try { await registry().command(child.owner, command); }
      finally { allowedCommands.delete(command); }
    } catch (error) {
      if (error?.code === 'partial_creation' && !taskCreationSettled(error)) run.preparationUnknown = true;
      if (!run.finishing) await finish(run, run.cancelled ? 'cancelled' : 'failed');
    }
  }
  function query(task) { target(task); return project(task); }
  function send(task, {requestId,message}, assertCurrent, captureParent = null) {
    if (!uuid(requestId) || typeof message !== 'string' || !message.trim() || Buffer.byteLength(message) > 48 * 1024) fail('invalid_request');
    const submitted = message.trim(), existing = journal.read(requestId);
    if (existing) {
      if (existing.taskId !== task.taskId || existing.conversationId !== task.childConversationId || existing.messageDigest !== digest(submitted)) fail('subagent_idempotency_conflict');
      return { ...query(task), accepted:true, requestId };
    }
    if (disposed || typeof assertCurrent !== 'function' || assertCurrent() !== true) fail('stale_parent_scope');
    if (!project(task).canSend) fail('conversation_busy');
    const proof = target(task);
    validateSubagentExecutionProfile({ kind:'subagent', taskId:task.taskId, access:task.access, builtinTools:task.executionPolicy?.builtinTools, leaf:task.executionPolicy?.leaf }, task.taskId);
    // Bind only a newly accepted attempt. A replay must never transfer the
    // original launch's cleanup responsibility to another runtime.
    const parentScope = captureParent?.();
    if (captureParent && (!parentScope || parentScope.nativeSessionId !== task.parentAnchor.nativeSessionId)) fail('stale_parent_scope');
    const row = journal.save({ version:1, attemptId:requestId, taskId:task.taskId, conversationId:task.childConversationId,
      nativeSessionId:proof.history.sessionId, messageDigest:digest(submitted), state:'accepted', cleanup:'not_started', revision:1 });
    const run = { row, parentScope, task:structuredClone(task), workspace:proof.workspace, locator:proof.history.sessionLocator,
      identity:proof.history.sessionIdentity, assertCurrent, scope:Object.freeze({id:requestId}), controller:new AbortController(),
      owner:null, lease:null, permit:false, launchStarted:false, prompted:false, finishing:false, finished:false, sequence:0 };
    liveAttempts.set(proof.ownerRegistry, runs);
    runs.set(requestId,run);
    // Durable intent precedes every workspace/process effect; never replay it on startup.
    run.work = Promise.resolve().then(() => execute(run, submitted));
    run.work.catch(() => { /* A failed journal write keeps the persisted attempt unavailable. */ });
    return { ...project(task), accepted:true, requestId };
  }
  async function stop(task, attemptId) {
    const row = pending(task.taskId);
    if (!row || row.attemptId !== attemptId) fail('stale_conversation');
    let run = runs.get(attemptId);
    if (!canStopAttempt(task, row, run)) fail('stale_conversation');
    if (!run) {
      const proof = target(task);
      // The journal identifies the attempt, never a replacement process.
      run = { row, task, workspace:proof.workspace, controller:new AbortController(), launchStarted:false, lease:null };
      runs.set(attemptId,run);
    }
    if (run.finishing || run.prompted || !run.work) {
      await finish(run, 'cancelled');
      return project(task);
    }
    run.cancelled = true; run.permit = false; run.controller.abort();
    // Do not confirm cleanup before a late prepare/launch has returned its resources.
    const owner = registry().getOwner(row.conversationId);
    if (owner && run.launchStarted && (!run.owner || sameOwner(run.owner,owner))) await registry().close(owner).catch(() => {});
    if (run.work) await run.work;
    await finish(run,'cancelled');
    return project(task);
  }
  function observe(event) {
    for (const wake of [...waiters]) wake();
    if (event.type !== 'runtime_event') return;
    const run = [...runs.values()].find(value => value.row.conversationId === event.owner?.conversationId && !value.finished);
    if (!run?.prompted || run.finishing || !sameOwner(event.owner,run.owner)
      || !sameOwner(event.owner,registry().getOwner(run.row.conversationId))
      || !Number.isSafeInteger(event.eventSequence) || event.eventSequence <= run.sequence) return;
    run.sequence = event.eventSequence;
    if (event.event?.type === 'agent_settled') void finish(run, event.event.aborted ? 'cancelled'
      : event.event.generationResult?.outcome && event.event.generationResult.outcome !== 'success' ? 'failed' : 'completed').catch(() => {});
    if (isRejectedPrompt(event.event, run.promptId)
      || event.event?.type === 'bridge_status' && ['error','exited'].includes(event.event.state)) void finish(run,'failed').catch(() => {});
  }
  return Object.freeze({ query, send, stop, observe,
    resolveExecutionProfile(args) {
      const run = [...runs.values()].find(value => value.row.taskId === args.requestId && value.row.conversationId === args.conversationId && value.permit);
      if (!run) return null;
      check(run);
      if (!sameReservationWorkspace(run.workspace,args.workspace) || args.sessionId !== run.row.nativeSessionId) fail('execution_profile_unavailable');
      return validateSubagentExecutionProfile({kind:'subagent',taskId:run.row.taskId,access:run.task.access,
        builtinTools:run.task.executionPolicy.builtinTools,leaf:true},args.requestId);
    },
    toolOptions(taskId, owner) {
      const run = [...runs.values()].find(value => value.row.taskId === taskId && !value.finished && value.launchStarted);
      if (!run) return null;
      check(run);
      if (!sameOwner(owner, registry().getOwner(run.row.conversationId))) fail('stale_runtime');
      return toolOptions(run.row.attemptId);
    },
    beforeCommand(command, record) {
      if (!isSubagentRequestId(record.requestId) || readOnly(command.type) || command.type === 'abort' || command.type === 'extension_ui_response') return null;
      // This module only handles terminal-task followups. A matching durable
      // attempt makes ordinary Runtime endpoints incapable of injecting turns or changing model.
      const hasAttempt = journal.list().some(row => row.taskId === record.requestId);
      return hasAttempt && !allowedCommands.has(command) ? 'runtime_busy' : null;
    },
    stopParent(anchor, scope) {
      const selected = [...runs.values()].filter(run => selectedByParent(run, anchor, scope));
      for (const run of selected) { run.stopAnchor ||= run.parentScope || anchor; run.cancelled = true; run.permit = false; run.controller.abort(); }
      return Promise.allSettled(selected.map(async run => {
        // stop() returns a UI projection even when cleanup is still pending.
        // Confirm the exact attempt, independent of any later journal entry.
        await stop(run.task, run.row.attemptId);
        if (!run.finished || run.row.cleanup !== 'confirmed') fail('cleanup_pending');
        return { confirmed: true };
      }));
    },
    async dispose() { disposed = true; await Promise.allSettled([...runs.values()].filter(run => !run.finished).map(run => stop(run.task,run.row.attemptId))); },
  });
}
