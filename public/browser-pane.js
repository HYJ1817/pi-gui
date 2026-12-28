import { iconMarkup } from './ui/icons.js';
/* 右栏里的「内置浏览器」这一面。
 *
 * 它只做两件事：把工具栏画出来、把主进程报上来的状态如实显示。
 * 网页本身由主进程的 electron/browser-view.cjs 用 WebContentsView 承载 ——
 * 这个模块**不碰**任何网页内容，也拿不到它的 DOM、Cookie、凭据。
 *
 * ---------- 状态只信主进程 ----------
 *
 * canGoBack / canGoForward / loading / url / title 全部来自
 * did-navigate / did-start-loading / … 的转发。前端**不自己猜**：
 * 猜出来的「能后退」会让按钮点亮却点不动，比 disabled 更让人困惑。
 *
 * ---------- 桥可能不存在 ----------
 *
 * 网页版（浏览器里跑 npm start）没有 window.piGuiDesktop，右栏里的浏览器也就
 * 无从谈起 —— 这时入口直接不显示（见 isBrowserAvailable），而不是画一个点了没反应的按钮。 */

import { toast } from './ui/toast.js';
import { acceptGuiBrowserState } from './gui-browser-capabilities.js';
import { createBrowserTabsToolbar } from './browser-tabs-toolbar.js';
import { openSecondarySurface, closeSecondarySurface, activateSecondarySurface, borrowSecondarySurface } from './ui/secondary-surface.js';

const byId = (id) => document.getElementById(id);

/** 桥在不在。桌面版才有。 */
export function isBrowserAvailable() {
  return Boolean(window.piGuiDesktop?.browser);
}

const ICON_BACK = iconMarkup('chevronLeft');
const ICON_FORWARD = iconMarkup('chevronRight');
const ICON_RELOAD = iconMarkup('refresh');
const ICON_STOP = iconMarkup('close');
const ICON_EXTERNAL = iconMarkup('external');
const ICON_CLOSE = iconMarkup('close');

/** 建工具栏。用 DOM API 而不是 innerHTML —— 和其它面板一致，
 *  也免得把一个巨大的 HTML 字面量塞进 JS。 */
function buildToolbar(host, runtime) {
  const bar = document.createElement('div');
  bar.className = 'rp-toolbar';
  bar.id = 'browserToolbar';

  const mk = (id, icon, label, title, cls = 'icon-btn') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = id;
    b.className = cls;
    b.title = title;
    b.setAttribute('aria-label', label);
    b.innerHTML = icon;
    return b;
  };

  const back = mk('browserBack', ICON_BACK, '后退', '后退');
  const forward = mk('browserForward', ICON_FORWARD, '前进', '前进');
  const reload = mk('browserReload', ICON_RELOAD, '刷新', '刷新');

  const address = document.createElement('input');
  address.type = 'text';
  address.id = 'browserAddress';
  address.className = 'rp-address';
  address.placeholder = '输入地址（例如 localhost:3000）';
  address.setAttribute('aria-label', '地址');
  address.spellcheck = false;
  address.autocomplete = 'off';

  const external = mk('browserExternal', ICON_EXTERNAL, '在系统浏览器中打开', '在系统浏览器中打开');
  const close = mk('browserClose', ICON_CLOSE, '关闭内置浏览器', '关闭');
  const split = mk('browserSplit', '', 'Browser 与 Changes 分屏', 'Browser 与 Changes 分屏');
  split.innerHTML = iconMarkup('split');
  const agent = mk('browserAgentControl', '', 'Agent 控制', '允许 Agent 控制 localhost 页面', 'btn tiny browser-agent-control');
  agent.textContent = 'Agent 控制';
  agent.setAttribute('aria-pressed', 'false');
  agent.hidden = true;
  const agentStatus = document.createElement('span');
  agentStatus.id = 'browserAgentStatus';
  agentStatus.className = 'browser-agent-status';
  agentStatus.setAttribute('role', 'status');
  agentStatus.hidden = true;

  const title = document.createElement('h3');
  title.className = 'rp-head-title ui4-browser-title';
  title.textContent = '浏览器';
  bar.append(title, back, forward, reload, address, external, split, close);

  const viewport = document.createElement('div');
  viewport.className = 'rp-viewport';
  viewport.id = 'browserViewport';
  const empty = document.createElement('div');
  empty.className = 'browser-empty';
  const emptyTitle = document.createElement('strong');
  emptyTitle.textContent = '预览网页';
  const emptyHint = document.createElement('p');
  emptyHint.textContent = runtime ? '在上方输入网站或开发服务的地址。' : '在上方输入地址，打开 HTTPS 网站或本机开发服务。';
  empty.append(emptyTitle, emptyHint);
  viewport.appendChild(empty);

  const error = document.createElement('div');
  error.className = 'rp-error';
  error.id = 'browserError';
  error.hidden = true;

  host.append(bar, viewport, error);
  const agentBar = document.createElement('div');
  agentBar.className = 'browser-agent-bar';
  agentBar.hidden = true;
  agentBar.append(agent, agentStatus);
  host.insertBefore(agentBar, viewport);
  return { bar, back, forward, reload, address, external, split, close, viewport, empty, error, agent, agentStatus, agentBar };
}

/**
 * @param {object} o
 * @param {object} o.pane                 right-pane.js 的 initRightPane() 返回的面板对象
 * @param {() => void} o.onRequestClose   点工具栏的 × 时调用（由外层决定怎么关）
 */
export function createBrowserSurface({ pane, onRequestClose, bridge = window.piGuiDesktop.browser,
  surfaceName = 'browser', onAgentState = acceptGuiBrowserState, onRequestSplit = null, target = null, instance = null }) {
  const host = document.createElement('div');
  host.className = 'rp-surface rp-surface-browser';
  const ui = buildToolbar(host, surfaceName === 'runtime-browser');
  const tabs = bridge.onTabs ? createBrowserTabsToolbar(bridge, ui.viewport) : null;
  if (tabs) {
    host.classList.add('runtime-browser-workbench');
    host.prepend(tabs.row);
    tabs.row.append(ui.split, ui.close);
    ui.agentBar.append(tabs.profile);
    ui.address.placeholder = '输入网址';
    ui.close.title = '隐藏浏览器';
    ui.close.setAttribute('aria-label', ui.close.title);
  }
  ui.split.hidden = !onRequestSplit;
  ui.split.onclick = () => onRequestSplit?.();

  let state = { url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: null };
  let reloadShowsStop = false;
  let editing = false;
  let disposed = true;
  let agentState = { available: false, enabled: false, busy: false };
  let agentRequest = false;
  let agentRevision = 0;
  let paneOccluded = false;
  let nativeOccluded = null;
  const unsubs = [];

  function render() {
    // This is only the app-owned empty document, never the contents of a site.
    // Compose with the existing pane occlusion instead of covering a native view.
    const blank = !state.url || state.url === 'about:blank';
    ui.empty.hidden = !blank;
    const showError = tabs && ['crashed', 'load-failed'].includes(state.error?.kind);
    const occluded = paneOccluded || blank || showError || (instance && !instance.isVisible()) || Boolean(host.closest('[hidden]'));
    if (!disposed && nativeOccluded !== occluded) {
      nativeOccluded = occluded;
      bridge.setOccluded(occluded);
      if (!occluded) pane.refresh?.(); // setOccluded(true) invalidates old bounds
    }
    const hasAgent = typeof bridge.setAgentControl === 'function' && typeof bridge.agentStatus === 'function';
    ui.agentBar.hidden = !hasAgent;
    ui.agent.hidden = !hasAgent;
    ui.agentStatus.hidden = !hasAgent;
    ui.agent.disabled = agentRequest || (!agentState.available && !agentState.enabled) ||
      Boolean(tabs && agentState.enabled && !tabs.activeId());
    const userControl = agentState.runtime && agentState.control === 'user';
    ui.agent.setAttribute('aria-pressed', String(agentState.enabled === true && !userControl));
    ui.agent.title = userControl && agentState.enabled ? '交还 Agent 控制'
      : agentState.control === 'agent' || tabs && agentState.enabled ? '接管此标签页'
        : tabs ? '临时授权 Agent' : 'Agent 控制';
    ui.agent.setAttribute('aria-label', ui.agent.title);
    if (agentState.runtime) ui.agent.textContent = userControl && agentState.enabled ? '交还控制'
      : agentState.control === 'agent' || tabs && agentState.enabled ? '接管标签页'
        : tabs ? '临时授权 Agent' : 'Agent 控制';
    ui.agentStatus.textContent = agentState.enabled
      ? agentState.busy ? 'Agent 正在操作浏览器' : userControl ? '你正在控制此标签页'
        : agentState.runtime ? 'Agent 可操作浏览器' : 'Agent 控制中 · 仅 localhost'
      : agentState.available ? 'Agent 控制已关闭' : 'Agent 控制不可用';
    ui.back.disabled = !state.canGoBack;
    ui.forward.disabled = !state.canGoForward;
    // 按下图标会让地址栏失焦并触发 render。此时替换 SVG 会让 Chromium 丢掉这次 click。
    if (reloadShowsStop !== state.loading) {
      reloadShowsStop = state.loading;
      ui.reload.innerHTML = reloadShowsStop ? ICON_STOP : ICON_RELOAD;
      ui.reload.title = reloadShowsStop ? '停止' : '刷新';
      ui.reload.setAttribute('aria-label', ui.reload.title);
    }
    if (tabs) {
      ui.reload.disabled = blank;
      ui.external.disabled = blank || Boolean(state.error);
      ui.viewport.setAttribute('aria-busy', String(state.loading));
    }

    // 正在编辑时绝不覆盖用户输入 —— 否则每来一次状态更新光标就会跳
    if (!editing && document.activeElement !== ui.address) {
      ui.address.value = state.url === 'about:blank' ? '' : state.url;
    }

    if (state.error) {
      ui.error.hidden = false;
      ui.error.textContent = state.error.message;
    } else {
      ui.error.hidden = true;
      ui.error.textContent = '';
    }
  }

  async function command(run) {
    try {
      const result = await run();
      if (tabs && !disposed && !result?.ok) toast('无法完成浏览器操作', 'warn');
    } catch {
      if (!disposed) toast('无法完成浏览器操作', 'warn');
    }
  }

  function mount() {
    if (disposed) {
      disposed = false;
      (target || pane.root.querySelector('.rp-body')).appendChild(host);

      ui.back.addEventListener('click', () => command(() => bridge.back(tabs?.activeId())));
      ui.forward.addEventListener('click', () => command(() => bridge.forward(tabs?.activeId())));
      // 一个按钮两种语义：加载中转「停止」，否则「刷新」
      ui.reload.addEventListener('click', () => command(() => (state.loading ? bridge.stop : bridge.reload)(tabs?.activeId())));
      ui.external.addEventListener('click', () => command(() => bridge.openExternal(tabs ? tabs.activeId() : ui.address.value || state.url)));
      ui.close.addEventListener('click', () => onRequestClose());
      ui.agent.addEventListener('click', async () => {
        if (agentRequest) return;
        agentRequest = true;
        render();
        try {
          let result;
          if (agentState.enabled && agentState.control === 'user' && bridge.returnAgentControl) result = await bridge.returnAgentControl(tabs?.activeId());
          else if ((agentState.control === 'agent' || tabs && agentState.enabled) && bridge.takeAgentControl) result = await bridge.takeAgentControl(tabs?.activeId());
          else result = await bridge.setAgentControl(!agentState.enabled);
          if (result?.ok === false) throw Error();
          if (disposed) return;
          const revision = agentRevision;
          const next = await bridge.agentStatus();
          if (!disposed && next && revision === agentRevision) { agentState = next; onAgentState(next); }
        } catch {
          if (!disposed) toast('无法更改 Agent 控制状态', 'warn');
        } finally {
          agentRequest = false;
          if (!disposed) render();
        }
      });
      ui.address.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        navigate(ui.address.value);
      });
      ui.address.addEventListener('focus', () => {
        editing = true;
      });
      ui.address.addEventListener('blur', () => {
        editing = false;
        render();
      });

      unsubs.push(bridge.onState((next) => {
        if (disposed) return;
        state = { ...state, ...next };
        render();
      }));
      if (tabs) {
        unsubs.push(bridge.onTabs(next => {
          const old = tabs.activeId();
          tabs.update(next);
          if (old !== tabs.activeId() && document.activeElement === ui.address) {
            const active = next.tabs.find(tab => tab.id === next.activeTabId);
            ui.address.value = active?.url === 'about:blank' ? '' : active?.url || '';
          }
          render();
        }));
        unsubs.push(bridge.onProfiles(data => tabs.setProfiles(data)));
      }
      unsubs.push(bridge.onNotice((notice) => {
        if (disposed) return;
        if (notice?.message) toast(notice.message, 'warn');
      }));
      if (typeof bridge.onAgentState === 'function') unsubs.push(bridge.onAgentState((next) => {
        if (disposed || !next) return;
        agentRevision++;
        agentState = next;
        onAgentState(next);
        render();
      }));
      const initialRevision = agentRevision;
      if (typeof bridge.agentStatus === 'function') Promise.resolve(bridge.agentStatus()).then((next) => {
        if (!disposed && next && initialRevision === agentRevision) { agentState = next; onAgentState(next); render(); }
      }).catch(() => {});
      // 量出来的矩形交给主进程，由它 clamp 后再摆 WebContentsView
      unsubs.push(pane.onViewport((rect) => {
        if ((!instance || instance.isVisible()) && !host.closest('[hidden]')) bridge.setBounds(rect);
      }));
      // 有弹层盖上来时把原生 view 摘下去，否则它会压在弹层上面
      unsubs.push(pane.onOccluded((occluded) => { paneOccluded = occluded; render(); }));
      if (bridge.onFocus) unsubs.push(bridge.onFocus(() => {
        nativeOccluded = null;
        render();
      }));
      if (instance?.onVisibility) unsubs.push(instance.onVisibility(() => render()));

      render();
    }
  }

  function unmount() {
    if (disposed) return;
    disposed = true;
    bridge.setOccluded(true);
    for (const fn of unsubs.splice(0)) {
      try {
        fn();
      } catch {
        /* noop */
      }
    }
    host.remove();
    tabs?.dispose();
    nativeOccluded = null;
    paneOccluded = false;
    state = { url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: null };
  }

  async function navigate(input) {
    const text = String(input ?? '').trim();
    if (!text) return;
    let r;
    try { r = await bridge.navigate(text, tabs?.activeId()); } catch { r = { ok: false, error: '导航暂不可用' }; }
    if (disposed) return;
    if (!r?.ok) {
      // 拒绝的理由由主进程给（不回显被拒的地址），照实说
      state = { ...state, error: { kind: 'rejected', message: r?.error || '已拒绝该地址' } };
      render();
    } else if (tabs && r.url && (!ui.address.value || ui.address.value.trim() === text)) ui.address.value = r.url;
  }

  return {
    host,
    isLive: () => !disposed,
    async open() {
      if (!instance) pane.open(surfaceName);
      mount();
      let r;
      try { r = await bridge.open(); } catch { r = { ok: false, error: 'Browser 暂不可用' }; }
      if (disposed) return;
      if (!r?.ok) {
        state = { ...state, error: { kind: 'open-failed', message: r?.error || '无法打开内置浏览器' } };
        render();
      }
      // 打开后把焦点给地址栏 —— 用户接下来多半就是要输地址
      if (!instance || instance.isVisible()) ui.address.focus();
    },
    // Agent has already created/navigated the native view. Mounting the chrome
    // must neither call open() again nor move focus away from that page.
    openFromAgent() {
      if (!instance) pane.open(surfaceName);
      mount();
    },
    moveTo(target, split = false) {
      if (disposed) mount();
      target.append(host);
      ui.split.innerHTML = iconMarkup(split ? 'exitSplit' : 'split');
      ui.split.title = split ? '退出分屏' : 'Browser 与 Changes 分屏';
      ui.split.setAttribute('aria-label', ui.split.title);
      pane.refresh?.();
    },
    close() {
      unmount();
    },
    focusAddress() {
      ui.address.focus();
      ui.address.select();
    },
    state: () => ({ ...state }),
    /** 给测试用：直接读当前工具栏呈现，避免断言去猜 DOM 结构。 */
    ui,
  };
}

/* ---------- 单例接线 ---------- */

let paneRef = null;
let surfaceRef = null;
let workbenchOpener = null;

function showClassicBrowser(split = false, fromAgent = false) {
  if (!isBrowserAvailable() || (split && !workbenchOpener)) return false;
  openSecondarySurface('browser', (host, instance) => {
    host.classList.add('browser-surface');
    const surface = createBrowserSurface({ pane: paneRef, target: host, instance,
      onRequestClose: closeBrowserPane,
      onRequestSplit: workbenchOpener ? () => showClassicBrowser(paneRef.surface() !== 'browser-changes-split') : null });
    surfaceRef = surface;
    instance.onDispose(() => {
      surface.close();
      if (surfaceRef === surface) surfaceRef = null;
      // A scope change detaches the old chrome. It must not close a different
      // runtime Browser through the Classic bridge; explicit tab close does.
      if (instance.disposeReason !== 'scope') window.piGuiDesktop?.browser?.close();
    });
    if (fromAgent) surface.openFromAgent();
    else void surface.open();
  }, { label: '浏览器' });
  if (split && surfaceRef) {
    const surface = surfaceRef;
    workbenchOpener({ returnSurface: 'browser', browserOptions: {
      mount: (target, _exit, owner) => {
        if (!borrowSecondarySurface('browser', target, owner)) surface.moveTo(target, true);
        surface.ui.split.innerHTML = iconMarkup('exitSplit');
      },
      exit: () => { closeSecondarySurface('browser-changes-split'); showClassicBrowser(false); },
      refresh: () => paneRef.refresh?.(),
    } });
  }
  return true;
}

// Closing the Browser tab is explicit; hiding the pane never gets here.
function closeBrowserPane() { closeSecondarySurface('browser'); }

/** @param {object} pane  right-pane.js 的 initRightPane() 返回的面板对象 */
export function attachBrowserPane(pane, { openWorkbench = null } = {}) {
  paneRef = pane;
  workbenchOpener = openWorkbench;
  window.piGuiDesktop?.browser?.onAgentOpen?.(() => {
    // Do not steal focus or reveal a hidden Browser just because its own Agent
    // updated an already-live native instance.
    if (surfaceRef?.isLive()) return;
    showClassicBrowser(false, true);
  });
  return {
    open() {
      if (!isBrowserAvailable()) return false;
      void showClassicBrowser();
      return true;
    },
    openSplit: () => showClassicBrowser(true),
    close: closeBrowserPane,
    /** 入口按钮的行为：没开就开，开着就聚焦地址栏（不重复建 view）。 */
    toggle() {
      if (surfaceRef?.isLive()) {
        activateSecondarySurface('browser');
        surfaceRef.focusAddress();
        return true;
      }
      return this.open();
    },
    isOpen: () => Boolean(surfaceRef?.isLive()),
    surface: () => surfaceRef,
  };
}
