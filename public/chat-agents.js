import { $, S } from './state.js';
import { onRuntimeChange, ownerIdentity, runtimeStore } from './runtime-state.js';
import { classicExecutionBranchEpoch } from './execution-timeline-state.js';
import { agentPlatformRequest } from './api.js';
import { captureTaskScope } from './project-task-query.js';
import { showAgentProviders } from './agent-providers.js';
import { createProviderDiscovery } from './agent-provider-discovery.js';
import { confirmModal } from './ui/modal.js';
import { checkPiUpdate } from './pi-update.js';
import { mountAgentPlatform } from './agent-platform.js';
import { createPrimaryAgentChat, handoffNotice } from './primary-agent-chat.js';
import { projectPrimaryAgentTimeline } from './primary-agent-timeline.js';
import { configurePrimaryAgentRouting, primaryAgentRouting } from './primary-agent-routing.js';
import { openActionMenu } from './ui/action-menu.js';
import { closePop, currentAnchor, pop } from './ui/popover.js';
import { openSecondarySurface } from './ui/secondary-surface.js';
import { workspaceView, runtimeComposerInput } from './ui/workspace-surface.js';
import { uiText as t, onUiLanguageChange } from './ui-language.js';
import { resourceEl as el } from './ui/resource-dom.js';

const chatView = () => ['chat', 'runtime'].includes(workspaceView());
function context(recover = false) {
  const scope = captureTaskScope();
  const { conversationId, workspace } = scope;
  const record = conversationId && runtimeStore.get(conversationId);
  const owner = (conversationId ? record?.owner : S.legacyOwner) ?? null;
  if (record?.item?.kind === 'worktree' || !scope.ready || !scope.current() || !workspace.workspaceEpoch ||
      (!owner && !record?.item?.projectDraft && !(recover && record?.item.nativeSessionId))) return null;
  const recoverySession = !owner && !record?.item?.projectDraft && record?.item?.nativeSessionId || null;
  const branchEpoch = conversationId ? record?.branchEpoch : classicExecutionBranchEpoch(owner);
  // The editor belongs to the logical project conversation. Runtime owner and
  // backend generations are request guards, not draft identity. A first Pi
  // send or a host restart may replace either one while the user's Codex
  // draft is still the same draft.
  const key = JSON.stringify([conversationId, workspace]);
  const backend = runtimeStore.backendEpoch(), identity = ownerIdentity(owner), kind = record?.item?.kind;
  const branch = JSON.stringify([key, branchEpoch, identity, backend]);
  // Navigation alone does not revoke an in-flight response. Validate its
  // original record even while a different conversation is on screen.
  function stillBound() {
    if (backend !== runtimeStore.backendEpoch()) return false;
    if (!conversationId) return S.hasProject && !S.switching && S.cwd === workspace.cwd && ownerIdentity(S.legacyOwner) === identity &&
      classicExecutionBranchEpoch(S.legacyOwner) === branchEpoch;
    const next = runtimeStore.get(conversationId);
    return next?.item && !next.item.archived && !next.item.deleted && next.item.kind === kind &&
      Object.keys(workspace).every(k => next.item.workspace?.[k] === workspace[k]) &&
      ownerIdentity(next.owner) === identity && next.branchEpoch === branchEpoch &&
      (!recoverySession || recoverySession === next.item.nativeSessionId);
  }
  return { scope, owner, branchEpoch, key, branch, stillBound, recoverySession };
}

function selectTeamRun(entry, result, params) {
  const { runs } = result;
  const target = params.runId || params.continuation?.runId;
  const command = entry.unconfirmedReview;
  const confirmed = command && command.scopeKey === result.scopeKey && runs.find(run =>
    run.preset.id === command.presetId && run.preset.version === command.presetVersion &&
    run.material.digest === command.materialDigest && run.issue === command.issue &&
    (run.commandId === command.commandId || run.coordination?.batches?.some(batch => batch.commandId === command.commandId)));
  if (confirmed) entry.unconfirmedReview = null;
  const requested = target ? runs.find(run => run.id === target)
    : params.commandId && runs.find(run => run.commandId === params.commandId ||
      run.coordination?.batches?.some(batch => batch.commandId === params.commandId));
  // A historical decision can be made while another request is unresolved.
  // A plain read alone must never adopt an unrelated round as its receipt.
  if (!requested && !confirmed && command && !params.type) return;
  const prior = !['start', 'startManual'].includes(params.type) && runs.find(run => run.id === entry.teamRunId);
  entry.teamRunId = (requested || confirmed || prior || runs.at(-1))?.id;
  return entry.teamRunId;
}

function progress(area, result, teamRunId) {
  if (area === 'teams') {
    const run = result?.runs?.find(row => row.id === teamRunId);
    if (!run) return '';
    if (run.coordination) {
      const { needsYou, inProgress, completed } = run.coordination.summary;
      return t('需要你 ', 'Needs you ') + needsYou.length + t(' · 进行中 ', ' · Running ') + inProgress.length +
        t(' · 已完成 ', ' · Completed ') + completed.length;
    }
    return run.sealed ? t('团队意见已封存', 'Team reviews sealed') : t('团队审阅中', 'Team review in progress');
  }
  const item = result?.item || result?.items?.at(-1);
  if (!item) return '';
  if (item.stopRequested) return t('已请求停止', 'Stop requested');
  if (item.status === 'dispatching') return t('委派中', 'Delegating');
  const count = item.members.filter(member => member.status === 'completed' && !member.stopRequested).length + '/' + item.members.length;
  const state = item.receipt?.state;
  if (state === 'accepted') return t('原会话已接收', 'Accepted by parent');
  if (state === 'sending') return t('带回中', 'Returning');
  if (state === 'unknown' || item.status === 'unknown') return t('结果待核对', 'Check outcome');
  return count + (state === 'pending' ? t(' 已返回，待带回', ' returned, ready to share') : t(' 已返回', ' returned'));
}

const editorKey = (ctx, mode) => JSON.stringify([mode, ctx.key]);

// Collaboration and settings panels keep drafts per workspace. Main messages
// always use the existing Classic or Runtime composer.
export function createChatAgents({ pane, toast, cancelPending, readProjectModels, followClassic = () => {}, onPrimaryChange = () => {} }) {
  const editors = new Map();
  let side, surface, settingsEntry, closeSettings, trigger, renderedBranch;
  function bindingFor(conversationId) {
    const ctx = context(true);
    if (!ctx || conversationId !== undefined && ctx.scope.conversationId !== conversationId) return null;
    if (!ctx.scope.conversationId && (!ctx.owner?.sessionId || !Number.isSafeInteger(ctx.branchEpoch))) return null;
    const binding = { conversationId: ctx.scope.conversationId, workspace: ctx.scope.workspace,
      owner: ctx.owner, branchEpoch: ctx.branchEpoch, current: ctx.stillBound, recoverySession: ctx.recoverySession };
    return binding.recoverySession ? primary.recoveryBinding(binding) : binding;
  }
  async function invokePrimary(method, params, binding) {
    if (!binding?.current()) throw Error('stale_workspace');
    if (binding.recoverySession && (!params.commandId || !['read', 'interrupt', 'cleanup'].includes(method))) {
      throw Error('stale_workspace');
    }
    const response = await agentPlatformRequest(binding.conversationId, {
      owner: binding.owner, workspace: binding.workspace, branchEpoch: binding.branchEpoch,
      area: 'primary', method, params,
    });
    if (response?.ok !== true) throw Object.assign(Error(response?.code || 'unavailable'),
      response?.accepted === false ? { accepted: false } : {});
    return response.result;
  }
  const primary = createPrimaryAgentChat({ invoke: invokePrimary, notify: text => toast(text, 'warn') });
  // The first native echo may arrive before a draft gains its durable owner.
  // Only the exact verified wire message can be collapsed into its user text.
  const echoes = new Map();
  const echoKey = binding => JSON.stringify([binding.conversationId, binding.workspace]);
  const restorable = binding => binding && Number.isSafeInteger(binding.branchEpoch) &&
    (!binding.owner || binding.owner.sessionId);
  const primaryBridge = {
    snapshot(conversationId, lightweight = false) {
      const binding = bindingFor(conversationId);
      return binding ? lightweight ? primary.status(binding) : primary.snapshot(binding) : null;
    },
    async submit({ conversationId, ...request }) {
      const binding = bindingFor(conversationId);
      if (!binding || binding.recoverySession) return { handled: false };
      const state = primary.snapshot(binding);
      if (!state?.selection) {
        if (state?.busy || state?.cleanupPending) return { handled: true, accepted: false };
        return { handled: false };
      }
      const record = binding.conversationId && runtimeStore.get(binding.conversationId);
      if (binding.conversationId ? ['running', 'stopping'].includes(record?.item.activity) :
        S.streaming || S.stopping || S.manualCompaction) {
        toast(t('请先等待当前回复结束，或停止当前任务。', 'Wait for the current reply or stop the task first.'), 'warn');
        return { handled: true, accepted: false };
      }
      return primary.submit({ ...request, binding });
    },
    interrupt(conversationId) {
      const binding = bindingFor(conversationId), state = binding && primary.snapshot(binding);
      if (!state?.busy && !state?.running) return false;
      void primary.interrupt(binding);
      return true;
    },
    project(container, conversationId, mode = 'classic', history = null) {
      const binding = bindingFor(conversationId);
      if (mode === 'classic' && binding?.conversationId) return;
      const state = binding ? primary.snapshot(binding) : null;
      const pending = binding && echoes.get(echoKey(binding));
      if (pending && (!pending.sessionId || pending.sessionId === binding.owner?.sessionId)) {
        state.nativeInputs = [...state.nativeInputs, pending];
      }
      if (mode === 'classic' && (state?.live || state?.turns.length)) followClassic();
      projectPrimaryAgentTimeline(container, state, { mode, history });
    },
    async switchProject(conversationId, write) {
      const binding = bindingFor(conversationId);
      if (!binding) return write();
      if (!primary.status(binding).selection && primary.status(binding).restored) return write();
      const revision = primary.snapshot(binding).selectionRevision;
      if (await write() !== true || !binding.current() ||
          revision !== primary.snapshot(binding).selectionRevision) return false;
      primary.select(binding, null);
      void primary.persistSelection(binding, null);
      return true;
    },
    selectProject(conversationId) {
      const binding = bindingFor(conversationId);
      if (binding && (primary.status(binding).selection || !primary.status(binding).restored)) {
        primary.select(binding, null);
        void primary.persistSelection(binding, null);
      }
    },
    async preparePi(text, conversationId) {
      const binding = bindingFor(conversationId);
      if (!restorable(binding) || binding.recoverySession) return {};
      try {
        if (!await primary.readyForPi(binding)) return {};
        const state = primary.status(binding);
        if (!state.turnCount || state.needsPiHandoff === false || /^\s*[!/]/.test(text)) return { message: text };
        const result = await invokePrimary('preparePi', { prompt: text }, binding);
        if (!binding.current() || primary.status(binding).selection) throw Error('stale_workspace');
        const notice = handoffNotice(result.contextCounts);
        if (notice) toast(notice, 'warn');
        if (result.message !== text) {
          const key = echoKey(binding);
          echoes.delete(key);
          echoes.set(key, { wireText: result.message, prompt: text, sessionId: binding.owner?.sessionId });
          if (echoes.size > 32) echoes.delete(echoes.keys().next().value);
          primaryVisit = null;
        }
        return result;
      } catch {
        toast(t('未能交接会话历史，未发送。草稿已保留。', 'Could not transfer history. Message not sent. Draft kept.'), 'warn');
        return {};
      }
    },
    cleanup() { const binding = bindingFor(); if (binding) void primary.cleanup(binding); },
  };
  configurePrimaryAgentRouting(primaryBridge);
  primary.subscribe((state, key, current) => {
    primaryBridge.project(S.thread, undefined, 'classic');
    onPrimaryChange(current ? state : null, key);
  });
  let primaryVisit;
  function refreshPrimary() {
    const binding = bindingFor();
    if (!restorable(binding)) { primaryVisit = null; return; }
    const active = binding.conversationId ? runtimeStore.get(binding.conversationId)?.item.activity === 'running' : S.streaming;
    if (active) { primaryVisit = null; return; }
    const visit = JSON.stringify([binding.conversationId, binding.workspace, binding.owner, binding.branchEpoch]);
    if (primaryVisit === visit) return;
    primaryVisit = visit;
    void primary.restore(binding).then(state => {
      if (primaryVisit === visit && !state.restored) primaryVisit = null;
    });
  }
  const summary = el('div', 'agent-progress');
  function current(entry) {
    const ctx = context();
    return ctx && editorKey(ctx, entry.mode) === entry.key &&
      entry.branch === ctx.branch ? ctx : null;
  }
  function release(entry) {
    entry.host.remove();
    if (entry.panel.hasDraft() || entry.pending || entry.status.size) return;
    editors.delete(entry.key);
    entry.panel.dispose();
  }
  function focusPi() {
    const input = workspaceView() === 'runtime' ? runtimeComposerInput() : $('input');
    (input && !input.disabled ? input : trigger)?.focus({ preventScroll: true });
  }
  function render() {
    const ctx = chatView() && editors.size ? context() : null;
    renderedBranch = ctx?.branch;
    summary.remove();
    if (!ctx) return;
    const activity = editors.get(editorKey(ctx, 'side'));
    if (!activity || activity.branch !== ctx.branch || !activity.status.size) return;
    summary.replaceChildren();
    for (const [area, text] of activity.status) {
      const button = el('button', 'btn tiny ghost', text + t(' · 详情', ' · Details'));
      button.type = 'button';
      button.onclick = () => { if (current(activity)) showSide(area, true); };
      summary.append(button);
    }
    const input = ctx.scope.conversationId ? runtimeComposerInput()?.closest('.rtc-composer') : $('chatComposer');
    input?.prepend(summary);
  }
  function editor(ctx, mode, initialArea) {
    const key = editorKey(ctx, mode);
    const existing = editors.get(key);
    if (existing) {
      if (existing.branch !== ctx.branch) {
        existing.branch = ctx.branch;
        existing.generation++;
        existing.teamRunId = null;
        existing.unconfirmedReview = null;
        existing.status.clear();
        existing.writes.clear();
        existing.deferredReads.clear();
        existing.versions.clear();
        existing.panel.rebind?.();
      } else {
        // A background action may have finished while its follow-up read
        // could not be issued. Refresh only that editor, never repeat an act.
        for (const area of existing.deferredReads) existing.panel.refresh(area);
        existing.deferredReads.clear();
      }
      return existing;
    }
    const entry = { key, mode, contextKey: ctx.key, branch: ctx.branch, generation: 0,
      host: el('div', 'agent-editor'), status: new Map(), writes: new Map(), pending: 0,
      deferredReads: new Set(), versions: new Map() };
    editors.set(key, entry);
    entry.panel = mountAgentPlatform(entry.host, {
      mode, initialArea,
      readDraft: mode === 'settings' ? () => {
        if (!current(entry) || settingsEntry !== entry || workspaceView() !== 'settings') return '';
        // The Runtime surface is hidden in settings. Its owner still keeps
        // the live text draft, independently of the visible textarea.
        return (ctx.scope.conversationId ? runtimeStore.get(ctx.scope.conversationId)?.draft : $('input')?.value) || '';
      } : mode === 'side' ? () => {
        if (!current(entry) || !surface?.isVisible() || S.openingRuntimeChat) return '';
        return (ctx.scope.conversationId ? runtimeComposerInput() : $('input'))?.value || '';
      } : null,
      onBack() {
        if (settingsEntry === entry) closeSettings?.();
        if (side === entry) { pane.close(); focusPi(); }
      },
      async invoke(area, method, params) {
        const bound = current(entry);
        const read = ['read', 'activeStops', 'pendingPermit', 'capabilities'].includes(method);
        if (!bound || bound.branch !== entry.branch) {
          if (read) entry.deferredReads.add(area);
          throw Error('unavailable');
        }
        if (!read && mode === 'settings' && (workspaceView() !== 'settings' || settingsEntry !== entry ||
          !entry.host.isConnected || !['profiles', 'teams', 'material'].includes(area))) throw Error('unavailable');
        if (!read && mode !== 'settings' && (!chatView() || S.openingRuntimeChat ||
            side !== entry || !surface?.isVisible())) throw Error('unavailable');
        const { scope, owner, branchEpoch } = bound;
        const tracked = ['teams', 'delegations'].includes(area) && ['act', 'read'].includes(method);
        const writing = tracked && ['delegate', 'invite', 'followup', 'startReview', 'deliver'].includes(params.type);
        // Stop is a state-changing acknowledgement too. It must advance the
        // same area version as dispatch so an older history read cannot erase
        // the confirmed stop status from the project summary.
        const statusWrite = writing || (area === 'teams' && method === 'act' &&
          ['pauseTeam', 'transferTeam', 'recoverTeam', 'decideTask', 'stopTeam'].includes(params.type)) || (area === 'delegations' && method === 'act' && params.type === 'stop');
        const version = (entry.versions.get(area) || 0) + 1;
        // A ledger snapshot taken while dispatch is being admitted can
        // contain only previous batches. It cannot report this write's state.
        const trackRead = tracked && !writing && !entry.writes.has(area);
        if (trackRead || statusWrite) entry.versions.set(area, version);
        if (statusWrite) {
          entry.writes.set(area, version);
          if (writing) entry.status.set(area, params.type === 'deliver' ? t('带回中', 'Returning') : t('正在等待成员回复', 'Waiting for replies'));
          render();
        }
        const generation = entry.generation;
        const ownsResponse = () => editors.get(key) === entry && entry.generation === generation && bound.stillBound();
        entry.pending++;
        try {
          const response = await agentPlatformRequest(scope.conversationId, {
            owner, workspace: scope.workspace, branchEpoch, area, method, params,
          });
          // An already-issued request can finish in a detached editor. The
          // result belongs to that editor only. Rendering reselects by key.
          // An obsolete response is not a server revocation. Never let it
          // revoke the new editor or clear its unsubmitted drafts.
          if (!ownsResponse()) throw Error('superseded');
          if (response?.ok !== true) {
            const error = Error(response?.code || (method === 'submit' ? 'unknown' : 'unavailable'));
            if (response?.accepted === false) error.accepted = false;
            throw error;
          }
          if ((trackRead || statusWrite) && entry.versions.get(area) === version) {
            const teamRunId = area === 'teams' && response.result?.runs && selectTeamRun(entry, response.result, params);
            const text = params.type === 'stop' && !params.memberId
              ? t('已请求停止', 'Stop requested')
              : progress(area, response.result, teamRunId);
            if (text) entry.status.set(area, text);
            render();
          }
          return response.result;
        } catch (error) {
          if (statusWrite && ownsResponse() && entry.writes.get(area) === version) {
            if (area === 'teams') {
              if (params.runId) entry.teamRunId = params.runId;
              if (params.type === 'startReview' && error.accepted !== false) {
                const { scopeKey, presetId, presetVersion, commandId, materialDigest, issue } = params;
                entry.unconfirmedReview = { scopeKey, presetId, presetVersion, commandId, materialDigest, issue };
                entry.teamRunId = null;
              }
              // Only admission can certify that no review started. A material
              // error alone may also be reported after another request won.
              entry.status.set(area, error.accepted === false
                ? t('团队审阅未受理', 'Team review not accepted') : t('结果待核对', 'Check outcome'));
            } else {
              const changed = ['material_changed', 'material_incomplete'].includes(error.message);
              if (changed) entry.writes.set(area, 'material_changed');
              entry.status.set(area, changed ? t('请重新核对材料', 'Review material again') : t('结果待核对', 'Check outcome'));
            }
          }
          render();
          throw error;
        } finally {
          if (statusWrite && entry.generation === generation && entry.writes.get(area) === version) entry.writes.delete(area);
          entry.pending--;
        }
      },
    });
    return entry;
  }

  function ready() {
    const ctx = context();
    if (!chatView() || S.openingRuntimeChat || !ctx) {
      toast(t('请等待项目或会话就绪。', 'Wait for the project or conversation to be ready.'), 'warn');
      return null;
    }
    return ctx;
  }
  // Capture a visit when the primary model picker opens. Detection has no
  // draft, file or history payload. Selection never invokes either sender.
  const discovery = createProviderDiscovery();
  function providerDirectory(ctx) {
    const { scope, owner, branchEpoch } = ctx;
    const key = JSON.stringify([ctx.branch, ctx.recoverySession, S.workspaceGeneration]);
    return discovery.bind(key, () => scope.current() && ctx.stillBound(), async () => {
      const response = await agentPlatformRequest(scope.conversationId, {
        owner, workspace: scope.workspace, branchEpoch, area: 'primary', method: 'probe', params: {},
      });
      if (response?.ok !== true) {
        const transient = response?.network || ['unavailable', 'request_timeout', 'conflict'].includes(response?.code);
        throw Error(transient ? 'unavailable' : 'probe_rejected');
      }
      return response.result;
    });
  }
  let classicMenuCurrent;
  function agentRoutes() {
    const ctx = chatView() && !S.openingRuntimeChat && context();
    if (!ctx) return null;
    const { scope } = ctx;
    const binding = bindingFor(scope.conversationId);
    // Discovery has no prompt or history. A Classic connection can show its
    // directory before its branch arrives, but cannot select until bound.
    if (binding && primary.status(binding).nativeOnly) return null;
    const bound = () => chatView() && !S.openingRuntimeChat && scope.current() && ctx.stillBound();
    // The selected model and its slider share one probe for this open menu.
    let latest, closed = false;
    const current = () => !closed && bound();
    if (!scope.conversationId) classicMenuCurrent = current;
    pop.addEventListener('pi-gui:popover-close', () => {
      closed = true;
      latest = null;
      if (classicMenuCurrent === current) classicMenuCurrent = null;
    }, { once: true });
    return { current, openSettings: () => $('navAgentProviders').click(), useProject() {
      if (current()) primaryBridge.selectProject(scope.conversationId);
    }, async probe() {
      if (!current()) throw Error('stale_workspace');
      const attempt = latest = {};
      const result = await providerDirectory(ctx).probe();
      if (!current() || latest !== attempt) throw Error('unavailable');
      return attempt.result = result;
    }, select(route, result) {
      if (!current() || !result || result !== latest?.result) return false;
      const binding = bindingFor(scope.conversationId);
      if (!binding || !bound()) return false;
      if (!primary.select(binding, route)) return false;
      void primary.persistSelection(binding, route);
      return true;
    } };
  }
  function showSide(area, detail = false) {
    const ctx = ready();
    if (!ctx) return;
    if (!pane || (area !== 'profiles' && (!ctx.owner?.sessionId || !Number.isSafeInteger(ctx.branchEpoch)))) {
      toast(t('请先打开已有 Pi 会话，或发送第一条 Pi 消息。', 'Open a Pi session or send your first Pi message.'), 'warn');
      return;
    }
    cancelPending();
    if (side && !current(side)) surface?.close();
    const opened = openSecondarySurface('agent-workspace', (host, life) => {
      surface = life;
      host.classList.add('agent-workspace-surface');
      const entry = side = editor(ctx, 'side', area);
      host.append(entry.host);
      life.onDispose(() => {
        if (side === entry) {
          surface = side = null;
          release(entry);
        }
      });
    }, { label: t('Agent 协作', 'Agent workspace'), temporary: true });
    if (!opened) return toast(t('请先关闭一个工作标签。', 'Close a work tab first.'), 'warn');
    if (area) side.panel.open(area);
    let item;
    if (detail && area === 'teams' && side.teamRunId) {
      const rows = [...side.host.querySelectorAll('[data-area=teams] summary')];
      const history = rows.find(row => row.dataset.team === 'run-' + side.teamRunId);
      if (history) for (const row of [rows.find(n => n.dataset.team === 'older'), history]) {
        if (row && !row.parentElement.open) row.click();
      }
      item = history || [...side.host.querySelectorAll('[data-run-id]')].find(n => n.dataset.runId === side.teamRunId);
    } else if (detail && area !== 'teams') item = side.host.querySelector('[data-batch]');
    if (item) {
      item.tabIndex = -1;
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: 'start', container: 'nearest' });
    } else side.host.querySelector('[aria-checked=true]')?.focus({ preventScroll: true });
    return side;
  }
  function providers(present) {
    showAgentProviders(present, () => {
      // Provider inspection also works from registered history without
      // resuming Pi or acquiring a binding for a new turn.
      const ctx = context(true);
      if (!ctx) return null;
      const { scope, owner, branchEpoch } = ctx;
      const record = () => runtimeStore.get(scope.conversationId);
      const restoring = scope.conversationId && !owner?.sessionId && record()?.item.nativeSessionId;
      return {
        cwd: scope.workspace.cwd,
        current: () => scope.current() && ctx.stillBound(),
        resumeState() {
          if (!restoring || !scope.current()) return null;
          const { item, owner: next } = record();
          if (item.lifecycle === 'ready' && next?.sessionId === restoring) return 'ready';
          if (item.lifecycle === 'dormant' && !next) return 'dormant';
          return item.lifecycle === 'starting' ? 'starting' : 'failed';
        },
        watchResume: restoring ? onRuntimeChange : null,
        async updates(method, params) {
          if (method === 'apply') discovery.clear();
          try {
            const response = await agentPlatformRequest(scope.conversationId, { owner, workspace: scope.workspace,
              branchEpoch, area: 'updates', method, params });
            if (!response?.ok) throw Error('unavailable');
            if (response.result.piUpdated) void checkPiUpdate();
            return response.result;
          } finally {
            if (method === 'apply') discovery.clear();
          }
        },
        read: () => readProjectModels(scope, owner, Boolean(ctx.recoverySession)),
        ...providerDirectory(ctx),
      };
    }, confirmModal);
  }
  function settings(present) {
    const ctx = context();
    let entry;
    present((card, close) => {
      if (!ctx || !ctx.stillBound()) {
        const back = el('button', 'btn tiny ghost', t('返回设置', 'Back to settings'));
        back.type = 'button';
        back.onclick = close;
        card.append(el('p', 'settings-description', t('请先打开项目，再管理角色与团队。', 'Open a project to manage roles and teams.')), back);
        return;
      }
      entry = settingsEntry = editor(ctx, 'settings', 'profiles');
      closeSettings = close;
      card.append(entry.host);
    }, () => {
      if (entry && entry === settingsEntry) {
        settingsEntry = closeSettings = null;
        release(entry);
      }
    });
  }

  const mentions = {
    async list({ query, mode }, signal) {
      const ctx = context();
      if (mode !== 'runtime' || !ctx?.scope.conversationId || !ctx.owner?.sessionId || !chatView()) return [];
      const { scope, owner, branchEpoch } = ctx;
      const current = () => !S.openingRuntimeChat && chatView() && scope.current() && ctx.stillBound();
      const response = await agentPlatformRequest(scope.conversationId, {
        owner, workspace: scope.workspace, branchEpoch, area: 'delegations', method: 'invitees', params: {},
      });
      if (signal.aborted || !current() || !response?.ok) return [];
      const { branch, members, roles } = response.result;
      return [
        ...members.map(member => ({
          id: 'member:' + member.id, memberId: member.id, target: member.target, branch, current,
          title: (member.role?.name || member.target) + ' · ' + member.id.slice(0, 8),
          hint: member.model, group: t('已在场成员', 'Current members'),
        })),
        ...roles.map(({ id, version, name, duty, executor }) => ({
          id: 'role:' + id, role: { id, version }, target: executor.agent, branch, current, title: name, duty,
          hint: executor.agent + ' · ' + executor.model + ' · v' + version, group: t('可邀请角色', 'Available roles'),
        })),
      ].filter(row => (row.title + ' ' + row.hint).toLowerCase().includes(query.toLowerCase()));
    },
    stage({ task, targets, valid, accepted, attachments }) {
      if (attachments) return toast(t('请先移除附件，再在右栏核对外发材料。', 'Remove attachments and review the material in the panel.'), 'warn');
      if (!valid()) return toast(t('邀请已过期，请重新选择成员。', 'Invitation expired. Select members again.'), 'warn');
      if (!task) return toast(t('请填写要委派的任务。', 'Enter a task to delegate.'), 'warn');
      const memberId = targets.find(item => item.memberId)?.memberId;
      if (targets.length > 16 || memberId && targets.length !== 1) {
        return toast(t('一次可邀请最多 16 个角色，或追问一位在场成员。', 'Invite up to 16 roles or follow up with one member.'), 'warn');
      }
      const entry = showSide('delegations');
      const command = { type: 'invite', task, branch: targets[0].branch,
        ...(memberId ? { memberId } : { roles: targets.map(item => item.role) }) };
      if (entry && !entry.panel.invite({ command, targets, valid, accepted })) {
        toast(t('请先核对右栏中的委派。', 'Check the pending delegation first.'), 'warn');
      }
    },
  };
  function menu(anchor) {
    trigger = anchor;
    const recovery = bindingFor();
    if (recovery?.recoverySession && primary.status(recovery).cleanupPending) {
      openActionMenu(anchor, [{ label: t('重试清理', 'Retry cleanup'), onClick() {
        if (recovery.current()) void primary.cleanup(recovery);
      } }]);
      return;
    }
    const ctx = ready();
    if (!ctx) return;
    const choose = fn => () => { if (context()?.branch === ctx.branch) fn(); };
    openActionMenu(anchor, [
      { label: t('Pi · 当前对话', 'Pi · Current chat'), onClick: choose(() => { primaryBridge.selectProject(); focusPi(); }) },
      ...(primaryBridge.snapshot()?.cleanupPending ? [{
        label: t('重试清理', 'Retry cleanup'), onClick: choose(() => primaryBridge.cleanup()),
      }] : []),
      { separator: true },
      { label: t('委派给 Agent', 'Delegate to agents'), onClick: choose(() => showSide('delegations')) },
      { label: t('团队审阅', 'Team review'), onClick: choose(() => showSide('teams')) },
      { label: t('Agent 角色', 'Agent profiles'), onClick: choose(() => showSide('profiles')) },
      { label: t('隔离预览', 'Isolated preview'), onClick: choose(() => showSide('integration')) },
    ]);
  }
  function reconcile(event) {
    refreshPrimary();
    // Classic can change branch with the same owner before any editor opens.
    if (classicMenuCurrent && currentAnchor() === $('btnModel') && !classicMenuCurrent()) {
      closePop({ immediate: true });
    }
    if (!editors.size) return;
    if (side && event?.type === 'pi-gui:workspace-view' && !chatView()) surface?.close();
    if (side && !current(side)) {
      const stale = side;
      surface?.close();
      if (stale.panel.hasDraft() && context()?.key === stale.contextKey) {
        toast(t('会话已更新，草稿已保留。请重新核对材料。', 'Session changed. Drafts kept. Review the material again.'), 'warn');
      }
    }
    render();
  }
  const removeListeners = [];
  for (const name of ['workspace-view', 'workspace-generation', 'git-scope', 'session-evidence-context', 'classic-transport']) {
    const listener = name === 'session-evidence-context' ? () => queueMicrotask(reconcile) : reconcile;
    document.addEventListener('pi-gui:' + name, listener);
    removeListeners.push(() => document.removeEventListener('pi-gui:' + name, listener));
  }
  removeListeners.push(onRuntimeChange(() => {
    refreshPrimary();
    if (editors.size && chatView() && renderedBranch !== context()?.branch) reconcile();
  }), onUiLanguageChange(render));
  const classicProjection = new MutationObserver(records => {
    if (!records.some(record => !record.target.parentElement?.closest('[data-primary-turn]') &&
      (record.type === 'characterData' || [...record.addedNodes, ...record.removedNodes]
        .some(node => node.nodeType === 1 && !node.matches('[data-primary-turn]'))))) return;
    primaryBridge.project(S.thread, undefined, 'classic');
  });
  if ($('stream')) classicProjection.observe($('stream'), { subtree: true, childList: true, characterData: true });
  queueMicrotask(refreshPrimary);
  function dispose() {
    discovery.clear();
    for (const remove of removeListeners.splice(0)) remove();
    classicProjection.disconnect();
    primary.dispose();
    if (primaryAgentRouting() === primaryBridge) configurePrimaryAgentRouting(null);
  }
  return { menu, providers, settings, mentions, agentRoutes, primary: primaryBridge, dispose };
}
