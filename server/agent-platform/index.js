import { isDeepStrictEqual as same } from 'node:util';
import { json, parseJsonObject, readBody } from '../http-utils.js';
import { check, digest, privateJournal } from './journal.js';
import { externalAgents, piModel, workbenchCatalog } from './catalog.js';
import { createConversations } from './conversations.js';
import { nativeInputBytes } from './handoff.js';
import { createPrimaryChat } from './primary.js';
import { createDispatch } from './dispatch.js';
import { createAgentProfileService, qualificationMatrix } from './profiles.js';

const allowed = new Set(('history_unavailable invalid_request cli_not_sent stale_workspace stale_parent native_rejected unavailable qualification_required model_unavailable '
  + 'profile_changed history_mismatch material_changed material_incomplete invalid_material invalid_digest sensitive_input '
  + 'invalid_command invalid_scope input_limit secret unsafe_path stopped cleanup_pending conflict missing capacity storage '
  + 'not_found permission_denied command_conflict dispatch_unavailable delivery_unavailable already_claimed turn_consumed handoff_limit '
  + 'ledger_busy ledger_corrupt ledger_full privacy_unavailable not_installed unsupported_platform login_required '
  + 'version_mismatch workspace_in_use scope_changed denied budget unqualified unknown challenge_disabled no_conflict unmatched followup_unavailable '
  + 'budget_unknown isolation_unknown material_unverified no_delegate no_evidence invalid ledger_unavailable '
  + 'target_unavailable isolation_unverified invalid_selection sensitive_path git_unavailable workspace_changed '
  + 'driver_unavailable reference_unavailable profile_cycle').split(' '));
const object = v => v && Object.getPrototypeOf(v) === Object.prototype;
function fields(value, keys) {
  check(object(value) && Object.keys(value).every(k => keys.includes(k)));
}
const methods = {
  updates: ['check', 'apply'],
  conversations: ['read', 'probe', 'prepareHandoff', 'submit', 'interrupt', 'cleanup'],
  primary: ['read', 'probe', 'select', 'prepare', 'preparePi', 'submit', 'interrupt', 'cleanup'],
  material: ['preview'],
  integration: ['capabilities', 'inspect', 'prepare', 'recover', 'compare', 'save', 'preview', 'retest', 'archive'],
  delegations: ['profiles', 'invitees', 'pendingPermit', 'activeStops', 'stopActive', 'read', 'act'],
  teams: ['read', 'act'],
  profiles: ['read', 'save', 'remove', 'preference'],
};
const disabled = () => ['pi', 'codex'].map(id => ({ id, name: id === 'pi' ? 'Pi' : 'Codex',
  available: false, models: [], reason: 'qualification_required' }));

// Only backend composition can provide an independently qualified driver and
// budget. Neither a detector result nor renderer input can mint this capability.
export function createAgentPlatform({ dataDir, protectedRoots, taskScope, projectDirectory, registry,
  classicOwner, classicBranch, readClassicBranch, closing, drivers, createMaterial, screen, createDelegations,
  createStoreDisk, createLedger, createTeams, createIntegration, createStorePermissions, qualification, permits, readMagpieCatalog,
  chatEnabled = true, providerUpdates, captureGuard, historyMessageText, isTerminalSuccess, historyLimits }) {
  function resolve(conversationId, allowDormant = false, discovery = false) {
    check(!closing(), 'stale_workspace');
    const target = taskScope(conversationId);
    // Managed worktrees have no Agent ledger. Discovery must leave the
    // existing Pi transport usable without granting any Agent authority.
    if (target?.workspaceUnverified && discovery) return null;
    check(target && !target.workspaceUnverified, 'stale_workspace');
    const workspace = projectDirectory(target.scope.cwd);
    check(workspace.cwd === target.scope.cwd && (!conversationId || same(workspace, target.scope)), 'stale_workspace');
    const owner = conversationId ? registry.getOwner(conversationId) : classicOwner();
    // Dormant history can inspect the project's provider catalog or reconcile
    // an exact in-memory command. Neither path can start a new turn.
    const targetHistory = conversationId && owner === null && registry.historyTarget(conversationId);
    if (targetHistory && !targetHistory.restricted && (targetHistory.sessionId === null || allowDormant)) {
      return { ...workspace, owner, conversationId, workspace: target.scope };
    }
    check(owner && owner.conversationId === (conversationId || 'classic-chat')
      && owner.workspaceEpoch === target.scope.workspaceEpoch, 'stale_workspace');
    return { ...workspace, owner, conversationId, workspace: target.scope };
  }
  function current(scope) {
    try { return same(resolve(scope.conversationId, scope.owner === null), scope); }
    catch { return false; }
  }
  // An accepted Codex turn and its final journal write may outlive a Pi
  // owner. Require the original registered conversation and physical project.
  // Neither dispatch nor the HTTP response inherits the replacement owner.
  function settlementScope(scope) {
    if (!scope.conversationId) return scope;
    const next = resolve(scope.conversationId);
    check(same(next, { ...scope, owner: next.owner }), 'stale_workspace');
    return next;
  }
  const journal = privateJournal({ dataDir, protectedRoots, current, createStoreDisk });
  // Keep the directory witnesses for the lifetime of this host. Request-local
  // dispatch and authorization still capture the exact branch and owner.
  const ledger = createLedger(dataDir, opts => createStoreDisk({ ...opts, protectedRoots }));
  const teamStorage = { revisions: new Map() };
  const reviewRequests = new Map();
  const chatDrivers = { ...drivers, ...qualification?.externalDrivers };
  const profileService = createAgentProfileService({ dataDir, protectedRoots, createStoreDisk, current,
    resolveReference: ({ kind, id }) => kind === 'environment' && id === 'isolated' ? true : null,
    matrix(scope) {
      if (!scope.conversationId || !scope.owner?.sessionId || !chatEnabled ||
          qualification?.delegation?.(scope) !== true) return qualificationMatrix({ available: disabled() });
      return qualificationMatrix({ available: qualification.profiles(scope),
        evidence: {
          pi: !!drivers.pi && !!qualification.review,
          codex: !!drivers.codex && !!qualification.review,
          ...Object.fromEntries(externalAgents.map(id => [id, !!chatDrivers[id] && qualification.externalEnabled?.(scope, id) === true])),
        } });
    } });
  function piStatus(scope) {
    const info = chatEnabled && qualification?.piChat?.(scope);
    if (!info?.available || !piModel(info.model) || !drivers.pi || !qualification?.piProfile) {
      return { available: false, reason: info?.reason ?? 'qualification_required' };
    }
    return info;
  }
  async function piCatalog(scope, codex) {
    const info = piStatus(scope);
    if (!info.available) return info;
    let routes;
    try {
      routes = codex?.available && codex.evidence?.account === 'local'
        ? codex.models : await readMagpieCatalog?.();
    } catch { /* Missing gateway evidence cannot qualify a Pi route. */ }
    check(current(scope), 'stale_workspace');
    if (!routes?.some(m => 'magpie/' + m.id === info.model)) {
      return { available: false, reason: 'model_unavailable' };
    }
    const refreshed = piStatus(scope);
    check(refreshed.available && refreshed.model === info.model, 'profile_changed');
    return refreshed;
  }
  const conversationService = options => {
    const native = options.fullAccess === true && !!qualification?.nativeChat;
    return createConversations({
    registry,
    createDriver: chatDrivers.codex,
    external: {
      drivers: chatDrivers,
      confirm: (scope, selection) => qualification.confirmExternal(scope, selection),
       available: (scope, selection) => chatEnabled && qualification?.externalEnabled?.(scope, selection.agent, selection.model,
         selection.permission === 'full') === true,
      profileFor: (scope, selection, inputDigest) => qualification?.externalProfile?.(scope, selection, inputDigest),
    },
    enabled: scope => chatEnabled && (native ? qualification.nativeEnabled(scope) : qualification?.enabled(scope, 'codex')) === true,
    pi: { status: piStatus, catalog: piCatalog, createDriver: drivers.pi,
      profileFor: (scope, inputDigest) => qualification.piProfile(scope, inputDigest) },
    profileFor: (scope, chat) => native ? qualification.nativeChat(scope, chat) : qualification?.chat(scope, chat),
    ...options,
  }); };
  const chats = conversationService({ journal, current, settlementScope });
  const nativeProbe = qualification?.nativeChat ? conversationService({ journal, current, settlementScope, fullAccess: true }) : chats;
  const primary = typeof historyMessageText === 'function' && typeof isTerminalSuccess === 'function' &&
    Number.isSafeInteger(historyLimits?.bytes) && historyLimits.bytes > 0
    ? createPrimaryChat({
      dataDir, protectedRoots, createStoreDisk, current, registry, readClassicBranch, classicBranch,
      createConversationService: conversationService, captureGuard,
      historyMessageText, isTerminalSuccess, historyLimits,
    }) : null;

  async function invoke(conversationId, request) {
    fields(request, ['area', 'method', 'params', 'owner', 'workspace', 'branchEpoch']);
    const { area, method, params, branchEpoch, workspace } = request;
    check(typeof area === 'string' && Object.hasOwn(methods, area) && methods[area].includes(method) && object(params));
    const recovery = area === 'primary' && ['read', 'cleanup', 'interrupt'].includes(method) &&
      typeof params.commandId === 'string' && params.commandId.length > 0;
    const inspect = area === 'updates' || area === 'primary' && method === 'probe' && !Object.keys(params).length;
    const scope = resolve(conversationId, recovery || inspect, area === 'primary' && method === 'read' && !Object.keys(params).length);
    if (!scope) return { revision: 0, selection: null, turns: [], live: null, status: 'idle',
      cleanupPending: false, nativeOnly: true };
    fields(workspace, ['cwd', 'projectId', 'workspaceId', 'workspaceEpoch']);
    check(same(scope.owner, request.owner) && scope.workspace.cwd === workspace.cwd &&
      scope.workspace.workspaceEpoch === workspace.workspaceEpoch &&
      (!conversationId || same(scope.workspace, workspace)), 'stale_workspace');
    journal.verify(scope);
    if (area === 'updates') {
      check(chatEnabled && providerUpdates, 'unavailable');
      if (method === 'check') {
        fields(params, ['force']);
        check(typeof params.force === 'boolean');
        const result = await providerUpdates.discover(scope, params.force);
        journal.verify(scope);
        return result;
      }
      fields(params, ['ticket', 'confirm']);
      // The Pi updater can restart the owner. Return only the outcome of
      // this approved operation, never rebind a request to its successor.
      return providerUpdates.apply(scope, params, () => current(scope) && storageCurrent());
    }
    function storageCurrent() {
      try { journal.verify(scope); return true; }
      catch { return false; }
    }
    const { projectId, workspaceId, workspaceEpoch, cwd, owner } = scope;
    check(owner || ['conversations', 'material', 'profiles', 'primary'].includes(area), 'stale_parent');
    const parent = owner && { projectId, workspaceId, workspaceEpoch, conversationId: owner.conversationId,
      nativeSessionId: owner.sessionId };
    const live = expected => same(expected, parent) && current(scope) && Boolean(owner.sessionId)
      && Number.isSafeInteger(branchEpoch) && (conversationId
        ? registry.isExecutionBranchCurrent(owner, branchEpoch) : classicBranch() === branchEpoch);
    const stopBinding = { scope, branchEpoch };
    function finish(result) {
      journal.verify(scope);
      if (area === 'primary' && method !== 'probe' && owner) check(live(parent), 'stale_parent');
      check(current(scope) && (!['delegations', 'teams'].includes(area) || method === 'profiles' || live(parent)), 'stale_workspace');
      return result;
    }

    // Epoch is a fence for an in-flight request only. Reopening the same
    // conversation can reset it to zero while Pi is on a different branch.
    // Lookup and revocation use the exact owner even when a growing history
    // prevents a stable branch read. Neither operation can dispatch a review.
    if (area === 'delegations' && method === 'pendingPermit') {
      fields(params, []);
      return { permit: conversationId && permits ? permits.peek(owner) : null };
    }
    if (area === 'delegations' && method === 'act' && params.type === 'revoke') {
      fields(params, ['type', 'commandId']);
      check(permits && conversationId, 'qualification_required');
      return permits.revoke(owner, params.commandId);
    }
    if (area === 'delegations' && method === 'activeStops') {
      fields(params, []);
      check(live(parent), 'stale_parent');
      return finish(createDelegations({ ledger, stopBinding }).activeStops());
    }
    if (area === 'delegations' && (method === 'stopActive' || method === 'act' && params.type === 'stop')) {
      if (method === 'stopActive') fields(params, ['id', 'commandId']);
      check(live(parent), 'stale_parent');
      // A verified, still-current dispatch owns its original cancellation
      // handles even when Pi cannot supply a stable or bounded history cut.
      const stopping = createDelegations({ ledger, stopBinding })
        .stopInFlight(method === 'stopActive' ? { ...params, type: 'stop' } : params,
          () => live(parent) && storageCurrent());
      if (stopping) {
        const result = await stopping;
        return finish(method === 'stopActive' ? { ok: true, id: result.item.id } : result);
      }
      check(method !== 'stopActive', 'not_found');
    }
    if (area === 'teams' && method === 'act' && ['stopReview', 'cleanupReview'].includes(params.type)) {
      // Only the original live owner/epoch and its exact in-memory handle
      // can control work when the native history cut is no longer readable.
      check(live(parent), 'stale_parent');
      const service = createTeams({ dataDir, createStoreDisk, teamStorage, review: { binding: stopBinding },
        current: () => storageCurrent() && live(parent), authorize: () => ({ allowed: live(parent) }) });
      return finish(await service.controlBound(params));
    }
    if ((area === 'teams' || area === 'delegations') && method !== 'profiles') {
      check(live(parent), 'stale_parent');
      let verified, boundary;
      const capture = (_, cut, readBoundary) => {
        verified = cut;
        boundary = readBoundary();
      };
      const options = { pathOnly: true, branchIdentity: true, maxResponseBytes: 24 * 1024 * 1024 };
      try {
        const cut = conversationId
          ? await registry.executionBranch(owner, null, capture, options)
          : await readClassicBranch(owner, capture, options);
        check(cut && cut === verified && cut.branchEpoch === branchEpoch && boundary !== undefined && live(parent), 'stale_parent');
      } catch (error) {
        if (area !== 'teams' || method !== 'act' || params.type !== 'startReview' || !live(parent)) throw error;
        // No new review can start without a stable cut. An earlier request
        // might already own this command, so verify its absence separately.
        const team = createTeams({ dataDir, createStoreDisk, teamStorage, current: () => storageCurrent() && live(parent) });
        const absent = team.reviewAbsent(digest([projectId, workspaceId, workspaceEpoch]), params.commandId);
        throw Object.assign(Error('stale_parent'), { code: 'stale_parent', ...(absent && { accepted: false }) });
      }
      parent.branchId = digest(['native-branch-v1', owner.sessionId, boundary]);
    }

    async function verified(material) {
      fields(material, ['selection', 'digest']);
      const result = await createMaterial({ cwd }).verify(material.selection, material.digest);
      journal.verify(scope);
      return result;
    }
    async function execute() {
      if (area === 'material') {
        fields(params, ['selection']);
        return createMaterial({ cwd }).preview(params.selection);
      }
      if (area === 'conversations' || area === 'primary' && method === 'probe') {
        if (method === 'submit' || method === 'prepareHandoff') {
          fields(params, ['id', 'revision', 'prompt', 'model', 'material', 'selection',
            ...(method === 'submit' ? ['commandId', 'confirm', 'handoff'] : ['policy'])]);
          screen(params.prompt);
          const material = params.material == null ? null : await verified(params.material);
          const origin = method === 'prepareHandoff' || params.handoff !== undefined
            ? { branchEpoch, assertCurrent() {
              check(current(scope) && (!owner?.sessionId || live(parent)), 'stale_workspace');
            } } : null;
          return chats[method](scope, params, material, origin);
        }
        fields(params, method === 'probe' ? [] : method === 'interrupt' ? ['id', 'commandId'] : ['id']);
        if (method !== 'probe') return chats[method](scope, params.id, params.commandId);
        let result;
        try { result = await nativeProbe.probe(scope); }
        catch (error) {
          // A lease conflict on one driver is not a failure of the shared
          // workspace, journal or the other driver's independent lease.
          if (!['workspace_in_use', 'conflict', 'cleanup_pending', 'profile_changed'].includes(error?.code)) throw error;
          check(current(scope), 'stale_workspace');
          journal.verify(scope);
          result = { available: false, models: [], reason: error.code };
        }
        const external = await (qualification?.externalProbe?.(scope) ?? qualification?.externalCatalog?.(scope)) || [];
        check(current(scope), 'stale_workspace');
        if (area === 'primary') {
          // No isolated Pi probe or dedicated account lookup in the composer.
          const catalog = workbenchCatalog(result, null, chatEnabled, external.filter(row => row.fullAccess || !row.available));
          catalog.agents = catalog.agents.filter(row => row.id !== 'pi');
          catalog.providers = catalog.providers.filter(row => row.id !== 'pi');
          return { ...result, catalog };
        }
        if (!result.available && result.reason === 'qualification_required') {
          const reason = qualification?.chatProfile?.(scope)?.reason ?? 'dedicated_profile_missing';
          if (['dedicated_profile_missing', 'stale_workspace', 'profile_changed', 'invalid_configuration',
            'storage_unverified'].includes(reason)) result = { ...result, reason };
        }
        return { ...result, handoffVersion: 1, catalog: workbenchCatalog(result, await piCatalog(scope, result), chatEnabled, external) };
      }
      if (area === 'primary') {
        check(primary, 'unavailable');
        if (!chatEnabled && !recovery) {
          check(method === 'read', 'unavailable');
          fields(params, []);
          return { revision: 0, selection: null, turns: [], live: null, status: 'idle', cleanupPending: false };
        }
        const origin = { branchEpoch, assertCurrent() {
          check(current(scope) && (!owner?.sessionId || live(parent)), 'stale_workspace');
        } };
        if (method === 'select') {
          fields(params, ['selection']);
          return primary.select(scope, params, origin);
        }
        if (method === 'prepare' || method === 'preparePi' || method === 'submit') {
          fields(params, method === 'prepare' ? ['prompt', 'selection'] : method === 'preparePi' ? ['prompt'] :
            ['commandId', 'prompt', 'selection', 'proof', 'confirm']);
          if (method !== 'preparePi') screen(params.prompt);
          return primary[method](scope, params, origin);
        }
        fields(params, method === 'cleanup' ? ['id', 'commandId'] : ['commandId']);
        return primary[method](scope, params, origin);
      }
      if (area === 'integration') {
        const service = createIntegration({ cwd, createStorePermissions, storageRoot: dataDir, ownerId: digest([projectId, workspaceId, workspaceEpoch]),
          authorize: storageCurrent, protectedRoots: protectedRoots().filter(p => p !== cwd) });
        return service[method](params);
      }
      if (area === 'profiles') {
        if (method === 'read') fields(params, []);
        return profileService[method](scope, params);
      }
      const canSend = () => Boolean(conversationId && live(parent) && storageCurrent() && qualification?.delegation(scope) === true);
      const dispatch = createDispatch({ registry, drivers: chatDrivers, current: live, verifyRoot: root => journal.verify(scope, root),
        profileFor: (_, target, task) => canSend() ? qualification.review(scope, target, task) : null });
      if (area === 'teams') {
        check(live(parent), 'stale_parent');
        const team = createTeams({ dataDir, createStoreDisk, teamStorage, manualChallengeEnabled: true,
          current: () => storageCurrent() && live(parent),
          review: { binding: stopBinding, profiles: () => canSend() ? profiles() : [], verify: verified,
            dispatch: (task, options) => dispatch(parent, task, options) },
          authorize: () => ({ allowed: live(parent), canEdit: true, canRecord: true, canManual: true }) });
        return team[method]({ projectId: digest([projectId, workspaceId, workspaceEpoch]), taskId: digest(parent) }, params);
      }
      function profiles() {
        const result = conversationId && live(parent) ? qualification?.profiles(scope) ?? disabled() : disabled();
        return permits?.available(owner) ? result.map(p => p.available ? { ...p, viaPi: true } : p) : result;
      }
      if (method === 'profiles') {
        fields(params, []);
        return { profiles: profiles() };
      }
      check(live(parent), 'stale_parent');
      const service = createDelegations({ ledger, isCurrent: live, stopBinding,
        dispatch,
        roleCurrent({ role, target, model }) {
          const { profiles, issues } = profileService.read(scope);
          return !issues.some(row => row.id === role.id) && profiles.some(p => p.id === role.id &&
            p.version === role.version && p.executor.agent === target && p.executor.model === model);
        },
        deliver: async (_, { text, deliveryId }) => {
          check(canSend(), 'stale_parent');
          screen(text);
          const result = await registry.command(owner, { type: 'prompt', id: deliveryId, message: text },
            { requestConnected: canSend, confirmPrompt: true });
          if (result?.ok === false && result.notSent === true && ['runtime_busy', 'stop_in_progress'].includes(result.reason))
            return { accepted: false, notSent: true, reason: result.reason };
          // A successful pipe write alone is not a native acceptance receipt.
          return { accepted: canSend() && result?.ok === true && result.disposition === 'started' };
        } });
      if (method === 'read') { fields(params, []); return service.read(parent); }
      if (method === 'invitees') {
        fields(params, []);
        const { profiles, issues } = profileService.read(scope);
        const roles = profiles.filter(p => !issues.some(row => row.id === p.id))
          .map(({ id, name, version, executor, duty }) => ({ id, name, version, executor, duty }));
        const members = service.read(parent).items.flatMap(row => row.members.filter(m => m.canFollowUp &&
          (!m.role || roles.some(p => p.id === m.role.id && p.version === m.role.version)))
          .map(({ id, target, model, role }) => ({ id, target, model, role })));
        return { branch: digest(parent), roles, members };
      }
      check(params.autoReturn == null || params.autoReturn === false);
      // Cleanup needs the verified parent and original lease, never a fresh
      // profile, model qualification or selection of material.
      if (params.type === 'stop' || params.type === 'cleanup') return service.act(parent, params);
      check(canSend(), 'qualification_required');
      if (params.type === 'permit') {
        fields(params, ['type', 'commandId', 'members', 'material']);
        check(permits, 'qualification_required');
        const reference = params.material;
        const material = await verified(reference);
        return permits.permit({ parent, owner, params, material, current: canSend, service, profiles: profiles(),
          onBranch: () => registry.isExecutionBranchCurrent(owner, branchEpoch),
          verify: () => verified(reference) });
      }
      if (params.type === 'deliver') {
        check(params.mode === 'manual');
        return service.act(parent, params);
      }
      check(['delegate', 'followup', 'invite'].includes(params.type));
      const material = await verified(params.material);
      check(canSend(), 'stale_parent');
      if (params.type === 'invite') {
        fields(params, ['type', 'commandId', 'material', 'task', 'roles', 'branch', 'memberId']);
        check(params.branch === digest(parent), 'stale_parent');
        const { commandId, task, roles, memberId } = params;
        if (memberId !== undefined) {
          check(roles === undefined);
          return service.act(parent, { type: 'followup', commandId, id: memberId, prompt: task, material });
        }
        const members = profileService.members(scope, roles, task);
        return service.act(parent, { type: 'delegate', commandId, members, material }, { resolvedRoles: true });
      }
      return service.act(parent, { ...params, material });
    }
    return finish(await execute());
  }

  async function handle(req, res) {
    if (req.method !== 'POST') return json(res, 405, { ok: false, code: 'invalid_request' });
    let admission;
    try {
      const key = 'x-pi-gui-planner-conversation';
      const id = Object.hasOwn(req.headers, key) ? req.headers[key] : null;
      check(id === null || typeof id === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(id) && id !== 'classic-chat');
      // One UTF-8 byte can take six JSON bytes. Keep the envelope separate
      // from the decoded prompt budget and preserve the other API contracts.
      const raw = await readBody(req, 6 * nativeInputBytes + 64 * 1024);
      const body = parseJsonObject(raw);
      if (Buffer.byteLength(raw) > 1024 * 1024) {
        check(body.area === 'primary' && ['prepare', 'preparePi', 'submit'].includes(body.method) &&
          typeof body.params?.prompt === 'string' &&
          Buffer.byteLength(raw) - Buffer.byteLength(JSON.stringify(body.params.prompt)) <= 64 * 1024);
        check(Buffer.byteLength(body.params.prompt) <= nativeInputBytes, 'input_limit');
      }
      if ((body.area === 'teams' && body.method === 'act' && body.params?.type === 'startReview' ||
          body.area === 'primary' && body.method === 'submit') &&
          typeof body.params.commandId === 'string') {
        const key = body.params.commandId;
        admission = reviewRequests.get(key) ?? { key, count: 0 };
        if (admission.count++) admission.concurrent = true;
        reviewRequests.set(key, admission);
      }
      const result = await invoke(id, body);
      return json(res, 200, { ok: true, result });
    } catch (error) {
      const code = allowed.has(error?.code) ? error.code : 'unavailable';
      const refused = admission && !admission.concurrent && error?.accepted === false;
      return json(res, code === 'invalid_request' ? 400 : 409, { ok: false, code, ...(refused && { accepted: false }) });
    } finally {
      if (admission && --admission.count === 0) reviewRequests.delete(admission.key);
    }
  }
  return { handle };
}
