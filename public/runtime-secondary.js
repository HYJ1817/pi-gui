import { runtimeStore as store, onRuntimeChange } from './runtime-state.js';
import { runtimeSessionAction } from './api.js';
import { createBrowserSurface } from './browser-pane.js';
import { createPaneHeader } from './right-pane.js';
import { openProcessPanel } from './process-panel.js';
import { openSecondarySurface, activateSecondarySurface, closeSecondarySurface, borrowSecondarySurface, syncSecondaryScope, refreshSecondaryTools, secondaryTabs } from './ui/secondary-surface.js';
import { workspaceView } from './ui/workspace-surface.js';
import { toast } from './ui/toast.js';
import { openSplitWorkbench } from './ui/split-workbench.js';

const same = (a, b) => Boolean(a && b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => a[key] === b[key]));
const scopeOf = captured => { const { repoId, ...scope } = captured; return scope; };
const matchesScope = (captured, scope) => captured && (scope?.sessionId == null || scope.sessionId === captured.sessionId)
  && same(scopeOf(captured), { ...scope, sessionId: captured.sessionId });

/* Runtime keeps native Browser authority in its existing full owner bridge.
 * Tabs borrow/present the same chrome; visibility only occludes the native view.
 * Explicit close alone sends close. Focus changes detach, never a global close. */
export function createRuntimeSecondary({ pane }) {
  let id = null, owner = null, alive = true, serial = 0;
  let browser = null, browserPanel = null;
  let presentation = 0, automaticBrowser = false;
  let presentingBrowser = false, paneOpen = pane.isOpen(), paneView = pane.surface(), view = workspaceView();
  const desktop = () => window.piGuiDesktop?.runtimeBrowser;
  const current = captured => alive && same(store.get(id)?.owner, captured) && same(owner, captured);
  function userBrowserChoice() { presentation++; automaticBrowser = false; }

  function placeBrowser(split) {
    if (!browserPanel?.isCurrent()) return;
    if (!split) { activateSecondarySurface('runtime-browser'); return; }
    const surface = browser;
    openSplitWorkbench({ returnSurface: 'browser', browserOptions: {
      mount: (target, _exit, view) => {
        if (!borrowSecondarySurface('runtime-browser', target, view)) surface?.moveTo(target, true);
      },
      exit: () => { closeSecondarySurface('browser-changes-split'); activateSecondarySurface('runtime-browser'); },
      refresh: () => pane.refresh?.(),
    } });
  }
  function showMessage(host, text, action, actionLabel = '打开浏览器') {
    host.replaceChildren(createPaneHeader({ title: '浏览器' }).el);
    const note = document.createElement('p'); note.className = 'process-message'; note.setAttribute('role', 'status'); note.textContent = text; host.append(note);
    if (action) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'btn'; button.textContent = actionLabel; button.onclick = action; host.append(button);
    }
  }
  async function bindBrowser(host, instance, create, url) {
    const captured = owner ? { ...owner } : null, token = ++serial, api = desktop();
    const valid = () => instance.isCurrent() && token === serial && captured && current(captured);
    if (!captured) { showMessage(host, '会话已关闭；恢复会话后可以使用浏览器。'); return; }
    if (!api) { showMessage(host, '浏览器仅在桌面版可用。'); return; }
    const scope = scopeOf(captured);
    const matches = frame => valid() && same(scope, { ...frame.scope, sessionId: captured.sessionId });
    let focusCommitted = false, waitingForFocus = false;
    const retry = () => {
      offFocus();
      if (valid()) void bindBrowser(host, instance, create, url);
    };
    const offFocus = api.onFocus?.(frame => {
      if (!matches(frame)) return;
      focusCommitted = true;
      if (waitingForFocus) retry();
    }) || (() => {});
    instance.onDispose(offFocus);
    showMessage(host, '正在读取浏览器…');
    let status;
    try { status = await api.status(scope); } catch { status = { ok: false }; }
    if (!valid()) return;
    if (!status?.ok) {
      if (focusCommitted) return retry();
      waitingForFocus = true;
      showMessage(host, '此会话的浏览器当前不可用。', retry, '重试');
      return;
    }
    offFocus();
    if (!create && !status.opened && !api.onTabs) { showMessage(host, '此会话尚未打开浏览器。', () => { if (valid()) void bindBrowser(host, instance, true); }); return; }
    const guard = fn => (...args) => valid() ? fn(...args) : Promise.resolve({ ok: false, code: 'stale_runtime' });
    const human = fn => guard((...args) => { userBrowserChoice(); return fn(...args); });
    const bridge = {
      open: guard(() => api.open(scope)), navigate: human(async (address, tabId) => {
        if (!tabId && api.onTabs) {
          const result = await api.createTab(scope);
          if (!result?.ok || !valid()) return { ok: false };
          tabId = result.tabId;
        }
        return api.navigate(scope, address, tabId);
      }),
      back: human(tabId => api.command(scope, 'back', tabId)), forward: human(tabId => api.command(scope, 'forward', tabId)),
      reload: human(tabId => api.command(scope, 'reload', tabId)), stop: human(tabId => api.command(scope, 'stop', tabId)),
      setBounds: guard(rect => api.bounds(scope, rect)), setOccluded: guard(flag => api.occluded(scope, flag)),
      setAgentControl: human(value => api.enable(scope, value)),
      returnAgentControl: api.control ? human(tabId => api.control(scope, tabId, 'idle')) : null,
      takeAgentControl: api.control ? human(tabId => api.control(scope, tabId, 'user')) : null, agentStatus: guard(() => api.status(scope)),
      onState: cb => {
        const off = api.onState(frame => { if (matches(frame)) cb(frame.state); });
        queueMicrotask(() => { if (valid() && status.browserState) cb(status.browserState); }); return off;
      },
      onAgentState: cb => api.onAgentState(frame => { if (matches(frame)) cb(frame.state); }),
      onFocus: cb => api.onFocus?.(frame => { if (matches(frame)) cb(); }) || (() => {}),
      onNotice: cb => api.onNotice?.(frame => { if (matches(frame)) cb(frame.state); }) || (() => {}),
      openExternal: human(tabId => api.openExternal(scope, tabId)),
    };
    if (api.onTabs) Object.assign(bridge, {
      createTab: human(profileId => api.createTab(scope, { profileId })),
      selectTab: human(tabId => api.selectTab(scope, tabId)),
      closeTab: human(tabId => api.closeTab(scope, tabId)),
      onTabs: cb => {
        let received = false;
        const update = state => {
          if (automaticBrowser && state?.tabs?.some(tab => tab.id === state.activeTabId && tab.control === 'user')) userBrowserChoice();
          cb(state);
        };
        const off = api.onTabs(frame => {
          if (matches(frame)) { received = true; update(frame.state); }
        });
        queueMicrotask(() => { if (valid() && !received) update(status); });
        return off;
      },
      onProfiles: cb => {
        let received = false;
        const off = api.onProfiles(data => { if (valid()) { received = true; cb(data); } });
        void api.profile({ action: 'list' }).then(result => { if (valid() && !received && result?.ok) cb(result.value); }).catch(() => {});
        return off;
      },
    });
    host.replaceChildren();
    const surface = createBrowserSurface({ pane, bridge, target: host, instance, surfaceName: 'runtime-browser', onAgentState: () => {},
      onRequestSplit: () => { userBrowserChoice(); placeBrowser(pane.surface() !== 'browser-changes-split'); },
      onRequestClose: () => { userBrowserChoice(); return api.onTabs ? pane.close() : instance.close(); } });
    surface.ui.external.hidden = !api.openExternal;
    browser = surface;
    instance.onDispose(() => {
      // Captured scope, not currently focused scope. Guarded UI callbacks have
      // already become invalid; cleanup must still detach this old native view.
      void api.occluded(scope, true);
      surface.close();
      if (!api.onTabs && instance.disposeReason === 'close') void api.command(scope, 'close');
      if (browser === surface) browser = null;
    });
    if (url) {
      surface.openFromAgent();
      await openLinkInTab(scope, url, valid);
    } else if (create && (!api.onTabs || !status.opened)) await surface.open();
    else surface.openFromAgent();
  }
  async function openLinkInTab(scope, url, valid) {
    try {
      const created = await desktop().createTab(scope);
      if (!valid()) return;
      if (!created?.ok || !(await desktop().navigate(scope, url, created.tabId))?.ok) throw Error();
    } catch { if (valid()) toast('无法在工作台打开链接', 'warn'); }
  }
  function openBrowser(create = true, split = false, url = null) {
    if (browserPanel?.isCurrent()) {
      activateSecondarySurface('runtime-browser');
      if (split) placeBrowser(true);
      if (url && owner) {
        const captured = owner, instance = browserPanel;
        void openLinkInTab(scopeOf(captured), url, () => instance.isCurrent() && current(captured));
      }
      return browserPanel;
    }
    browserPanel = openSecondarySurface('runtime-browser', (host, instance) => {
      host.classList.add('browser-surface');
      instance.onDispose(() => { if (browserPanel === instance) { browserPanel = null; serial++; userBrowserChoice(); } });
      instance.onVisibility(visible => { if (!visible && automaticBrowser) userBrowserChoice(); });
      void bindBrowser(host, instance, create, url);
    }, { label: '浏览器' });
    if (split) placeBrowser(true);
    return browserPanel;
  }
  async function openBrowserPreview({ scope, tabId, takeControl = false } = {}, stillWanted = () => true) {
    const captured = owner ? { ...owner } : null, api = desktop(), token = serial, intent = presentation;
    const valid = () => token === serial && intent === presentation && stillWanted() && captured && current(captured);
    if (!valid() || !api || typeof tabId !== 'string'
      || !matchesScope(captured, scope)) return { ok: false, code: 'stale_runtime' };
    try {
      const status = await api.status(scopeOf(captured));
      if (!valid()) return { ok: false, code: 'stale_runtime' };
      if (!status?.ok || !status.tabs?.some(tab => tab.id === tabId)) return { ok: false, code: 'tab_not_found' };
      if (status.activeTabId !== tabId) {
        const selected = await api.selectTab(scopeOf(captured), tabId);
        if (!valid()) return { ok: false, code: 'stale_runtime' };
        if (!selected?.ok) return selected || { ok: false, code: 'tab_not_found' };
      }
      if (takeControl) {
        const controlled = await api.control(scopeOf(captured), tabId, 'user');
        if (!valid()) return { ok: false, code: 'stale_runtime' };
        if (!controlled?.ok) return controlled || { ok: false, code: 'browser_unavailable' };
      }
      // Present the existing Runtime page. The workbench remains the sole owner
      // of native geometry, toolbar, and subsequent human input.
      presentingBrowser = true;
      try { openBrowser(false); } finally { presentingBrowser = false; }
      return { ok: true, tabId };
    } catch { return { ok: false, code: valid() ? 'browser_unavailable' : 'stale_runtime' }; }
  }
  function openProcesses() {
    const captured = owner ? { ...owner } : null;
    if (!captured) return openSecondarySurface('process', host => showMessage(host, '会话已关闭；恢复会话后可以使用开发进程。'), { label: '开发进程' });
    const call = args => current(captured)
      ? runtimeSessionAction({ action: 'process', owner: captured, args })
      : Promise.resolve({ ok: false, code: 'stale_runtime' });
    return openProcessPanel({ transport: {
      status: () => call({ action: 'status' }), control: call,
      logs: (generation, processId, revision, cursor) => call({ action: 'logs', generation, id: processId, revision, cursor }),
    }, isOwnerCurrent: () => current(captured) });
  }
  function syncBrowserScope() {
    syncSecondaryScope();
    refreshSecondaryTools();
    if (desktop()?.onTabs && owner && pane.isOpen() &&
      secondaryTabs().some(tab => tab.active && ['browser', 'runtime-browser'].includes(tab.view))) openBrowser(false);
  }
  const unsubscribe = onRuntimeChange(() => {
    if (!id) return;
    const next = store.get(id)?.owner || null;
    if (same(owner, next) || !owner && !next) return;
    serial++; userBrowserChoice(); owner = next ? { ...next } : null; syncBrowserScope();
  });
  const offOpen = desktop()?.onOpen?.(async frame => {
    const captured = owner ? { ...owner } : null;
    // An automatically presented workbench can follow fresh Agent tabs until a
    // person chooses a tab, hides it, or switches to another tool. It never
    // reactivates a manually selected workbench or steals another tool's pane.
    const canPresent = () => workspaceView() === 'runtime' && (browserPanel?.isCurrent()
      ? automaticBrowser && browserPanel.isVisible() : !pane.isOpen() || pane.surface() === 'work-tools');
    if (!matchesScope(captured, frame?.scope) || typeof frame?.tabId !== 'string' || !canPresent()) return;
    const intent = ++presentation;
    const valid = () => intent === presentation && current(captured) && canPresent();
    try {
      const settings = await desktop().preferences();
      if (!settings?.autoShowAgent || !valid()) return;
      const result = await openBrowserPreview(frame, valid);
      if (result.ok && intent === presentation && current(captured)) automaticBrowser = true;
    } catch { /* Background browsing keeps running. */ }
  });
  function onPaneChange() {
    const open = pane.isOpen(), surface = pane.surface();
    if (open === paneOpen && surface === paneView) return;
    paneOpen = open; paneView = surface;
    if (!presentingBrowser) userBrowserChoice();
  }
  function onWorkspaceChange() {
    const next = workspaceView();
    if (next !== view) { view = next; userBrowserChoice(); }
  }
  async function onLink(event) {
    const api = desktop(), captured = owner;
    if (!api?.preferences || !captured || workspaceView() !== 'runtime' || event.defaultPrevented ||
      event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = event.target?.closest?.('.rtc-markdown a[target="_blank"]');
    if (!link || !['http:', 'https:'].includes(link.protocol)) return;
    event.preventDefault();
    const url = link.href;
    try {
      const settings = await api.preferences();
      if (settings?.linkTarget === 'workbench' && current(captured) && workspaceView() === 'runtime') {
        userBrowserChoice();
        openBrowser(false, false, url);
        return;
      }
    } catch { /* Use the existing external-link path. */ }
    try {
      if (!(await window.piGuiDesktop.openWebUrl(url))?.ok) throw Error();
    } catch { toast('无法在系统浏览器打开链接', 'warn'); }
  }
  document.addEventListener('click', onLink);
  document.addEventListener('pi-gui:right-pane', onPaneChange);
  document.addEventListener('pi-gui:workspace-view', onWorkspaceChange);
  return {
    focus(next) {
      const nextOwner = store.get(next)?.owner || null;
      if (id !== next || !same(owner, nextOwner)) userBrowserChoice();
      id = next; owner = nextOwner ? { ...nextOwner } : null;
      syncBrowserScope();
    },
    openBrowser: () => { userBrowserChoice(); return openBrowser(true, false); },
    openBrowserSplit: () => { userBrowserChoice(); openBrowser(true, true); },
    openBrowserPreview: request => { userBrowserChoice(); return openBrowserPreview(request); }, openProcesses,
    leave() {
      id = null; owner = null; serial++; userBrowserChoice();
    },
    dispose() {
      alive = false; serial++; userBrowserChoice(); browserPanel?.close(); unsubscribe(); offOpen?.();
      document.removeEventListener('click', onLink);
      document.removeEventListener('pi-gui:right-pane', onPaneChange);
      document.removeEventListener('pi-gui:workspace-view', onWorkspaceChange);
    },
  };
}
