import { iconMarkup } from './icons.js';
/* Settings owns page lifetimes. Form builders retain persistence/auth ownership;
 * each detail has its own card and disposal, separate from the global modal. */
import { $ } from '../state.js';
import { openWorkSurface, runtimeComposerInput, showChat, workspaceView } from './workspace-surface.js';
import { registerUiText, uiText } from '../ui-language.js';

/* 保留历史目的地的归属解析，不保留隐藏导航按钮或第二份页面。
 * 组合根仍负责选择正确的 builder；alias 本身不创建页面或后台服务。 */
const DESTINATION_ALIASES = { navAppUpdates: 'navInfo', navRestartPi: 'navInfo', navProviderAuth: 'navProviders', navDiagnostics: 'navLogs' };

function resolveDestination(destination) {
  return DESTINATION_ALIASES[destination] || destination;
}

/** 旧目的地的解析结果（纯函数，供迁移审计与测试核对）。 */
export function resolveSettingsDestination(destination) {
  return resolveDestination(destination);
}

// These actions belong to the workspace. Don't link to unrelated preferences.
function settingsSearchHint(query) {
  if (/^(通知|notifications?)$/.test(query)) return uiText(
    '点击侧栏的铃铛查看通知。', 'Open the bell in the sidebar to view notifications.');
  if (/^(思考|思考等级|推理强度|thinking|reasoning)$/.test(query)) return uiText(
    '在会话输入框中点击模型名称，查看当前模型支持的思考等级。',
    'Select the model name in the composer to see its available thinking levels.');
  if (/^(草稿|drafts?)$/.test(query)) return uiText(
    '在侧栏选择原会话，查看该会话的草稿。', 'Select the original conversation in the sidebar to view its draft.');
  if (/^(附件|添加附件|attachments?)$/.test(query)) return uiText(
    '点击会话输入框旁的加号添加附件，也可以拖入文件。',
    'Use the plus button by the composer or drop a file there to attach it.');
  return uiText('没有匹配的设置，请换个关键词。', 'No matching settings. Try another keyword.');
}

export function initSettingsSurface({ captureRuntimeReturn = () => null, interceptReturn = () => false,
  navigate = next => next() } = {}) {
  const menu = $('globalMoreMenu');
  const trigger = $('navGlobalMore');
  const sidebar = $('projectSidebar');
  const back = $('settingsReturn');
  let returnView = 'chat';
  let previousView = workspaceView();
  let resumeRuntime = null;
  let returnRequest = 0;
  let detailButton = null;
  // The overview is a projection of the same destinations, never a second search index.
  let overview = null;
  const searchInput = $('settingsSearchInput');
  const detailHint = document.createElement('p');
  detailHint.className = 'settings-description';
  detailHint.setAttribute('role', 'status');
  detailHint.hidden = true;
  searchInput?.closest('.settings-search-bar')?.after(detailHint);
  let composing = false;
  const inComposition = event => composing || event.isComposing || event.keyCode === 229;
  const returnStatus = document.createElement('p');
  returnStatus.className = 'settings-return-status'; returnStatus.setAttribute('role', 'status');
  returnStatus.hidden = true; back.after(returnStatus);

  async function returnToWorkspace({ fromMenu = false } = {}) {
    if (interceptReturn()) return;
    if (returnView !== 'runtime' || !resumeRuntime) {
      showChat({ focusComposer: !fromMenu });
      if (fromMenu) trigger.focus();
      return;
    }
    if (fromMenu) trigger.focus();
    const request = ++returnRequest;
    const isCurrent = () => request === returnRequest;
    back.setAttribute('aria-busy', 'true');
    const result = await resumeRuntime({ isCurrent });
    if (result === 'restored' && workspaceView() === 'runtime') {
      runtimeComposerInput()?.focus();
    } else if (isCurrent()) {
      if (result === 'missing') showChat({ focusComposer: true });
      else { returnStatus.hidden = false; returnStatus.textContent = '暂时无法返回会话，请重试。'; }
    }
    if (request === returnRequest) back.removeAttribute('aria-busy');
  }

  function sync() {
    returnRequest++;
    back.removeAttribute('aria-busy'); returnStatus.hidden = true;
    const view = workspaceView();
    const open = ['settings', 'planner'].includes(view);
    if ((open || view === 'tasks') && previousView === 'runtime') resumeRuntime = captureRuntimeReturn();
    if (!open && view !== 'tasks') {
      returnView = view === 'runtime' ? 'runtime' : 'chat';
      if (searchInput?.value && ['settings', 'planner'].includes(previousView)) {
        composing = false;
        searchInput.value = '';
        filterSettings();
      }
    }
    previousView = view;
    menu.hidden = !open;
    sidebar.classList.toggle('settings-mode', open);
    back.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    trigger.classList.toggle('is-active', open);
    if (detailButton) {
      detailButton.removeAttribute('aria-current'); detailButton.classList.remove('is-active'); detailButton = null;
    }
  }

  function open() {
    if (sidebar.hidden) $('btnSidebarExpand').click();
    openWorkSurface('settings', (host, life) => {
      host.classList.add('settings-surface');
      const disposers = [];
      const register = (node, chinese, english) => {
        if (node) disposers.push(registerUiText(node, chinese, english));
        return node;
      };

      const head = document.createElement('div');
      head.className = 'settings-surface-head';
      const heading = document.createElement('h2'); register(heading, '设置', 'Settings');
      const description = document.createElement('p');
      description.className = 'settings-description';
      register(description, '管理工作区、AI 模型与应用偏好。', 'Manage workspace, AI model, and app preferences.');
      head.append(heading, description);
      host.append(head);

      const grid = document.createElement('div');
      grid.className = 'settings-grid';

      const empty = document.createElement('p');
      empty.className = 'settings-description';
      empty.setAttribute('role', 'status');
      const mirrors = new Map();
      for (const section of menu.querySelectorAll('section')) {
        const group = document.createElement('section'); group.className = 'settings-section ds-settings-card';
        const title = document.createElement('h3');
        const sourceTitle = section.querySelector('h3');
        register(title, sourceTitle?.dataset.uiZh || sourceTitle?.textContent || '设置', sourceTitle?.dataset.uiEn || sourceTitle?.textContent || 'Settings');
        group.append(title);
        mirrors.set(section, group);
        for (const target of section.querySelectorAll('button')) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'settings-overview-item';
          const labelNode = target.querySelector('[data-ui-zh][data-ui-en]') || target.querySelector('span');
          const label = labelNode?.textContent || target.childNodes[0]?.textContent || target.textContent;
          const svg = target.querySelector('svg')?.outerHTML || '';
          button.innerHTML = `<div class="settings-overview-item-lead"><span class="settings-overview-item-icon">${svg}</span><span class="settings-overview-item-label"></span></div>${iconMarkup('chevronRight').replace('<svg ', '<svg class="settings-overview-item-arrow" ')}`;
          register(button.querySelector('.settings-overview-item-label'), labelNode?.dataset.uiZh || label, labelNode?.dataset.uiEn || label);
          button.onclick = () => { target.focus(); target.click(); };
          mirrors.set(target, button);
          group.append(button);
        }
        grid.append(group);
      }
      host.append(grid, empty);
      overview = { mirrors, empty };
      filterSettings();
      life.onDispose(() => {
        if (overview?.mirrors === mirrors) overview = null;
        disposers.splice(0).forEach(dispose => dispose());
      });
    });
    sync();
    if (searchInput && !searchInput.hidden) searchInput.focus();
    else menu.querySelector('button:not([disabled])')?.focus();
  }

  function presentDetail(destination, build, onClose, options = {}) {
    if (sidebar.hidden) $('btnSidebarExpand').click();
    const target = $(resolveDestination(destination));
    /* 旧设置导航位置可能指向已经删除的页面。没有目标时安全回退到常规设置，
       而不是打开一张没有归属的详情卡。 */
    if (!target) {
      open();
      return { isCurrent: () => false, dispose() {} };
    }
    const instance = openWorkSurface('settings', (host, life) => {
      host.classList.add('settings-detail');

      const card = document.createElement('section');
      card.className = 'modal-card settings-detail-card' + (options.className ? ' ' + options.className : '');
      card.setAttribute('role', 'region'); card.tabIndex = -1;
      card.setAttribute('aria-label', target?.textContent.trim() || '设置详情');
      host.append(card);
      let disposed = false;
      const escape = event => {
        if (event.key !== 'Escape' || event.defaultPrevented || inComposition(event) || !life.isCurrent()) return;
        if (!$('modal').hidden || !$('confirmLayer').hidden) return;
        event.preventDefault(); event.stopPropagation(); close();
      };
      const close = () => {
        if (!life.isCurrent()) return;
        open();
        if (!target.hidden && !target.closest('section')?.hidden) target.focus();
      };
      life.onDispose(() => {
        if (disposed) return;
        disposed = true; document.removeEventListener('keydown', escape);
        try { if (typeof onClose === 'function') onClose(); } catch { /* Same cleanup isolation as modal close. */ }
        card.remove();
      });
      build(card, close);
      if (!life.isCurrent()) return;
      document.addEventListener('keydown', escape);
      (options.initialFocus || (card.contains(document.activeElement) ? document.activeElement : card)).focus();
    });
    if (instance.isCurrent()) {
      detailButton = target;
      target?.setAttribute('aria-current', 'page'); target?.classList.add('is-active');
    }
    filterSettings();
    return instance;
  }

  // Guard the entire transition, including sidebar expansion, active item and focus.
  const openSettings = () => navigate(open);
  trigger.onclick = openSettings;
  back.onclick = returnToWorkspace;
  function filterSettings() {
    const q = searchInput?.value.trim().toLowerCase() || '';
    let found = false;
    for (const section of menu.querySelectorAll('section')) {
      let hasMatch = false;
      for (const btn of section.querySelectorAll('button')) {
        const searchable = `${btn.dataset.search || ''} ${btn.textContent}`.toLowerCase();
        // 行标题可按前缀查找，避免“发送快捷键”抢走“快捷”对快捷键帮助的精确导航。
        btn.hidden = !!q && !searchable.includes(q) && !btn.dataset.searchPrefix?.toLowerCase().startsWith(q);
        const item = overview?.mirrors.get(btn);
        if (item) item.hidden = btn.hidden;
        if (!btn.hidden) hasMatch = true;
      }
      section.hidden = !hasMatch;
      const group = overview?.mirrors.get(section);
      if (group) group.hidden = section.hidden;
      if (hasMatch) found = true;
    }
    detailHint.hidden = Boolean(overview || found || !q);
    if (!detailHint.hidden) detailHint.textContent = settingsSearchHint(q);
    if (overview) {
      overview.empty.hidden = found || !q;
      if (!overview.empty.hidden) overview.empty.textContent = settingsSearchHint(q);
    }
  }
  if (searchInput) {
    searchInput.addEventListener('compositionstart', () => { composing = true; });
    searchInput.addEventListener('compositionend', () => { composing = false; filterSettings(); });
    searchInput.addEventListener('blur', () => { composing = false; });
    searchInput.oninput = event => { if (!composing && !event?.isComposing) filterSettings(); };
    document.addEventListener('pi-gui:language-change', filterSettings);
    searchInput.addEventListener('keydown', event => {
      if (event.defaultPrevented || inComposition(event)) return;
      if (event.key === 'Escape' && searchInput.value && $('modal').hidden && $('confirmLayer').hidden) {
        event.preventDefault(); event.stopPropagation();
        searchInput.value = '';
        filterSettings();
        return;
      }
      if (event.key === 'ArrowDown') {
        const visibleButtons = [...menu.querySelectorAll('button:not([disabled])')].filter(btn => {
          if (btn.hidden || btn.closest('section')?.hidden) return false;
          if (typeof btn.checkVisibility === 'function') return btn.checkVisibility();
          return btn.offsetParent !== null || btn.style.display !== 'none';
        });
        if (visibleButtons.length) {
          event.preventDefault();
          visibleButtons[0].focus();
        }
      }
    });
  }
  document.addEventListener('pi-gui:workspace-view', sync);
  menu.addEventListener('keydown', event => {
    if (event.defaultPrevented || inComposition(event)) return;
    if (event.key === 'Escape' && $('modal').hidden && $('confirmLayer').hidden) {
      event.preventDefault(); event.stopPropagation();
      returnToWorkspace({ fromMenu: true });
    }
    if (event.target === searchInput || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const visibleButtons = [...menu.querySelectorAll('button:not([disabled])')].filter(btn => {
      if (btn.hidden || btn.closest('section')?.hidden) return false;
      if (typeof btn.checkVisibility === 'function') return btn.checkVisibility();
      return btn.offsetParent !== null || btn.style.display !== 'none';
    });
    if (visibleButtons.length === 0) return;
    const index = visibleButtons.indexOf(document.activeElement);
    if (index === 0 && event.key === 'ArrowUp' && searchInput && !searchInput.hidden) {
      searchInput.focus();
      return;
    }
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? visibleButtons.length - 1
        : index === -1
          ? (event.key === 'ArrowUp' ? visibleButtons.length - 1 : 0)
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + visibleButtons.length) % visibleButtons.length;
    visibleButtons[next]?.focus();
  });
  sync();
  const guardedPresentDetail = (...args) => {
    const result = navigate(() => presentDetail(...args));
    // Page builders treat the returned surface as an owner. A consumed
    // navigation is represented by a harmless inert owner until the user
    // decides, so a blocked builder cannot write into the old page.
    return result === true ? { isCurrent: () => false, dispose() {} } : result;
  };
  return { open: openSettings, presentDetail: guardedPresentDetail };
}
