/* Inline input uses memory-only native Pi staging. Desktop IPC establishes
 * capability, closes drafts and applies explicitly confirmed storage repair.
 * Draft/worker generations bind network use; writes qualify storage afresh. */
import { randomUUID } from 'node:crypto';
import { classifyAddress, parseTarget } from './provider-network.js';
import { isLiteralKeyInput, isOpaqueId, validateCredentialFrame } from '../public/provider-management/contract.js';

const fail = (code, extra = {}) => ({ ok: false, code, ...extra });

export function createProviderCredentialBridge({ sdk, draftLookup, consentStore, mutationBlocked = () => false,
  maintenanceLocked = () => false, draftFrozen = () => false, forgetDraft = () => {}, nativePersistence = () => false,
  planStorageRepair = null, repairStorage = null,
  enabled = false, now = Date.now, storedDiscoveryTarget = null } = {}) {
  const epoch = randomUUID();
  const approved = new Map();
  let inFlight = false;
  // 只有 Electron main 经私有 IPC 握手后才置位；同一桌面后端的已认证管理
  // HTTP 可看到该能力，独立 Web 后端不能自行开启。写盘资格单独复核。
  let handshakeSeen = false;

  function prune() {
    const time = now();
    for (const [id, stage] of approved) {
      if (stage.expires > time) continue;
      // Worker 已销毁过期密钥。草稿仍在编辑时保留非秘密绑定，避免改用已存凭据。
      if (stage.kind === 'set' && draftLookup?.(id)?.expires > time) continue;
      approved.delete(id);
    }
  }

  // Read-only qualification is asynchronous and coalesced by the store. The
  // dialog renders first and consumes this completed evidence in the background.
  const storageQualified = () => Promise.resolve().then(nativePersistence).then(value => value === true, () => false);

  async function capability() {
    handshakeSeen = true;
    const stagingEnabled = enabled === true;
    const sdkQualified = stagingEnabled ? await sdk.qualified().catch(() => false) : false;
    return { ok: true, epoch, stagingEnabled, sdkQualified, nativePersistence: sdkQualified && await storageQualified(),
      storageRepairAvailable: sdkQualified && typeof planStorageRepair === 'function' && typeof repairStorage === 'function' };
  }

  async function desktopCapability() {
    if (enabled !== true || !handshakeSeen) return null;
    if (await sdk.qualified().catch(() => false) !== true) return null;
    // List snapshots project staging capability only. Private status supplies
    // completed storage evidence; neither projection authorizes a write.
    return { rawKeyInput: true, keyStaging: true, nativeCredentialPersistence: null, privateDesktopBridge: true };
  }

  function bindingOf(flow) {
    return { draftId: flow.draftId, providerId: flow.providerId, connectionRevision: flow.connectionRevision, connection: flow.connection };
  }

  function acceptStage(flow, result, kind) {
    if (!isOpaqueId(result.stagedRevision) || !Number.isFinite(result.expires)) return;
    const prior = approved.get(flow.draftId);
    approved.set(flow.draftId, { binding: bindingOf(flow), revision: result.stagedRevision, kind, expires: result.expires,
      workerEpoch: result.workerEpoch });
    if (prior) void sdk.discardStage?.(flow.draftId, prior.revision);
  }

  function currentApproval(approval) {
    const { binding } = approval;
    const draft = draftLookup?.(binding.draftId);
    return approved.get(binding.draftId) === approval && approval.expires > now() && draft?.expires > now() &&
      draft.connectionRevision === binding.connectionRevision && draft.providerId === binding.providerId &&
      draft.connection.baseUrl === binding.connection.baseUrl && draft.connection.api === binding.connection.api;
  }

  async function authorizeNative({ draftId, providerId, connectionRevision, connection, action }, { signal } = {}) {
    if (signal?.aborted || enabled !== true || guardBusy() || inFlight) return null;
    const approval = approved.get(draftId);
    const kind = action === 'apply-staged' ? 'set' : action === 'clear-native' ? 'clear' : null;
    if (!approval || approval.kind !== kind || !currentApproval(approval) || approval.binding.providerId !== providerId ||
        approval.binding.connectionRevision !== connectionRevision || approval.binding.connection.baseUrl !== connection.baseUrl ||
        approval.binding.connection.api !== connection.api) return null;
    if (signal?.aborted || !(await sdk.inspectStage(approval.binding, approval.revision, kind))?.ok) return null;
    return !signal?.aborted && !guardBusy() && !inFlight && currentApproval(approval) ? approval : null;
  }

  function persistApproved(approval, { signal, onQuiesced } = {}) {
    if (signal?.aborted || enabled !== true || guardBusy() || inFlight || !currentApproval(approval)) return fail('credential_conflict', { credentialSaved: false });
    approved.delete(approval.binding.draftId);
    consentStore?.revokeDraft(approval.binding.draftId);
    return approval.kind === 'set' ? sdk.persistNative(approval.binding, approval.revision, { signal, onQuiesced }) :
      sdk.clearNative(approval.binding, approval.revision, { signal, onQuiesced });
  }

  async function qualifyAfterNative(approval, { signal } = {}) {
    if (signal?.aborted) return false;
    const evidence = await sdk.readback(approval.binding.providerId);
    return !signal?.aborted && evidence?.ok === true && isOpaqueId(evidence.credentialRevision) &&
      await sdk.canPersist(approval.binding, approval.kind);
  }

  function currentDiscovery(grant, draft) {
    if (enabled !== true || !isOpaqueId(grant.workerEpoch) || grant.workerEpoch !== sdk.currentWorkerEpoch?.()) return false;
    if (grant.credentialSource === 'none') return true;
    if (grant.credentialSource === 'stored') return storedDiscoveryTarget?.(draft) === true;
    const stage = approved.get(grant.draftId);
    return stage?.kind === 'set' && stage.revision === grant.credentialRevision && stage.workerEpoch === grant.workerEpoch && currentApproval(stage);
  }

  async function verifyDiscovery(grant, draft) {
    if (!currentDiscovery(grant, draft)) return false;
    if (grant.credentialSource === 'staged') return (await sdk.inspectStage(bindingOf(draft), grant.credentialRevision, 'set'))?.ok === true && currentDiscovery(grant, draft);
    const evidence = await sdk.inspectDiscovery(grant.providerId);
    const matches = grant.credentialSource === 'none' ? evidence.present === false :
      evidence.literal === true && evidence.credentialRevision === grant.credentialRevision;
    return matches && evidence.workerEpoch === grant.workerEpoch &&
      currentDiscovery(grant, draft);
  }

  function runDiscovery(grant, draft, options) {
    if (!currentDiscovery(grant, draft)) return Promise.resolve(fail('invalid_target'));
    return sdk.discoverNative(bindingOf(draft), grant, options);
  }

  function draftCurrent(flow) {
    const draft = draftLookup?.(flow.draftId);
    return Boolean(draft && draft.draftRevision === flow.draftRevision && draft.connectionRevision === flow.connectionRevision && draft.expires > now());
  }

  function guardBusy() {
    if (mutationBlocked()) return fail('config_busy', { message: '供应商配置正在被其他进程使用。' });
    if (maintenanceLocked()) return fail('config_busy', { message: '应用维护进行中，请稍后重试。' });
    return null;
  }

  // Inline input never prepares or qualifies persistent storage.
  async function stageInline(request, { signal } = {}) {
    if (enabled !== true || !handshakeSeen) return fail('unsupported');
    if (signal?.aborted) return fail('credential_conflict');
    const busy = guardBusy();
    if (busy) return busy;
    prune();
    const draft = draftLookup?.(request.draftId);
    if (!draft || draft.draftRevision !== request.draftRevision || draft.expires <= now()) {
      return fail('draft_conflict', { message: '草稿已变化，请重读后重试。' });
    }
    if (!['set', 'clear'].includes(request.mode) || request.mode === 'set' && !isLiteralKeyInput(request.input)) return fail('invalid_request');
    if (!draft.connection || request.mode === 'set' && draft.authMode !== 'pi-credential') return fail('unsupported');
    if (request.mode === 'set') {
      let target;
      try { target = new URL(draft.connection.baseUrl); } catch { return fail('invalid_request'); }
      if (target.protocol !== 'https:' && !(target.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))) {
        return fail('credential_transport_unsupported');
      }
    }
    if (draftFrozen(draft.draftId)) return fail('config_busy');
    if (inFlight) return fail('config_busy', { message: '凭据操作进行中，请稍后重试。' });
    const binding = { draftId: draft.draftId, providerId: draft.providerId,
      connectionRevision: draft.connectionRevision, connection: draft.connection };
    const current = () => !signal?.aborted && draftCurrent(draft) && !draftFrozen(draft.draftId) && !guardBusy();
    // Qualification itself yields: reserve the same gate used by native flows
    // before the first await, and retain it until cleanup has settled.
    inFlight = true;
    try {
      if (await sdk.qualified() !== true) return fail('unsupported');
      if (!current()) return fail('credential_conflict');
      const inspection = await sdk.inspect(draft.providerId);
      if (!current() || !isOpaqueId(inspection?.credentialRevision)) return fail('credential_conflict');
      const options = { expectedCredentialRevision: inspection.credentialRevision, confirmed: true,
        confirmOAuthReplacement: request.confirmOAuth === true, retain: approved.get(draft.draftId)?.revision };
      const result = request.mode === 'set' ? await sdk.stageNativeLogin(binding, request.input, options) : await sdk.stageClear(binding, options);
      if (!current()) {
        if (isOpaqueId(result?.stagedRevision)) await sdk.discardStage?.(draft.draftId, result.stagedRevision);
        return fail('credential_conflict');
      }
      if (result?.ok !== true) return { ...fail(result?.code ?? 'credential_conflict'),
        credentialState: result?.code === 'expired' ? 'expired' : 'none',
        ...(result?.code === 'oauth_conflict' ? { oauthConflict: true } : {}) };
      if (!isOpaqueId(result.stagedRevision) || !Number.isFinite(result.expires) || result.expires <= now() ||
          !isOpaqueId(result.workerEpoch) || result.workerEpoch !== sdk.currentWorkerEpoch?.()) {
        if (isOpaqueId(result.stagedRevision)) await sdk.discardStage?.(draft.draftId, result.stagedRevision);
        return fail('credential_conflict');
      }
      acceptStage(draft, result, request.mode);
      consentStore?.revokeDraft(draft.draftId);
      return { ok: true, credentialState: request.mode === 'set' ? 'staged' : 'clear-staged', credentialSaved: null };
    } catch {
      return fail('unavailable');
    } finally {
      inFlight = false;
    }
  }

  async function discardInline(request, { signal } = {}) {
    if (enabled !== true || !handshakeSeen) return fail('unsupported');
    if (signal?.aborted) return fail('credential_conflict');
    const busy = guardBusy();
    if (busy) return busy;
    prune();
    const draft = draftLookup?.(request.draftId);
    if (!draft || !draftCurrent(draft) || draft.draftRevision !== request.draftRevision) return fail('draft_conflict');
    if (inFlight || draftFrozen(draft.draftId)) return fail('config_busy');
    inFlight = true;
    try {
      consentStore?.revokeDraft(draft.draftId);
      approved.delete(draft.draftId);
      const result = await sdk.disposeDraft(draft.draftId);
      return result?.ok === true ? { ok: true, credentialState: 'none' } : fail('unavailable');
    } catch { return fail('unavailable'); }
    finally { inFlight = false; }
  }

  /* Server-only authority for an authenticated, explicit fetch/test action.
   * The ordinary renderer supplies no credential evidence. The same private
   * stage/store witness is re-read here, and the operation's consent remains
   * bound to draft, connection, credential generation and the request target. */
  async function authorizeDiscovery(draft, { purpose = 'discover', modelId } = {}) {
    if (!enabled || !handshakeSeen) return fail('unsupported');
    const busy = guardBusy();
    if (busy) return busy;
    if (!draft || !draftCurrent(draft) || draftFrozen(draft.draftId)) return fail('draft_conflict');
    const requestTarget = purpose === 'model-test' ? draft.connection.baseUrl : draft.connection.modelsUrl ?? draft.connection.baseUrl;
    let crossOrigin;
    try { crossOrigin = new URL(requestTarget).origin !== new URL(draft.connection.baseUrl).origin; }
    catch { return fail('invalid_request'); }
    const stage = approved.get(draft.draftId);
    const staged = !crossOrigin && stage?.kind === 'set' && currentApproval(stage) ? stage : null;
    if (!crossOrigin && stage?.kind === 'set' && !staged) return fail('expired');
    const inspection = crossOrigin || staged ? null : await sdk.inspectDiscovery(draft.providerId);
    if (!draftCurrent(draft) || draftFrozen(draft.draftId) || guardBusy()) return fail('draft_conflict');
    const credentialSource = crossOrigin ? 'none' : staged ? 'staged' : inspection?.present === true ? 'stored' : inspection?.present === false ? 'none' : null;
    if (!credentialSource) return fail('credential_conflict');
    if (credentialSource === 'stored' && (inspection.literal !== true || storedDiscoveryTarget?.(draft) !== true)) return fail('policy_rejected');
    const target = parseTarget(requestTarget);
    const issued = consentStore?.issue({ draftId: draft.draftId, draftRevision: draft.draftRevision,
      connectionRevision: draft.connectionRevision, providerId: draft.providerId, connection: draft.connection,
      api: draft.connection.api, credentialSource, purpose, ...(modelId ? { modelId } : {}),
      credentialRevision: staged ? staged.revision : credentialSource === 'stored' ? inspection.credentialRevision : null,
      workerEpoch: staged ? staged.workerEpoch : inspection?.workerEpoch,
      loopback: credentialSource === 'none' && (target?.isLoopbackName === true || classifyAddress(target?.host) === 'loopback') });
    return issued?.ok === true ? { ok: true, consent: { consentId: issued.consentId, expiresAt: issued.expiresAt, targetSummary: issued.targetSummary } } :
      fail(issued?.code ?? 'policy_rejected');
  }

  function closeDraft(frame) {
    consentStore?.revokeDraft(frame.draftId);
    approved.delete(frame.draftId);
    void sdk.disposeDraft(frame.draftId);
    return { ok: true };
  }

  function closeForm(frame) {
    if (draftFrozen(frame.draftId)) return fail('config_busy');
    forgetDraft(frame.draftId);
    return closeDraft(frame);
  }

  async function storageRepair(frame) {
    if (!enabled || !handshakeSeen || typeof planStorageRepair !== 'function' || typeof repairStorage !== 'function') return fail('unsupported');
    prune();
    const busy = guardBusy();
    if (busy) return busy;
    if (inFlight || [...approved.values()].some(stage => stage.expires > now())) return fail('config_busy');
    inFlight = true;
    try {
      // The only caller is the main process private channel. Paths are fixed by
      // the store; only its opaque, one-use plan may be applied after confirmation.
      if (frame.action === 'plan-storage-repair') return await planStorageRepair();
      return await repairStorage(frame.planId);
    } finally { inFlight = false; }
  }

  const actions = new Map([
    ['capability', frame => capability()],
    ['close-draft', frame => closeForm(frame)],
    ['plan-storage-repair', frame => storageRepair(frame)],
    ['repair-storage', frame => storageRepair(frame)],
  ]);

  /** server.js 的 IPC 入口：先按冻结合同校验帧形，再验 epoch，再分发。 */
  async function handle(frame) {
    try {
      const safe = validateCredentialFrame(frame);
      if (safe.action !== 'capability' && safe.backendEpoch !== epoch) return fail('unsupported');
      const runner = actions.get(safe.action);
      if (!runner) return fail('invalid_request');
      return await runner(safe);
    } catch {
      return fail('invalid_request');
    }
  }

  function dispose() {
    for (const id of approved.keys()) void sdk.disposeDraft(id);
    approved.clear();
    consentStore?.dispose();
  }

  return { handle, dispose, epoch, desktopCapability, authorizeNative, persistApproved, qualifyAfterNative, stageInline, discardInline,
    currentDiscovery, verifyDiscovery, runDiscovery, authorizeDiscovery,
    invalidateDraft: draftId => closeDraft({ draftId }) };
}
