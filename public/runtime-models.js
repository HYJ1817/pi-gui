/* Per-conversation model metadata, confirmed by native Pi readback. Mutating
 * commands are correlated with accepted runtime events; an HTTP write ack only
 * confirms transport. Credentials and raw response diagnostics never live here. */
import { runtimeSessionAction, fetchDraftModelOptions } from './api.js';
import { runtimeStore, onRuntimeChange } from './runtime-state.js';
import { modelIdentity, modelCapability } from './model-capabilities.js';
import { thinkingAvailability } from './thinking-availability.js';

const OWNER_KEYS = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
const same = (a, b) => Boolean(a && b && OWNER_KEYS.every(k => Object.hasOwn(a, k) && Object.hasOwn(b, k) && a[k] === b[k]));
const text = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 300) : null;
let commandSequence = 0;
const commandId = () => globalThis.crypto?.randomUUID?.() || `runtime-model-${Date.now()}-${++commandSequence}`;
function safeModel(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const identity = modelIdentity(raw);
  if (!identity.providerId || !identity.modelId) return null;
  const capability = modelCapability(raw);
  return { ...identity, provider: identity.providerId, id: identity.modelId,
    name: text(raw.name) || identity.modelId, reasoning: capability.reasoning.supported, capability };
}
const empty = () => ({ model: null, models: [], thinkingLevel: null, levels: null, readStatus: 'unconfirmed', reasoning: null, capability: null, sessionName: null, pending: false, notice: '' });

export function createRuntimeModels({ store = runtimeStore, request = runtimeSessionAction,
  draftRequest = fetchDraftModelOptions, subscribe = onRuntimeChange, onChange = () => {}, timeoutMs = 10000 } = {}) {
  const entries = new Map(), drafts = new Map(); let alive = true;
  function draftFor(id) {
    const record = store.get(id), workspace = record?.item?.workspace;
    if (record?.owner || record?.item.provisional !== true || record.item.lifecycle !== 'dormant'
      || !workspace?.workspaceId || !workspace.workspaceEpoch) return null;
    const scope = { conversationId: id, workspaceId: workspace.workspaceId, workspaceEpoch: workspace.workspaceEpoch, owner: null };
    let draft = drafts.get(id);
    if (!draft || draft.record !== record || JSON.stringify(draft.scope) !== JSON.stringify(scope)) {
      draft = { record, scope, value: { ...empty(), preview: true }, valid: false, flight: null, token: 0, selected: false };
      drafts.set(id, draft);
    }
    return draft;
  }
  function prepareDraft(id) {
    const draft = alive && draftFor(id); if (!draft) return Promise.resolve(false);
    if (draft.flight) return draft.flight;
    if (draft.valid && Date.now() - draft.loadedAt < 60000) return Promise.resolve(true);
    const token = ++draft.token;
    draft.value.preparing = true; draft.value.notice = ''; notify(id);
    const flight = (async () => {
      try {
        const result = await draftRequest(draft.scope);
        if (!alive || draftFor(id) !== draft || draft.token !== token) return false;
        if (!result?.ok || JSON.stringify(result.scope) !== JSON.stringify(draft.scope) || !Array.isArray(result.models)) return false;
        const models = result.models.map(safeModel).filter(Boolean);
        const preferred = modelIdentity(result.defaultModel);
        const selected = draft.selected ? draft.value.model : models.find(model => model.providerId === preferred.providerId && model.modelId === preferred.modelId) || null;
        draft.value = { ...draft.value, models, model: selected, preferredThinking: text(result.thinkingOverride), modelOverride: result.modelOverride === true, catalogRevision: text(result.catalogRevision) };
        draft.valid = true;
        draft.loadedAt = Date.now();
        return true;
      } catch { return false; }
      finally {
        if (alive && drafts.get(id) === draft && draft.token === token) {
          draft.value.preparing = false;
          if (!draft.valid) draft.value.notice = '未能读取模型偏好，请重新打开模型列表重试。';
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
    draft.selected = true; draft.value.model = model; draft.value.notice = ''; notify(id);
    return Promise.resolve(true);
  }
  function retire(entry) { entry.token++; entry.cancel?.(); entry.cancel = null; }
  function entryFor(id) {
    const record = store.get(id), owner = record?.owner;
    let entry = entries.get(id);
    if (!owner || !OWNER_KEYS.every(k => Object.hasOwn(owner, k) && (typeof owner[k] === 'string' || k === 'sessionId' && owner[k] === null))) {
      if (entry) { retire(entry); entries.delete(id); }
      return null;
    }
    if (!entry || !same(entry.owner, owner)) {
      if (entry) retire(entry);
      entry = { owner: { ...owner }, token: 0, value: empty(), cancel: null, waiter: null, refresh: null, catalogValid: false, catalogEpoch: 0, writeTail: null, intent: 0 };
      entries.set(id, entry);
    }
    return entry;
  }
  function current(id, entry, token) { return alive && entries.get(id) === entry && entry.token === token && same(store.get(id)?.owner, entry.owner); }
  function notify(id) { if (alive) onChange(id); }
  function begin(id, entry) { retire(entry); entry.value.pending = true; entry.value.notice = ''; notify(id); return entry.token; }
  function finish(id, entry, token, notice = '') {
    if (!current(id, entry, token)) return;
    entry.value.pending = false; entry.value.notice = notice; entry.cancel = null;
    if (!entry.blocked) entry.waiter = null;
    notify(id);
  }
  async function readback(id, entry, token, signal) {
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
    if (signal?.aborted || !current(id, entry, token)) return false;
    if (!state?.ok || !state.data || !Object.hasOwn(state.data, 'model')) return false;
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
    return true;
  }
  function refresh(id, { signal, force = false } = {}) {
    const entry = alive && !signal?.aborted && entryFor(id); if (!entry) return false;
    if (entry.blocked) return Promise.resolve(false);
    if (entry.writeTail) return entry.writeTail;
    if (!force && entry.refresh) return entry.refresh;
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
      return success;
    } catch { return false; }
    finally { clearTimeout(timer); if (intent === entry.intent || entry.blocked) finish(id, entry, token, success ? '' : 'Pi 未能确认模型操作，请重试或检查模型配置。'); }
  }
  function mutate(id, command) {
    const entry = alive && entryFor(id); if (!entry) return Promise.resolve(false);
    if (entry.blocked) return Promise.resolve(false);
    const intent = ++entry.intent, previous = entry.writeTail;
    const run = () => mutateNow(id, entry, command, intent);
    const flight = previous ? previous.then(run, run) : run();
    entry.writeTail = flight;
    void flight.then(() => { if (entry.writeTail === flight) entry.writeTail = null; });
    return flight;
  }
  function invalidate() {
    for (const entry of entries.values()) { entry.catalogValid = false; entry.catalogEpoch++; }
    for (const [id, draft] of drafts) { draft.valid = false; draft.token++; draft.flight = null; notify(id); }
  }
  const catalogChanged = () => invalidate();
  globalThis.document?.addEventListener('pi-gui:model-catalog-change', catalogChanged);
  const unsubscribe = subscribe(frame => {
    for (const [id, entry] of [...entries]) {
      if (!same(store.get(id)?.owner, entry.owner)) { retire(entry); entries.delete(id); notify(id); }
    }
    if (frame?.type !== 'runtime_event' || frame.event?.type !== 'response') return;
    const id = frame.owner?.conversationId, entry = entries.get(id), waiter = entry?.waiter;
    if (!waiter || !same(entry.owner, frame.owner) || !same(store.get(id)?.owner, frame.owner)) return;
    if (frame.event.id === waiter.id && frame.event.command === waiter.command) {
      entry.waiter = null; waiter.resolve({ success: frame.event.success === true });
      if (entry.blocked === waiter.id) { entry.blocked = null; void refresh(id); }
    }
  });
  return {
    get(id) { if (!alive) return null; const entry = entryFor(id) || draftFor(id); return entry ? { ...entry.value, writeUnconfirmed: Boolean(entry.blocked), catalogValid: entry.catalogValid, models: [...entry.value.models], levels: entry.value.levels && [...entry.value.levels], availability: thinkingAvailability(entry.value) } : null; },
    refresh,
    prepareDraft,
    async applyDraft(id) {
      const draft = drafts.get(id), record = store.get(id), workspace = record?.item.workspace;
      if (!record?.owner || draft && (draft.scope.workspaceId !== workspace?.workspaceId || draft.scope.workspaceEpoch !== workspace?.workspaceEpoch)) return false;
      const owner = { ...record.owner };
      if (!await refresh(id) || !same(store.get(id)?.owner, owner)) return false;
      const preferred = draft?.selected || draft?.value.modelOverride ? draft.value.model : null;
      const value = entryFor(id)?.value;
      if (preferred && (value?.model?.providerId !== preferred.providerId || value?.model?.modelId !== preferred.modelId)
        && !await mutate(id, { type: 'set_model', provider: preferred.providerId, modelId: preferred.modelId })) return false;
      if (!same(store.get(id)?.owner, owner)) return false;
      const level = draft?.value.preferredThinking, currentValue = entryFor(id)?.value;
      if (level && currentValue?.levels?.includes(level) && currentValue.thinkingLevel !== level) {
        return mutate(id, { type: 'set_thinking_level', level });
      }
      return true;
    },
    invalidate,
    setModel(id, identity) { const model = modelIdentity(identity); return model.providerId && model.modelId ? store.get(id)?.owner ? mutate(id, { type: 'set_model', provider: model.providerId, modelId: model.modelId }) : setDraftModel(id, model) : Promise.resolve(false); },
    setThinking(id, level) { const entry = alive && entryFor(id); const availability = entry && thinkingAvailability(entry.value); return availability?.state === 'ready' && availability.levels.includes(level) ? mutate(id, { type: 'set_thinking_level', level }) : Promise.resolve(false); },
    dispose() { alive = false; unsubscribe(); globalThis.document?.removeEventListener('pi-gui:model-catalog-change', catalogChanged); for (const entry of entries.values()) retire(entry); entries.clear(); drafts.clear(); },
  };
}
