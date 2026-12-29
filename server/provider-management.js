import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { json, readBody, parseJsonObject, sendRequestError } from './http-utils.js';
import { apiKeyState, isEnvKeyReference, publicProviderConfig } from './providers.js';
import { applyProviderCommit, guardNativeCredentialTarget, isBuiltinProvider, localNoAuthConfig, own } from './provider-config-records.js';
import { createNativeCommit } from './provider-management-commit.js';
import { createProviderManagementDiscovery } from './provider-management-discovery.js';
import { modelConfigurationIssue } from '../public/model-config-status.js';
import { EDITABLE_MODEL_FIELDS, PROVIDER_API_TYPES, PROVIDER_CATALOG, PROVIDER_MANAGEMENT_SCHEMA_VERSION, isModelId, isOpaqueId, isProviderId, isRecord,
  providerContractError, providerErrorStatus, providerFailure, providerManagementCapabilities, validateModelValues, validateProviderRequest } from '../public/provider-management/contract.js';

const routeRoot = '/api/provider-management';
const draftTtlMs = 15 * 60_000;
const limit = 32;
const digest = value => createHash('sha256').update(JSON.stringify(value, (_key, item) =>
  isRecord(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)).digest('hex');
const pendingSync = Object.freeze({ state: 'pending', reason: 'runtime_sync_pending' });
const safeText = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/u.test(v) ? v : null;

function safeOverrides(model) {
  return Object.fromEntries(EDITABLE_MODEL_FIELDS.filter(key => {
    if (!Object.hasOwn(model ?? {}, key)) return false;
    try { validateModelValues({ [key]: model[key] }); return true; } catch { return false; }
  }).map(key => [key, model[key]]));
}

function tri(value) { return typeof value === 'boolean' ? value : null; }

function projectAuth(snapshot) {
  const providers = (Array.isArray(snapshot?.providers) ? snapshot.providers : []).filter(item => isProviderId(item?.providerId)).slice(0, 300).map(item => ({
    providerId: item.providerId,
    displayName: safeText(item.displayName, 200) ?? item.providerId,
    status: ['connected','disconnected','unknown','unsupported'].includes(item.status) ? item.status : 'unknown',
    authType: ['oauth','api-key','environment'].includes(item.authType) ? item.authType : null,
    authenticated: tri(item.authenticated),
    credentialStored: tri(item.credentialStored),
    authConfigured: tri(item.authConfigured),
    remoteVerified: null,
    canLogin: item.canLogin === true,
    canLogout: item.canLogout === true,
    source: item.source === 'native-oauth' ? 'native-oauth' : null,
    models: (Array.isArray(item.models) ? item.models : []).filter(model => isModelId(model?.id)).slice(0, 3000).map(model => ({
      id: model.id, name: safeText(model.name, 200) ?? model.id,
    })),
    methods: (Array.isArray(item.methods) ? item.methods : []).filter(method => ['oauth','api-key','environment'].includes(method?.type)).slice(0, 8).map(method => ({
      type: method.type, canLogin: method.canLogin === true, isSubscription: tri(method.isSubscription),
    })),
  }));
  const piVersion = typeof snapshot?.capability?.piVersion === 'string' && /^\d+\.\d+\.\d+$/.test(snapshot.capability.piVersion) ? snapshot.capability.piVersion : null;
  return { sdkAvailable: snapshot?.capability?.sdkAvailable === true, readbackFresh: snapshot?.readbackFresh === true, piVersion, providers, flow: null };
}

function knownNative(provider) {
  return provider.source === 'native-oauth' || (provider.authType === 'oauth' && provider.credentialStored === true);
}

function unknownAuth(provider) {
  return { ...provider, status: 'unknown', authType: null, authenticated: null, credentialStored: null,
    authConfigured: null, remoteVerified: null, canLogin: false, canLogout: false,
    source: knownNative(provider) ? 'native-oauth' : null };
}

function projectService(id, config, meta, auth) {
  const safe = publicProviderConfig(config, id);
  const apiSupported = config?.api == null || PROVIDER_API_TYPES.includes(config.api);
  const safeModels = new Map(safe.models.map(model => [model.id, model]));
  const configModels = new Map((Array.isArray(config?.models) ? config.models : []).filter(m => isModelId(m?.id)).map(m => [m.id, m]));
  const nativeModels = new Map((Array.isArray(auth?.models) ? auth.models : []).filter(m => isModelId(m?.id)).map(m => [m.id, m]));
  const modelIds = new Set([...configModels.keys(), ...Object.keys(config?.modelOverrides ?? {}).filter(isModelId), ...nativeModels.keys()]);
  const models = [...modelIds].slice(0, 3000).map(modelId => {
    const local = configModels.get(modelId);
    const native = nativeModels.get(modelId);
    const overrides = { ...safeOverrides(local), ...safeOverrides(own(config?.modelOverrides, modelId)) };
    const projected = safeModels.get(modelId);
    const effectiveValues = {
      ...(native && !local ? { name: native.name } : {}), ...overrides,
      toolCalling: projected?.capability?.capabilities?.toolCalling ?? null,
      streaming: typeof local?.capabilities?.streaming === 'boolean' ? local.capabilities.streaming : null,
    };
    return { modelId, providerId: id, configSource: local ? 'configured' : native ? 'native-oauth' : 'builtin-override', effectiveValues,
      editableOverrides: overrides };
  });
  const selected = Array.isArray(meta?.selectedModelIds) ? [...new Set(meta.selectedModelIds.filter(isModelId))].slice(0, 3000) : null;
  const ordered = Array.isArray(meta?.modelOrder) ? [...new Set(meta.modelOrder.filter(isModelId))].slice(0, 3000) : selected;
  const localNoAuth = localNoAuthConfig(config, meta);
  const key = apiKeyState(localNoAuth ? undefined : config?.apiKey);
  /* 只回传环境变量**引用名**（$NAME / ${NAME}），用于编辑既有服务时原样显示。
   * 字面量 Key、!command 以及其他 apiKey 写法一律不进入投影。 */
  const envReference = key.kind === 'env' && isEnvKeyReference(config?.apiKey) ? String(config.apiKey).trim() : null;
  /* Only the fresh credential fact establishes a stored Pi slot. OAuth
   * `connected` is local metadata, never remote verification; status labels
   * and persisted GUI source hints cannot confer credential authority. */
  const stored = auth?.credentialStored === true;
  const credentialState = ['env','literal','command'].includes(key.kind) ? { state: key.ok ? 'saved' : 'none', source: key.kind } :
    { state: stored ? 'saved' : 'none',
      // Pi requires a non-secret API-key placeholder for credentialless
      // loopback providers. The accompanying GUI metadata, not the raw auth
      // row, is authoritative for that compatibility case.
      source: localNoAuth ? 'none' : stored || auth?.authType === 'oauth' ? 'pi-credential' : auth ? 'unknown' : 'none' };
  // Metadata is GUI-owned projection, not a Pi provider registration. A
  // native OAuth row therefore remains native-oauth even after its label or
  // model order has been persisted to provider-management.json.
  const nativeOAuth = config === undefined && (meta?.source === 'native-oauth' || auth?.authType === 'oauth' || auth?.source === 'native-oauth');
  // A configured built-in may inherit its endpoint while overriding only
  // headers/models. Use the same fixed catalog target as commit validation;
  // never infer a custom, malformed, protocol-changing or native-only target.
  const inherited = (isRecord(config) || config === undefined && meta?.kind === 'builtin')
    && !Object.hasOwn(config ?? {}, 'baseUrl') && !nativeOAuth
    && auth?.authType !== 'oauth' && auth?.source !== 'native-oauth' && meta?.source !== 'native-oauth'
    && (isBuiltinProvider(id) || meta?.kind === 'builtin')
    ? PROVIDER_CATALOG.find(item => item.id === id)?.connection : null;
  const connection = safe.baseUrl && apiSupported ? { baseUrl: safe.baseUrl, api: safe.api }
    : inherited && (config?.api == null || config.api === inherited.api) ? { ...inherited } : null;
  const authentication = auth ? { credentialStored: tri(auth.credentialStored), configured: tri(auth.authConfigured), remoteVerified: null } :
    { credentialStored: null, configured: null, remoteVerified: null };
  return { serviceId: id, providerId: id, catalogId: isOpaqueId(meta?.catalogId) ? meta.catalogId : null,
    displayName: safeText(meta?.displayName, 200) ?? auth?.displayName ?? id, enabled: meta?.enabled !== false,
    connection: connection ? { ...connection,
      ...(safe.headers ? { headers: safe.headers } : {}),
      ...(typeof meta?.modelsUrl === 'string' ? { modelsUrl: meta.modelsUrl } : {}) } : null, credentialState, authentication,
    source: nativeOAuth ? 'native-oauth' : 'configuration', envReference,
    authMode: auth?.authType === 'oauth' || nativeOAuth ? 'oauth' : key.kind === 'env' ? 'environment' : key.kind !== 'none' || credentialState.state === 'saved' ? 'pi-credential' : 'none',
    models, selectedModelIds: selected, modelOrder: ordered,
    readOnly: Boolean(config && (!isRecord(config) || !apiSupported || (config.baseUrl && !safe.baseUrl))),
    compatibility: apiSupported ? 'unknown' : 'unsupported',
    configurationIssue: config?.apiKey === '' ? 'empty_api_key' : null };
}

export function createProviderManagement({ store, inspectCredential, readAuth = () => null, refreshAuth = null, mutationBlocked = () => false, now = Date.now,
  enabled = false, desktopCapabilities = null, nativeCredentials = null, invalidateDraft = () => {}, discovery = null, runtimeSync = null }) {
  const drafts = new Map();
  const receipts = new Map();
  const syncOperations = new Map();
  // Inline request identity is process-local. A random HMAC key also prevents
  // an in-memory receipt fingerprint from being an offline API-key verifier.
  const credentialRequestKey = randomBytes(32);
  const nativeCommit = nativeCredentials && createNativeCommit({ store, credentials: nativeCredentials, mutationBlocked });
  const discoveryService = discovery && createProviderManagementDiscovery({ ...discovery, draftLookup: draftSnapshot,
    draftFrozen: id => nativeCommit?.hasDraft(id), now });
  function invalidate(id) {
    discoveryService?.invalidate(id);
    invalidateDraft(id);
  }
  function prune() {
    const time = now();
    for (const [id, item] of drafts) if (item.expires <= time) {
      drafts.delete(id);
      invalidate(id);
    }
    for (const [id, item] of receipts) if (!item.promise && item.expires <= time) receipts.delete(id);
    for (const [id, item] of syncOperations) if (item.expires <= time) syncOperations.delete(id);
  }

  /* 管理 GET 是认证状态的 freshness boundary：CLI 登录/退出可能绕过 GUI，
   * 因此每次快照都必须等待一次真实 Pi 状态读取，包括空配置冷启动。读取失败
   * 不把旧的已知凭据投影成 disconnected；保留身份并将认证事实降为 unknown。 */
  async function authProjection() {
    const previous = projectAuth(readAuth());
    if (typeof refreshAuth !== 'function') return previous;
    try {
      const fresh = projectAuth(await refreshAuth());
      if (fresh.sdkAvailable === false && fresh.providers.length === 0) fresh.providers = previous.providers.map(unknownAuth);
      return fresh;
    } catch {
      return { ...previous, sdkAvailable: false, readbackFresh: false, providers: previous.providers.map(unknownAuth) };
    }
  }

  async function snapshot() {
    /* Desktop qualification can yield to a concurrent configuration commit. */
    const desktopSource = typeof desktopCapabilities === 'function' ? await Promise.resolve(desktopCapabilities()).catch(() => null) : desktopCapabilities ?? null;
    const desktop = desktopSource && typeof desktopSource === 'object' ? desktopSource : null;
    const auth = await authProjection();
    const { config, metadata, revision } = store.read();
    const nativeIds = new Set(auth.providers.filter(knownNative).map(item => item.providerId));
    for (const [id, service] of Object.entries(metadata.services)) if (service.source === 'native-oauth') nativeIds.add(id);
    // A source marker preserves historical identity only. Independently read
    // the exact slot through the existing private inspector; a stale auth
    // descriptor, failed inspection or type mismatch can only yield unknown.
    for (const id of [...nativeIds].slice(0, 300)) {
      const index = auth.providers.findIndex(item => item.providerId === id);
      const provider = auth.providers[index];
      let inspected;
      try { inspected = await inspectCredential(id); } catch { /* Unknown, never absent. */ }
      const consistent = provider && typeof inspected?.present === 'boolean' && provider.credentialStored === inspected.present &&
        (!inspected.present || (inspected.type === 'oauth' && provider.authType === 'oauth'));
      if (!consistent) {
        if (provider) auth.providers[index] = unknownAuth(provider);
        auth.readbackFresh = false;
      }
    }
    const byProvider = new Map(auth.providers.map(p => [p.providerId, p]));
    const ids = new Set([...Object.keys(config.providers), ...Object.keys(metadata.services), ...nativeIds]);
    const services = [...ids].filter(isProviderId).slice(0, 300).map(id => projectService(id, own(config.providers, id), own(metadata.services, id), byProvider.get(id)));
    const oauthCatalog = auth.providers.filter(p => p.methods.some(method => method.type === 'oauth')).map(p => {
      const method = p.methods.find(item => item.type === 'oauth');
      return { id: `${p.providerId}-subscription`, providerId: p.providerId, name: p.displayName,
        category: method.isSubscription === true ? 'subscription' : method.isSubscription === false ? 'oauth-account' : 'oauth',
        isSubscription: method.isSubscription, authMode: 'oauth', connection: null,
        enabled: p.canLogin, disabledReason: p.canLogin ? null : 'oauth_unavailable' };
    });
    /* 支持的发现模式来自传输接线，与本窗口是否已完成桌面握手无关。
     * 私有凭据仍在每次请求时由桥校验授权；快照不授予凭据访问权限。 */
    const nativeDiscovery = ['authorizeNative', 'executeNative', 'nativeCurrent', 'verifyNative']
      .every(name => typeof discovery?.[name] === 'function');
    const discoveryModes = discoveryService
      ? ['none', 'environment', ...(nativeDiscovery ? ['pi-credential'] : [])]
      : [];
    return { ok: true, schemaVersion: PROVIDER_MANAGEMENT_SCHEMA_VERSION, revision, readbackFresh: auth.readbackFresh,
      capabilities: providerManagementCapabilities({ oauthLogin: auth.sdkAvailable ? true : null, modelOverrides: auth.sdkAvailable && ['1.5.0', '1.6.0', '1.8.0'].includes(auth.piVersion) ? true : null, desktop,
        runtimeSync: Boolean(runtimeSync), discoveryModes }),
      catalog: [...PROVIDER_CATALOG, ...oauthCatalog], services, auth, configurationIssue: modelConfigurationIssue(config),
      sync: runtimeSync ? await runtimeSync.snapshot(metadata, revision) : metadata.syncRequired === true ? pendingSync : { state: 'idle', reason: null } };
  }

  /* P2 私有桥用：读取草稿的非秘密绑定（不含任何凭据值）。
   * draft 对象本身只有合同字段，这里再收敛为桥需要的绑定面。 */
  function draftSnapshot(draftId) {
    prune();
    const item = drafts.get(draftId);
    if (!item) return null;
    return { draftId, draftRevision: item.draftRevision, connectionRevision: item.connectionRevision,
      serviceId: item.serviceId, providerId: item.draft.providerId, catalogId: item.draft.catalogId, connection: item.draft.connection, expires: item.expires,
      authMode: item.draft.authMode, environmentReference: item.draft.environmentReference,
      revision: item.revision, targetFingerprint: item.targetFingerprint };
  }

  function saveDraft(request) {
    const fingerprint = digest(request);
    const priorReceipt = receipts.get(request.requestId);
    if (priorReceipt) {
      if (priorReceipt.fingerprint !== fingerprint) providerFailure('request_id_conflict');
      return priorReceipt.result;
    }
    const current = store.read();
    if (nativeCommit?.hasDraft(request.draftId)) providerFailure('config_busy');
    if (own(current.metadata.receipts, request.requestId) || discoveryService?.hasRequest(request.requestId)) providerFailure('request_id_conflict');
    if (current.revision !== request.expectedRevision) providerFailure('config_conflict');
    const prior = request.draftId ? drafts.get(request.draftId) : null;
    if (request.draftId && (!prior || prior.draftRevision !== request.expectedDraftRevision || prior.serviceId !== request.serviceId || prior.revision !== request.expectedRevision)) providerFailure('draft_conflict');
    if (!prior && drafts.size >= limit) providerFailure('config_busy');
    const draftId = request.draftId ?? randomUUID();
    const draftRevision = (prior?.draftRevision ?? 0) + 1;
    const draft = request.draft;
    if (draft.serviceId !== undefined && draft.serviceId !== request.serviceId) providerFailure('invalid_request', 'serviceId');
    const targetFingerprint = digest([draft.providerId, draft.catalogId ?? null, draft.connection, draft.authMode, draft.piRegistrationReference ?? null, draft.environmentReference ?? null]);
    const connectionRevision = prior ? prior.connectionRevision + Number(prior.targetFingerprint !== targetFingerprint) : 1;
    const expires = now() + draftTtlMs;
    drafts.set(draftId, { draft, draftRevision, connectionRevision, targetFingerprint, expires, serviceId: request.serviceId, revision: request.expectedRevision });
    if (prior && prior.connectionRevision !== connectionRevision) invalidate(draftId);
    const result = { ok: true, draftId, draftRevision, connectionRevision, targetFingerprint,
      credentialState: 'none', consentState: 'unapproved', cachedModels: [], sourceKind: 'none' };
    receipts.set(request.requestId, { result, fingerprint, expires });
    if (receipts.size > 128) receipts.delete([...receipts].find(([, receipt]) => !receipt.sync && !receipt.promise)[0]);
    return result;
  }

  async function commit(request) {
    const action = request.credentialAction?.type;
    const native = action === 'apply-staged' || action === 'clear-native';
    if (native && !nativeCommit) providerFailure('unsupported');
    if (receipts.has(request.requestId) || discoveryService?.hasRequest(request.requestId)) providerFailure('request_id_conflict');
    const staged = drafts.get(request.draftId);
    const fingerprint = digest(request);
    function assertDraft() {
      if (mutationBlocked()) providerFailure('config_busy');
      if (request.draftId && (!staged || drafts.get(request.draftId) !== staged || staged.expires <= now() || staged.draftRevision !== request.draftRevision ||
        staged.serviceId !== request.serviceId || staged.revision !== request.expectedRevision)) providerFailure('draft_conflict');
    }
    if (native) return nativeCommit.commit({ request, fingerprint, inspect: inspectCredential,
      binding() {
        assertDraft();
        const { draft, connectionRevision } = staged;
        if (request.action === 'clone' || (action === 'apply-staged' && draft.authMode !== 'pi-credential')) providerFailure('unsupported');
        discoveryService?.invalidate(request.draftId);
        return { draftId: request.draftId, providerId: draft.providerId, connection: draft.connection, connectionRevision, action };
      },
      apply(current, credential) {
        assertDraft();
        guardNativeCredentialTarget(current, staged.draft, credential, action);
        return applyProviderCommit(current, { ...request, credentialAction: { type: 'keep' } }, staged.draft, credential);
      } });
    if (mutationBlocked() || nativeCommit?.hasDraft(request.draftId)) providerFailure('config_busy');
    const providerId = staged?.draft.providerId ?? request.serviceId;
    const credential = providerId ? await inspectCredential(providerId) : null;
    const saved = await store.transact({ expectedRevision: request.expectedRevision, requestId: request.requestId, fingerprint, apply(current) {
      assertDraft();
      return applyProviderCommit(current, request, staged?.draft, credential);
    } });
    if (request.draftId) discoveryService?.invalidate(request.draftId);
    return saved;
  }

  async function retrySync(request) {
    const { requestId, revision } = request;
    const fingerprint = digest(['sync', request]);
    const prior = receipts.get(requestId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) providerFailure('request_id_conflict');
      return prior.promise ?? prior.result;
    }
    const current = store.read();
    if (own(current.metadata.receipts, requestId) || discoveryService?.hasRequest(requestId)) providerFailure('request_id_conflict');
    if (current.revision !== revision) providerFailure('config_conflict');
    if (syncOperations.size >= 64 || receipts.size >= 128) providerFailure('config_busy');
    const operationId = randomUUID();
    const operation = { revision, state: 'running', expires: now() + draftTtlMs };
    syncOperations.set(operationId, operation);
    const receipt = { fingerprint, expires: operation.expires, sync: true };
    receipts.set(requestId, receipt);
    receipt.promise = Promise.resolve().then(async () => {
      const result = { ok: true, operationId, sync: await runtimeSync.snapshot(current.metadata, revision) };
      receipt.result = result;
      delete receipt.promise;
      void Promise.resolve().then(async () => {
        try {
          const sync = await runtimeSync.retry({ revision });
          if (store.read().revision !== revision) providerFailure('config_conflict');
          operation.state = 'success';
          operation.result = { sync };
        } catch (error) {
          operation.state = 'failed';
          operation.error = providerContractError(error?.code);
        }
      });
      return result;
    }).catch(error => {
      receipts.delete(requestId);
      syncOperations.delete(operationId);
      throw error;
    });
    return receipt.promise;
  }

  function stageCredential(request, { signal }) {
    const fingerprint = createHmac('sha256', credentialRequestKey).update(digest(request)).digest('hex');
    const prior = receipts.get(request.requestId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) providerFailure('request_id_conflict');
      return prior.promise ?? prior.result;
    }
    const current = store.read();
    if (own(current.metadata.receipts, request.requestId) || discoveryService?.hasRequest(request.requestId)) providerFailure('request_id_conflict');
    const method = request.mode === 'discard' ? 'discardInline' : 'stageInline';
    if (typeof nativeCredentials?.[method] !== 'function') providerFailure('unsupported');
    const form = drafts.get(request.draftId);
    if (!form || form.expires <= now() || form.draftRevision !== request.draftRevision) providerFailure('draft_conflict');
    if (mutationBlocked() || nativeCommit?.hasDraft(request.draftId)) providerFailure('config_busy');
    if (signal.aborted) providerFailure('credential_conflict');
    if (receipts.size >= 128) providerFailure('config_busy');
    const receipt = { fingerprint, expires: now() + draftTtlMs };
    // Reserve identity synchronously before the worker can yield. Neither the
    // request nor its input is retained in the receipt or written to disk.
    receipts.set(request.requestId, receipt);
    receipt.promise = Promise.resolve().then(async () => {
      try {
        const binding = { draftId: request.draftId, draftRevision: request.draftRevision };
        const outcome = await nativeCredentials[method](request.mode === 'discard' ? binding : { ...binding,
          mode: request.mode, input: request.input, confirmOAuth: request.confirmOAuth === true }, { signal });
        const expected = { set: 'staged', clear: 'clear-staged', discard: 'none' }[request.mode];
        if (!signal.aborted && outcome?.ok === true && outcome.credentialState === expected) return { ok: true, credentialState: expected };
        const error = providerContractError(signal.aborted ? 'credential_conflict' : outcome?.ok === true ? 'unavailable' : outcome?.code);
        return { ...error, ...(error.code === 'oauth_conflict' ? { oauthConflict: true } : {}),
          ...(outcome?.credentialState === 'expired' ? { credentialState: 'expired' } : {}) };
      } catch (error) {
        return providerContractError(error?.code);
      }
    }).then(result => { receipt.result = result; delete receipt.promise; return result; });
    return receipt.promise;
  }

  /* FIX-01：只读的首屏缓存查询。服务端按当前权威配置解析目标与认证来源，
   * 客户端不传目标；只查内存目标缓存，绝不触发网络。 */
  async function serviceCache(serviceId) {
    if (!discoveryService) providerFailure('unsupported');
    const current = store.read();
    const meta = own(current.metadata.services, serviceId);
    const config = own(current.config.providers, serviceId);
    if (!config && !meta) providerFailure('not_found');
    const auth = await authProjection();
    const service = projectService(serviceId, config, meta, auth.providers.find(item => item.providerId === serviceId));
    if (!service.connection) providerFailure('unsupported');
    const cached = await discoveryService.cachedForDraft({ serviceId, providerId: serviceId, catalogId: service.catalogId, connection: service.connection, authMode: service.authMode,
      environmentReference: service.envReference });
    return { ok: true, serviceId, ...(cached
      ? { sourceKind: 'cache', cachedModels: cached.models, cacheStale: cached.stale, cachedAt: cached.discoveredAt }
      : { sourceKind: 'none', cachedModels: [] }) };
  }

  const post = new Map([['/drafts','drafts'], ['/commit','commit'], ['/credential-stage','credential-stage'], ['/discovery-authorizations','authorize'],
    ['/discovery-authorizations/revoke','revoke'], ['/discover','discover'], ['/test','test'], ['/model-test','model-test'], ['/sync','sync']]);
  async function handle(req, res, url) {
    try {
      if (!enabled) providerFailure('unsupported');
      prune();
      const suffix = url.pathname.slice(routeRoot.length);
      if (!suffix && req.method === 'GET') return json(res, 200, await snapshot());
      const serviceRoute = /^\/services\/([^/]+)\/cache$/.exec(suffix);
      if (serviceRoute) {
        let serviceId;
        try { serviceId = decodeURIComponent(serviceRoute[1]); } catch { providerFailure('invalid_request'); }
        if (!isProviderId(serviceId)) providerFailure('invalid_request');
        if (req.method !== 'GET') providerFailure('method_not_allowed');
        return json(res, 200, await serviceCache(serviceId));
      }
      const operation = /^\/operations\/([^/]+)(\/cancel)?$/.exec(suffix);
      if (operation && !isOpaqueId(operation[1])) providerFailure('invalid_request');
      if (operation && !operation[2] && req.method === 'GET') {
        const sync = syncOperations.get(operation[1]);
        if (sync) return json(res, 200, { ok: true, kind: 'sync', state: sync.state, revision: sync.revision,
          ...(sync.result ? { result: sync.result } : {}), ...(sync.error ? { error: sync.error } : {}) });
        if (!discoveryService) providerFailure('unsupported');
        return json(res, 200, await discoveryService.get(operation[1]));
      }
      const kind = operation?.[2] ? 'cancel' : post.get(suffix);
      if (!kind) providerFailure(!suffix || operation ? 'method_not_allowed' : 'not_found');
      if (req.method !== 'POST') providerFailure('method_not_allowed');
      let value;
      try { value = parseJsonObject(await readBody(req), { allowEmpty: false }); }
      catch (error) { if (sendRequestError(res, error)) return; providerFailure('invalid_request'); }
      const request = validateProviderRequest(kind, value);
      if (kind === 'drafts') {
        const result = saveDraft(request);
        return json(res, 200, discoveryService ? await discoveryService.projectDraft(result) : result);
      }
      if (kind === 'credential-stage') {
        /* 表单内直接输入（用户明确撤销渲染进程边界后）：暂存/清除/放弃都经 nativeCredentials
         * 的同一 worker 管道；合格桌面允许内存暂存。
         * 持久化资格在保存前独立复核，存储不合格时仍可暂存。
         * 响应只有状态与错误码，密钥值从不回传。 */
        const controller = new AbortController();
        const abort = () => controller.abort();
        const responseClosed = () => { if (!res.writableEnded) abort(); };
        req.once('aborted', abort);
        res.once?.('close', responseClosed);
        if (req.aborted || res.destroyed) abort();
        try {
          const outcome = await stageCredential(request, { signal: controller.signal });
          return json(res, outcome.ok ? 200 : providerErrorStatus(outcome.code), outcome);
        } finally {
          req.off('aborted', abort);
          res.off?.('close', responseClosed);
        }
      }
      if (kind === 'commit') {
        const saved = await commit(request);
        if (saved.saved && saved.sync?.state !== 'idle') runtimeSync?.observe?.();
        return json(res, 200, saved);
      }
      if (kind === 'sync' && runtimeSync) return json(res, 202, await retrySync(request));
      if (discoveryService && kind !== 'sync') {
        let persisted;
        try { persisted = own(store.read().metadata.receipts, request.requestId); }
        catch (error) { if (kind !== 'cancel' && kind !== 'revoke') throw error; }
        if (receipts.has(request.requestId) || persisted) providerFailure('request_id_conflict');
        return json(res, ['discover','test','model-test'].includes(kind) ? 202 : 200, await discoveryService.post(kind, operation?.[1], request));
      }
      providerFailure('unsupported');
    } catch (error) {
      const result = providerContractError(error?.code, error?.providerMutation === true ? error.fieldErrors : undefined);
      return json(res, providerErrorStatus(result.code), result);
    }
  }
  return { handle, draftSnapshot,
    nativeInFlight: () => nativeCommit?.inFlight() === true,
    draftFrozen: id => nativeCommit?.hasDraft(id) === true,
    forgetDraft(id) { drafts.delete(id); discoveryService?.invalidate(id); },
  };
}
