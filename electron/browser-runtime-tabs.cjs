'use strict';

const { randomUUID } = require('node:crypto');
const { safeUrl } = require('./browser-agent-policy.cjs');

function createRuntimeBrowserTabs({ createController, createAgent, acquireProfile, visible, onState = () => {}, authorize, listProfiles }) {
  const tabs = new Map();
  const closing = new Set();
  let active = null;
  let enabled = false;
  let disposed = false;
  let epoch = 0;
  let geometry = null;
  let occluded = true;

  const maybeTab = id => tabs.get(id ?? active);
  const error = code => ({ ok: false, code });
  const isActive = tab => active === tab.id;
  const viewState = () => maybeTab()?.controller.getState() || {
    open: false, url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: null,
  };
  const snapshot = () => ({
    activeTabId: active,
    tabs: [...tabs.values()].map(({ id, lease, controller, agent, control, activity }) => ({
      id, profileId: lease.id, control, activity:activity?.name || null, ...controller.getState(), busy: agent.status().busy === true,
      documentGeneration: controller.getDocumentGeneration?.() ?? 0,
    })),
  });
  function status() {
    const current = maybeTab()?.agent?.status();
    return { ...current, available: !disposed && current?.available !== false, enabled,
      open: Boolean(active), generation: current?.generation ?? 0,
      loading: [...tabs.values()].some(tab => tab.controller.getState().loading === true),
      busy: [...tabs.values()].some(tab => tab.agent.status().busy === true),
      activeTabId: active, control: maybeTab()?.control ?? 'idle', runtime: true };
  }
  const emit = () => onState(viewState(), snapshot());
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

  function select(id) {
    const tab = tabs.get(id);
    if (!tab) return error('tab_not_found');
    const previous = maybeTab();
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
    tab.agent.setEnabled(enabled && control === 'agent');
    emit();
    return { ok: true, tabId: tab.id, control };
  }

  async function create({ profileId, activate = true, signal, agent = false, reusePartition } = {}) {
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
        authorize: (action, details, signal) => authorize?.(id, action, details, signal) });
      tab.unsubscribe = tab.controller.subscribeLifecycle?.(({ type }) => {
        if (type === 'manual') setControl(id, 'user');
        if (type === 'unavailable') emit();
        if (type === 'destroyed') close(id);
      });
      tabs.set(id, tab);
      if (!tab.controller.open({ popup }).ok) throw Error('browser_unavailable');
      if (activate || !active) select(id);
      else emit();
      return { ok: true, tabId: id };
    } catch {
      if (tabs.has(id)) close(id);
      else {
        tab.unsubscribe?.();
        tab.agent?.dispose();
        tab.controller?.destroy();
        lease.release();
      }
      return error('browser_unavailable');
    }
  }

  function close(id) {
    const tab = maybeTab(id);
    if (!tab) return error('tab_not_found');
    tabs.delete(tab.id);
    tab.unsubscribe?.();
    tab.lifetime.abort();
    tab.agent.dispose();
    let closed;
    try { closed = tab.controller.destroy(); }
    catch (error) { tab.lease.release(); throw error; }
    if (closed?.then) {
      const release = Promise.resolve(closed).then(() => tab.lease.release());
      closing.add(release);
      void release.then(() => closing.delete(release), () => closing.delete(release));
    } else tab.lease.release();
    if (isActive(tab)) {
      active = null;
      const next = [...tabs.keys()].at(-1);
      if (next) select(next);
    }
    emit();
    return { ok: true, tabId: tab.id };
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
      projection.tabs = projection.tabs.map(tab => !enabled || tab.control === 'user'
        ? { id:tab.id, profileId:tab.profileId, control:tab.control, open:tab.open, loading:tab.loading }
        : { ...tab, url:safeUrl(tab.url), error:tab.error?.kind ?? null });
      const targetState = selected ? projection.tabs.find(tab => tab.id === selected.id) : null;
      return { ok: true, ...status(), ...projection,
        ...(enabled ? {profiles: listProfiles?.() ?? null} : {}),
        ...(selected ? {tabId:selected.id, page:targetState} : {}) };
    }
    if (!enabled) return error('agent_control_disabled');
    let tab = resolvedTab ? tabs.get(resolvedTab.tabId) : maybeTab(tabId);
    if (action === 'create_tab') {
      return create({ profileId, activate, signal, agent: true });
    }
    if (action === 'open' && !tab && !tabId && !resolvedTab?.tabId) {
      const result = await create({ profileId, activate, signal, agent: true });
      if (!result.ok) return result;
      tab = tabs.get(result.tabId);
    }
    if (!tab) return error('tab_not_found');
    if (tab.control === 'user') return error('user_control');
    if (profileId && profileId !== tab.lease.id) return error('profile_mismatch');
    if (action === 'switch_tab') return select(tab.id);
    if (action === 'close_tab') return close(tab.id);
    if ((action === 'open' || action === 'navigate') && tab.controller.getState().error?.kind === 'crashed') {
      tab.controller.destroy();
      if (!tab.controller.open().ok) return error('browser_unavailable');
      place(tab);
      tab.agent.setEnabled(true);
    }
    const witness = tab.controller.getDocumentGeneration?.();
    setControl(tab.id, 'agent');
    const tabSignal = signal ? AbortSignal.any([signal, tab.lifetime.signal]) : tab.lifetime.signal;
    const activity = { name: action };
    tab.activity = activity;
    try {
      const result = await tab.agent.execute({ ...request, action: action === 'navigate' ? 'open' : action, args },
        { signal: tabSignal, documentGeneration: witness });
      return { ...result, tabId: tab.id };
    } finally {
      if (tab.activity === activity) tab.activity = null;
      emit();
    }
  }

  return {
    create, close, select, status, snapshot, viewState, target, execute, invalidate, setEnabled, setControl,
    getTab: maybeTab,
    setBounds(rect) { geometry = rect; place(maybeTab()); },
    setOccluded(value) { occluded = value === true; if (occluded) geometry = null; place(maybeTab()); },
    syncBounds() { maybeTab()?.controller.syncBounds(); },
    async dispose() {
      disposed = true;
      setEnabled(false);
      invalidate();
      for (const id of tabs.keys()) close(id);
      await Promise.all(closing);
    },
  };
}

module.exports = { createRuntimeBrowserTabs };
