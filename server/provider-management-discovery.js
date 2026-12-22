import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { PROVIDER_CATALOG, isEnvReference, isLiteralKeyInput, isModelId, isOpaqueId, providerContractError, providerFailure } from '../public/provider-management/contract.js';
import { createDiscoveryConsentStore } from './provider-discovery-consent.js';
import { classifyAddress, createDiscoveryTransport, parseTarget } from './provider-network.js';
import localEndpoints from '../lib/local-endpoint-policy.cjs';

const operationTtl = 15 * 60_000;
const cacheTtl = 60_000;
/* 目标缓存：跨草稿/跨弹窗复用同一个已发现目标，只用于展示候选。
 * 新鲜期沿用 60s TTL；过期后最多保留 15 分钟并明确标记 stale，
 * 到期即删除。内存态，后端重启即消失，不落盘、不含秘密。 */
const cacheKeepTtl = 15 * 60_000;
const maxTargetCacheEntries = 64;
const maxActive = 8;
const maxCacheBytes = 8 * 1024 * 1024;
const maxTerminals = 128;
const cancelBudget = 2_000;
const liveStates = new Set(['pending', 'running']);
const statusCodes = new Set([401, 403, 404, 429]);

function targetMatches(grant, draft) {
  const connection = draft?.connection;
  const target = parseTarget(grant.purpose === 'model-test' ? connection?.baseUrl : connection?.modelsUrl ?? connection?.baseUrl);
  return target && grant.providerId === draft.providerId && grant.connectionRevision === draft.connectionRevision &&
    grant.api === draft.connection.api && grant.target.protocol === target.protocol && grant.target.host === target.host &&
    grant.target.port === target.port && grant.target.basePath === target.basePath;
}

function modelsFrom(models, providerId) {
  return models.filter(model => isModelId(model.id)).map(({ id, ...values }) => ({
    modelId: id, providerId, configSource: 'remote', effectiveValues: { ...values }, editableOverrides: {},
  }));
}

export function createProviderManagementDiscovery({ draftLookup, draftFrozen = () => false, now = Date.now,
  monotonicNow = () => performance.now(), consentStore = createDiscoveryConsentStore({ strict: true, now }),
  env = process.env, io, executeNative, nativeCurrent, verifyNative, launchIdentity = () => 'default',
  storedEvidence = null, authorizeNative = null }) {
  const discover = createDiscoveryTransport({ consentStore: {
    get(id) {
      const grant = consentStore.get(id);
      return grant && current(grant, draftLookup(grant.draftId)) ? grant : null;
    },
    signalFor: consentStore.signalFor,
  }, io, now: monotonicNow });
  const envKey = randomBytes(32);
  const operations = new Map();
  const commands = new Map();
  const active = new Map();
  const cache = new Map();
  /* targetKey -> { models, discoveredAt, freshUntil, keepUntil }。键包含
   * providerId、规范化目标（协议/host/port/basePath）、API、认证来源与
   * 凭据代次；不同服务、端点、协议、认证或凭据代次不会命中同一缓存。 */
  const targetCache = new Map();
  const generations = new WeakMap();
  const latest = new WeakMap();
  let sequence = 0;
  let cacheBytes = 0;

  function environmentReference(draft) {
    // catalogId is a renderer-authored hint. Both it and the finite service
    // identity must agree with the reviewed target/API/variable tuple. Older
    // configurations without catalog metadata retain only their exact ID.
    const preset = PROVIDER_CATALOG.find(item => item.id === (draft.catalogId ?? draft.providerId));
    if (!preset?.suggestedEnvReference || preset.connection?.baseUrl !== draft.connection?.baseUrl ||
      preset.connection.api !== draft.connection.api || !isEnvReference(draft.environmentReference)) return null;
    const suffix = draft.providerId?.slice(`${preset.id}-api-`.length);
    const independent = draft.catalogId === preset.id && (draft.providerId === `${preset.id}-api` ||
      draft.providerId?.startsWith(`${preset.id}-api-`) && /^[2-9]$|^[1-9][0-9]{1,2}$/u.test(suffix));
    if (draft.providerId !== preset.id && !independent) return null;
    const reference = draft.environmentReference.replace(/^\$\{?|\}$/gu, '');
    if (reference !== preset.suggestedEnvReference.replace(/^\$\{?|\}$/gu, '')) return null;
    return reference;
  }

  function environment(draft) {
    const reference = environmentReference(draft);
    const key = reference && Object.hasOwn(env, reference) ? env[reference] : null;
    if (!isLiteralKeyInput(key)) return null;
    return { key, revision: createHmac('sha256', envKey).update(JSON.stringify([reference, key])).digest('hex') };
  }

  function current(grant, draft) {
    if (consentStore.get(grant.consentId) !== grant || !targetMatches(grant, draft) || draftFrozen(grant.draftId)) return false;
    if (grant.credentialSource === 'environment') return draft.authMode === 'environment' && environment(draft)?.revision === grant.credentialRevision;
    if (grant.credentialSource === 'none') return grant.crossOrigin === true || draft.authMode === 'none' ||
      (draft.authMode === 'pi-credential' && nativeCurrent?.(grant, draft) === true);
    return draft.authMode === 'pi-credential' && nativeCurrent?.(grant, draft) === true;
  }

  async function confirmed(grant, draft) {
    if (!current(grant, draft)) return false;
    if (grant.credentialSource === 'staged' || grant.credentialSource === 'stored' || (grant.credentialSource === 'none' && grant.workerEpoch)) {
      if (await verifyNative?.(grant, draft) !== true) return false;
    }
    return current(grant, draftLookup(grant.draftId));
  }

  function superseded(grant, { dialogGeneration, requestSeq }) {
    const previous = latest.get(grant);
    return previous && (dialogGeneration < previous.dialogGeneration ||
      (dialogGeneration === previous.dialogGeneration && requestSeq < previous.requestSeq));
  }

  function removeCache(id) {
    const entry = cache.get(id);
    if (!entry) return;
    cacheBytes -= entry.bytes;
    cache.delete(id);
  }

  function prune() {
    const time = now();
    let terminals = 0;
    let terminalBytes = 0;
    for (const [id, operation] of operations) {
      if (operation.finished == null || active.get(operation.grant.providerId) === operation) continue;
      if (operation.finished + operationTtl <= time) operations.delete(id);
      else { terminals++; terminalBytes += operation.bytes ?? 0; }
    }
    for (const [id, operation] of operations) {
      if (terminals <= maxTerminals && terminalBytes <= maxCacheBytes) break;
      if (operation.finished != null && active.get(operation.grant.providerId) !== operation) {
        operations.delete(id); terminals--; terminalBytes -= operation.bytes ?? 0;
      }
    }
    for (const [id, entry] of cache) if (!consentStore.get(id)) removeCache(id);
    for (const [id, entry] of commands) if (!entry.pending && entry.expires <= time) commands.delete(id);
    for (const [key, entry] of targetCache) if (entry.keepUntil <= time) targetCache.delete(key);
  }

  function targetKeyFor({ providerId, target, api, credentialSource, credentialRevision, connection }) {
    if (!target) return null;
    return JSON.stringify([providerId || '', target.protocol, target.host, target.port, target.basePath,
      api || '', credentialSource || '', credentialRevision ?? null, connection?.headers ?? {}]);
  }

  function cacheTarget(grant, models) {
    const key = targetKeyFor(grant);
    if (!key || !Array.isArray(models)) return;
    const bytes = Buffer.byteLength(JSON.stringify(models));
    if (bytes > maxCacheBytes) return;
    const time = now();
    while (targetCache.size >= maxTargetCacheEntries) targetCache.delete(targetCache.keys().next().value);
    targetCache.set(key, { models, discoveredAt: time, freshUntil: time + cacheTtl, keepUntil: time + cacheKeepTtl });
  }

  /* 当前草稿的凭据来源与代次：env 由受控预设变量计算；none 无代次；
   * pi-credential 只接受可证明的字面量原生凭据（通过私有 worker 只读快照），
   * 未知/不可读/OAuth/暂存来源一律不匹配（宁可不显示缓存）。 */
  async function credentialContext(draft) {
    if (!draft) return null;
    if (draft.connection.modelsUrl && new URL(draft.connection.modelsUrl).origin !== new URL(draft.connection.baseUrl).origin) return { source: 'none', revision: null };
    if (draft.authMode === 'environment') {
      const secret = environment(draft);
      return secret ? { source: 'environment', revision: secret.revision } : null;
    }
    if (draft.authMode === 'none') return { source: 'none', revision: null };
    if (draft.authMode === 'pi-credential' && typeof storedEvidence === 'function') {
      try {
        const evidence = await storedEvidence(draft.providerId);
        if (evidence?.ok !== true || evidence.present !== true || evidence.literal !== true
            || !isOpaqueId(evidence.credentialRevision)) return null;
        return { source: 'stored', revision: evidence.credentialRevision };
      } catch { return null; }
    }
    return null;
  }

  async function cachedForDraft(draft) {
    try {
      const target = parseTarget(draft?.connection?.modelsUrl ?? draft?.connection?.baseUrl);
      const context = await credentialContext(draft);
      if (!target || !context) return null;
      const key = targetKeyFor({ providerId: draft.providerId, target, api: draft.connection.api,
        connection: draft.connection,
        credentialSource: context.source, credentialRevision: context.revision });
      const entry = key ? targetCache.get(key) : null;
      if (!entry) return null;
      const time = now();
      if (entry.keepUntil <= time) { targetCache.delete(key); return null; }
      return { models: entry.models.map(model => ({ ...model, configSource: 'cache', cacheStale: time >= entry.freshUntil })),
        discoveredAt: entry.discoveredAt, stale: time >= entry.freshUntil };
    } catch { return null; }
  }

  function once(kind, id, request, run) {
    prune();
    const fingerprint = createHash('sha256').update(JSON.stringify([kind, id, Object.entries(request).sort()])).digest('hex');
    const previous = commands.get(request.requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) providerFailure('request_id_conflict');
      return previous.result;
    }
    if (commands.size >= 256) providerFailure('config_busy');
    const entry = { fingerprint, expires: now() + operationTtl, pending: true };
    commands.set(request.requestId, entry);
    entry.result = Promise.resolve().then(run).finally(() => { entry.pending = false; });
    return entry.result;
  }

  function checkedDraft(request) {
    const draft = draftLookup(request.draftId);
    if (!draft || draft.draftRevision !== request.draftRevision) providerFailure('draft_conflict');
    if (draftFrozen(draft.draftId)) providerFailure('config_busy');
    return draft;
  }

  async function authorize(request, purpose = 'discover') {
    const draft = checkedDraft(request);
    const targetUrl = purpose === 'model-test' ? draft.connection.baseUrl : draft.connection.modelsUrl ?? draft.connection.baseUrl;
    const target = parseTarget(targetUrl);
    if (!target) providerFailure('invalid_target');
    const targetSummary = { providerId: draft.providerId, baseUrl: targetUrl, api: draft.connection.api };
    if (draft.authMode === 'pi-credential') {
      if (request.confirm !== true || typeof authorizeNative !== 'function') return { ok: true, requiresDesktopConfirmation: true, targetSummary };
      const result = await authorizeNative(draft, { purpose, modelId: request.modelId });
      if (result?.ok !== true || !result.consent?.consentId) providerFailure(result?.code ?? 'unsupported');
      return { ok: true, ...result.consent, requiresDesktopConfirmation: false, targetSummary };
    }
    if (!['none', 'environment'].includes(draft.authMode)) providerFailure('unsupported');
    const crossOrigin = new URL(targetUrl).origin !== new URL(draft.connection.baseUrl).origin;
    const credentialSource = crossOrigin ? 'none' : draft.authMode;
    const secret = credentialSource === 'environment' ? environment(draft) : null;
    if (credentialSource === 'environment' && !secret) {
      /* FIX-02：区分「目标不是审核过的预设端点」与「变量缺失/取值不可用」，
       * 让界面给出可操作的原因并允许在修复后重试（不要求重建供应商）。 */
      if (!environmentReference(draft)) providerFailure('environment_target_unsupported');
      providerFailure('environment_missing', 'environmentReference');
    }
    const loopback = target.isLoopbackName || classifyAddress(target.host) === 'loopback';
    const result = consentStore.issue({ ...draft, api: draft.connection.api, credentialSource, credentialRevision: secret?.revision,
      rememberTarget: request.rememberTarget, loopback,
      localEndpoint: request.allowLocalEndpoint === true && !loopback && localEndpoints.eligible(localEndpoints.endpoint(targetUrl)),
      purpose, modelId: request.modelId });
    if (!result.ok) providerFailure(result.code);
    return { ok: true, consentId: result.consentId, expiresAt: result.expiresAt, targetSummary, requiresDesktopConfirmation: false };
  }

  function revoke(request) {
    /* 撤销的是「联网读取授权」；目标缓存只是按身份展示的候选，会在恢复授权前
     * 继续以 cache 标记展示（不会作为可信/最新结果，也永不触发请求）。 */
    if (!consentStore.revokeAndForget(request.consentId)) providerFailure('not_found');
    removeCache(request.consentId);
    return { ok: true, revoked: true };
  }

  function cacheResult(grant, models) {
    const bytes = Buffer.byteLength(JSON.stringify(models));
    if (bytes > maxCacheBytes) return;
    removeCache(grant.consentId);
    while (cache.size >= 64 || cacheBytes + bytes > maxCacheBytes) removeCache(cache.keys().next().value);
    cache.set(grant.consentId, { bytes, models, expires: now() + cacheTtl });
    cacheBytes += bytes;
  }

  function projectModels(operation, models, sourceKind, stale = false, change = null) {
    return { models: sourceKind === 'cache' ? models.map(model => ({ ...model, configSource: 'cache' })) : models,
      sourceKind, stale, count: models.length, change, ...operation.binding };
  }

  function closeOperation(operation, state, fields = {}) {
    if (!liveStates.has(operation.state)) return;
    Object.assign(operation, fields, { state, finished: now(), bytes: fields.result ? Buffer.byteLength(JSON.stringify(fields.result)) : 0 });
    prune();
  }

  function stop(operation, timeout = false) {
    if (!liveStates.has(operation.state)) return;
    if (!operation.controller.signal.aborted) operation.controller.abort();
    if (timeout) closeOperation(operation, 'failed', { error: providerContractError('timeout') });
    else if (!operation.stopTimer) {
      operation.stopTimer = setTimeout(() => stop(operation, true), cancelBudget);
      operation.stopTimer.unref?.();
    }
  }

  async function run(operation) {
    const { grant, controller, kind, deadline } = operation;
    const draft = draftLookup(grant.draftId);
    if (controller.signal.aborted || !await confirmed(grant, draft) || controller.signal.aborted ||
        operation.launch !== launchIdentity() || !current(grant, draftLookup(grant.draftId))) return;
    operation.state = 'running';
    const cached = cache.get(grant.consentId) ?? targetCache.get(targetKeyFor(grant));
    if (kind === 'discover' && !operation.force && cached && cached.expires > now()) {
      closeOperation(operation, 'success', { result: projectModels(operation, cached.models, 'cache') });
      return;
    }
    const secret = grant.credentialSource === 'environment' ? environment(draft) : null;
    const started = monotonicNow();
    const params = { consentId: grant.consentId, url: grant.candidatePaths[0], credentialRevision: grant.credentialRevision,
      signal: controller.signal, deadline, kind, modelId: operation.modelId };
    const result = grant.credentialSource === 'stored' || grant.credentialSource === 'staged' ?
      await executeNative?.(grant, draft, params) : await discover({ ...params, key: secret?.key });
    if (controller.signal.aborted || !liveStates.has(operation.state) || !await confirmed(grant, draftLookup(grant.draftId)) || controller.signal.aborted ||
        operation.launch !== launchIdentity() || !current(grant, draftLookup(grant.draftId))) return;
    /* 401/403/404/429 有专门的固定文案；其余 HTTP 状态（402 余额不足、5xx 等）必须
     * 连同状态码透传，不能再折叠成网络失败——那是传输层的语义，会误导用户。 */
    const rawStatus = Number.isInteger(result?.status) && result.status >= 100 && result.status < 600 ? result.status : null;
    const code = statusCodes.has(rawStatus) ? `http_${rawStatus}`
      : rawStatus && result?.code === 'http_status' ? 'http_error'
      : result?.code ?? 'unsupported';
    const elapsedMs = Math.max(0, Math.round(monotonicNow() - started));
    if (kind === 'test' || kind === 'model-test') {
      const httpEvidence = Number.isInteger(result?.status) && result.status >= 100 && result.status < 600;
      const facts = { reachability: httpEvidence ? true : null,
        modelListAccess: kind === 'model-test' ? null : result?.ok === true ? true : httpEvidence ? false : null,
        // A public /models can ignore a bad key: HTTP 200 alone cannot prove
        // authentication. Only a real inference or explicit auth rejection is evidence.
        credentialAccepted: grant.credentialAttached ? kind === 'model-test' && result?.ok === true ? true : [401,403].includes(result?.status) ? false : null : null,
        inferenceVerified: kind === 'model-test' && result?.inferenceVerified === true,
        evidence: result?.ok === true ? kind === 'model-test' ? 'inference' : 'model-list' : httpEvidence ? 'http-status' : 'none',
        elapsedMs, ...(kind === 'model-test' ? { modelId: operation.modelId } : {}),
        checkedAt: now(), ...(Number.isFinite(result?.retryAt) ? { retryAt: result.retryAt } : {}), ...operation.binding };
      closeOperation(operation, result?.ok === true ? 'success' : 'failed', { result: facts,
        ...(result?.ok === true ? {} : { error: { ...providerContractError(code), ...(code === 'http_error' ? { status: rawStatus } : {}) } }) });
      return;
    }
    if (result?.ok !== true) {
      closeOperation(operation, 'failed', { error: { ...providerContractError(code), ...(code === 'http_error' ? { status: rawStatus } : {}) },
        ...(cached ? { result: projectModels(operation, cached.models, 'cache', true) } : {}) });
      return;
    }
    const models = modelsFrom(result.models, grant.providerId);
    const previous = targetCache.get(targetKeyFor(grant));
    const before = new Set(previous?.models.map(model => model.modelId));
    const after = new Set(models.map(model => model.modelId));
    const change = previous ? { added: [...after].filter(id => !before.has(id)), removed: [...before].filter(id => !after.has(id)) } : null;
    cacheResult(grant, models);
    cacheTarget(grant, models);
    closeOperation(operation, 'success', { result: { ...projectModels(operation, models, 'remote', false, change), elapsedMs } });
  }

  async function start(kind, request) {
    const draft = checkedDraft(request);
    if (active.size >= maxActive || active.has(draft.providerId)) providerFailure('config_busy');
    // A click is the authorization for this request. The backend still issues
    // and checks the same target/credential-bound permit before any I/O.
    const accepted = request.consentId ? null : request.confirm === true ? await authorize(request, kind) : null;
    try {
      const grant = consentStore.get(request.consentId ?? accepted?.consentId);
      if (draftLookup(request.draftId) !== draft && draftLookup(request.draftId)?.draftRevision !== draft.draftRevision) providerFailure('draft_conflict');
      if (!grant || grant.draftId !== draft.draftId || !current(grant, draft)) providerFailure('invalid_target');
      if ((kind === 'model-test') !== (grant.purpose === 'model-test') || kind === 'model-test' && grant.modelId !== request.modelId) providerFailure('invalid_target');
      if (superseded(grant, request)) providerFailure('config_conflict');
      if (active.size >= maxActive || active.has(grant.providerId)) providerFailure('config_busy');
      const { dialogGeneration, requestSeq, force } = request;
      const launch = launchIdentity();
      if (!generations.has(grant)) generations.set(grant, ++sequence);
      const controller = new AbortController();
      const duration = Math.max(0, Math.min(30_000, grant.expires - now()));
      const operationId = randomUUID();
      const operation = { kind, modelId: request.modelId, launch, force, grant, controller, state: 'pending', revision: draft.revision,
        deadline: monotonicNow() + duration,
        binding: { dialogGeneration, requestSeq, connectionRevision: draft.connectionRevision, targetFingerprint: draft.targetFingerprint,
          credentialGeneration: generations.get(grant) } };
      operations.set(operationId, operation);
      active.set(grant.providerId, operation);
      latest.set(grant, operation.binding);
      const consentSignal = consentStore.signalFor(grant.consentId);
      const revoke = () => { removeCache(grant.consentId); stop(operation); };
      consentSignal?.addEventListener('abort', revoke, { once: true });
      const timeout = setTimeout(() => stop(operation, true), duration);
      timeout.unref?.();
      operation.done = Promise.resolve().then(() => run(operation)).catch(() => {
        if (!controller.signal.aborted) closeOperation(operation, 'failed', { error: providerContractError('unavailable') });
      }).finally(() => {
        clearTimeout(timeout);
        clearTimeout(operation.stopTimer);
        consentSignal?.removeEventListener('abort', revoke);
        closeOperation(operation, 'cancelled');
        if (active.get(grant.providerId) === operation) active.delete(grant.providerId);
        prune();
      });
      return { ok: true, operationId, consentId: grant.consentId };
    } catch (error) {
      if (accepted?.consentId) consentStore.revokeAndForget(accepted.consentId);
      throw error;
    }
  }

  async function get(id) {
    prune();
    const operation = operations.get(id);
    if (!operation) providerFailure('not_found');
    const { kind, revision, grant } = operation;
    const visible = operation.result ? await confirmed(grant, draftLookup(grant.draftId)) : current(grant, draftLookup(grant.draftId));
    if (!visible || operation.launch !== launchIdentity() || !current(grant, draftLookup(grant.draftId))) {
      removeCache(grant.consentId);
      stop(operation);
      return { ok: true, kind, revision, state: 'failed', error: providerContractError('invalid_target') };
    }
    if (superseded(grant, operation.binding)) return { ok: true, kind, revision, state: 'failed', error: providerContractError('config_conflict') };
    const { state, result, error } = operation;
    return { ok: true, kind, revision, state, ...(result ? { result } : {}), ...(error ? { error } : {}) };
  }

  async function cancel(id) {
    const operation = operations.get(id);
    if (!operation) providerFailure('not_found');
    if (operation.state === 'cancelled') return { ok: true, state: 'cancelled' };
    if (!liveStates.has(operation.state)) providerFailure('config_conflict');
    stop(operation);
    let timer;
    try { await Promise.race([operation.done, new Promise(resolve => { timer = setTimeout(resolve, cancelBudget); })]); }
    finally { clearTimeout(timer); }
    if (operation.state !== 'cancelled') {
      closeOperation(operation, 'failed', { error: providerContractError('timeout') });
      providerFailure('timeout');
    }
    return { ok: true, state: 'cancelled' };
  }

  function invalidate(draftId) {
    consentStore.revokeDraft(draftId);
    for (const operation of active.values()) if (operation.grant.draftId === draftId) stop(operation);
    prune();
  }

  async function projectDraft(result) {
    const grant = consentStore.forDraft(result.draftId);
    if (!grant || !await confirmed(grant, draftLookup(result.draftId))) {
      /* 没有当前草稿的授权：只做内存目标缓存展示（不联网、不改变选择）。
       * 身份（provider/目标/API/认证来源/凭据代次）不匹配时返回空。 */
      const draft = draftLookup(result.draftId);
      if (!draft) return result;
      const cached = await cachedForDraft(draft);
      if (!cached) return result;
      return { ...result, credentialGeneration: null, consentState: 'unapproved',
        sourceKind: 'cache', cachedModels: cached.models, cacheStale: cached.stale, cachedAt: cached.discoveredAt };
    }
    const draft = draftLookup(result.draftId);
    if (draft?.draftRevision !== result.draftRevision || !current(grant, draft)) return result;
    if (!generations.has(grant)) generations.set(grant, ++sequence);
    const cached = cache.get(grant.consentId);
    const entry = cached?.expires > now() ? cached : null;
    const cachedModels = entry?.models.map(model => ({ ...model, configSource: 'cache' })) ?? [];
    /* P5：主页面用 consentId 发起 /discover 与 /test。授权本身仍由服务端持有，
     * 这里只把与当前草稿/目标绑定的不透明句柄投影给同源管理 API 的调用方；
     * 原生凭据的值始终只在私有桥与输入窗里。 */
    return { ...result, credentialGeneration: generations.get(grant), consentState: 'authorized-idle',
      consentId: grant.consentId, consentExpiresAt: grant.expires,
      sourceKind: entry ? 'cache' : 'none', cachedModels };
  }

  return { get, invalidate, projectDraft, cachedForDraft, hasRequest(id) { prune(); return commands.has(id); },
    post(kind, id, request) {
      return once(kind, id, request, () => kind === 'authorize' ? authorize(request) : kind === 'revoke' ? revoke(request) :
        kind === 'cancel' ? cancel(id) : start(kind, request));
    },
  };
}
