/* Task relations and delivery only. Runtime Registry remains the sole process
 * owner. Every execution callback is backend-injected; none accepts wire owners. */
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateSpawnInput, validateTaskQuery, projectTask, projectTaskProgress, createTaskId, validateExecutionPolicy, needsTaskStop, isTaskCleanupRetry, TERMINAL_TASK_STATES } from './protocol.js';
import { normalizeTaskResult, deliverySummary, projectToolTask, taskPage, taskSelection } from './result.js';
import { deliveryIndex, projectDelivery } from './receipts.js';

const fail = code => Object.assign(new Error(code), { code });
const copy = value => structuredClone(value);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const terminal = task => TERMINAL_TASK_STATES.includes(task.state);
const safeCode = value => typeof value === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(value) ? value : 'subagent_operation_failed';

export function createSubagentService({ store, validateScope = () => false,
  captureSelection, capturePolicy, prepareWorkspace, reserveChild, launchChild, conversationImpact,
  configureChild, promptChild, stopChild, releaseWorkspace, verifyDelivery, onCleanupConfirmed = () => {}, canCleanupResources = () => true, publish = () => {} } = {}) {
  if (!store) throw fail('subagent_store_unavailable');
  const revoked = new WeakSet(), roots = new Map();
  const scopes = new Map(), work = new Map(), cancellations = new Map(), launchPermits = new Set(), listeners = new Set(), accepting = new Map();
  let disposed = false;

  function current(binding) {
    return !disposed && !binding.frozen && scopes.get(binding.scope.id) === binding && validateScope(binding.scope) === true;
  }
  function bindingFor(scope, create = false) {
    if (!scope || typeof scope.id !== 'string' || !scope.id || scope.id.length > 200) throw fail('invalid_parent_scope');
    let binding = scopes.get(scope.id);
    if (binding && binding.scope !== scope) throw fail('stale_parent_scope');
    if (!binding && create) {
      if (disposed || revoked.has(scope) || validateScope(scope) !== true) throw fail('stale_parent_scope');
      // Register before any await, but do not write an empty ledger just for a
      // hello/long poll or a batch whose policy has not yet been accepted.
      binding = { scope, rootJobId: null, stopTasks: new Map(), pendingFinishes: new Map(),
        unacknowledged: new Map(), outbox: [], outboxUncertain: false, frozen: false, closed: false };
      scopes.set(scope.id, binding);
    }
    if (!binding || !current(binding)) throw fail('stale_parent_scope');
    return binding;
  }
  function rootFor(binding) {
    const root = binding.rootJobId && store.readRoot(binding.rootJobId);
    if (!root) throw fail('task_root_unavailable');
    // An atomic claim/ACK can have committed even if its caller saw an error.
    if (binding.outboxUncertain) rememberOutbox(binding, root);
    // Resolve a lost acceptance reply on a normal read only. These queued
    // identities are impact evidence, never authority to launch or cancel.
    for (const [id, verified] of binding.unacknowledged) {
      if (verified) continue;
      if (root.tasks.some(task => task.taskId === id && task.state === 'queued')) binding.unacknowledged.set(id, true);
      else binding.unacknowledged.delete(id);
    }
    return root;
  }
  function assertCurrent(binding, signal) {
    if (signal?.aborted || !current(binding)) throw fail('stale_parent_scope');
  }
  function authorizedView(task, binding, projection) {
    const canCancel = canStopFromUi(task, binding);
    return { ...projection, capabilities: { ...projection.capabilities, cancel: canCancel }, canCancel,
      canViewDetails: typeof task.childConversationId === 'string' };
  }
  function view(task, binding) { return authorizedView(task, binding, projectTask(task)); }
  function toolView(task, binding) { return authorizedView(task, binding, projectToolTask(task)); }
  // Only committed outbox transitions update this in-memory projection. An
  // impact read must never claim a delivery, open storage or wake a waiter.
  function rememberOutbox(binding, root) {
    binding.outbox = root.deliveries.filter(row => row.state !== 'recorded' && row.state !== 'disposed')
      .map(({ deliveryId, state }) => ({ deliveryId, state }));
    binding.outboxUncertain = false;
  }
  function restartImpact(owned, anchor) {
    const impact = { tasks: [], deliveries: [], unknown: disposed };
    for (const { scope, assigned } of accepting.values()) {
      if (!owned.has(scope) || revoked.has(scope)) continue;
      for (const id of assigned.values()) impact.tasks.push(scope.id + ':' + id);
    }
    for (const binding of scopes.values()) {
      if (!owned.has(binding.scope)) continue;
      const generation = binding.scope.id;
      for (const [id, verified] of binding.unacknowledged) {
        if (verified) impact.tasks.push(generation + ':' + id);
        else impact.unknown = true;
      }
      for (const task of binding.stopTasks.values()) {
        // Task ids are immutable within an accepted root. Revisions also
        // advance on ordinary progress and must not invalidate a decision.
        impact.tasks.push(generation + ':' + task.taskId);
        if (binding.frozen || terminal(task) || task.cleanup === 'unknown') impact.unknown = true;
      }
      for (const row of binding.outbox) {
        impact.deliveries.push(generation + ':' + row.deliveryId);
        if (row.state === 'delivery_unknown') impact.unknown = true;
      }
      if (binding.pendingFinishes.size || binding.outboxUncertain || binding.frozen && binding.rootJobId && !binding.closed) {
        impact.unknown = true;
      }
    }
    try { conversationImpact?.(impact, owned, anchor); }
    catch { impact.unknown = true; }
    return impact;
  }
  function changed(root, binding, tasks, deliveriesChanged = false) {
    if (deliveriesChanged || root.closed) rememberOutbox(binding, root);
    // Publish only after the whole committed batch is visible to synchronous
    // observers. The Stop inventory never grants launch or recovery.
    for (const task of tasks) {
      binding.unacknowledged.delete(task.taskId);
      if (needsTaskStop(task)) binding.stopTasks.set(task.taskId, task);
      else binding.stopTasks.delete(task.taskId);
    }
    const deliveries = tasks.some(terminal) ? deliveryIndex(root) : null;
    for (const task of tasks) {
      try {
        const receipt = projectDelivery(task, deliveries?.get(task.taskId));
        publish({ type: 'subagent_task', version: 1, origin: 'app_owned', rootJobId: root.rootJobId,
          taskId: task.taskId, revision: task.revision, task: { ...view(task, binding), ...(receipt ? { receipt } : {}) } }, binding.scope);
      } catch { /* An observer cannot change a committed task or its authority. */ }
    }
    for (const wake of listeners) wake(binding, deliveriesChanged, tasks);
  }
  // A receipt has its own revision. Do not replay a completion, its body or
  // action grants, advance the task revision, or wake execution waiters.
  function publishReceipts(binding, before, root) {
    const prior = deliveryIndex(before), current = deliveryIndex(root);
    for (const task of root.tasks) {
      const row = current.get(task.taskId);
      if (!row || row.revision === prior.get(task.taskId)?.revision || row.state === 'inflight'
        || root.closed && needsTaskStop(task)) continue; // freeze also publishes a full capability update
      try {
        const receipt = projectDelivery(task, row);
        if (receipt) publish({ type: 'subagent_task', version: 1, origin: 'app_owned', rootJobId: root.rootJobId,
          taskId: task.taskId, revision: task.revision, receipt }, binding.scope);
      } catch { /* The next scoped query can recover the committed receipt. */ }
    }
  }
  function update(binding, taskId, mutate, before = rootFor(binding)) {
    const task = before.tasks.find(item => item.taskId === taskId);
    if (!task) throw fail('task_not_found');
    const root = store.transact(before.rootJobId, before.revision, draft => {
      const target = draft.tasks.find(item => item.taskId === taskId);
      mutate(target, draft);
    });
    return committed(binding, before, task, root);
  }
  function committed(binding, before, task, root) {
    const next = root.tasks.find(item => item.taskId === task.taskId);
    if (terminal(next)) binding.pendingFinishes.delete(task.taskId);
    changed(root, binding, next.revision === task.revision ? [] : [next], root.deliveries.length !== before.deliveries.length);
    if (terminal(next) && next.cleanup === 'confirmed') onCleanupConfirmed(next);
    return next;
  }
  function taskFor(binding, taskId) {
    const task = rootFor(binding).tasks.find(item => item.taskId === taskId);
    if (!task) throw fail('task_not_found');
    return task;
  }
  function policyFor(access, policy) {
    try {
      const verified = validateExecutionPolicy(policy, access);
      if (!verified?.builtinTools?.length) throw fail('task_policy_unavailable');
      return copy(verified);
    } catch { throw fail('task_policy_unavailable'); }
  }
  function selectionFor(selection) {
    if (!selection || typeof selection.provider !== 'string' || !selection.provider
      || typeof selection.modelId !== 'string' || !selection.modelId) throw fail('parent_model_unavailable');
    return { provider: selection.provider, modelId: selection.modelId,
      ...(typeof selection.thinkingLevel === 'string' ? { thinkingLevel: selection.thinkingLevel } : {}) };
  }

  async function spawn(scope, { toolCallId, input }, options = {}) {
    const normalized = validateSpawnInput(input);
    bindingFor(scope, true);
    if (options.signal?.aborted) throw fail('stale_parent_scope');
    const key = digest([scope.id, toolCallId]), fingerprint = digest(normalized);
    const existing = accepting.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw fail('idempotency_conflict');
      return copy(await existing.promise);
    }
    const assigned = new Map();
    const promise = spawnOnce(scope, { toolCallId, normalized, assigned }, options);
    const entry = { fingerprint, promise, scope, assigned };
    accepting.set(key, entry);
    try { return copy(await promise); }
    finally { if (accepting.get(key) === entry) accepting.delete(key); }
  }
  // The caller validated and copied the complete wire batch. Applying the wire
  // budget again here would count expanded defaults against the sender.
  async function spawnOnce(scope, { toolCallId, normalized, assigned }, { signal } = {}) {
    if (typeof toolCallId !== 'string' || !toolCallId || toolCallId.length > 200) throw fail('invalid_tool_call');
    if (typeof captureSelection !== 'function' || typeof capturePolicy !== 'function') throw fail('subagent_capability_unavailable');
    if (disposed || signal?.aborted || validateScope(scope) !== true) throw fail('stale_parent_scope');
    const binding = bindingFor(scope, true);
    const knownTasks = binding.rootJobId ? rootFor(binding).tasks : [];
    const existing = item => knownTasks.find(task => task.requestKey === digest([scope.parentAnchor, toolCallId, item.key]));
    for (const item of normalized.tasks) {
      const previous = existing(item);
      if (previous && previous.requestDigest !== digest(item)) throw fail('idempotency_conflict');
      // Reserve only the identity across selection/policy awaits. No durable
      // intent, workspace, or launch authority exists before batch acceptance.
      if (!previous) assigned.set(item.key, createTaskId());
    }
    const selection = assigned.size ? selectionFor(await captureSelection(scope)) : null;
    assertCurrent(binding, signal);
    const intents = [];
    // Complete policy validation before accepting any item in this batch.
    for (const item of normalized.tasks) {
      const previous = existing(item);
      if (previous) {
        const keys = ['taskId', 'parentTaskId', 'parentAnchor', 'requestKey', 'requestDigest', 'access', 'isolation',
          'name', 'task', 'requestedModel', 'executionPolicy'];
        intents.push(Object.fromEntries(keys.filter(key => previous[key] !== undefined).map(key => [key, copy(previous[key])])));
        continue;
      }
      const policy = policyFor(item.access, await capturePolicy(scope, copy(item), { toolCallId }));
      assertCurrent(binding, signal);
      intents.push({ taskId: assigned.get(item.key), parentTaskId: null,
        parentAnchor: copy(scope.parentAnchor), requestKey: digest([scope.parentAnchor, toolCallId, item.key]),
        requestDigest: digest(item), childConversationId: null, workspaceRef: null,
        access: item.access, isolation: item.workspace, name: item.name || item.key, task: item.task,
        requestedModel: item.target ? { ...selection, ...item.target } : copy(selection), actualModel: null,
        executionPolicy: policy, state: 'queued', result: null, cleanup: 'not_started', errorCode: null });
    }
    assertCurrent(binding, signal);
    if (!binding.rootJobId) {
      const root = store.createRoot({ parentAnchor: scope.parentAnchor });
      binding.rootJobId = root.rootJobId;
      roots.set(root.rootJobId, binding);
    }
    const before = rootFor(binding);
    let accepted;
    try { accepted = store.acceptIntents(before.rootJobId, before.revision, intents); }
    catch (error) {
      if (['subagent_storage_write_failed', 'subagent_storage_unsafe', 'subagent_storage_unavailable'].includes(error?.code)) {
        for (const id of assigned.values()) binding.unacknowledged.set(id, false);
      }
      throw error;
    }
    assigned.clear();
    changed(accepted.root, binding, accepted.replayed ? [] : accepted.root.tasks.slice(before.tasks.length));
    for (const task of accepted.tasks) if (task.state === 'queued') enqueue(binding, task.taskId);
    return taskSelection({ tasks: accepted.tasks, binding, view: toolView,
      extra: { rootJobId: binding.rootJobId, acceptedCount: accepted.tasks.length } });
  }

  function enqueue(binding, taskId) {
    if (work.has(taskId) || !current(binding)) return;
    const controller = new AbortController();
    const entry = { controller, scopeId: binding.scope.id, promise: null };
    work.set(taskId, entry);
    entry.promise = new Promise(resolve => setImmediate(resolve)).then(() => run(binding, taskId, controller.signal))
      .finally(() => { launchPermits.delete(taskId); if (work.get(taskId) === entry) work.delete(taskId); });
    // The runner records failures; keep unexpected storage failures observable to
    // stop/dispose rather than creating an unhandled rejection.
    entry.promise.catch(() => {
      try { freeze(binding.scope, 'task_storage_failed'); }
      catch { /* freeze revokes memory authority before touching failed storage. */ }
    });
  }

  async function run(binding, taskId, signal) {
    let task = taskFor(binding, taskId);
    try {
      assertCurrent(binding, signal);
      if (typeof prepareWorkspace !== 'function' || typeof reserveChild !== 'function'
        || typeof launchChild !== 'function' || typeof configureChild !== 'function'
        || typeof promptChild !== 'function') throw fail('subagent_capability_unavailable');
      task = update(binding, taskId, value => { value.state = 'preparing'; });
      const preparation = Promise.resolve().then(() => prepareWorkspace(binding.scope, copy(task), { signal,
        onWaiting:waiting=>recordWaiting(binding.scope,taskId,{waiting,reason:'workspace',resumeState:'preparing'}) }));
      work.get(taskId).preparation = preparation;
      const workspace = await preparation;
      assertCurrent(binding, signal);
      if (!workspace?.workspaceId || !workspace.workspaceEpoch) throw fail('workspace_unavailable');
      task = update(binding, taskId, value => {
        value.workspaceRef = { id: workspace.workspaceId, epoch: workspace.workspaceEpoch };
      });
      // Registry persists a reservation without constructing a runtime. The task
      // receives its conversation ID before a launch permit can exist.
      const reservation = await reserveChild({ requestId: taskId, workspace });
      if (!reservation?.conversationId) throw fail('child_reservation_unconfirmed');
      if (terminal(taskFor(binding, taskId))) return; // cancelled while a dormant reserve was committing
      task = update(binding, taskId, value => { value.childConversationId = reservation.conversationId; });
      assertCurrent(binding, signal);
      task = update(binding, taskId, value => { value.state = 'starting'; value.cleanup = 'pending'; });
      launchPermits.add(taskId);
      const child = await launchChild({ requestId: taskId, conversationId: task.childConversationId });
      assertCurrent(binding, signal);
      const configured = await configureChild(binding.scope, copy(task), child, { signal });
      assertCurrent(binding, signal);
      const actual = selectionFor(configured?.actualModel);
      if (actual.provider !== task.requestedModel.provider || actual.modelId !== task.requestedModel.modelId
        || task.requestedModel.thinkingLevel !== undefined && actual.thinkingLevel !== task.requestedModel.thinkingLevel) {
        throw fail('child_model_mismatch');
      }
      const latest = taskFor(binding, taskId);
      if (terminal(latest) || latest.state === 'cancelling') return;
      task = update(binding, taskId, value => { value.actualModel = actual; });
      assertCurrent(binding, signal);
      await promptChild(binding.scope, copy(task), child, { signal });
      assertCurrent(binding, signal);
      // A prompt may still be rejected before the turn starts. Only settle()
      // handles that correlated failure or a verified current-branch result.
    } catch (error) {
      const latest = taskFor(binding, taskId);
      // A late launch/configuration rejection cannot retry an earlier Stop
      // after its cancellation promise has already settled with unknown cleanup.
      if (!terminal(latest) && latest.state !== 'cancelling') {
        if (signal.aborted || !current(binding)) await cancelTask(binding, taskId, 'parent_stopped');
        else if (latest.childConversationId) await cancelTask(binding, taskId, safeCode(error?.code), 'failed');
        else finish(binding, taskId, { state: 'failed', result: null, errorCode: safeCode(error?.code), cleanup: 'unknown' });
      }
    } finally {
      // Preparation can acquire task resources without ever reserving a child.
      // Their backend release callback is not part of the Registry wire shape.
      const latest = taskFor(binding, taskId);
      if (!latest.childConversationId && terminal(latest) && latest.cleanup !== 'confirmed') {
        const confirmed = await cleanupPreparation(binding, taskId);
        update(binding, taskId, value => { value.cleanup = confirmed ? 'confirmed' : 'unknown'; });
      }
    }
  }

  async function cleanupPreparation(binding, taskId) {
    const preparation = work.get(taskId)?.preparation;
    if (preparation) await preparation.catch(() => {});
    // No preparation ever entered means no workspace/process side effect. Once
    // it has entered, only its backend owner may confirm the exact resources.
    if (!preparation && taskFor(binding, taskId).cleanup === 'not_started') return true;
    if (typeof releaseWorkspace !== 'function') return false;
    try {
      const result = await releaseWorkspace(copy(taskFor(binding, taskId)));
      return result?.confirmed === true && result.cleanup === 'confirmed';
    } catch { return false; }
  }

  function readFinishRoot(binding) {
    try { return rootFor(binding); }
    catch (error) {
      // Retry only an unavailable read. A conflict, corrupt or untrusted
      // file is never evidence that the previous write did not happen.
      if (error?.code !== 'subagent_storage_unavailable') throw error;
      return rootFor(binding);
    }
  }
  function finishFields(outcome) {
    if (!['completed', 'failed', 'cancelled', 'interrupted'].includes(outcome.state)) throw fail('invalid_task_outcome');
    const result = normalizeTaskResult(outcome.result);
    if (outcome.state === 'completed' && !result) throw fail('invalid_task_result');
    return { state: outcome.state, result, errorCode: outcome.errorCode ? safeCode(outcome.errorCode) : null,
      cleanup: outcome.cleanup || 'unknown', waitReason: null };
  }
  function finish(binding, taskId, outcome, before = readFinishRoot(binding)) {
    const previous = before.tasks.find(item => item.taskId === taskId);
    if (!previous) throw fail('task_not_found');
    if (terminal(previous)) return previous;
    const pending = binding.pendingFinishes.get(taskId);
    if (pending && !isDeepStrictEqual(previous, pending.task)) throw fail('subagent_conflict');
    const fields = pending?.fields ?? finishFields(outcome);
    const delivery = current(binding) && !before.closed ? { version: 1, deliveryId: pending?.deliveryId ?? randomUUID(), taskId, revision: 1,
      contentDigest: createHash('sha256').update(deliverySummary({ ...previous, ...fields }), 'utf8').digest('hex'), state: 'pending' } : null;
    const apply = root => {
      Object.assign(root.tasks.find(task => task.taskId === taskId), fields);
      if (delivery) root.deliveries.push({ ...delivery });
    };
    // The atomic replacement can succeed before its acknowledgement fails.
    // Reconcile both attempts against the ledger, never repeat child cleanup.
    for (let attempt = 1; attempt <= 2; attempt++) {
      let saved;
      try { saved = store.transact(before.rootJobId, before.revision, apply); }
      catch (error) {
        if (!['subagent_storage_write_failed', 'subagent_storage_busy'].includes(error?.code)) throw error;
        // Keep one normalized result per unresolved task. A later Stop may
        // flush that result, but must never replace it with a cancellation.
        binding.pendingFinishes.set(taskId, { task: previous, fields, deliveryId: delivery?.deliveryId });
        saved = readFinishRoot(binding);
        if (isDeepStrictEqual(saved, before)) {
          if (attempt === 2 || delivery && !current(binding)) throw error;
          continue;
        }
        const task = saved.tasks.find(item => item.taskId === taskId);
        if (task?.revision !== previous.revision + 1 || task.requestKey !== previous.requestKey
          || task.childConversationId !== previous.childConversationId || !isDeepStrictEqual(task.parentAnchor, previous.parentAnchor)
          || !Object.entries(fields).every(([key, value]) => isDeepStrictEqual(task[key], value))
          || delivery && !saved.deliveries.some(row => row.deliveryId === delivery.deliveryId
            && row.taskId === taskId && row.contentDigest === delivery.contentDigest)) throw error;
      }
      return committed(binding, before, previous, saved);
    }
  }
  function settle(scope, taskId, outcome) {
    const binding = bindingFor(scope);
    let before;
    try { before = readFinishRoot(binding); }
    catch (error) {
      // Cleanup has already run. Remember the result, never commit from the
      // Stop inventory. Recovery requires an exact match on a fresh read.
      const task = binding.stopTasks.get(taskId);
      if (error?.code === 'subagent_storage_unavailable' && task && !terminal(task)
        && task.state !== 'cancelling' && !binding.pendingFinishes.has(taskId)) {
        binding.pendingFinishes.set(taskId, { task, fields: finishFields(outcome) });
      }
      throw error;
    }
    if (before.tasks.find(task => task.taskId === taskId)?.state === 'cancelling') throw fail('task_cancelling');
    return view(finish(binding, taskId, outcome, before), binding);
  }
  function markRunning(scope, taskId) {
    const binding = bindingFor(scope), task = taskFor(binding, taskId);
    if (task.state !== 'starting') return view(task, binding);
    return view(update(binding, taskId, value => { value.state = 'running'; }), binding);
  }

  function recordWaiting(scope, taskId, {waiting,reason='resource',resumeState='running'} = {}) {
    const binding=bindingFor(scope), task=taskFor(binding,taskId);
    if (!['preparing','starting','running','waiting'].includes(task.state)
      || typeof waiting!=='boolean' || !['resource','workspace','approval'].includes(reason)
      || !['preparing','starting','running'].includes(resumeState)) return;
    if (waiting && task.state!=='waiting') update(binding,taskId,value=>{value.state='waiting';value.waitReason=reason;});
    else if (!waiting && task.state==='waiting' && task.waitReason===reason) update(binding,taskId,value=>{value.state=resumeState;value.waitReason=null;});
  }

  function recordProgress(scope, taskId, facts) {
    const binding = bindingFor(scope), before = rootFor(binding), progress = projectTaskProgress(facts);
    const task = before.tasks.find(item => item.taskId === taskId);
    if (!task) throw fail('task_not_found');
    if (!['starting','running','waiting'].includes(task.state) || !progress) return;
    for (const key of ['toolCount','turnCount','durationMs']) if ((progress[key] ?? 0) < (task.progress?.[key] ?? 0)) throw fail('invalid_task_progress');
    if (JSON.stringify(task.progress) !== JSON.stringify(progress)) update(binding,taskId,value=>{value.progress=progress;},before);
  }

  function cancelTask(binding, taskId, reason = 'task_cancelled', outcome = 'cancelled') {
    if (cancellations.has(taskId)) return cancellations.get(taskId);
    const pending = cancelOnce(binding, taskId, reason, outcome);
    cancellations.set(taskId, pending);
    pending.finally(() => { if (cancellations.get(taskId) === pending) cancellations.delete(taskId); }).catch(() => {});
    return pending;
  }
  async function cancelOnce(binding, taskId, reason, outcome) {
    let task = taskFor(binding, taskId);
    if (!needsTaskStop(task)) return task;
    if (binding.pendingFinishes.has(taskId)) return finish(binding, taskId);
    work.get(taskId)?.controller.abort();
    if (!terminal(task) && task.state !== 'cancelling') task = update(binding, taskId, value => { value.state = 'cancelling'; });
    if (!task.childConversationId) {
      const confirmed = await cleanupPreparation(binding, taskId);
      task = taskFor(binding, taskId);
      if (terminal(task)) return task.cleanup === 'confirmed' ? task : update(binding, taskId, value => { value.cleanup = confirmed ? 'confirmed' : 'unknown'; });
      if (confirmed) return finish(binding, taskId, { state: outcome, cleanup: 'confirmed', errorCode: reason });
      return update(binding, taskId, value => { value.cleanup = 'unknown'; value.errorCode = 'workspace_cleanup_unconfirmed'; });
    }
    let stopped = null;
    try { if (typeof stopChild === 'function') stopped = await stopChild(copy(task)); }
    catch { /* Failure is unknown, not proof that the runtime stopped. */ }
    task = taskFor(binding, taskId);
    const confirmed = stopped?.confirmed === true && stopped.cleanup === 'confirmed';
    if (terminal(task)) return task.cleanup === 'confirmed' ? task : update(binding, taskId, value => { value.cleanup = confirmed ? 'confirmed' : 'unknown'; });
    // A definite launch/configuration failure is already an execution result.
    // Only cancellation depends on confirmation that the child actually stopped.
    if (confirmed || outcome === 'failed') return finish(binding, taskId, {
      state: outcome, cleanup: confirmed ? 'confirmed' : 'unknown', errorCode: reason });
    return update(binding, taskId, value => { value.cleanup = 'unknown'; value.errorCode = 'child_stop_unconfirmed'; });
  }
  async function cancel(scope, input) {
    const binding = bindingFor(scope), query = validateTaskQuery(input, { operation: 'cancel' });
    for (const id of query.taskIds) taskFor(binding, id); // validate entire inventory first
    await Promise.allSettled(query.taskIds.map(id => cancelTask(binding, id)));
    return taskSelection({ tasks: query.taskIds.map(id => taskFor(binding, id)), binding, view: toolView });
  }
  function status(scope, input = {}) {
    const binding = bindingFor(scope, true), query = validateTaskQuery(input, { operation: 'status' });
    if (!binding.rootJobId) {
      if (query.taskIds || query.cursor) throw fail('task_not_found');
      return { version: 1, tasks: [], cursor: null };
    }
    const root = rootFor(binding);
    if (query.taskIds) return taskSelection({ tasks: query.taskIds.map(id => {
      const task = root.tasks.find(item => item.taskId === id);
      if (!task) throw fail('task_not_found');
      return task;
    }), binding, view: toolView });
    let offset = 0;
    if (query.cursor) {
      const match = /^([0-9a-f-]{36})\.(\d+)$/.exec(query.cursor);
      if (!match || match[1] !== root.rootJobId || !Number.isSafeInteger(Number(match[2]))) throw fail('invalid_task_cursor');
      offset = Number(match[2]);
      if (offset > root.tasks.length) throw fail('invalid_task_cursor');
    }
    const limit = query.limit || 25;
    return taskPage({ root, binding, offset, limit, view: toolView });
  }
  function waitForChange(binding, timeoutMs, signal, relevant) {
    if (signal?.aborted || !current(binding)) return Promise.resolve();
    return new Promise(resolve => {
      let timer;
      const done = (owner, delivery, tasks) => {
        if (owner && (owner !== binding || relevant && !relevant(delivery, tasks))) return;
        clearTimeout(timer); listeners.delete(done); signal?.removeEventListener('abort', aborted); resolve();
      };
      const aborted = () => done();
      listeners.add(done); signal?.addEventListener('abort', aborted, { once: true });
      timer = setTimeout(done, Math.min(Math.max(timeoutMs, 0), 45000));
    });
  }
  async function wait(scope, input, { signal } = {}) {
    const binding = bindingFor(scope), query = validateTaskQuery(input, { operation: 'wait' });
    const tasks = query.taskIds.map(id => taskFor(binding, id));
    const pending = new Set(tasks.filter(task => !terminal(task)).map(task => task.taskId));
    if (pending.size && query.timeoutMs > 0) await waitForChange(binding, query.timeoutMs, signal,
      (_delivery, changed) => {
        if (!changed) return true; // Scope revoked.
        for (const task of changed) if (terminal(task)) pending.delete(task.taskId);
        return pending.size === 0;
      });
    assertCurrent(binding, signal);
    return status(scope, { taskIds: query.taskIds });
  }

  function freeze(scope, reason = 'parent_stopped') {
    if (!scope || typeof scope.id !== 'string' || !scope.id || scope.id.length > 200) return;
    const binding = scopes.get(scope.id);
    if (binding && binding.scope !== scope) return;
    revoked.add(scope);
    if (!binding) return;
    if (!binding.frozen) {
      binding.frozen = true;
      // Revocation and long-poll cancellation survive a failed ledger write.
      for (const entry of work.values()) if (entry.scopeId === scope.id) entry.controller.abort();
      for (const wake of listeners) wake(binding);
    }
    if (!binding.rootJobId || binding.closed) return;
    const before = rootFor(binding);
    const root = before.closed ? before : store.closeRoot(before.rootJobId, before.revision);
    // Authority changed even where the durable task revision did not.
    binding.closed = true;
    changed(root, binding, root.tasks.filter(needsTaskStop));
    publishReceipts(binding, before, root);
  }
  function stopInventory(binding) {
    try { return binding.rootJobId ? rootFor(binding).tasks.filter(needsTaskStop) : []; }
    catch { return [...binding.stopTasks.values()]; }
  }
  async function stopRemembered(binding, task) {
    try { return await cancelTask(binding, task.taskId); }
    catch {
      // A returned durable inventory is enough to ASK its Registry owner to
      // stop, never to launch, release a lease, or claim a durable terminal state.
      try {
        if (task.childConversationId && typeof stopChild === 'function'
          && binding.pendingFinishes.get(task.taskId)?.fields.cleanup !== 'confirmed') await stopChild(copy(task));
      }
      catch { /* allSettled still collects every other owner. */ }
      throw fail('task_storage_unavailable');
    }
  }
  async function stopScope(scope, stopOriginal = async () => null) {
    let closure = null;
    try { freeze(scope); } catch (error) { closure = { code: safeCode(error?.code) }; }
    const binding = scopes.get(scope?.id);
    const children = binding?.scope === scope ? stopInventory(binding) : [];
    const results = await Promise.allSettled([Promise.resolve().then(stopOriginal),
      ...children.map(task => stopRemembered(binding, task))]);
    // A late workspace prepare is still owned by this scope, even if its task
    // was cancelled before a conversation existed. Drain its release path too.
    const drained = await Promise.allSettled([...work.values()].filter(entry => entry.scopeId === scope?.id).map(entry => entry.promise));
    const parent = results[0], childResults = results.slice(1);
    const confirmed = !closure
      && parent?.status === 'fulfilled'
      && childResults.every(result => result.status === 'fulfilled' && result.value?.cleanup === 'confirmed')
      && drained.every(result => result.status === 'fulfilled');
    if (confirmed && binding?.scope === scope) pruneClosedBinding(binding);
    // A fulfilled cancellation Promise can still contain cleanup: unknown.
    // Keep the Registry retirement barrier until every child owner is confirmed.
    return { parent, children: childResults, closure, confirmed };
  }

  function pruneClosedBinding(binding) {
    if (!binding.frozen || binding.rootJobId && !binding.closed || binding.stopTasks.size) return;
    scopes.delete(binding.scope.id);
    if (binding.rootJobId) roots.delete(binding.rootJobId);
  }
  function canStopFromUi(task, binding = roots.get(task.rootJobId)) {
    if (!binding || disposed || task.rootJobId !== binding.rootJobId) return false;
    const owned = binding.stopTasks.get(task.taskId);
    if (!owned || owned.state === 'unknown') return false;
    if (!isTaskCleanupRetry(owned)) return current(binding);
    // Even a matching inventory row and route must belong to the launch
    // that retained this cleanup authority after the parent stopped.
    return owned.requestKey === task.requestKey && owned.childConversationId === task.childConversationId
      && isDeepStrictEqual(binding.scope.parentAnchor, task.parentAnchor)
      && isTaskCleanupRetry(task) && canCleanupResources(owned) && (current(binding) || binding.frozen);
  }
  async function retryCleanupFromUi(task) {
    const binding = roots.get(task.rootJobId);
    if (!binding || !isTaskCleanupRetry(task) || !canStopFromUi(task, binding)) throw fail('stale_parent_scope');
    const actual = taskFor(binding, task.taskId);
    if (actual.requestKey !== task.requestKey || actual.childConversationId !== task.childConversationId
      || !isTaskCleanupRetry(actual)) throw fail('stale_parent_scope');
    if (!canStopFromUi(actual, binding)) throw fail('stale_parent_scope');
    await cancelTask(binding, actual.taskId);
    pruneClosedBinding(binding);
  }

  function claimDeliveries(scope, { limit = 4, maxBytes = 60 * 1024 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 4
      || !Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 60 * 1024) throw fail('invalid_delivery_limit');
    const binding = bindingFor(scope, true);
    if (!binding.rootJobId) return [];
    const before = rootFor(binding);
    const pending = before.deliveries.filter(item => item.state === 'pending').slice(0, limit);
    if (!pending.length && !before.deliveries.some(item => item.state === 'inflight')) return [];
    // Validate every returned body BEFORE the durable claim; a mismatch must
    // not strand an otherwise valid sibling. Claim exactly the returned IDs.
    const rows = [];
    for (const delivery of pending) {
      const task = before.tasks.find(value => value.taskId === delivery.taskId);
      if (!task) throw fail('delivery_digest_mismatch');
      const summary = deliverySummary(task);
      const digest = createHash('sha256').update(summary, 'utf8').digest('hex');
      if (digest !== delivery.contentDigest) throw fail('delivery_digest_mismatch');
      const row = { deliveryId: delivery.deliveryId, digest, contentDigest: delivery.contentDigest, summary };
      // UTF-8 text size alone misses JSON control-character expansion. Reserve
      // 4 KiB for the bridge envelope under its 64 KiB transport budget.
      if (Buffer.byteLength(JSON.stringify({ deliveries: [...rows, row] })) > maxBytes) {
        if (!rows.length) throw fail('delivery_response_too_large');
        break;
      }
      rows.push(row);
    }
    const ids = new Set(rows.map(item => item.deliveryId));
    binding.outboxUncertain = true;
    const claimed = store.transact(before.rootJobId, before.revision, draft => {
      for (const item of draft.deliveries) {
        // A previous poll consumed its send window, even when the response or
        // ACK was lost. Reconcile it from native evidence, never return it again.
        if (item.state === 'inflight') item.state = 'delivery_unknown';
        else if (ids.has(item.deliveryId)) item.state = 'inflight';
      }
    });
    rememberOutbox(binding, claimed);
    publishReceipts(binding, before, claimed);
    return rows;
  }
  async function getDeliveries(scope, { signal, waitMs = 0, limit = 4, maxBytes = 60 * 1024 } = {}) {
    const binding = bindingFor(scope, true);
    assertCurrent(binding, signal);
    let deliveries = claimDeliveries(scope, { limit, maxBytes });
    if (!deliveries.length && waitMs > 0) {
      await waitForChange(binding, waitMs, signal, delivery => delivery === true);
      assertCurrent(binding, signal);
      deliveries = claimDeliveries(scope, { limit, maxBytes });
    }
    return deliveries;
  }
  function receiptState(root, receipt) {
    return root?.deliveries.find(row => row.deliveryId === receipt.deliveryId
      && row.contentDigest === receipt.contentDigest && row.contentDigest === receipt.digest
      && ['inflight', 'delivery_unknown', 'recorded'].includes(row.state))?.state || null;
  }
  function deliveryReceipt(scope, receipt) {
    const binding = bindingFor(scope, true);
    return receiptState(binding.rootJobId ? rootFor(binding) : null, receipt);
  }
  function deliveryPermits(scope, receipts) {
    const binding = bindingFor(scope, true);
    const root = binding.rootJobId ? rootFor(binding) : null;
    return receipts.filter(receipt => ['inflight', 'delivery_unknown'].includes(receiptState(root, receipt)))
      .map(receipt => receipt.deliveryId);
  }
  function reconciliationReceipts(scope, offset, limit) {
    const binding = bindingFor(scope, true);
    if (!binding.rootJobId) return { receipts: [], next: 0 };
    const rows = rootFor(binding).deliveries;
    // Scan from a stable append-only index. Confirmed rows cannot shift the
    // cursor or starve later ambiguous deliveries.
    const receipts = [];
    let index = offset < rows.length ? offset : 0;
    for (; index < rows.length && receipts.length < limit; index++) {
      const row = rows[index];
      if (row.state !== 'delivery_unknown') continue;
      receipts.push({ deliveryId: row.deliveryId, digest: row.contentDigest, contentDigest: row.contentDigest });
    }
    return { receipts, next: index === rows.length ? 0 : index };
  }
  async function confirmDelivery(scope, receipt, { signal } = {}) {
    const binding = bindingFor(scope), before = rootFor(binding);
    const delivery = before.deliveries.find(item => item.deliveryId === receipt?.deliveryId);
    const receivedDigest = receipt?.digest ?? receipt?.contentDigest;
    const task = before.tasks.find(item => item.taskId === delivery?.taskId);
    const expectedSummaryDigest = task
      ? createHash('sha256').update(deliverySummary(task), 'utf8').digest('hex') : null;
    if (!delivery || !task || receivedDigest !== delivery.contentDigest
      || receipt?.contentDigest !== undefined && receipt.contentDigest !== delivery.contentDigest
      || receipt?.summaryDigest !== undefined && receipt.summaryDigest !== expectedSummaryDigest) throw fail('delivery_not_found');
    if (delivery.state === 'recorded') return { state: 'recorded' };
    if (!['inflight', 'delivery_unknown'].includes(delivery.state) || typeof verifyDelivery !== 'function') throw fail('delivery_unproven');
    const proof = await verifyDelivery(scope, copy(delivery), receipt);
    assertCurrent(binding, signal);
    const latest = rootFor(binding);
    const state = latest.deliveries.find(item => item.deliveryId === delivery.deliveryId).state;
    if (state === 'recorded' || state === 'disposed' || state === 'delivery_unknown' && proof?.state !== 'recorded') return { state };
    binding.outboxUncertain = true;
    const root = store.transact(latest.rootJobId, latest.revision, draft => {
      const target = draft.deliveries.find(item => item.deliveryId === delivery.deliveryId);
      if (target.state === 'disposed' || target.state === 'recorded') return;
      target.state = proof?.state === 'recorded' ? 'recorded' : 'delivery_unknown';
    });
    rememberOutbox(binding, root);
    publishReceipts(binding, latest, root);
    return { state: root.deliveries.find(item => item.deliveryId === delivery.deliveryId).state };
  }
  function resolveExecutionProfile({ requestId: id, conversationId, workspace }) {
    if (!launchPermits.has(id)) throw fail('execution_profile_unavailable');
    for (const binding of scopes.values()) {
      if (!current(binding) || !binding.rootJobId) continue;
      const task = rootFor(binding).tasks.find(item => item.taskId === id);
      if (!task) continue;
      if (task.childConversationId !== conversationId || terminal(task) || task.state === 'cancelling'
        || task.workspaceRef?.id !== workspace?.workspaceId || task.workspaceRef?.epoch !== workspace?.workspaceEpoch) throw fail('execution_profile_unavailable');
      const policy = policyFor(task.access, task.executionPolicy);
      return { kind: 'subagent', taskId: id, access: task.access, builtinTools: policy.builtinTools, leaf: true };
    }
    throw fail('execution_profile_unavailable');
  }
  async function dispose() {
    if (disposed) return;
    const bindings = [...scopes.values()];
    for (const binding of bindings) {
      try { freeze(binding.scope, 'application_shutdown'); }
      catch { /* Already revoked in memory; continue stopping every scope. */ }
    }
    disposed = true;
    await Promise.allSettled(bindings.flatMap(binding => stopInventory(binding).map(task => stopRemembered(binding, task))));
    await Promise.allSettled([...work.values()].map(item => item.promise));
    for (const wake of [...listeners]) wake();
    scopes.clear(); roots.clear();
  }
  return { spawn, status, wait, cancel, markRunning, recordProgress, recordWaiting, settle, freeze, stopScope, restartImpact,
    claimDeliveries, getDeliveries, deliveryReceipt, deliveryPermits, reconciliationReceipts, confirmDelivery, resolveExecutionProfile,
    canStopFromUi, retryCleanupFromUi, dispose };
}
