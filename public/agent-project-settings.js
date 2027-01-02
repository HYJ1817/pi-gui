import { fetchDraftModelOptions, sendCommand, runtimeSessionAction } from './api.js';
import { S } from './state.js';
import { getRuntimeTransport, ownerIdentity } from './runtime-state.js';
import { modelIdentity } from './model-capabilities.js';
import { isThinkingLevel, thinkingAvailability } from './thinking-availability.js';

// Settings reads must not replace the composer's pending model switch, apply
// a late get_state to a different session, or populate its selectable catalog.
const prefix = 'agent-settings-';
const readers = new Map();
export function acceptProjectSettingsResponse(event) {
  if (!event.id?.startsWith?.(prefix)) return false;
  if (!event._replay) readers.get(event.id)?.(event);
  return true;
}

async function readClassic(type, owner, signal) {
  const id = prefix + crypto.randomUUID();
  const { promise, resolve } = Promise.withResolvers();
  const cancel = () => resolve(null);
  readers.set(id, event => resolve(event.success && event.command === type &&
    ownerIdentity(event.legacyOwner) === ownerIdentity(owner) ? event.data : null));
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (!(await sendCommand({ type, id }, { signal, notify: false })).ok) return null;
    return await promise;
  } finally {
    readers.delete(id);
    signal.removeEventListener('abort', cancel);
  }
}

export async function readProjectSettings({ conversationId: id, workspace }, owner, runtime, dormant = false) {
  const { epoch } = getRuntimeTransport();
  function ready() {
    const transport = getRuntimeTransport();
    if (!transport.online || transport.recovering || transport.epoch !== epoch) return false;
    if (id) {
      if (dormant) return !owner;
      const data = runtime.get(id);
      return data && !data.writeUnconfirmed && (!data.pending || data.initialRead) && (owner
        ? !data.preview && owner.sessionId && owner.conversationId === id : data.preview);
    }
    return S.transportOnline && !S.transportRecovering && S.bridgeState === 'ready' && !S.syncPending &&
      !S.modelSwitchPending && !S.modelWriteUnconfirmed && owner?.sessionId && owner.sessionId === S.state?.sessionId &&
      owner.runtimeId === S.bridgeInstance && Number(owner.runtimeGeneration) === S.bridgeRun;
  }
  if (!ready()) return null;
  const signal = AbortSignal.timeout(10000);
  if (dormant) {
    const { workspaceId, workspaceEpoch } = workspace;
    const scope = { conversationId: id, workspaceId, workspaceEpoch, owner: null };
    const result = await fetchDraftModelOptions(scope, { signal });
    if (!ready() || !result?.ok || !Array.isArray(result.models) ||
        !Object.keys(scope).every(key => result.scope?.[key] === scope[key])) return null;
    const model = result.defaultModel;
    const { providerId, modelId } = modelIdentity(model);
    const listed = result.models.find(item => modelId && providerId &&
      modelIdentity(item).providerId === providerId && modelIdentity(item).modelId === modelId);
    return { preview: true, dormant: true, catalogValid: true, models: result.models, model: listed,
      configurationIssue: result.configurationIssue, notice: result.notice,
      levels: thinkingAvailability({ model: listed, levels: listed?.previewThinkingLevels }).levels,
      thinkingLevel: listed && isThinkingLevel(result.thinkingLevel) ? result.thinkingLevel : null };
  }
  if (!owner) {
    // A draft has no Pi process. Preserve explicit local choices and re-read
    // the project preferences without starting a session.
    const loaded = await runtime.prepareDraft(id, { force: true });
    if (!ready()) return null;
    const draft = runtime.get(id);
    return loaded ? draft : { notice: draft.notice };
  }
  async function read(type) {
    if (!id) return readClassic(type, owner, signal);
    const result = await runtimeSessionAction({ action: 'read', owner, command: { type } }, { signal });
    return result.ok ? result.data : null;
  }
  const [state, thinking, catalog] = await Promise.all([
    read('get_state'), read('get_available_thinking_levels').catch(() => null),
    read('get_available_models').catch(() => null),
  ]);
  if (!ready() || !state || state.sessionId !== owner.sessionId || !Object.hasOwn(state, 'model')) return null;
  const { providerId, modelId } = modelIdentity(state.model);
  if (state.model && (!providerId || !modelId)) return null;
  const levels = Array.isArray(thinking) ? thinking : thinking?.levels;
  const available = thinkingAvailability({ model: state.model, levels });
  const models = Array.isArray(catalog) ? catalog : catalog?.models;
  return { readStatus: 'success', model: state.model,
    thinkingLevel: modelId && isThinkingLevel(state.thinkingLevel) ? state.thinkingLevel : null,
    levels: Array.isArray(levels) && available.state !== 'invalid' ? available.levels : null,
    catalogValid: Array.isArray(models), models };
}
