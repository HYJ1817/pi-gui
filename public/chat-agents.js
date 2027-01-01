import { $, S } from './state.js';
import { onRuntimeChange, ownerIdentity, runtimeStore } from './runtime-state.js';
import { classicExecutionBranchEpoch } from './execution-timeline-state.js';
import { agentPlatformRequest } from './api.js';
import { captureTaskScope } from './project-task-query.js';
import { mountAgentPlatform } from './agent-platform.js';
import { createProjectPi } from './agent-project-pi.js';
import { openActionMenu } from './ui/action-menu.js';
import { closePop, currentAnchor, pop } from './ui/popover.js';
import { openSecondarySurface } from './ui/secondary-surface.js';
import { workspaceView, runtimeComposerInput } from './ui/workspace-surface.js';
import { uiText as t, onUiLanguageChange } from './ui-language.js';
import { resourceEl as el } from './ui/resource-dom.js';

const chatView = () => ['chat', 'runtime'].includes(workspaceView());
function context() {
  const scope = captureTaskScope();
  const { conversationId, workspace } = scope;
  const record = conversationId && runtimeStore.get(conversationId);
  const owner = (conversationId ? record?.owner : S.legacyOwner) ?? null;
  if (!scope.ready || !scope.current() || !workspace.workspaceEpoch ||
      (!owner && !record?.item?.projectDraft)) return null;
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
      ownerIdentity(next.owner) === identity && next.branchEpoch === branchEpoch;
  }
  return { scope, owner, branchEpoch, key, branch, stillBound };
}

function progress(area, result) {
  if (area === 'teams') {
    const run = result?.runs?.at(-1);
    if (!run) return '';
    return run.sealed ? t('团队意见已封存', 'Team reviews sealed') : t('团队审阅中', 'Team review in progress');
  }
  const item = result?.item || result?.items?.at(-1);
  if (!item) return '';
  if (item.stopRequested) return t('已请求停止', 'Stop requested');
  if (item.status === 'dispatching') return t('委派中', 'Delegating');
  const count = item.members.filter(member => member.status === 'completed').length + '/' + item.members.length;
  const state = item.receipt?.state;
  if (state === 'accepted') return t('原会话已接收', 'Accepted by parent');
  if (state === 'sending') return t('带回中', 'Returning');
  if (state === 'unknown' || item.status === 'unknown') return t('结果待核对', 'Check outcome');
  return count + (state === 'pending' ? t(' 已返回，待带回', ' returned, ready to share') : t(' 已返回', ' returned'));
}

const editorKey = (ctx, mode) => JSON.stringify([mode, ctx.key]);

// The chat and tab are presentations. Keep editors with their original
// workspace and owner, even when the tab is closed or a sibling is selected.
// Only the visible owner can issue commands. No content goes into web storage.
export function createChatAgents({ pane, toast, cancelPending, onSwitch, projectModels }) {
  const center = $('codexChat'), threads = $('codexThreads');
  const editors = new Map();
  let chat, side, surface, trigger, renderedBranch, sidebarKey;
  const inChat = () => !!chat;
  const summary = el('div', 'agent-progress');
  function current(entry) {
    const ctx = context();
    return ctx && editorKey(ctx, entry.mode) === entry.key &&
      (entry.mode === 'chat' || entry.branch === ctx.branch) ? ctx : null;
  }
  function release(entry) {
    entry.host.remove();
    if (entry.panel.hasDraft() || entry.pending || entry.status.size || entry.history?.some(item => item.value)) return;
    editors.delete(entry.key);
    entry.panel.dispose();
  }
  function focusPi() {
    const input = workspaceView() === 'runtime' ? runtimeComposerInput() : $('input');
    (input && !input.disabled ? input : trigger)?.focus({ preventScroll: true });
  }
  function returnToPi(focus = false) {
    if (!chat) return;
    const previous = chat;
    previous.visit++;
    previous.panel.leaveChat();
    chat = null;
    center.hidden = true;
    delete $('workspace').dataset.codex;
    for (const id of ['chatView', 'chatComposer', 'runtimeView']) $(id).inert = false;
    release(previous);
    if (focus) focusPi();
    onSwitch();
    render();
  }
  function render() {
    const ctx = chatView() && editors.size ? context() : null;
    renderedBranch = ctx?.branch;
    const saved = ctx && editors.get(editorKey(ctx, 'chat'));
    const next = JSON.stringify([ctx?.key, !!chat, saved?.selected, saved?.history?.slice(0, 5)]);
    if (sidebarKey !== next) {
      sidebarKey = next;
      threads.replaceChildren();
      threads.hidden = true;
      if (saved?.history?.length) renderThreads(ctx, saved);
    }
    summary.remove();
    if (!ctx || chat) return;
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
  function renderThreads(ctx, saved) {
    const heading = el('div', 'agent-history-label', t('独立对话 · ', 'Independent chat · ') + ctx.scope.workspace.cwd.split(/[\\/]/).pop());
    threads.append(heading);
    for (const { value, label } of saved.history.slice(0, 5)) {
      const button = el('button', 'nav-item');
      button.type = 'button';
      button.append(el('span', 'ni-label', label));
      button.title = label;
      if (chat === saved && saved.selected === value) button.setAttribute('aria-current', 'true');
      button.onclick = () => { if (current(saved)) showChat(value); };
      threads.append(button);
    }
    threads.hidden = false;
  }
  function captureProject(entry) {
    const bound = current(entry);
    if (!bound || bound.branch !== entry.branch || !chatView() || S.openingRuntimeChat || chat !== entry) return null;
    const { generation, visit } = entry;
    return {
      ...bound,
      generation,
      current: () => chat === entry && visit === entry.visit && generation === entry.generation
        && chatView() && !S.openingRuntimeChat && bound.scope.current() && bound.stillBound(),
    };
  }
  function editor(ctx, mode, initialArea) {
    const key = editorKey(ctx, mode);
    const existing = editors.get(key);
    if (existing) {
      if (existing.branch !== ctx.branch) {
        existing.branch = ctx.branch;
        existing.generation++;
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
    const entry = { key, mode, contextKey: ctx.key, branch: ctx.branch, generation: 0, visit: 0,
      host: el('div', 'agent-editor'), status: new Map(), writes: new Map(), pending: 0,
      deferredReads: new Set(), versions: new Map() };
    editors.set(key, entry);
    entry.panel = mountAgentPlatform(entry.host, {
      mode, initialArea,
      projectPi: mode === 'chat' && projectModels ? createProjectPi({
        ...projectModels, capture: () => captureProject(entry), returnToPi: () => returnToPi(true),
      }) : undefined,
      readDraft: mode === 'side' ? () => {
        if (!current(entry) || !surface?.isVisible() || chat || S.openingRuntimeChat) return '';
        return (ctx.scope.conversationId ? runtimeComposerInput() : $('input'))?.value || '';
      } : null,
      onBack() {
        if (chat === entry) returnToPi(true);
        if (side === entry) { pane.close(); focusPi(); }
      },
      onHistory(options, selected) {
        entry.history = options;
        entry.selected = selected;
        render();
      },
      async invoke(area, method, params) {
        const bound = current(entry);
        const read = ['read', 'activeStops', 'pendingPermit', 'capabilities'].includes(method);
        if (!bound || bound.branch !== entry.branch) {
          if (read) entry.deferredReads.add(area);
          throw Error('unavailable');
        }
        if (!read && (!chatView() || S.openingRuntimeChat ||
            (mode === 'chat' ? chat !== entry : side !== entry || !surface?.isVisible()))) throw Error('unavailable');
        const { scope, owner, branchEpoch } = bound;
        const tracked = ['teams', 'delegations'].includes(area) && ['act', 'read'].includes(method);
        const writing = tracked && ['delegate', 'followup', 'startReview', 'deliver'].includes(params.type);
        // Stop is a state-changing acknowledgement too. It must advance the
        // same area version as dispatch so an older history read cannot erase
        // the confirmed stop status from the project summary.
        const statusWrite = writing || (area === 'delegations' && method === 'act' && params.type === 'stop');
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
            const text = params.type === 'stop'
              ? t('已请求停止', 'Stop requested')
              : progress(area, response.result);
            if (text) entry.status.set(area, text);
            render();
          }
          return response.result;
        } catch (error) {
          if (statusWrite && ownsResponse() && entry.writes.get(area) === version) {
            if (area === 'teams') {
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
  function showChat(id) {
    const ctx = ready();
    if (!ctx) return;
    cancelPending();
    chat = editor(ctx, 'chat');
    center.replaceChildren(chat.host);
    center.hidden = false;
    chat.panel.refreshProject();
    $('workspace').dataset.codex = 'true';
    for (const id of ['chatView', 'chatComposer', 'runtimeView']) $(id).inert = true;
    if (id !== undefined) chat.panel.selectChat(id);
    onSwitch();
    render();
    const input = center.querySelector('.ac-prompt');
    (input?.offsetWidth ? input : center.querySelector('[data-platform=back]'))?.focus({ preventScroll: true });
    return chat;
  }

  // Capture a visit when the primary model picker opens. Detection has no
  // draft, file or history payload. Selection never invokes either sender.
  let classicMenuCurrent;
  function agentRoutes() {
    const ctx = !chat && chatView() && !S.openingRuntimeChat && context();
    if (!ctx) return null;
    const { scope, owner, branchEpoch } = ctx;
    const bound = () => chatView() && !S.openingRuntimeChat && scope.current() && ctx.stillBound();
    const current = () => !chat && bound();
    if (!scope.conversationId) {
      classicMenuCurrent = current;
      pop.addEventListener('pi-gui:popover-close', () => { classicMenuCurrent = null; }, { once: true });
    }
    let latest;
    return { current, async probe() {
      if (!current()) throw Error('stale_workspace');
      const attempt = latest = {};
      const response = await agentPlatformRequest(scope.conversationId, {
        owner, workspace: scope.workspace, branchEpoch, area: 'conversations', method: 'probe', params: {},
      });
      if (!current() || latest !== attempt || response?.ok !== true) throw Error('unavailable');
      return attempt.result = response.result;
    }, async select(route, result) {
      if (!current() || !result || result !== latest?.result) return false;
      latest = null;
      const opened = showChat();
      if (!opened) return false;
      const initialFocus = document.activeElement;
      const visit = ++opened.visit;
      const active = () => chat === opened && visit === opened.visit && bound();
      let applied = false;
      try { applied = await opened.panel.selectRoute(route, result, active); }
      catch { /* Preserve both editors and report the unavailable route. */ }
      if (!active()) return false;
      if (!applied) toast(t('未能选择该模型，请重新检测。', 'Could not select this model. Check again.'), 'warn');
      else if (document.activeElement === initialFocus) center.querySelector('.ac-prompt')?.focus({ preventScroll: true });
      return applied;
    } };
  }
  function showSide(area, detail = false) {
    const ctx = ready();
    if (!ctx) return;
    if (!pane || !ctx.owner?.sessionId || !Number.isSafeInteger(ctx.branchEpoch)) {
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
    const item = detail && side.host.querySelector(area === 'teams' ? '[data-run-id]' : '[data-batch]');
    if (item) {
      item.tabIndex = -1;
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: 'start', container: 'nearest' });
    } else side.host.querySelector('[aria-checked=true]')?.focus({ preventScroll: true });
  }
  function menu(anchor) {
    trigger = anchor;
    const ctx = ready();
    if (!ctx) return;
    const choose = fn => () => { if (context()?.branch === ctx.branch) fn(); };
    openActionMenu(anchor, [
      { label: t('Pi · 当前对话', 'Pi · Current chat'), onClick: focusPi },
      { label: t('Codex / Pi · 独立对话', 'Codex / Pi · Independent chat'), onClick: choose(() => showChat()) },
      { separator: true },
      { label: t('委派给 Agent', 'Delegate to agents'), onClick: choose(() => showSide('delegations')) },
      { label: t('团队审阅', 'Team review'), onClick: choose(() => showSide('teams')) },
      { label: t('隔离预览', 'Isolated preview'), onClick: choose(() => showSide('integration')) },
    ]);
  }
  function reconcile(event) {
    // Classic can change branch with the same owner before any editor opens.
    if (classicMenuCurrent && currentAnchor() === $('btnModel') && !classicMenuCurrent()) {
      closePop({ immediate: true });
    }
    if (!editors.size) return;
    if (side && event?.type === 'pi-gui:workspace-view' && !chatView()) surface?.close();
    if (chat) {
      const ctx = current(chat);
      if (event?.type === 'pi-gui:workspace-view' || !ctx) returnToPi();
      else if (chat.branch !== ctx.branch) {
        editor(ctx, 'chat');
        chat.panel.refreshProject();
      }
    }
    if (side && !current(side)) {
      const stale = side;
      surface?.close();
      if (stale.panel.hasDraft() && context()?.key === stale.contextKey) {
        toast(t('会话已更新，草稿已保留。请重新核对材料。', 'Session changed. Drafts kept. Review the material again.'), 'warn');
      }
    }
    render();
  }
  for (const name of ['workspace-view', 'workspace-generation', 'git-scope', 'session-evidence-context', 'classic-transport']) {
    document.addEventListener('pi-gui:' + name, name === 'session-evidence-context'
      ? () => queueMicrotask(reconcile) : reconcile);
  }
  const refreshProject = () => chat?.panel.refreshProject();
  for (const name of ['provider-visibility-change', 'model-catalog-change', 'classic-transport']) {
    document.addEventListener('pi-gui:' + name, refreshProject);
  }
  window.addEventListener('focus', refreshProject);
  onRuntimeChange(frame => {
    if (editors.size && chatView() && renderedBranch !== context()?.branch) reconcile();
    if (frame?.type === 'runtime_transport') refreshProject();
  });
  onUiLanguageChange(render);
  return { menu, inChat, returnToPi, agentRoutes, refreshProject };
}
