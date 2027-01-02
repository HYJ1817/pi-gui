/* Per-conversation model metadata, confirmed by native Pi readback. Mutating
 * commands are correlated with accepted runtime events; an HTTP write ack only
 * confirms transport. Credentials and raw response diagnostics never live here. */
import { runtimeSessionAction, fetchDraftModelOptions } from './api.js';
import { runtimeStore, onRuntimeChange, getRuntimeTransport } from './runtime-state.js';
import { modelIdentity, modelCapability } from './model-capabilities.js';
import { isThinkingLevel, thinkingAvailability } from './thinking-availability.js';
import { uiText } from './ui-language.js';
import { EMPTY_API_KEY_NOTICE, EMPTY_API_KEY_NOTICE_EN } from './model-config-status.js';

const OWNER_KEYS = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
const same = (a, b) => Boolean(a && b && OWNER_KEYS.every(k => Object.hasOwn(a, k) && Object.hasOwn(b, k) && a[k] === b[k]));
const text = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 300) : null;
let commandSequence = 0;
const commandId = () => globalThis.crypto?.randomUUID?.() || `runtime-model-${Date.now()}-${++commandSequence}`;
// Match the public Pi model projection. Rates are catalog metadata, not
// actual charges. Never propagate the raw Model or arbitrary cost keys.
export function modelRates(cost) {
  const rates = {};
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
    if (Number.isFinite(cost?.[key]) && cost[key] >= 0) rates[key] = cost[key];
  }
  return Object.keys(rates).length ? rates : null;
}
function safeModel(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const identity = modelIdentity(raw);
  if (!identity.providerId || !identity.modelId) return null;
  const capability = modelCapability(raw);
  return { ...identity, provider: identity.providerId, id: identity.modelId,
    name: text(raw.name) || identity.modelId, reasoning: capability.reasoning.supported, capability, cost: modelRates(raw.cost) };
}
const empty = () => ({ model: null, models: [], thinkingLevel: null, levels: null, readStatus: 'unconfirmed', reasoning: null, capability: null, sessionName: null, pending: false, notice: '' });
const matchesModel = (left, right) => left?.providerId === right?.providerId && left?.modelId === right?.modelId;
const previewLevels = raw => Array.isArray(raw?.previewThinkingLevels) && raw.previewThinkingLevels.length <= 32
  && raw.previewThinkingLevels.every(isThinkingLevel) ? [...new Set(raw.previewThinkingLevels)] : null;
function draftSelection(draft, model) {
  const listed = model && draft.value.models.find(candidate => matchesModel(candidate, model));
  const levels = previewLevels(listed);
  const preference = draft.thinkingChoice ?? (model && matchesModel(model, draft.defaultModel) ? draft.defaultLevel : null)
    ?? draft.value.preferredThinking;
  return { model, levels, thinkingLevel: levels?.includes(preference) ? preference : null,
    capability: model?.capability ?? null, readStatus: levels ? 'success' : 'unconfirmed' };
}

export function createRuntimeModels({ store = runtimeStore, request = runtimeSessionAction,
  draftRequest = fetchDraftModelOptions, subscribe = onRuntimeChange, onChange = () => {}, isActive = () => false, timeoutMs = 10000 } = {}) {
  const entries = new Map(), drafts = new Map(); let alive = true;
  const backendEpoch = () => store.backendEpoch?.();
  function draftFor(id) {
    const record = store.get(id), workspace = record?.item?.workspace;
    if (record?.owner || record?.item.provisional !== true || record.item.lifecycle !== 'dormant'
      || !workspace?.workspaceId || !workspace.workspaceEpoch) return null;
    const scope = { conversationId: id, workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, owner: null };
    let draft = drafts.get(id);
    const epoch = backendEpoch();
    const sameScope = draft?.record === record && JSON.stringify(draft.scope) === JSON.stringify(scope);
    if (!sameScope || draft.epoch !== epoch) {
      // Keep explicit local intent on the same draft, never the old catalog or its authority.
      const chosenModel = sameScope ? draft.chosenModel : null;
      const thinkingChoice = sameScope ? draft.thinkingChoice : null;
      draft = { record, scope, epoch, chosenModel, thinkingChoice, value: { ...empty(), preview: true },
        valid: false, flight: null, token: 0, selected: Boolean(sameScope && draft.selected),
        selection: sameScope ? draft.selection : 0, owner: null, confirmedOwner: null };
      drafts.set(id, draft);
    }
    return draft;
  }
  function prepareDraft(id, { force = false } = {}) {
    const draft = alive && draftFor(id); if (!draft) return Promise.resolve(false);
    if (draft.flight) return draft.flight;
    if (!force && draft.valid && Date.now() - draft.loadedAt < 60000) return Promise.resolve(true);
    const token = ++draft.token;
    draft.platformUnsupported = false;
    draft.value.preparing = true; draft.value.notice = ''; notify(id);
    const flight = (async () => {
      try {
        const result = await draftRequest(draft.scope);
        if (!alive || draftFor(id) !== draft || draft.token !== token) return false;
        if (result?.ok === false && result.code === 'secure_files_unsupported') {
          draft.platformUnsupported = true;
          return false;
        }
        if (!result?.ok || JSON.stringify(result.scope) !== JSON.stringify(draft.scope) || !Array.isArray(result.models)) return false;
        const models = result.models.flatMap(raw => {
          const model = safeModel(raw);
          if (!model) return [];
          const levels = previewLevels(raw);
          return [levels ? { ...model, previewThinkingLevels: levels } : model];
        });
        const preferred = modelIdentity(result.defaultModel);
        draft.defaultModel = models.find(model => matchesModel(model, preferred)) || null;
        draft.defaultLevel = isThinkingLevel(result.thinkingLevel) ? result.thinkingLevel : null;
        const selected = draft.selected
          ? models.find(model => matchesModel(model, draft.chosenModel)) || null : draft.defaultModel;
        Object.assign(draft.value, { models, preferredThinking: isThinkingLevel(result.thinkingOverride) ? result.thinkingOverride : null,
          modelOverride: result.modelOverride === true, notice: text(result.notice) || '', catalogRevision: text(result.catalogRevision),
          configurationIssue: result.configurationIssue === 'empty_api_key' ? result.configurationIssue : null });
        Object.assign(draft.value, draftSelection(draft, selected));
        draft.valid = true;
        draft.loadedAt = Date.now();
        return true;
      } catch { return false; }
      finally {
        if (alive && drafts.get(id) === draft && draft.token === token) {
          draft.value.preparing = false;
          if (!draft.valid && !draft.platformUnsupported) draft.value.notice = '未能读取模型偏好，请重新打开模型列表重试。';
          notify(id);
        }
      }
    })();
    draft.flight = flight;
    void flight.then(() => { if (draft.flight === flight) draft.flight = null; });
    return flight;
  }
  function setDraftModel(id, identity) {
    const draft = alive && draftFor(id), model = draft?.value.models.find(candidate => candidate.providerId === identity.providerId && candidate.modelId === identity.modelId);
    if (!model) return Promise.resolve(false);
    if (!matchesModel(model, draft.value.model)) draft.thinkingChoice = null;
    draft.chosenModel = modelIdentity(model);
    draft.selection++; draft.selected = true; draft.confirmedOwner = null;
    Object.assign(draft.value, draftSelection(draft, model), { notice: '' });
    if (!draft.valid) Object.assign(draft.value, { levels: null, thinkingLevel: null, readStatus: 'unconfirmed' });
    notify(id);
    return Promise.resolve(true);
  }
  function setDraftThinking(id, level) {
    const draft = alive && draftFor(id), availability = draft && thinkingAvailability(draft.value);
    if (!draft?.valid || availability?.state !== 'ready' || !availability.levels.includes(level)) return Promise.resolve(false);
    draft.selection++; draft.selected = true; draft.confirmedOwner = null;
    draft.chosenModel ||= modelIdentity(draft.value.model);
    draft.thinkingChoice = level;
    draft.value.thinkingLevel = level;
    notify(id);
    return Promise.resolve(true);
  }
  function retire(entry) { entry.token++; entry.cancel?.(); entry.cancel = null; }
  function entryFor(id) {
    const record = store.get(id), owner = record?.owner;
    let entry = entries.get(id);
    if (!owner || owner.conversationId !== id || ['projectId', 'workspaceId', 'workspaceEpoch'].some(key => record.item.workspace?.[key] && record.item.workspace[key] !== owner[key])
      || !OWNER_KEYS.every(k => Object.hasOwn(owner, k) && (typeof owner[k] === 'string' || k === 'sessionId' && owner[k] === null))) {
      if (entry) { retire(entry); entries.delete(id); }
      return null;
    }
    if (!entry || !same(entry.owner, owner)) {
      if (entry) retire(entry);
      entry = { owner: { ...owner }, token: 0, value: empty(), cancel: null, waiter: null, refresh: null, catalogValid: false, catalogEpoch: 0, writeTail: null, intent: 0, selection: 0, requested: null, confirmedIntent: null };
      entries.set(id, entry);
    }
    return entry;
  }
  function current(id, entry, token) { return alive && entries.get(id) === entry && entry.token === token && same(store.get(id)?.owner, entry.owner); }
  function notify(id) { if (alive) onChange(id); }
  function connected() {
    const transport = getRuntimeTransport();
    return transport.online && !transport.recovering;
  }
  // Only the visible conversation should issue reads. A local write owns its
  // confirmation until it finishes; its own read may consume this invalidation.
  function refreshStale(id, entry) {
    if (entry.value.readStatus !== 'stale' || entry.scheduled) return;
    entry.scheduled = true;
    queueMicrotask(() => {
      entry.scheduled = false;
      if (current(id, entry, entry.token) && entry.value.readStatus === 'stale' && !entry.writeTail
        && !entry.blocked && entry.owner.sessionId && store.get(id).item.lifecycle === 'ready' && connected() && isActive(id)) void refresh(id);
    });
  }
  function markStale(id, entry) {
    entry.confirmedIntent = null;
    entry.value.readStatus = 'stale';
    notify(id);
    refreshStale(id, entry);
  }
  function begin(id, entry) { retire(entry); entry.value.pending = true; entry.value.notice = ''; notify(id); return entry.token; }
  function finish(id, entry, token, notice = '') {
    if (!current(id, entry, token)) return;
    entry.value.pending = false; entry.value.notice = notice; entry.cancel = null;
    if (!entry.blocked) entry.waiter = null;
    notify(id);
  }
  async function readback(id, entry, token, signal) {
    if (!connected()) { entry.value.readStatus = 'stale'; return false; }
    // Keep the last reliable model/value on failure, but revoke its permission
    // to write until a new state + levels pair has been confirmed.
    entry.value.readStatus = 'error';
    const owner = { ...entry.owner };
    const catalogEpoch = entry.catalogEpoch;
    const read = type => request({ action: 'read', owner, command: { type } }, { signal });
    const [state, thinking, available] = await Promise.all([
      read('get_state'), read('get_available_thinking_levels'),
      entry.catalogValid ? null : read('get_available_models').catch(() => null),
    ]);
    // An external write or a transport cut can invalidate a pair in flight.
    if (signal?.aborted || !current(id, entry, token) || entry.value.readStatus === 'stale') return false;
    if (!state?.ok || !state.data || !Object.hasOwn(state.data, 'model')) return false;
    // Older peers can omit the native session ID. An explicit conflict
    // invalidates the whole read, including any cached selectable models.
    if (owner.sessionId && state.data.sessionId != null && state.data.sessionId !== owner.sessionId) {
      entry.catalogValid = false;
      entry.confirmedIntent = null;
      return false;
    }
    const model = safeModel(state.data.model);
    if (state.data.model && !model) return false;
    if (catalogEpoch === entry.catalogEpoch && available?.ok && Array.isArray(available.data?.models)) {
      entry.value.models = available.data.models.map(safeModel).filter(Boolean);
      entry.catalogValid = true;
    }
    if (!thinking?.ok) return false;
    const availability = thinkingAvailability({ model, levels: thinking.data?.levels });
    if (!Array.isArray(thinking.data?.levels) || availability.state === 'invalid') {
      entry.value.readStatus = 'invalid'; return false;
    }
    const capability = model ? modelCapability(model) : null;
    const reasoning = capability?.reasoning.supported ?? null;
    const levels = availability.levels;
    entry.value = { ...entry.value, model, capability, reasoning,
      thinkingLevel: levels.includes(state.data.thinkingLevel) ? state.data.thinkingLevel : null, sessionName: text(state.data.sessionName),
      // Native availability is independent of the static three-valued metadata.
      // A no-model Pi may return every level; the policy discards that evidence.
      levels, readStatus: 'success' };
    entry.confirmedIntent = entry.intent;
    return true;
  }
  function refresh(id, { signal, force = false } = {}) {
    const entry = alive && !signal?.aborted && entryFor(id); if (!entry) return false;
    if (entry.blocked || !connected()) return Promise.resolve(false);
    if (entry.writeTail) return entry.writeTail;
    if (!force && entry.refresh && entry.value.readStatus !== 'stale') return entry.refresh;
    if (force) { entry.catalogValid = false; entry.catalogEpoch++; }
    const token = begin(id, entry);
    const flight = (async () => {
      let success = false;
      try { success = await readback(id, entry, token, signal); return success; }
      catch { return false; }
      finally { finish(id, entry, token, success || signal?.aborted ? '' : '未能确认当前模型，请重试。'); }
    })();
    entry.refresh = flight;
    void flight.then(() => { if (entry.refresh === flight) entry.refresh = null; });
    return flight;
  }
  async function mutateNow(id, entry, command, intent) {
    if (!alive || entry.blocked || entries.get(id) !== entry || !same(store.get(id)?.owner, entry.owner) || intent !== entry.intent) return false;
    const expectedModel = modelIdentity(entry.value.model);
    const token = begin(id, entry), wire = { ...command, id: commandId() };
    let resolveResponse, cancelWait, timer;
    const response = new Promise(resolve => { resolveResponse = resolve; });
    const cancelled = new Promise(resolve => { cancelWait = () => resolve(null); });
    entry.cancel = cancelWait;
    entry.waiter = { id: wire.id, command: wire.type, resolve: resolveResponse };
    const timedOut = Symbol();
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(timedOut), timeoutMs); });
    let success = false;
    try {
      const ack = Promise.resolve(request({ action: 'command', owner: { ...entry.owner }, command: wire }))
        .then(result => { if (!result?.ok && !result?.network) resolveResponse(null); return result; }).catch(() => ({ ok: false, network: true }));
      const result = await Promise.race([Promise.all([ack, response]), cancelled, timeout]);
      if (result === timedOut && current(id, entry, token) && entry.waiter?.id === wire.id) {
        entry.blocked = wire.id; entry.value.readStatus = 'stale';
      }
      if (!current(id, entry, token) || intent !== entry.intent || !result || result[1]?.success !== true) return false;
      success = await readback(id, entry, token);
      if (intent !== entry.intent) return false;
      if (success && command.type === 'set_thinking_level') {
        success = entry.value.model?.providerId === expectedModel.providerId && entry.value.model?.modelId === expectedModel.modelId
          && entry.value.thinkingLevel === command.level && entry.value.levels.includes(command.level);
      } else if (success && command.type === 'set_model') {
        success = entry.value.model?.providerId === command.provider && entry.value.model?.modelId === command.modelId;
      }
      success = success && result[0]?.ok === true;
      if (success && entry.requested === command) entry.requested = null;
      return success;
    } catch { return false; }
    finally {
      clearTimeout(timer);
      if (!success && current(id, entry, token) && intent === entry.intent) {
        entry.confirmedIntent = null;
      }
      if (intent === entry.intent || entry.blocked) finish(id, entry, token, success ? '' : 'Pi 未能确认模型操作，请重试或检查模型配置。');
    }
  }
  function mutate(id, command) {
    const entry = alive && entryFor(id); if (!entry) return Promise.resolve(false);
    if (entry.blocked) return Promise.resolve(false);
    const intent = ++entry.intent, previous = entry.writeTail;
    entry.confirmedIntent = null;
    const run = () => mutateNow(id, entry, command, intent);
    const flight = previous ? previous.then(run, run) : run();
    entry.writeTail = flight;
    void flight.then(() => {
      if (entry.writeTail !== flight) return;
      entry.writeTail = null;
      refreshStale(id, entry);
    });
    return flight;
  }
  function invalidate() {
    for (const [id, entry] of entries) {
      entry.catalogValid = false;
      entry.catalogEpoch++;
      entry.confirmedIntent = null;
      notify(id);
    }
    for (const [id, draft] of drafts) {
      draft.valid = false; draft.token++; draft.flight = null;
      Object.assign(draft.value, { preparing: false, levels: null, thinkingLevel: null, readStatus: 'unconfirmed' });
      notify(id);
    }
  }
  const catalogChanged = () => invalidate();
  globalThis.document?.addEventListener('pi-gui:model-catalog-change', catalogChanged);
  const unsubscribe = subscribe(frame => {
    for (const [id, entry] of [...entries]) {
      if (!same(store.get(id)?.owner, entry.owner)) { retire(entry); entries.delete(id); notify(id); }
      else if (frame?.type === 'runtime_transport') {
        if (!connected()) markStale(id, entry);
        else refreshStale(id, entry);
      }
    }
    if (frame?.type !== 'runtime_event' || frame.event?.type !== 'response') return;
    const id = frame.owner?.conversationId, entry = entries.get(id), waiter = entry?.waiter;
    if (!entry || !same(entry.owner, frame.owner) || !same(store.get(id)?.owner, frame.owner)) return;
    if (waiter && frame.event.id === waiter.id && frame.event.command === waiter.command) {
      entry.waiter = null; waiter.resolve({ success: frame.event.success === true });
      if (entry.blocked === waiter.id) { entry.blocked = null; void refresh(id); }
    } else if (frame.event.success === true && ['set_model', 'cycle_model', 'set_thinking_level', 'cycle_thinking_level'].includes(frame.event.command)) {
      markStale(id, entry);
    }
  });
  function captureSendIntent(id) {
    const record = store.get(id), initialEntry = entryFor(id);
    const epoch = backendEpoch();
    const cachedDraft = drafts.get(id);
    const draft = draftFor(id) || (cachedDraft?.epoch === epoch ? cachedDraft : null);
    const scopeOf = currentRecord => JSON.stringify([id, ...['projectId', 'workspaceId', 'workspaceEpoch'].map(key => currentRecord?.item.workspace?.[key] || currentRecord?.owner?.[key])]);
    const scope = scopeOf(record);
    const selection = initialEntry?.selection || 0, draftSelection = draft?.selection;
    // History has a known session ID. An unsent project draft gets its first
    // ID from the ready snapshot of the exact same reserved runtime.
    const firstBinding = record?.item.projectDraft === true && record.item.provisional === true
      && !record.item.hasHistory && !record.item.nativeSessionId;
    const resuming = ['starting', 'ready'].includes(record?.item.lifecycle) && initialEntry?.owner.sessionId === null
      && (record.item.nativeSessionId || firstBinding) && !selection && !initialEntry.intent
      ? { ...initialEntry.owner, sessionId: record.item.nativeSessionId } : null;
    let bound = initialEntry, confirmedToken = null;
    const matches = owner => {
      const currentRecord = store.get(id), entry = entryFor(id);
      const resumed = resuming && bound === initialEntry && currentRecord === record
        && currentRecord.item.lifecycle === 'ready' && currentRecord.item.nativeSessionId === owner?.sessionId
        && same(firstBinding ? { ...resuming, sessionId: currentRecord.item.nativeSessionId } : resuming, owner)
        && !initialEntry.selection && !initialEntry.intent;
      return alive && backendEpoch() === epoch && owner?.sessionId && same(currentRecord?.owner, owner)
        && scopeOf(currentRecord) === scope
        && entry && (!bound || entry === bound || resumed) && entry.selection === selection
        && (!draft || drafts.get(id) === draft && draft.selection === draftSelection);
    };
    const confirmed = owner => matches(owner) && bound && !bound.blocked && !bound.value.pending && !bound.writeTail
      && bound.value.readStatus === 'success' && bound.confirmedIntent === bound.intent && bound.token === confirmedToken;
    return {
      current: confirmed,
      async confirm(owner) {
        if (!matches(owner)) return false;
        bound = entryFor(id);
        if (bound.blocked) return false;
        if (draft && (!draft.owner || !same(draft.owner, owner))) draft.owner = { ...owner };
        const confirmedForOwner = draft && draft.confirmedOwner && same(draft.confirmedOwner, owner) && draft.confirmedSelection === draft.selection;
        const ownsDraft = draft && same(draft.owner, owner) && !selection && !confirmedForOwner && scopeOf(draft.record) === scope;
        const preferred = ownsDraft && (draft.selected || draft.value.modelOverride) ? draft.value.model : null;
        if (ownsDraft && (draft.selected || draft.value.modelOverride) && !preferred) return false;
        const explicitThinking = ownsDraft ? draft.thinkingChoice : null;
        const level = ownsDraft ? explicitThinking ?? draft.value.preferredThinking : null;
        const requested = bound.requested;
        const modelMatches = model => !model || bound.value.model?.providerId === model.providerId && bound.value.model?.modelId === model.modelId;
        if (bound.confirmedIntent !== bound.intent || bound.value.readStatus !== 'success' || bound.value.pending || bound.writeTail) {
          if (!await refresh(id) || !matches(owner)) return false;
        }
        if (preferred && !modelMatches(preferred)) {
          if (!await mutate(id, { type: 'set_model', provider: preferred.providerId, modelId: preferred.modelId }) || !matches(owner)) return false;
        }
        if (requested && (requested.type === 'set_model'
          ? !modelMatches({ providerId: requested.provider, modelId: requested.modelId }) : bound.value.thinkingLevel !== requested.level)) {
          if (!await mutate(id, requested) || !matches(owner)) return false;
        }
        if (explicitThinking && !bound.value.levels?.includes(explicitThinking)) {
          bound.value.notice = '实际会话不支持草稿选择的思考等级，请重新选择；消息尚未发送。';
          notify(id);
          return false;
        }
        if (level && bound.value.levels?.includes(level) && bound.value.thinkingLevel !== level) {
          if (!await mutate(id, { type: 'set_thinking_level', level }) || !matches(owner)) return false;
        }
        confirmedToken = bound.token;
        if (ownsDraft) { draft.confirmedOwner = { ...owner }; draft.confirmedSelection = draft.selection; }
        return confirmed(owner);
      },
    };
  }
  return {
    get(id) {
      if (!alive) return null;
      const entry = entryFor(id) || draftFor(id);
      if (!entry) return null;
      const notice = entry.platformUnsupported ? uiText('当前平台不支持安全读取项目模型偏好，请在 Windows 端查看。',
        'This platform cannot safely read project model preferences. Use Pi GUI on Windows to view them.')
        : entry.value.notice === EMPTY_API_KEY_NOTICE ? uiText(EMPTY_API_KEY_NOTICE, EMPTY_API_KEY_NOTICE_EN) : entry.value.notice;
      return { ...entry.value, notice, writeUnconfirmed: Boolean(entry.blocked),
        initialRead: entry.value.pending && entry.intent === 0 && entry.confirmedIntent == null,
        catalogValid: entry.value.preview ? entry.valid : entry.catalogValid,
        models: [...entry.value.models], levels: entry.value.levels && [...entry.value.levels], availability: thinkingAvailability(entry.value) };
    },
    refresh,
    prepareDraft,
    captureSendIntent,
    applyDraft(id) { return captureSendIntent(id).confirm(store.get(id)?.owner); },
    invalidate,
    setModel(id, identity) {
      const model = modelIdentity(identity);
      if (!alive || !model.providerId || !model.modelId) return Promise.resolve(false);
      const entry = entryFor(id);
      if (!entry) return setDraftModel(id, model);
      const draft = drafts.get(id);
      if (draft) {
        const selected = draft.value.models.find(candidate => candidate.providerId === model.providerId && candidate.modelId === model.modelId);
        draft.selected = true;
        draft.chosenModel = model;
        if (!matchesModel(model, draft.value.model)) draft.thinkingChoice = null;
        draft.value.model = selected || { ...model, provider: model.providerId, id: model.modelId };
        draft.confirmedOwner = null;
        draft.confirmedSelection = undefined;
      }
      entry.selection++; entry.requested = { type: 'set_model', provider: model.providerId, modelId: model.modelId };
      return mutate(id, entry.requested);
    },
    setThinking(id, level) {
      const entry = alive && entryFor(id);
      if (!entry) return setDraftThinking(id, level);
      const availability = thinkingAvailability(entry.value);
      if (availability.state !== 'ready' || !availability.levels.includes(level)) return Promise.resolve(false);
      if (entry.requested?.type === 'set_model' && (entry.value.model?.providerId !== entry.requested.provider
        || entry.value.model?.modelId !== entry.requested.modelId)) return Promise.resolve(false);
      const command = { type: 'set_thinking_level', level };
      const draft = drafts.get(id);
      if (draft) {
        draft.value.preferredThinking = level;
        draft.thinkingChoice = null;
        draft.confirmedOwner = null;
        draft.confirmedSelection = undefined;
      }
      entry.selection++;
      if (entry.requested?.type !== 'set_model') entry.requested = command;
      return mutate(id, command);
    },
    dispose() { alive = false; unsubscribe(); globalThis.document?.removeEventListener('pi-gui:model-catalog-change', catalogChanged); for (const entry of entries.values()) retire(entry); entries.clear(); drafts.clear(); },
  };
}
