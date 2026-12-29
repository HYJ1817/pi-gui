/* Per-conversation automatic model fallback. Keep only the current request in
 * memory. Native generation ownership and confirmed Pi model readback gate retries. */
import { normalizeFallbackConfig, sameModel, safeFallbackFailure, safeFallbackTransition, nextFallbackCandidate, createFallbackRuntime } from './model-fallback.js';
import { modelIdentity } from './model-capabilities.js';

const OWNER_KEYS = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
const sameOwner = (a, b) => Boolean(a && b && OWNER_KEYS.every(k => Object.hasOwn(a, k) && Object.hasOwn(b, k) && a[k] === b[k]));
const INTERRUPTING_COMMANDS = new Set(['abort', 'prompt', 'steer', 'follow_up', 'set_model', 'cycle_model']);
const INTERRUPTING_ACTIONS = new Set(['close', 'restart', 'branch', 'edit-resend']);
let commandSequence = 0;
const fallbackId = () => globalThis.crypto?.randomUUID?.() || `runtime-fallback-${Date.now()}-${++commandSequence}`;

export function createRuntimeFallback({ store, subscribe, action, models, config, notify = () => {}, onStatusChange = () => {},
  timeoutMs = 10_000, submissionTimeoutMs = 45_000, taskReminders = null }) {
  const slots = new Map();
  let alive = true;
  const recordOf = id => store.get(id);
  const publish = id => { if (alive) onStatusChange(id); };
  const notice = (slot, message, kind = 'warn') => notify(message, kind, slot.conversationId);
  const eligible = (id, owner) => {
    const record = recordOf(id);
    return sameOwner(record?.owner, owner) && record.item?.lifecycle === 'ready' && record.item?.activity !== 'stopping';
  };

  function finish(slot, phase, { message, drop = false } = {}) {
    if (slots.get(slot.conversationId) !== slot) return;
    if (slot.active) {
      slot.active = false;
      slot.runtime?.finish(phase);
      clearTimeout(slot.attempt?.timer);
      slot.follow?.resolve(slot.attempt?.rejected ? 'rejected' : 'unknown');
      slot.follow = null;
      slot.attempt = slot.modelResponse = slot.command = null;
      slot.controller.abort();
    }
    if (drop || !slot.runtime) slots.delete(slot.conversationId);
    publish(slot.conversationId);
    if (message) notice(slot, message, phase === 'completed' ? 'info' : 'warn');
  }

  function cancel(id, { dropSnapshot = false } = {}) {
    const slot = slots.get(id);
    if (slot && (slot.active || dropSnapshot)) finish(slot, 'cancelled', { drop: dropSnapshot });
  }

  function cancelAll({ dropSnapshot = false } = {}) {
    for (const id of [...slots.keys()]) cancel(id, { dropSnapshot });
  }

  function owns(slot) {
    if (!alive || slots.get(slot.conversationId) !== slot || !slot.active) return false;
    if (eligible(slot.conversationId, slot.owner)) return true;
    finish(slot, 'cancelled', { drop: !sameOwner(recordOf(slot.conversationId)?.owner, slot.owner) });
    return false;
  }

  async function bounded(slot, run, deadlineMs = timeoutMs) {
    const { signal } = slot.controller;
    if (signal.aborted) return null;
    let timer, abort;
    const unavailable = new Promise(resolve => {
      abort = () => resolve(null);
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(abort, deadlineMs);
    });
    try { return await Promise.race([run(signal), unavailable]); }
    catch { return null; }
    finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
  }

  function beginAttempt(slot) {
    const attempt = { id: fallbackId(), accepted: false, nativeReceipt: false, timer: null, result: null, consumed: false };
    slot.attempt = attempt;
    attempt.timer = setTimeout(() => {
      if (owns(slot) && slot.attempt === attempt) finish(slot, 'stopped', { message: '提交未获 Pi 确认，自动备用已停止。' });
    }, submissionTimeoutMs);
    return attempt;
  }

  // null leaves an ordinary send eligible. false cancels the initiating send
  // as well as arming, including Stop/manual model changes during config I/O.
  async function arm(conversationId, command) {
    if (!alive || command?.type !== 'prompt' || command.message?.trimStart().startsWith('/')) return null;
    const record = recordOf(conversationId);
    const owner = record?.owner ? { ...record.owner } : null;
    const workspace = record?.item?.workspace;
    if (!owner?.sessionId || !eligible(conversationId, owner) || record.item.activity !== 'idle'
      || !workspace?.workspaceId || !workspace.workspaceEpoch) return null;

    cancel(conversationId, { dropSnapshot: true });
    const slot = { conversationId, owner, active: true, controller: new AbortController(), runtime: null,
      command: null, attempt: null, modelResponse: null };
    slots.set(conversationId, slot);
    publish(conversationId);
    const scope = { conversationId, workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, owner };
    const conf = await bounded(slot, signal => config(scope, { signal }));
    if (slot.controller.signal.aborted) return false;
    if (!owns(slot)) return null;
    const currentModel = models?.get(conversationId)?.model;
    const original = modelIdentity(currentModel);
    const fallbackConfig = normalizeFallbackConfig(conf?.config?.fallback, currentModel);
    if (!conf?.ok || !original.providerId || !original.modelId || !fallbackConfig.enabled
      || recordOf(conversationId)?.item.activity !== 'idle') {
      finish(slot, 'cancelled', { drop: true });
      return null;
    }

    slot.command = command;
    slot.requirements = { textInput: true, imageInput: Boolean(command.images?.length) };
    slot.config = fallbackConfig;
    const attempt = beginAttempt(slot);
    slot.runtime = createFallbackRuntime({ generation: attempt.id, originalModel: original });
    publish(conversationId);
    return { ...command, id: attempt.id };
  }

  function processAttempt(slot, attempt) {
    if (!attempt.accepted || !attempt.result || attempt.consumed) return;
    attempt.consumed = true;
    queueMicrotask(() => {
      if (owns(slot) && slot.attempt === attempt) {
        void completeAttempt(slot, attempt.result).catch(() => {
          if (owns(slot)) finish(slot, 'stopped', { message: '备用模型操作未获确认，已停止自动备用。' });
        });
      }
    });
  }

  // Keep the original composer lease only while Pi has rejected every
  // attempt. Once one is accepted, generation recovery owns later failures.
  function submissionResult(id, requestId, dispatched, watchRetry) {
    const slot = slots.get(id), attempt = slot?.attempt;
    if (!attempt || attempt.id !== requestId || !owns(slot)) return;
    if (!dispatched) {
      finish(slot, 'stopped');
      return;
    }
    if (watchRetry) {
      attempt.rejected = true;
      slot.follow = { ...Promise.withResolvers(), watchRetry };
    }
    attempt.accepted = true;
    if (attempt.nativeReceipt) clearTimeout(attempt.timer);
    processAttempt(slot, attempt);
    return slot.follow?.promise;
  }

  async function completeAttempt(slot, result, triggeringFailure = null) {
    if (!owns(slot)) return;
    if (result.outcome === 'success') {
      const message = slot.runtime.snapshot().history.length ? '已使用备用模型完成请求，当前模型配置保持不变。' : '';
      return finish(slot, 'completed', { message });
    }
    const mismatch = result.transitionType === 'capability_mismatch' && ['textInput', 'imageInput'].includes(result.capability);
    const failure = mismatch ? safeFallbackTransition(result) : safeFallbackFailure(result.failure);
    const policyFailure = triggeringFailure || failure;
    if (!mismatch && (result.outcome !== 'failed' || result.hasVisibleOutput !== false || !failure.retryable)) {
      return finish(slot, 'stopped', { message: result.hasVisibleOutput ? '已有回答或工具活动，自动备用未执行。' : failure.reason });
    }
    // The terminal event is published before its updated idle snapshot.
    // The server's generation guard proves readiness when applying the switch.
    const entry = models?.get(slot.conversationId);
    if (!entry || entry.readStatus !== 'success' || !entry.models?.length) {
      return finish(slot, 'stopped', { message: '未能确认该会话的可用模型列表，自动备用未执行。' });
    }
    // attemptedModels includes the original model. Only history counts switches.
    const nextOrdinal = slot.runtime.snapshot().history.length + 1;
    if (taskReminders && !taskReminders.allowFallback(slot.conversationId, policyFailure, nextOrdinal)) {
      return finish(slot, 'stopped', { message: '任务预算或限流设置已暂停自动备用。' });
    }
    const chosen = nextFallbackCandidate({ ...slot.config, attemptedModels: slot.runtime.snapshot().attemptedModels, models: entry.models, requirements: slot.requirements });
    const candidate = chosen.candidate;
    if (!candidate) return finish(slot, 'exhausted', { message: '备用模型已耗尽或不适合当前请求，已停止自动切换。' });
    slot.runtime.attempt(candidate, failure, chosen.unconfirmed);
    publish(slot.conversationId);
    notice(slot, `${failure.reason}，正在尝试 ${candidate.providerId} / ${candidate.modelId}${chosen.unconfirmed.length ? '（输入能力未确认）' : ''}。`, 'info');

    const switched = await switchModel(slot, candidate);
    if (!owns(slot)) return;
    if (!switched) return finish(slot, 'stopped', { message: 'Pi 未确认备用模型，已停止自动切换。' });
    slot.runtime.confirmed(candidate);
    publish(slot.conversationId);

    const confirmed = models?.get(slot.conversationId)?.model;
    const check = nextFallbackCandidate({ chain: [candidate], models: confirmed ? [confirmed] : [], requirements: slot.requirements });
    if (!check.candidate) {
      return completeAttempt(slot, { transitionType: 'capability_mismatch', capability: check.skipped[0]?.capability }, policyFailure);
    }
    if (recordOf(slot.conversationId)?.item?.activity !== 'idle') {
      return finish(slot, 'stopped', { message: 'Pi 已开始另一轮工作，自动备用未执行。' });
    }
    if (taskReminders && !taskReminders.allowFallback(slot.conversationId, policyFailure, nextOrdinal)) {
      return finish(slot, 'stopped', { message: '任务预算或限流设置已暂停自动备用。' });
    }
    const previous = slot.attempt.id;
    const attempt = beginAttempt(slot);
    const command = { ...slot.command, id: attempt.id, __fallbackOwner: previous };
    // Register before dispatch. A native reply or even settlement may
    // arrive before the HTTP promise completes.
    const follow = slot.follow;
    const receipt = follow?.watchRetry(command);
    if (follow && !receipt) return finish(slot, 'cancelled');
    const response = await bounded(slot, signal => action({ action: 'command', owner: { ...slot.owner }, command },
      { signal }), submissionTimeoutMs);
    if (!owns(slot) || slot.attempt !== attempt) return;
    if (response?.ok && follow) {
      const disposition = await receipt.result;
      if (!owns(slot) || slot.attempt !== attempt) return;
      if (disposition === 'unknown') return finish(slot, 'stopped');
      if (disposition === 'rejected') attempt.rejected = true;
      else {
        slot.follow = null;
        follow.resolve(disposition);
      }
    }
    submissionResult(slot.conversationId, attempt.id, response?.ok === true);
  }

  async function switchModel(slot, candidate) {
    if (!owns(slot)) return false;
    const id = fallbackId();
    let resolveNative;
    const native = new Promise(resolve => { resolveNative = resolve; });
    slot.modelResponse = { id, resolve: resolveNative };
    const confirmed = await bounded(slot, signal => {
      // HTTP only acknowledges the write. The exact native response must agree
      // before reading back Pi's selected model. Either rejection ends the wait.
      const ack = action({ action: 'command', owner: { ...slot.owner }, command: {
        type: 'set_model', provider: candidate.providerId, modelId: candidate.modelId,
        id, __fallbackOwner: slot.attempt.id,
      } }, { signal });
      return Promise.all([
        Promise.resolve(ack).then(result => { if (!result?.ok) throw Error('model_transport_unconfirmed'); }),
        native.then(success => { if (!success) throw Error('model_native_unconfirmed'); }),
      ]);
    });
    slot.modelResponse = null;
    if (!owns(slot) || !confirmed) return false;
    const refreshed = await bounded(slot, signal => models?.refresh(slot.conversationId, { signal }));
    return owns(slot) && refreshed === true && sameModel(modelIdentity(models?.get(slot.conversationId)?.model), candidate);
  }

  function observeOperation(payload) {
    const id = payload?.owner?.conversationId;
    const slot = slots.get(id);
    if (!slot?.active || !sameOwner(payload.owner, slot.owner)) return;
    if (INTERRUPTING_ACTIONS.has(payload.action)) return cancel(id);
    const cmd = payload.command;
    if (payload.action === 'command' && INTERRUPTING_COMMANDS.has(cmd?.type)
      && !(cmd.type === 'prompt' && cmd.id && cmd.id === slot.attempt?.id)
      && !(cmd.type === 'set_model' && cmd.id && cmd.id === slot.modelResponse?.id)) cancel(id);
  }

  function observe(frame) {
    if (!alive || frame?._replay || frame?.event?._replay) return;
    const id = frame?.owner?.conversationId || frame?.conversationId;
    if (!id) {
      for (const slot of [...slots.values()]) {
        if (!sameOwner(recordOf(slot.conversationId)?.owner, slot.owner)) cancel(slot.conversationId, { dropSnapshot: true });
        else if (slot.active) owns(slot);
      }
      return;
    }
    const slot = slots.get(id);
    if (!slot) return;
    if (!sameOwner(recordOf(id)?.owner, slot.owner)) return cancel(id, { dropSnapshot: true });
    if (!sameOwner(frame.owner, slot.owner)) return; // A late owner cannot cancel a newer attempt.
    if (frame.type === 'runtime_closed') return cancel(id, { dropSnapshot: true });
    if (!owns(slot) || frame.type !== 'runtime_event' || !frame.event) return;
    const event = frame.event, attempt = slot.attempt;
    if (event.type === 'agent_start' && (!attempt || event.generationRequestId !== attempt.id)) return cancel(id);
    if (event.type === 'execution_stop' || event.type === 'agent_settled' && event.aborted === true) return cancel(id);
    if (event.type === 'response' && event.command === 'set_model' && event.id === slot.modelResponse?.id) {
      slot.modelResponse.resolve(event.success === true);
      return;
    }
    if (!attempt || attempt.consumed) return;
    const promptResponse = event.type === 'response' && event.command === 'prompt' && event.id === attempt.id;
    if (event.type === 'agent_start' || promptResponse) {
      attempt.nativeReceipt = true;
      if (attempt.accepted) clearTimeout(attempt.timer);
    }
    const result = event.generationResult;
    if (result?.requestId === attempt.id) {
      if (!attempt.result && (event.type === 'agent_settled' || promptResponse)
          && (!event.generationRequestId || event.generationRequestId === attempt.id)) {
        // Match the native receipt even when it precedes the HTTP response.
        // Outcome revisions are independent of the event cursor.
        slot.terminal = { cursor: frame.eventSequence, failed: result.outcome === 'failed',
          completed: event.type === 'agent_settled' && result.outcome === 'success'
            && slot.runtime.snapshot().generation !== attempt.id };
      }
      attempt.result ||= result;
    } else if (promptResponse && event.success && ['queued', 'handled'].includes(event.data?.disposition)) {
      attempt.result ||= { outcome: 'success' };
    } else if (promptResponse && event.success === false || event.type === 'agent_settled' && !result) {
      attempt.result ||= { outcome: 'unknown' };
    }
    if (attempt.result) {
      attempt.nativeReceipt = true;
      if (attempt.accepted) clearTimeout(attempt.timer);
      processAttempt(slot, attempt);
    }
  }

  const unsubscribe = subscribe(frame => {
    try { observe(frame); } catch { /* observation never breaks the runtime stream */ }
  });

  return {
    arm, cancel, cancelAll, observeOperation, submissionResult,
    noticeState(owner, cursor) {
      const slot = slots.get(owner?.conversationId), terminal = slot?.terminal;
      if (!terminal || !sameOwner(slot.owner, owner) || !Number.isSafeInteger(cursor) || cursor <= 0) return null;
      // set_model may advance the cursor while the failed result is still unread.
      if (slot.active && terminal.failed && cursor >= terminal.cursor) return 'retrying';
      return terminal.completed && cursor === terminal.cursor ? 'completed' : null;
    },
    signal(id, requestId) {
      const slot = slots.get(id);
      if (!requestId) return undefined;
      return slot?.attempt?.id === requestId && owns(slot) ? slot.controller.signal : AbortSignal.abort();
    },
    snapshot(id) { return slots.get(id)?.runtime?.snapshot() ?? null; },
    active(id) { return Boolean(slots.get(id)?.active); },
    dispose() {
      alive = false;
      unsubscribe();
      cancelAll({ dropSnapshot: true });
    },
  };
}
