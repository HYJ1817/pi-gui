/* Project Pi is an existing composer, never an independent submit target.
 * Keep the native IDs and ownership proof here, outside the displayed rows. */
import { S } from './state.js';
import { getRuntimeTransport, runtimeStore } from './runtime-state.js';
import { getClassicExecutionTimeline, getRuntimeExecutionTimeline } from './execution-timeline-state.js';
import { modelIdentity, modelCapability } from './model-capabilities.js';
import { modelRates } from './runtime-models.js';
import { thinkingAvailability } from './thinking-availability.js';
import { pickerProviderEnabled } from './provider-management/picker-visibility.js';
import { uiText as t } from './ui-language.js';

const agent = 'pi-runtime';
const permission = 'project';
const empty = () => ({ providers: [], agents: [], models: [] });
const label = value => typeof value === 'string'
  ? value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 300) : '';
const key = model => {
  const { providerId, modelId } = modelIdentity(model);
  return providerId && modelId ? JSON.stringify([providerId, modelId]) : null;
};

async function bounded(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

function levelsFor(model, data) {
  // Pi RPC reports levels only for the currently bound model. Only an
  // unsent draft can offer per-model SDK previews, confirmed on first send.
  if (!data.preview && key(model) !== key(data.model)) return [];
  const availability = thinkingAvailability(data.preview
    ? { model, levels: model.previewThinkingLevels || [] } : data);
  return availability.state === 'ready' ? availability.levels : [];
}

function capabilities(bound, data, registry) {
  const { owner, branchEpoch, scope } = bound;
  const unknown = t('未知', 'Unknown');
  const details = [
    data?.preview ? t('草稿预览，首次发送前由 Pi 确认', 'Draft preview, confirmed by Pi before first send')
      : (scope.conversationId ? 'Runtime' : 'Classic') + ' · ' + (label(owner?.runtimeId) || unknown),
    t('项目会话 ', 'Project session ') + (label(data?.sessionName) || label(owner?.sessionId)
      || (data?.preview ? t('尚未启动', 'Not started') : unknown)),
    t('工作目录 ', 'Working directory ') + scope.workspace.cwd,
    t('沿用项目 Pi 的权限和审批，具体写权限未知', 'Uses project Pi permissions and approvals. Write access unknown.'),
  ];
  const current = modelIdentity(data?.model);
  if (current.providerId && current.modelId) {
    const prefix = data.preview ? t('草稿模型 ', 'Draft model ') : data.readStatus === 'success' && !data.pending
      ? t('当前模型 ', 'Current model ') : t('上次读取的模型 ', 'Last known model ');
    details.push(prefix + current.providerId + '/' + current.modelId);
    if (!data.preview) details.push(t('其他模型的推理档位切换后确认', 'Other reasoning levels are confirmed after switching models'));
  }
  // Execution history is evidence of use, not a list of enabled tools.
  const snapshot = !owner?.sessionId || !Number.isSafeInteger(branchEpoch) ? null
    : scope.conversationId ? getRuntimeExecutionTimeline(owner) : getClassicExecutionTimeline();
  const tools = snapshot && snapshot.scope?.branchEpoch === branchEpoch
    ? [...new Set(snapshot.items.map(item => label(item.toolName)).filter(Boolean))].slice(-8) : [];
  details.push(t('可用工具未知', 'Available tools unknown'));
  if (tools.length) details.push(t('本分支使用过 ', 'Used on this branch ') + tools.join(', '));
  const loaded = registry?.ok && registry.piReachable && Array.isArray(registry.extensions)
    ? registry.extensions.filter(ext => ext?.state?.loaded === true).map(ext => label(ext.displayName || ext.name)).filter(Boolean) : [];
  details.push(loaded.length
    ? t('已确认加载的扩展 ', 'Confirmed loaded extensions ') + loaded.slice(0, 8).join(', ') + (loaded.length > 8 ? '…' : '')
    : t('已加载扩展未知', 'Loaded extensions unknown'));
  return details;
}

function selectable(data) {
  return Boolean(data?.catalogValid && !data.pending && !data.preparing && !data.writeUnconfirmed
    && (data.preview || data.readStatus === 'success'));
}

function projectCatalog(bound, data, registry, remember) {
  const providers = new Map(), models = [], seen = new Set();
  const available = selectable(data);
  const listed = data?.catalogValid ? data.models : [];
  // Like the project picker, show a confirmed current model even if Pi no
  // longer lists it. Returning to it does not require issuing set_model.
  const candidates = data?.model ? [data.model, ...listed] : listed;
  for (const model of candidates) {
    const identity = key(model);
    if (!identity || seen.has(identity)) continue;
    seen.add(identity);
    const { providerId, modelId } = modelIdentity(model);
    if (!pickerProviderEnabled(providerId)) continue;
    const provider = 'project-' + providerId;
    let source = providers.get(provider);
    if (!source) {
      source = { id: provider, name: providerId + t(' · 项目 Pi', ' · Project Pi'), enabled: true,
        available, account: 'unknown', version: null, reason: available ? '' : 'model_unavailable',
        modelCount: 0, capabilities: [t('项目会话', 'Project session')] };
      providers.set(provider, source);
    }
    source.modelCount++;
    const row = { provider, agent, id: modelId, name: label(model.name) || modelId,
      reasoning: levelsFor(model, data), tools: [], contextWindow: modelCapability(model).contextWindow,
      cost: modelRates(model.cost), available, permission };
    models.push(row);
    if (available) remember(row, model);
  }
  const ready = available && models.length > 0;
  const executor = { id: agent, name: t('项目 Pi', 'Project Pi'), enabled: true,
    available: ready, account: 'unknown', version: null, reason: ready ? '' : 'model_unavailable',
    modelCount: data?.catalogValid ? models.length : null, capabilities: capabilities(bound, data, registry) };
  if (models.some(row => row.cost)) executor.capabilities.push(t('目录费率按百万 token 计', 'Catalog rates per million tokens'));
  if (!providers.size) providers.set('project-pi-runtime', { ...executor, id: 'project-pi-runtime' });
  return { providers: [...providers.values()], agents: [executor], models };
}

export function createProjectPi({ capture, runtime, canSelectRuntime, classic, readExtensions, returnToPi }) {
  let revision = 0, selecting = false;
  const issued = new WeakMap();

  function session(bound) {
    const { owner, scope: { conversationId: id } } = bound;
    if (!bound.current()) return null;
    if (id) {
      const transport = getRuntimeTransport();
      const item = runtimeStore.get(id)?.item;
      if (!transport.online || transport.recovering || !canSelectRuntime(id)) return null;
      if (owner ? !owner.sessionId || owner.conversationId !== id || !Number.isSafeInteger(bound.branchEpoch)
        || item?.nativeSessionId && item.nativeSessionId !== owner.sessionId
        : !item?.projectDraft || !item.provisional) return null;
      const data = runtime.get(id);
      return data && Boolean(data.preview) === !owner ? data : null;
    }
    if (S.bridgeState !== 'ready' || !S.transportOnline || S.transportRecovering || S.syncPending
      || S.stopping || S.submitting || S.manualCompaction || S.fallbackActive || !owner?.sessionId
      || owner.runtimeId !== S.bridgeInstance || Number(owner.runtimeGeneration) !== S.bridgeRun
      || owner.sessionId !== S.state?.sessionId || owner.conversationId !== 'classic-chat'
      || runtimeStore.backendInstance() && owner.backendInstance !== runtimeStore.backendInstance()) return null;
    const models = classic.catalog();
    return { models: models || [], catalogValid: Array.isArray(models), model: S.state.model,
      sessionName: S.state.sessionName, levels: S.thinkingLevels, thinkingLevel: S.state.thinkingLevel,
      pending: S.modelSwitchPending, writeUnconfirmed: S.modelWriteUnconfirmed, readStatus: S.thinkingReadStatus };
  }

  async function catalog() {
    const version = ++revision;
    const bound = capture();
    if (!bound) return empty();
    const id = bound.scope.conversationId;
    const epoch = getRuntimeTransport().epoch;
    const current = () => version === revision && bound.current() && epoch === getRuntimeTransport().epoch;
    let data = session(bound), registry;
    if (data && !data.writeUnconfirmed) {
      try {
        if (data.preview) await runtime.prepareDraft(id);
        else if (id && (!data.catalogValid || data.readStatus !== 'success')) await runtime.refresh(id);
        else if (!id && !data.catalogValid) await bounded(classic.refreshModelCatalog(), 4000);
      } catch { /* Only a successfully read catalog can be used below. */ }
      if (!current()) return empty();
      if (bound.owner?.sessionId && session(bound)) {
        try { registry = await bounded(readExtensions(), 3000); } catch { /* Optional evidence stays unknown. */ }
      }
    }
    if (!current()) return empty();
    data = session(bound);
    return projectCatalog(bound, data, data && registry, (row, model) => {
      issued.set(row, { version, epoch, branch: bound.branch, generation: bound.generation,
        model, original: key(data.model) });
    });
  }

  // One read of the native catalog per menu refresh. Never keep this
  // snapshot through an await or use a menu check to authorize a write.
  function eligibility(bound = capture()) {
    const data = bound && session(bound);
    if (!selectable(data)) return () => false;
    const models = new Set(data.models);
    const original = key(data.model);
    const epoch = getRuntimeTransport().epoch;
    return row => {
      const proof = issued.get(row);
      if (!proof || revision !== proof.version || epoch !== proof.epoch || original !== proof.original ||
          bound.branch !== proof.branch || bound.generation !== proof.generation ||
          data.model !== proof.model && !models.has(proof.model)) return false;
      const { providerId, modelId } = modelIdentity(proof.model);
      return row.agent === agent && row.permission === permission && row.available === true &&
        row.provider === 'project-' + providerId && row.id === modelId && pickerProviderEnabled(providerId);
    };
  }

  async function select(row, reasoning = 'default', currentVisit = () => true) {
    const bound = capture();
    if (selecting || !currentVisit() || !eligibility(bound)(row)) return false;
    const proof = issued.get(row);
    const { providerId, modelId } = modelIdentity(proof.model);
    const id = bound.scope.conversationId;
    const read = () => currentVisit() && revision === proof.version && getRuntimeTransport().epoch === proof.epoch
      && pickerProviderEnabled(providerId) ? session(bound) : null;
    const before = read();
    if (!selectable(before)) return false;
    const explicit = reasoning !== 'default';
    if (explicit && !levelsFor(proof.model, before).includes(reasoning)) return false;
    selecting = true;
    try {
      const target = key(proof.model);
      if (before.preview || target !== proof.original) {
        const ok = id ? await runtime.setModel(id, { providerId, modelId }) : await bounded(classic.setModel(providerId, modelId), 15000);
        if (ok !== true) return false;
      }
      let confirmed = read();
      if (!selectable(confirmed) || key(confirmed.model) !== target) return false;
      if (explicit) {
        if (!levelsFor(confirmed.model, confirmed).includes(reasoning)) return false;
        if (confirmed.preview || confirmed.thinkingLevel !== reasoning) {
          const ok = id ? await runtime.setThinking(id, reasoning) : await bounded(classic.setThinkingLevel(reasoning), 15000);
          if (ok !== true) return false;
          confirmed = read();
          if (!selectable(confirmed) || key(confirmed.model) !== target || confirmed.thinkingLevel !== reasoning) return false;
        }
      }
      if (!currentVisit()) return false;
      returnToPi();
      return true;
    } catch {
      return false;
    } finally {
      selecting = false;
    }
  }

  return { catalog, select, eligibility };
}
