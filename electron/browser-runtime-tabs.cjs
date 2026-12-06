'use strict';

const { randomUUID } = require('node:crypto');
const { safeUrl } = require('./browser-agent-policy.cjs');

function createRuntimeBrowserTabs({ createController, createAgent, acquireProfile, visible, onState = () => {},
  onDrained = () => {}, onAgentOpen = () => {}, authorize, listProfiles }) {
  const tabs = new Map();
  const closing = new Map();
  const creating = new Set();
  let active = null;
  let enabled = false;
  let disposed = false;
  let epoch = 0;
  let geometry = null;
  let occluded = true;
  let presentationRevision = 0;
  let selection = new AbortController();
  let preview = null;
  let previewRevision = 0;
  let snapshotRevision = 0;

  const maybeTab = id => tabs.get(id ?? active);
  const error = code => ({ ok: false, code });
  const isActive = tab => active === tab.id;
  const tabState = tab => tab.recoveryState ?? tab.controller.getState();
  const viewState = () => (maybeTab() && tabState(maybeTab())) || {
    open: false, url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: null,
  };
  const snapshot = () => ({
    activeTabId: active,
    revision: snapshotRevision,
    preview: preview ? { ...preview } : null,
    tabs: [...tabs.values()].map(tab => {
      const { id, lease, controller, agent, control, activity } = tab;
      return {
        id, profileId: lease.id, control, activity:activity?.name || null, ...tabState(tab), busy: agent.status().busy === true,
        documentGeneration: controller.getDocumentGeneration?.() ?? 0,
      };
    }),
  });
  const canRead = tab => enabled && !disposed && tab && tab.control !== 'user';
  function status(tab = maybeTab()) {
    const current = tab?.agent.status();
    return { available: !disposed && current?.available !== false, enabled,
      open: Boolean(active), generation: current?.generation ?? 0,
      loading: [...tabs.values()].some(tab => canRead(tab) && tab.controller.getState().loading === true),
      busy: [...tabs.values()].some(tab => canRead(tab) && tab.agent.status().busy === true),
      activeTabId: active, control: tab?.control ?? 'idle', runtime: true,
      ...(canRead(tab) && {urlOrigin: current.urlOrigin, dialog: current.dialog, attached: current.attached}) };
  }
  const emit = () => { snapshotRevision++; onState(viewState(), snapshot()); };
  async function activityFor(tab, operation, args, run) {
    const activity = { tabId: tab?.id ?? null, activityId: randomUUID(), operation,
      ...(operation === 'act' && { name: String(args?.operation?.name || '').slice(0, 64) }),
      state: 'running', revision: ++previewRevision };
    preview = activity;
    if (tab) tab.activity = { name: operation, activityId: activity.activityId };
    emit();
    let result;
    try {
      result = await run();
      return result;
    } finally {
      if (tab?.activity?.activityId === activity.activityId) tab.activity = null;
      // Concurrent operations may finish out of order. Only the latest intent
      // owns the projection; an earlier result cannot replace its target/state.
      if (preview === activity) preview = { ...activity, tabId: result?.tabId ?? activity.tabId,
        state: result?.ok ? 'completed' : result?.code === 'cancelled' ? 'cancelled' : 'failed', revision: ++previewRevision };
      emit();
    }
  }
  function fence(tab) {
    tab.lifetime.abort();
    tab.lifetime = new AbortController();
    tab.agent.invalidate();
  }

  function place(tab) {
    if (!tab) return;
    tab.controller.setOccluded(occluded || !isActive(tab));
    if (geometry && !occluded && isActive(tab)) tab.controller.setBounds(geometry);
  }

  function acceptRevision(revision) {
    if (!Number.isSafeInteger(revision) || revision <= 0 || revision <= presentationRevision) return false;
    presentationRevision = revision;
    return true;
  }

  function select(id) {
    const tab = tabs.get(id);
    if (!tab) return error('tab_not_found');
    const previous = maybeTab();
    if (previous !== tab) {
      selection.abort();
      selection = new AbortController();
    }
    active = id;
    if (previous && previous !== tab) place(previous);
    place(tab);
    emit();
    return { ok: true, tabId: id };
  }

  function setControl(id, control) {
    const tab = maybeTab(id);
    if (!tab) return error('tab_not_found');
    if (tab.control === control) return { ok: true, tabId: tab.id, control };
    tab.control = control;
    tab.revision++;
    if (control !== 'agent') tab.controller.cancelAgentNavigation?.();
    fence(tab);
    tab.controller.setAgentControlled?.(enabled && control === 'agent');
    tab.agent.setEnabled(enabled && control === 'agent');
    emit();
    return { ok: true, tabId: tab.id, control };
  }

  function drained() {
    if (disposed && !tabs.size && !closing.size && !creating.size) onDrained();
  }

  function create(options) {
    if (disposed) return Promise.resolve(error('cancelled'));
    const work = acquireAndInstall(options);
    creating.add(work);
    const finished = () => { creating.delete(work); drained(); };
    void work.then(finished, finished);
    return work;
  }

  async function acquireAndInstall({ profileId, activate = true, signal, agent = false, reusePartition } = {}) {
    const captured = epoch;
    let lease;
    try { lease = await acquireProfile(profileId, { reusePartition }); }
    catch (err) { return error(err.code || 'profile_unavailable'); }
    if (disposed || signal?.aborted || (agent && (captured !== epoch || !enabled))) {
      lease.release();
      return error('cancelled');
    }
    return install(lease, { activate });
  }

  async function authorizeTab(tab, action, details, operationSignal) {
    if (!authorize || !canRead(tab) || tab.control !== 'agent' || !isActive(tab)) return null;
    const wc = tab.controller.getWebContents();
    if (!wc) return null;
    const document = tab.controller.getDocumentGeneration?.();
    const navigation = new AbortController();
    const signals = [selection.signal, tab.lifetime.signal, navigation.signal];
    if (operationSignal) signals.push(operationSignal);
    const signal = AbortSignal.any(signals);
    const current = () => !signal.aborted && canRead(tab) && tab.control === 'agent'
      && tabs.get(tab.id) === tab && isActive(tab) && wc === tab.controller.getWebContents()
      && !wc.isDestroyed?.() && document === tab.controller.getDocumentGeneration?.();
    if (!current()) return null;
    const unsubscribe = tab.controller.subscribeLifecycle?.(({ type }) => {
      if (['document','closed','unavailable','destroyed'].includes(type)) navigation.abort();
    });
    try {
      const grant = await authorize(tab.id, action, details, signal);
      if (!current() || !grant) return null;
      return { ...grant, current: () => current() && grant.current?.() !== false };
    } finally { unsubscribe?.(); }
  }

  function install(lease, { activate, popup = null, control = 'idle' }) {
    const id = randomUUID();
    const tab = { id, lease, control, revision: 0, lifetime: new AbortController() };
    try {
      tab.controller = createController({
        partition: lease.partition,
        isVisible: () => visible() && !occluded && isActive(tab),
        send: (channel, value) => {
          if (channel === 'pi-gui:browser-notice') onState(null, null, value);
          else if (tabs.has(id)) emit();
        },
        onPopup: (source, options, disposition) => {
          // Chromium uses the returned WebContents as the actual child window.
          // The opener relationship and profile are retained in the same runtime.
          if (!tabs.has(id) || (source === 'agent' && !enabled)) return null;
          const result = install(lease.fork(), { popup:options, activate:source === 'user' && disposition !== 'background-tab',
            control:source === 'user' ? 'user' : 'idle' });
          return result.ok ? tabs.get(result.tabId)?.controller.getWebContents() : null;
        },
      });
      tab.agent = createAgent({ browser: tab.controller, onState: () => { if (tabs.has(id)) emit(); },
        authorize: (action, details, signal) => authorizeTab(tab, action, details, signal) });
      tab.unsubscribe = tab.controller.subscribeLifecycle?.(({ type }) => {
        if (type === 'manual') setControl(id, 'user');
        if (type === 'unavailable') emit();
        if (type === 'destroyed') {
          if (closing.has(id)) finishClose(tab);
          else if (tabs.has(id) && !tab.needsRecovery) {
            beginClose(tab);
            finishClose(tab);
          }
        }
      });
      tabs.set(id, tab);
      if (!tab.controller.open({ popup }).ok) throw Error('browser_unavailable');
      if (activate || !active) select(id);
      else emit();
      return { ok: true, tabId: id };
    } catch {
      if (tabs.has(id)) void close(id);
      else {
        tab.unsubscribe?.();
        tab.agent?.dispose();
        lease.release();
      }
      return error('browser_unavailable');
    }
  }

  function beginClose(tab) {
    closing.set(tab.id, tab);
    tabs.delete(tab.id);
    tab.lifetime.abort();
    tab.agent.dispose();
    if (isActive(tab)) {
      selection.abort();
      selection = new AbortController();
      active = null;
      const next = [...tabs.keys()].at(-1);
      if (next) select(next);
    }
    emit();
  }

  function finishClose(tab) {
    if (closing.delete(tab.id)) {
      tab.unsubscribe?.();
      tab.lease.release();
      drained();
    }
    return { ok: true, tabId: tab.id };
  }

  function close(id) {
    const tab = closing.get(id) ?? maybeTab(id);
    if (!tab) return Promise.resolve(error('tab_not_found'));
    if (tab.closeAttempt) return tab.closeAttempt;
    if (!closing.has(tab.id)) beginClose(tab);
    tab.closeAttempt = Promise.resolve().then(() => tab.controller.destroy()).then(
      () => finishClose(tab),
      () => closing.has(tab.id) ? error('browser_close_unconfirmed') : finishClose(tab),
    ).finally(() => { tab.closeAttempt = null; });
    return tab.closeAttempt;
  }

  function invalidate() {
    epoch++;
    for (const tab of tabs.values()) {
      fence(tab);
      if (tab.control === 'agent') tab.controller.cancelAgentNavigation?.();
    }
  }

  function setEnabled(value) {
    const next = value === true && !disposed;
    if (enabled === next) return status();
    enabled = next;
    invalidate();
    for (const tab of tabs.values()) {
      if (!enabled && tab.control === 'agent') setControl(tab.id, 'idle');
    }
    emit();
    return status();
  }

  async function recover(tab) {
    tab.needsRecovery = true;
    tab.recoveryState ??= tab.controller.getState();
    tab.recovery ??= Promise.resolve().then(() => tab.controller.destroy()).then(() => {
      if (tabs.get(tab.id) !== tab) return error('tab_not_found');
      if (!tab.controller.open().ok) return error('browser_unavailable');
      tab.needsRecovery = false;
      tab.recoveryState = null;
      place(tab);
      if (tab.control === 'agent') tab.agent.setEnabled(enabled);
      emit();
      return { ok: true };
    }, () => error('browser_close_unconfirmed')).finally(() => { tab.recovery = null; });
    return tab.recovery;
  }

  async function navigate(tab, url) {
    if (tab.needsRecovery || tab.controller.getState().error?.kind === 'crashed') {
      setControl(tab.id, 'user');
      const result = await recover(tab);
      if (!result.ok || tabs.get(tab.id) !== tab) return result.ok ? error('tab_not_found') : result;
    }
    return tab.controller.navigate(url);
  }

  function target(args) {
    const tab = maybeTab(args?.tabId);
    return { tabId: tab?.id ?? args?.tabId ?? null, generation: tab?.agent.status().generation ?? 0,
      documentGeneration: tab?.controller.getDocumentGeneration?.() ?? 0, revision: tab?.revision ?? 0 };
  }

  async function execute(request, { signal, resolvedTab } = {}) {
    if (disposed || signal?.aborted) return error('cancelled');
    const { action } = request;
    const { tabId, profileId, activate, ...args } = request.args ?? {};
    if (action === 'status' || action === 'list_tabs') {
      const selected = maybeTab(resolvedTab?.tabId ?? tabId);
      if (tabId && !selected) return error('tab_not_found');
      const projection = snapshot();
      projection.tabs = projection.tabs.map(tab => !canRead(tabs.get(tab.id))
        ? { id:tab.id, control:tab.control, open:tab.open }
        : { ...tab, favicon: undefined, url:safeUrl(tab.url), error:tab.error?.kind ?? null });
      const targetState = selected ? projection.tabs.find(tab => tab.id === selected.id) : null;
      return { ok: true, ...status(selected), ...projection,
        ...(enabled ? {profiles: listProfiles?.() ?? null} : {}),
        ...(selected ? {tabId:selected.id, page:targetState} : {}) };
    }
    if (!enabled) return error('agent_control_disabled');
    const requested = tabId ?? resolvedTab?.tabId;
    if (action === 'close_tab' && closing.has(requested)) return close(requested);
    let tab = resolvedTab ? tabs.get(resolvedTab.tabId) : maybeTab(tabId);
    if (action === 'create_tab') {
      return activityFor(null, action, args, () => create({ profileId, activate, signal, agent: true }));
    }
    if (action === 'open' && !tab && !tabId && !resolvedTab?.tabId) {
      const result = await create({ profileId, activate, signal, agent: true });
      if (!result.ok) return result;
      tab = tabs.get(result.tabId);
    }
    if (!tab) return error('tab_not_found');
    if (tab.control === 'user') return error('user_control');
    if (profileId && profileId !== tab.lease.id) return error('profile_mismatch');
    if (action === 'switch_tab') return activityFor(tab, action, args, () => select(tab.id));
    if (action === 'close_tab') return activityFor(tab, action, args, () => close(tab.id));
    if ((action === 'open' || action === 'navigate') && (tab.needsRecovery || tab.controller.getState().error?.kind === 'crashed')) {
      const recovered = await recover(tab);
      if (!recovered.ok) return recovered;
      if (signal?.aborted || !canRead(tab) || tabs.get(tab.id) !== tab) return error('cancelled');
    }
    const witness = tab.controller.getDocumentGeneration?.();
    setControl(tab.id, 'agent');
    const tabSignal = signal ? AbortSignal.any([signal, tab.lifetime.signal]) : tab.lifetime.signal;
    return activityFor(tab, action, args, async () => {
      const result = await tab.agent.execute({ ...request, action: action === 'navigate' ? 'open' : action, args },
        { signal: tabSignal, documentGeneration: witness });
      if (tabSignal.aborted || !canRead(tab) || tabs.get(tab.id) !== tab) return error('cancelled');
      if (result.ok && !tab.revealed && (action === 'open' || action === 'navigate')) {
        tab.revealed = true;
        onAgentOpen(tab.id);
      }
      return { ...result, tabId: tab.id };
    });
  }

  return {
    create, close, select, navigate, status, snapshot, tabState, viewState, target, execute, invalidate, setEnabled, setControl,
    getTab: maybeTab,
    setBounds(rect, revision) {
      if (revision != null && !acceptRevision(revision)) return error('stale_presentation');
      geometry = rect;
      place(maybeTab());
      return { ok: true };
    },
    setOccluded(value, revision) {
      if (revision != null && !acceptRevision(revision)) return error('stale_presentation');
      occluded = value === true;
      if (occluded) geometry = null;
      place(maybeTab());
      return { ok: true };
    },
    syncBounds() { maybeTab()?.controller.syncBounds(); },
    async dispose() {
      disposed = true;
      setEnabled(false);
      invalidate();
      const results = await Promise.all([...tabs.keys(), ...closing.keys()].map(close));
      await Promise.allSettled(creating);
      if (results.some(result => !result.ok) && closing.size) throw Error('browser_cleanup_failed');
    },
  };
}

module.exports = { createRuntimeBrowserTabs };
