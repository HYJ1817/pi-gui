import { EDITABLE_MODEL_FIELDS, PROVIDER_API_TYPES, PROVIDER_CATALOG, isNativeOAuthMetadataDraft, isProviderId, isRecord, providerFailure, validateConnection, validateModelValues, validateProviderHeaders, projectProviderHeaders, PROVIDER_HEADER_NAMES } from '../public/provider-management/contract.js';

export const own = (record, key) => record && Object.hasOwn(record, key) ? record[key] : undefined;
const presetTargets = new Map(PROVIDER_CATALOG.filter(item => item.connection).map(item => [item.id, item.connection]));
const fallbackNativeIds = new Set(['openai','anthropic','google','deepseek','openrouter']);
export const isBuiltinProvider = (id, evidence) => evidence?.builtIn ?? fallbackNativeIds.has(id);
const safeProviderFields = new Set(['name','baseUrl','api','models','modelOverrides','headers']);
const targetNeutralProviderFields = new Set(['name','modelOverrides']);
const safeModelFields = new Set(['id','name','api','reasoning','input','contextWindow','maxTokens','cost','capabilities','thinkingLevelMap']);
const safeOverrideFields = new Set(EDITABLE_MODEL_FIELDS);
const unsupportedModelFlags = new Set(['toolCalling','streaming','textInput','imageInput','reasoning']);

// Pi requires a configured API-key method even for an unauthenticated local
// server. This fixed compatibility value has no authority or secret material.
export const LOCAL_NO_AUTH_KEY = 'pi-gui-local-no-auth';
const literalLoopback = baseUrl => {
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl).hostname); } catch { return false; }
};
export const localNoAuthConfig = (config, meta) => meta?.localNoAuth === true &&
  config?.apiKey === LOCAL_NO_AUTH_KEY && literalLoopback(config?.baseUrl);

export function targetChanged(previous, next) {
  if (!previous) return false;
  try {
    const old = validateConnection({ baseUrl: previous.baseUrl, api: previous.api ?? 'openai-completions' });
    return old.baseUrl !== next.baseUrl || old.api !== next.api;
  } catch { return true; }
}

function onlyKnownFields(value, allowed) {
  return isRecord(value) && Object.keys(value).every(key => allowed.has(key));
}
function safeModelWithoutAuthentication(model, allowed) {
  return onlyKnownFields(model, allowed) &&
    (!Object.hasOwn(model, 'capabilities') || onlyKnownFields(model.capabilities, unsupportedModelFlags));
}
function safeExistingHeaders(previous) {
  if (!Object.hasOwn(previous ?? {}, 'headers')) return true;
  try { validateProviderHeaders(previous.headers); return true; } catch { return false; }
}

// Only replace editable client metadata; opaque credential/extension headers
// from an imported Pi configuration stay on their original target.
function applyHeaders(next, headers) {
  if (headers === undefined) return;
  const existing = next.headers;
  if (existing !== undefined && !isRecord(existing)) providerFailure('config_invalid');
  const editable = projectProviderHeaders(existing);
  const replacement = validateProviderHeaders(headers);
  const opaque = Object.fromEntries(Object.entries(existing ?? {}).filter(([key]) => {
    const name = PROVIDER_HEADER_NAMES.find(item => item.toLowerCase() === key.toLowerCase());
    return !name || !Object.hasOwn(editable, name) && !Object.hasOwn(replacement, name);
  }));
  const merged = { ...opaque, ...replacement };
  if (Object.keys(merged).length) next.headers = merged;
  else delete next.headers;
}

export function guardExistingTarget(providerId, previous, next, credential) {
  if (previous?.api != null && !PROVIDER_API_TYPES.includes(previous.api)) providerFailure('unsupported');
  if (!targetChanged(previous, next)) return;
  if (!onlyKnownFields(previous, safeProviderFields) || !safeExistingHeaders(previous) || credential?.present !== false || credential?.builtIn !== false ||
    (Object.hasOwn(previous,'models') && (!Array.isArray(previous.models) || previous.models.some(model => !safeModelWithoutAuthentication(model, safeModelFields)))) ||
    (Object.hasOwn(previous,'modelOverrides') && (!isRecord(previous.modelOverrides) || Object.values(previous.modelOverrides).some(model => !safeModelWithoutAuthentication(model, safeOverrideFields))))) {
    providerFailure('credential_target_conflict');
  }
}

export function guardNativeCredentialTarget({ config, metadata }, draft, credential, action) {
  const existing = own(config.providers, draft.providerId);
  const previous = localNoAuthConfig(existing, own(metadata.services, draft.providerId)) ? { ...existing } : existing;
  if (previous !== existing) delete previous.apiKey;
  if (credential?.builtIn !== false || own(metadata.services, draft.providerId)?.kind === 'builtin') providerFailure('unsupported');
  if (action === 'clear-native') return;
  /* 原生 Key 持久化只交付给 HTTPS 或本机回环明文目标：远程 HTTP 上 Key 以明文
   * 经过不受控网络，回环明文不离开本机。URL 构造器已把协议归一化为小写。
   * 非回环明文 HTTP 不是"端点更换冲突"，用独立错误码报告，界面不引导复制/清除。 */
  const transportOk = (() => {
    try {
      const parsed = new URL(draft.connection.baseUrl);
      if (parsed.protocol === 'https:') return true;
      return parsed.protocol === 'http:' && literalLoopback(draft.connection.baseUrl);
    } catch { return false; }
  })();
  if (!transportOk) providerFailure('credential_transport_unsupported');
  if (previous && (
      !onlyKnownFields(previous, safeProviderFields) || !safeExistingHeaders(previous) ||
      (Object.hasOwn(previous, 'models') && (!Array.isArray(previous.models) || previous.models.some(model =>
        !safeModelWithoutAuthentication(model, safeModelFields) || (model.api && model.api !== draft.connection.api)))) ||
      (Object.hasOwn(previous, 'modelOverrides') && (!isRecord(previous.modelOverrides) ||
        Object.values(previous.modelOverrides).some(model => !safeModelWithoutAuthentication(model, safeOverrideFields)))))) {
    providerFailure('credential_target_conflict');
  }
}

function checkNewId(credential, { preset = false, legacy = false } = {}) {
  // The legacy route has always used 409 for an unproven empty slot and
  // 422 for an unknown identity. Management distinguishes both from occupancy.
  if (credential?.present !== false) {
    providerFailure(legacy || credential?.present === true ? 'credential_conflict' : 'credential_unavailable');
  }
  if (preset) return;
  if (credential.builtIn === true) providerFailure('credential_target_conflict');
  if (credential.builtIn !== false) providerFailure(legacy ? 'unsupported' : 'credential_unavailable');
}

export function applyLegacyProvider(snapshot, providerId, next, credential) {
  const previous = own(snapshot.config.providers, providerId);
  if (next.baseUrl.startsWith('http:') && next.apiKey && next.apiKey !== previous?.apiKey) providerFailure('credential_target_conflict');
  if (previous !== undefined && !isRecord(previous)) providerFailure('config_invalid');
  if (previous) guardExistingTarget(providerId, previous, next, credential);
  else {
    const preset = presetTargets.get(providerId);
    checkNewId(credential, { preset: preset && !targetChanged(preset, next), legacy: true });
  }
  const previousModels = Array.isArray(previous?.models) ? previous.models : [];
  if ((Object.hasOwn(previous ?? {}, 'models') && !Array.isArray(previous.models)) ||
      previousModels.some(model => !isRecord(model) || typeof model.id !== 'string') ||
      new Set(previousModels.map(model => model.id)).size !== previousModels.length) providerFailure('config_invalid');
  const existing = new Map(previousModels.map(model => [model.id, model]));
  const models = next.models.map(model => {
    const old = existing.get(model.id);
    if (model.capabilities && Object.hasOwn(old ?? {}, 'capabilities') && !isRecord(old.capabilities)) providerFailure('config_invalid');
    const merged = editModel(old, { set: model });
    if (model.capabilities && old?.capabilities) merged.capabilities = { ...old.capabilities, ...model.capabilities };
    return merged;
  });
  const merged = { ...previous, ...next, models };
  if (Object.hasOwn(next, 'headers')) {
    if (previous && Object.hasOwn(previous, 'headers')) merged.headers = previous.headers;
    applyHeaders(merged, next.headers);
  }
  if (previous && !targetChanged(previous, next)) preserveTarget(merged, previous);
  snapshot.config.providers[providerId] = merged;
  snapshot.metadata.syncRequired = true;
  return snapshot.config.providers[providerId];
}

function editModel(model, patch) {
  const next = { ...model, ...patch.set };
  for (const field of patch.unsetFields ?? []) delete next[field];
  if ((patch.set?.contextWindow !== undefined || patch.set?.maxTokens !== undefined) &&
      Number.isSafeInteger(next.contextWindow) && Number.isSafeInteger(next.maxTokens) && next.maxTokens > next.contextWindow) {
    providerFailure('invalid_request', 'modelPatches');
  }
  return next;
}

function preserveTarget(next, previous) {
  for (const field of ['baseUrl','api']) {
    if (Object.hasOwn(previous,field)) next[field] = previous[field];
    else delete next[field];
  }
}

function editableClone(model) {
  if (!isRecord(model) || typeof model.id !== 'string') return null;
  const next = { id: model.id };
  for (const field of EDITABLE_MODEL_FIELDS) {
    if (!Object.hasOwn(model, field)) continue;
    try { validateModelValues({ [field]: model[field] }); next[field] = model[field]; }
    catch { /* Existing unsupported values are preserved on the source only. */ }
  }
  return next;
}

export function removeProviderRecord({ config, metadata }, providerId, { builtin = false, credential } = {}) {
  if (!isProviderId(providerId) || (!Object.hasOwn(config.providers, providerId) && !Object.hasOwn(metadata.services, providerId))) providerFailure('not_found');
  if (builtin) {
    metadata.services[providerId] = { ...own(metadata.services, providerId), providerId, kind: 'builtin', enabled: false };
  } else {
    const previous = own(config.providers, providerId);
    if (previous !== undefined && credential?.builtIn !== false &&
        (!onlyKnownFields(previous, targetNeutralProviderFields) ||
          (Object.hasOwn(previous, 'modelOverrides') && (!isRecord(previous.modelOverrides) ||
            Object.values(previous.modelOverrides).some(model => !safeModelWithoutAuthentication(model, safeOverrideFields)))))) {
      // Removing an Endpoint or an unclassified override can restore a
      // different native target while leaving its credential or env slot live.
      providerFailure('credential_target_conflict');
    }
    delete config.providers[providerId];
    delete metadata.services[providerId];
  }
  metadata.syncRequired = true;
}

function applyBuiltin(config, metadata, draft) {
  const previous = own(config.providers, draft.providerId);
  if (previous !== undefined && !isRecord(previous)) providerFailure('config_invalid');
  if (!draft.modelPatches.length) return;
  if (!previous?.modelOverrides && draft.confirmBuiltinOverride !== true) providerFailure('invalid_request', 'confirmBuiltinOverride');
  if (Object.hasOwn(previous ?? {}, 'modelOverrides') && !isRecord(previous.modelOverrides)) providerFailure('config_invalid');
  const overrides = { ...previous?.modelOverrides };
  const owned = { ...metadata.ownedOverrides };
  for (const patch of draft.modelPatches) {
    const old = own(overrides, patch.modelId);
    if (old !== undefined && !isRecord(old)) providerFailure('config_invalid');
    const oldOwned = own(owned, patch.modelId) ?? {};
    const model = patch.operation === 'remove' ? { ...old } : editModel(old, patch);
    const nextOwned = { ...oldOwned };
    if (patch.operation === 'remove') {
      for (const field of EDITABLE_MODEL_FIELDS) {
        if (Object.hasOwn(oldOwned, field) && JSON.stringify(oldOwned[field]) === JSON.stringify(model[field])) delete model[field];
      }
      delete owned[patch.modelId];
    } else {
      for (const field of patch.unsetFields ?? []) delete nextOwned[field];
      Object.assign(nextOwned, patch.set);
      owned[patch.modelId] = nextOwned;
    }
    if (Object.keys(model).length) overrides[patch.modelId] = model;
    else delete overrides[patch.modelId];
  }
  if (previous || Object.keys(overrides).length) config.providers[draft.providerId] = { ...previous, modelOverrides: overrides };
  metadata.ownedOverrides = owned;
}

export function applyProviderCommit(snapshot, request, draft, credential) {
  const { config, metadata } = snapshot;
  const id = draft?.providerId ?? request.serviceId;
  const previous = own(config.providers, id);
  const previousMeta = own(metadata.services, id);
  // A compatibility grant for a credential-free HTTP directory is not an
  // authorization to publish an env key for Pi's later inference requests.
  if (draft?.connection?.baseUrl?.startsWith('http:') && (request.credentialAction?.type === 'env' || draft.piRegistrationReference)) {
    providerFailure('credential_target_conflict');
  }
  const exists = previous !== undefined || previousMeta !== undefined;
  const builtin = isBuiltinProvider(id, credential) || previousMeta?.kind === 'builtin';
  if (request.action === 'delete') {
    removeProviderRecord(snapshot, id, { builtin, credential });
  } else if (request.action === 'disable' || request.action === 'enable') {
    /* P6：enable 与 disable 对称——OAuth/订阅服务没有可写端点草稿，停用后必须
     * 有恢复入口；两者都只改 GUI 元数据，不触碰 Pi 配置与认证。 */
    const nativeOnly = previous === undefined && credential?.present === true && credential.type === 'oauth';
    if (!exists && !nativeOnly) providerFailure('not_found');
    metadata.services[id] = { ...previousMeta, providerId: id, ...(nativeOnly ? { source: 'native-oauth' } : {}), enabled: request.action === 'enable' };
    // No Pi provider definition changes for a native account. An existing
    // marker is only a UI hint and cannot substitute for fresh OAuth proof.
    if (nativeOnly) return { ok: true, serviceId: id, saved: true, credentialSaved: null, credentialState: 'none', operationId: null,
      sync: { state: 'idle', reason: null } };
    metadata.syncRequired = true;
  } else {
    const cloning = request.action === 'clone';
    if (previous !== undefined && !isRecord(previous)) providerFailure('config_invalid');
    const action = request.credentialAction?.type ?? 'keep';
    if (cloning && (action !== 'keep' || draft.authMode !== 'none' || draft.piRegistrationReference)) providerFailure('invalid_request', 'credentialAction');

    /* A Pi-native OAuth account has no models.json endpoint to edit. The only
     * supported management mutation is GUI metadata (name, enabled state and
     * model selection/order). Require the worker's non-secret inspection to
     * prove the exact OAuth slot; never turn this draft into a fake provider.
     * This check intentionally precedes the config/metadata existence check:
     * a freshly discovered native account may have no GUI metadata row yet. */
    const nativeMetadataOnly = request.action === 'update' && isNativeOAuthMetadataDraft(draft) && action === 'keep';
    if (nativeMetadataOnly) {
      if (id !== request.serviceId) providerFailure('not_found');
      if (credential?.present !== true || credential.type !== 'oauth') providerFailure('credential_conflict');
      metadata.services[id] = { ...previousMeta, providerId: id, source: 'native-oauth', displayName: draft.displayName,
        ...(draft.catalogId ? { catalogId: draft.catalogId } : {}), enabled: draft.enabled,
        selectedModelIds: draft.selectedModelIds, modelOrder: draft.modelOrder,
        kind: previousMeta?.kind ?? (credential.builtIn === true ? 'builtin' : 'custom') };
      return { ok: true, serviceId: id, saved: true, credentialSaved: null, credentialState: 'none', operationId: null,
        sync: { state: 'idle', reason: null } };
    }

    if (request.action === 'update' && (!exists || id !== request.serviceId)) providerFailure('not_found');
    if (request.action !== 'update' && exists) providerFailure('provider_exists');

    const service = { ...previousMeta, providerId: id, displayName: draft.displayName,
      ...(draft.catalogId ? { catalogId: draft.catalogId } : {}), enabled: draft.enabled,
      selectedModelIds: draft.selectedModelIds, modelOrder: draft.modelOrder, kind: builtin ? 'builtin' : 'custom' };
    if (draft.connection.modelsUrl) service.modelsUrl = draft.connection.modelsUrl;
    else delete service.modelsUrl;
    if (builtin) {
      // A built-in ID is reserved even if there is no configured service row.
      // Treat this like any other occupied destination, never as an override.
      if (cloning) providerFailure('provider_exists');
      if (draft.piRegistrationReference) providerFailure('unsupported');
      /* P6：内置供应商的环境变量引用与旧入口一致地允许写入——目录卡片预填的
       * $NAME 引用必须有落盘路径，否则「添加内置 API Key 供应商」的主流程
       * 在管理界面里无法保存。原生化（apply-staged/clear-native）仍不开放：
       * 内置 Endpoint 没有 SDK 证据能精确证明目标。 */
      if (!['keep', 'env', 'none'].includes(action)) providerFailure('unsupported');
      if (previous?.baseUrl) {
        guardExistingTarget(id, previous, draft.connection, credential);
        /* FIX-05：内置服务不能在原地改端点（换端点必须复制为新标识）。即使旧记录
         * 干净、guardExistingTarget 放行，也必须显式拒绝，不能静默忽略请求后
         * 返回 saved:true。名称/模型/环境变量引用在同一目标上不受影响。 */
        if (targetChanged(previous, draft.connection)) providerFailure('credential_target_conflict');
      } else if (previous) {
        /* 只有模型覆盖、没有端点字段的内置记录：它的有效目标就是目录预设。
         * 与预设比较，避免把「同目标改名/换环境变量引用」误判为改端点；
         * 预设未知时保守拒绝。 */
        const preset = presetTargets.get(id);
        if (!preset || targetChanged(preset, draft.connection)) providerFailure('credential_target_conflict');
      }
      if (action === 'env') {
        /* 新建：与旧入口 applyLegacyProvider 的预设分支同一约束——只允许目录
         * 预设端点，且原生凭据槽必须可证明为空（避免 env 引用与已存登录混用）。
         * 更新：目标不变已由 guardExistingTarget 保证，只替换配置内引用。 */
        if (!previous) {
          const preset = presetTargets.get(id);
          if (!preset || targetChanged(preset, draft.connection)) providerFailure('credential_target_conflict');
          checkNewId(credential, { preset: true });
          config.providers[id] = { baseUrl: preset.baseUrl, api: preset.api, models: [] };
        }
        config.providers[id] = { ...config.providers[id], apiKey: request.credentialAction.reference };
      } else if (action === 'none' && previous) {
        const next = { ...previous };
        delete next.apiKey;
        config.providers[id] = next;
      }
      if (draft.modelPatches.length && (credential?.builtIn !== true || credential.inspectionOnly)) providerFailure('unsupported');
      applyBuiltin(config, service, draft);
      if (draft.connection.headers !== undefined) {
        const next = { ...config.providers[id] };
        applyHeaders(next, draft.connection.headers);
        if (Object.keys(next).length) config.providers[id] = next;
        else delete config.providers[id];
      }
    } else {
      if (!previous) checkNewId(credential);
      else {
        // The non-secret local compatibility value must never be forwarded
        // when this service is moved to another target.
        const guarded = localNoAuthConfig(previous, previousMeta) ? { ...previous } : previous;
        if (guarded !== previous) delete guarded.apiKey;
        guardExistingTarget(id, guarded, draft.connection, credential);
      }
      if (draft.authMode === 'oauth') providerFailure('unsupported');
      const source = cloning ? own(config.providers, request.serviceId) : previous;
      if (cloning && !source && !own(metadata.services, request.serviceId)) providerFailure('not_found');
      if (Object.hasOwn(source ?? {}, 'models') && !Array.isArray(source.models)) providerFailure('config_invalid');
      const sourceModels = source?.models ?? [];
      const models = new Map(sourceModels.map(model => {
        if (!isRecord(model) || typeof model.id !== 'string') providerFailure('config_invalid');
        return [model.id, cloning ? editableClone(model) : model];
      }));
      if (models.size !== sourceModels.length) providerFailure('config_invalid');
      for (const patch of draft.modelPatches) {
        if (patch.operation === 'remove') models.delete(patch.modelId);
        else models.set(patch.modelId, editModel(models.get(patch.modelId) ?? { id: patch.modelId }, patch));
      }
      if (models.size > 3000 || draft.selectedModelIds.some(modelId => !models.has(modelId))) providerFailure('invalid_request', 'selectedModelIds');
      const next = { ...previous, baseUrl: draft.connection.baseUrl, api: draft.connection.api, models: [...models.values()] };
      applyHeaders(next, draft.connection.headers);
      if (previous && !targetChanged(previous, draft.connection)) preserveTarget(next, previous);
      if (action === 'env') next.apiKey = request.credentialAction.reference;
      if (action === 'none') delete next.apiKey;
      if (localNoAuthConfig(previous, previousMeta) && action === 'keep') delete next.apiKey;
      if (draft.authMode === 'none' && literalLoopback(draft.connection.baseUrl) && credential?.present === false && !next.apiKey) {
        next.apiKey = LOCAL_NO_AUTH_KEY;
        service.localNoAuth = true;
      } else delete service.localNoAuth;
      if (draft.piRegistrationReference) {
        if (action !== 'keep' || !['127.0.0.1','localhost','[::1]'].includes(new URL(draft.connection.baseUrl).hostname)) providerFailure('invalid_request', 'piRegistrationReference');
        next.apiKey = draft.piRegistrationReference;
        delete service.localNoAuth;
      }
      config.providers[id] = next;
    }
    // Normalize only this explicitly saved provider. Reading or saving an
    // unrelated service must never silently rewrite another provider's key.
    if (config.providers[id]?.apiKey === '') delete config.providers[id].apiKey;
    metadata.services[id] = service;
    metadata.syncRequired = true;
  }
  return { ok: true, serviceId: id, saved: true, credentialSaved: null, credentialState: 'none', operationId: null,
    sync: { state: 'pending', reason: 'runtime_sync_pending' } };
}
