import { iconMarkup } from './ui/icons.js';
/* 项目（= pi 的工作目录）管理 + 目录选择器。
 *
 * 关键前提：pi 的 RPC 协议**没有**切换工作目录的命令，所以「切换项目」
 * 等于用新的 cwd 重启子进程；会话则按 cwd 分目录存在
 * ~/.pi/agent/sessions/--<转义cwd>--/ 下。 */

import { el, S, beginWorkspaceSwitch, ownsWorkspace } from './state.js';
import { showChat } from './ui/workspace-surface.js';
import { samePath } from './util.js';
import {
  activateProject as apiActivateProject,
  createProject,
  deleteProject,
  fetchProjects,
  listDirectory,
  fetchSessions,
} from './api.js';
import { projectExpanded, setProjectExpanded, pruneProjectExpansion, paintProjectDisclosure } from './sidebar-expansion.js';
import { openModal, confirmModal } from './ui/modal.js';
import { openActionMenu, MENU_ICONS } from './ui/action-menu.js';
import { openProjectSettings } from './project-config.js';
import { toast } from './ui/toast.js';
import { applyProjectState, loadStatus, setBridgeState, syncTitleProject } from './shell.js';
import { refreshGitNow, resetChanges } from './git.js';
import { classicThreadSessionId, clearThread, saveClassicReadingPosition, setStreaming } from './messages.js';
import { clearSessionPlans } from './session-plans.js';
import { renderAttachments } from './attachments.js';
import { draftSync } from './draft.js';
import { openWorktreeManager } from './worktrees.js';
import { runtimeProjectPreview } from './runtime-nav.js';
import { onRuntimeChange } from './runtime-state.js';

let projectData = { active: '', items: [] };
let activationQueue = Promise.resolve();
let projectLoadState = 'loading';
let projectLoadOrder = 0;
let pendingProjectAction = null;

onRuntimeChange(() => {
  for (const item of el.projects.querySelectorAll('.project')) item.__refreshRuntimePreview?.();
});

export function flushProjectSessionAction() {
  const pending = pendingProjectAction;
  if (!pending) return;
  if (!ownsWorkspace(pending.generation) || !samePath(S.cwd, pending.path)) {
    pendingProjectAction = null;
    return;
  }
  if (S.switching || S.bridgeState !== 'ready') return;
  pendingProjectAction = null;
  pending.run();
}

async function activateForSessionAction(project, run) {
  const task = activateProject(project.path, project.name);
  const generation = S.workspaceGeneration;
  try {
    if (await task && ownsWorkspace(generation) && samePath(S.cwd, project.path)) {
      pendingProjectAction = { path: project.path, generation, run };
      flushProjectSessionAction();
    }
  } catch {
    if (ownsWorkspace(generation)) toast('切换项目失败，请重试', 'warn');
  }
}

const SVG_FOLDER =
  iconMarkup('folder');
const SVG_UP =
  iconMarkup('arrowUp');
/* 行尾的动作入口：三点（…）。**不是** Codex 的图标资产，就是三个自己画的圆。 */
const SVG_MORE =
  iconMarkup('more');

/* 会话列表要挂在**当前项目那一行下面**（参考 Codex：会话属于项目，
 * 不该单开一个窗口）。projects.js 不 import sessions.js —— 由 app.js 把
 * 渲染函数注入进来，保持两边不互相依赖。 */
let sessionsSlot = null;
export function setSessionsSlot(fn) {
  sessionsSlot = fn;
}

let sessionActions = {};
export function setProjectSessionActions(actions) {
  const previous = sessionActions;
  sessionActions = actions;
  return previous;
}

const HEADER_ICONS = {
  newSession: 'plus',
  search: 'search',
};
const SVG_CHEV = iconMarkup('chevronRight');

function attachPreview(item, p, index) {
  const box = document.createElement('div');
  box.className = 'pj-sessions pj-preview';
  box.id = 'pjPreview-' + index;
  item.after(box);
  let request = 0;
  let loading = false;
  let loaded = false;
  let sessions = [];
  const runtimeRows = new Map(), nativeRows = new Map();
  let emptyState = null;
  const trigger = item.querySelector('.pj-select');
  paintProjectDisclosure(box, trigger, projectExpanded(p.path));
  function status(text) {
    const hint = document.createElement('div');
    hint.className = 'pj-sess-hint';
    hint.textContent = text;
    return hint;
  }
  function retryButton() {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'pj-sess-more pj-sess-retry';
    retry.textContent = '重试';
    retry.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      void load();
    };
    return retry;
  }
  // Keep controls and inline rename inputs mounted while updating shared runtime state.
  function copyAttributes(target, source) {
    for (const attribute of [...target.attributes]) if (!source.hasAttribute(attribute.name)) target.removeAttribute(attribute.name);
    for (const attribute of source.attributes) if (target.getAttribute(attribute.name) !== attribute.value) target.setAttribute(attribute.name, attribute.value);
  }
  function updateRuntimeRow(target, source) {
    copyAttributes(target, source);
    copyAttributes(target.querySelector('.pj-sess-primary'), source.querySelector('.pj-sess-primary'));
    for (const selector of ['.pj-sess-dot', '.pj-sess-title', '.pj-runtime-status']) {
      const before = target.querySelector(selector), after = source.querySelector(selector);
      // The rename owner temporarily replaces its original title span with an input.
      if (!before || !after) continue;
      copyAttributes(before, after);
      if (before.textContent !== after.textContent) before.textContent = after.textContent;
    }
    const trigger = target.querySelector('.pj-sess-menu-trigger'), nextTrigger = source.querySelector('.pj-sess-menu-trigger');
    if (trigger && nextTrigger && trigger.getAttribute('aria-label') !== nextTrigger.getAttribute('aria-label')) {
      trigger.setAttribute('aria-label', nextTrigger.getAttribute('aria-label'));
    }
    const attention = target.querySelector('.pj-runtime-attention'), nextAttention = source.querySelector('.pj-runtime-attention');
    if (!attention && nextAttention) target.append(nextAttention);
    else if (attention && !nextAttention) attention.remove();
  }
  function runtimeEntries() {
    return runtimeProjectPreview(p.path, sessions).map(entry => ({
      ...entry,
      conversationId: entry.element.dataset.conversationId,
    }));
  }
  function updateEmptyState() {
    const hasVisibleNative = [...nativeRows.values()].some(entry => !entry.element.hidden);
    const hasRuntime = [...runtimeRows.values()].some(entry => entry.isConnected);
    if (hasVisibleNative || hasRuntime) {
      emptyState?.remove();
      return;
    }
    if (!emptyState) emptyState = status('还没有会话');
    if (!emptyState.isConnected) box.append(emptyState);
  }
  function syncRuntimeRows() {
    if (!loaded) return;
    const entries = runtimeEntries();
    const desiredIds = new Set(entries.map(entry => entry.conversationId));
    for (const entry of entries) {
      const existing = runtimeRows.get(entry.conversationId);
      if (existing) updateRuntimeRow(existing, entry.element);
      else runtimeRows.set(entry.conversationId, entry.element);
    }
    for (const [conversationId, element] of runtimeRows) {
      if (desiredIds.has(conversationId)) continue;
      if (element.contains(document.activeElement)) trigger.focus({ preventScroll: true });
      element.remove();
      runtimeRows.delete(conversationId);
    }

    const desired = entries.map(entry => runtimeRows.get(entry.conversationId));
    const current = [...box.children].filter(element => element.matches('.pj-runtime[data-conversation-id]'));
    if (current.length !== desired.length || current.some((element, index) => element !== desired[index])) {
      const anchor = [...box.children].find(element => element.matches('.pj-sess:not(.pj-runtime)') || element === emptyState) || null;
      for (const element of desired) box.insertBefore(element, anchor);
    }

    const owned = new Set(entries.map(entry => entry.nativeSessionId).filter(Boolean));
    const active = document.activeElement;
    const focusedNative = [...nativeRows.values()].find(entry => entry.element.contains(active));
    const focusTarget = focusedNative?.sessionId && entries.find(entry => entry.nativeSessionId === focusedNative.sessionId)
      ?.element.querySelector(active.matches('.pj-sess-menu-trigger') ? '.pj-sess-menu-trigger' : '.pj-sess-primary');
    for (const entry of nativeRows.values()) entry.element.hidden = Boolean(entry.sessionId && owned.has(entry.sessionId));
    focusTarget?.focus({ preventScroll: true });
    updateEmptyState();
  }
  async function load() {
    const token = ++request;
    loading = true;
    box.replaceChildren(status('读取会话…'));
    try {
      const result = await fetchSessions(p.path);
      /* 迟到的响应只认自己这一次：重画 / 收起后已经换过 token 或节点
       * 不再连接时，一律丢弃 —— 否则 A 的列表会盖到 B 的预览上。 */
      if (!box.isConnected || token !== request) return;
      if (!result || result.ok !== true) throw new Error();
      box.replaceChildren();
      sessions = Array.isArray(result.sessions) ? result.sessions : [];
      runtimeRows.clear();
      nativeRows.clear();
      emptyState = status('还没有会话');
      const runtime = runtimeEntries();
      for (const entry of runtime) runtimeRows.set(entry.conversationId, entry.element);
      for (const s of sessions.filter(candidate => !candidate.archived)) {
        const element = sessionActions.previewRow(s, async selected => {
          if (sessionActions.openBackgroundSession?.(selected, p)) return;
          await activateForSessionAction(p, () => sessionActions.openPreviewSession(selected));
        }, p.path);
        nativeRows.set(s.sessionId || s.id || `session-${nativeRows.size}`, { element, sessionId: s.sessionId });
        box.append(element);
      }
      loaded = true;
      syncRuntimeRows();
    } catch {
      if (!box.isConnected || token !== request) return;
      box.replaceChildren(status('读取会话失败。'), retryButton());
    } finally {
      if (token === request) loading = false;
    }
  }
  function setExpanded(value) {
    const next = Boolean(value);
    setProjectExpanded(p.path, next);
    paintProjectDisclosure(box, trigger, next, true);
    if (next && !loaded && !loading) void load();
  }
  /* 项目行上唯一的折叠触发器（.pj-select）把点击交给这里。
   * 非当前项目只读写自己的预览，不碰当前工作区。 */
  item.__pjToggle = () => setExpanded(box.hidden);
  item.__refreshRuntimePreview = () => {
    if (!loaded) {
      if (!box.hidden && !loading) void load();
      return;
    }
    syncRuntimeRows();
  };
  item.__refreshPreview = item.__refreshRuntimePreview;
  if (!box.hidden) void load();
}

export function refreshProjectSessionPreview(path) {
  Array.from(el.projects.querySelectorAll('.project')).find(item => samePath(item.dataset.projectPath, path))?.__refreshPreview?.();
}

function headerAction(action, label, onClick = null) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'pj-header-action';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = iconMarkup(HEADER_ICONS[action]);
  button.onclick = e => {
    e.preventDefault();
    e.stopPropagation();
    if (onClick) onClick();
    else sessionActions[action]?.();
  };
  return button;
}

export async function loadProjects(generation = S.workspaceGeneration) {
  const order = ++projectLoadOrder;
  projectLoadState = 'loading';
  renderProjects();
  const j = await fetchProjects();
  if (!ownsWorkspace(generation) || order !== projectLoadOrder) return;
  if (j && j.ok !== false) {
    projectData = { active: j.active || '', items: j.items || [] };
    projectLoadState = 'content';
  } else {
    projectLoadState = 'error';
  }
  renderProjects();
}

export function renderProjects() {
  el.projects.innerHTML = '';
  pruneProjectExpansion(projectData.items.map(p => p.path));

  if (projectLoadState === 'loading' && !projectData.items.length) {
    el.projects.innerHTML = '<div class="hint-empty">正在加载项目…</div>';
    return;
  }
  if (projectLoadState === 'error') {
    const notice = document.createElement('div');
    notice.className = 'hint-empty';
    notice.textContent = '项目列表加载失败。';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn';
    retry.textContent = '重试';
    retry.onclick = () => loadProjects();
    notice.appendChild(retry);
    el.projects.appendChild(notice);
  }

  if (!projectData.items.length) {
    if (projectLoadState !== 'error') el.projects.innerHTML = '<div class="hint-empty">还没有项目，点下面的「添加文件夹」。</div>';
    const add = document.createElement('button');
    add.id = 'projectEmptyAdd';
    add.type = 'button';
    add.className = 'btn';
    add.textContent = '+ 添加文件夹';
    add.onclick = openDirPicker;
    el.projects.appendChild(add);
    return;
  }

  for (const p of projectData.items) {
    const isActive = samePath(p.path, projectData.active);
    const label = p.name || p.path;
    const index = el.projects.querySelectorAll('.project').length;
    const controls = isActive ? 'pjSessionsBox' : `pjPreview-${index}`;

    const item = document.createElement('div');
    item.className = 'project' + (isActive ? ' active' : '');
    item.dataset.projectPath = p.path;
    /* 绝对路径挂在这里（以及下面 select 的 aria-label 上）。
     * 以前它还常驻一行 .pj-path 副标题，把项目行撑成会话行的近两倍高；
     * 现在行内显示项目名、展开箭头与操作入口。 */
    item.title = p.path;

    /* 项目标题区域是**一个**折叠触发控件：箭头、文件夹图标、名称与右侧空白
     * 都属于这个 button。这样 Enter / Space 与 aria-expanded 都只落在一个
     * 语义节点上，也不会出现「箭头 button 套在标题 button 里」的嵌套交互。
     * 点标题只展开 / 收起该项目的会话，不切项目、不碰对话区。 */
    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'pj-select';
    /* 图标与名称都不含路径，所以把路径补进无障碍名字里 ——
     * 视觉上的副标题去掉之后，读屏仍能拿到完整路径。 */
    const ariaPath = p.name && p.path && p.path !== p.name ? `（${p.path}）` : '';
    select.setAttribute('aria-label', `${isActive ? '当前项目' : '项目'}：${label}${ariaPath}，展开或收起会话`);
    select.setAttribute('aria-controls', controls);
    select.setAttribute('aria-expanded', String(projectExpanded(p.path, isActive)));
    if (isActive) select.setAttribute('aria-current', 'true');
    select.onclick = e => {
      e.preventDefault();
      e.stopPropagation();
      item.__pjToggle?.();
    };

    const chev = document.createElement('span');
    chev.className = 'pj-chev';
    chev.setAttribute('aria-hidden', 'true');
    chev.innerHTML = SVG_CHEV;

    const icon = document.createElement('span');
    icon.className = 'pj-icon';
    icon.innerHTML = SVG_FOLDER;

    const body = document.createElement('div');
    body.className = 'pj-body';
    const n = document.createElement('span');
    n.className = 'pj-name';
    n.textContent = label;
    body.append(n);

    /* 行尾是**两个**独立点击区：新增对话（+）与三点（…），都是标题触发按钮的
     * 兄弟节点，不在它里面；各自 stopPropagation，点它们不会顺带折叠。
     *
     * 三个行为必须完全隔离（点是点、折是折、切是切）：
     *   点标题区域（`.pj-select`）→ 只展开 / 收起这个项目的会话
     *   点 +（`.pj-header-action`）→ **只**在这个项目里开新会话 / 草稿
     *   点 …（`.pj-row-menu-trigger`）→ **只**打开动作菜单
     */
    const menuTrigger = document.createElement('button');
    menuTrigger.className = 'pj-row-menu-trigger row-action-trigger';
    menuTrigger.type = 'button';
    menuTrigger.title = '更多操作';
    menuTrigger.setAttribute('aria-label', `项目操作：${label}`);
    menuTrigger.setAttribute('aria-haspopup', 'menu');
    menuTrigger.setAttribute('aria-expanded', 'false');
    menuTrigger.innerHTML = SVG_MORE;
    menuTrigger.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      /* 菜单只放**真实已有**的功能：工作区管理、切换到此项目（非当前项目）、
       * 项目设置（仅当前项目）与移除项目（前面加一次确认）。
       * 不发明置顶 / 分区 / 分支 / 打开资源管理器这些 Pi GUI 没有的东西。
       *
       * ⚠️「项目设置」**只对当前项目**出现：`openProjectSettings()` 读的是
       * 当前**激活**项目的配置，对一个非当前项目开放这个入口，等于「点 B 的
       * 菜单、实际改的是 A 的设置」。要改 B 就先切到 B —— 切换会重启 Pi、
       * 清聊天，所以它留在显式的菜单动作里，不再绑定普通标题点击。
       * 「移除项目」按**这一行的 path** 操作，与是不是当前项目无关。 */
      openActionMenu(menuTrigger, [
        { label: '工作区管理', icon: MENU_ICONS.archive, onClick: () => openWorktreeManager(p, {
          activateWorkspace: (workspace, run) => activateProject(workspace.cwd, `${label} · ${workspace.branch || '主工作区'}`, run),
        }) },
        ...(isActive
          ? [
              { label: '项目设置', icon: MENU_ICONS.pencil, onClick: () => openProjectSettings() },
              { separator: true },
            ]
          : [
              { label: '切换到此项目', icon: MENU_ICONS.folder, onClick: () => activateProject(p.path, label) },
              { separator: true },
            ]),
        { label: '移除项目', icon: MENU_ICONS.trash, danger: true, onClick: () => confirmRemoveProject(p.path, label) },
      ]);
    };
    item.oncontextmenu = e => {
      e.preventDefault();
      e.stopPropagation();
      menuTrigger.click();
    };

    select.append(chev, icon, body);
    item.append(select);
    /* 加号直接打开该项目的草稿。旧组合根未注册草稿入口时才走会话切换。 */
    item.append(headerAction('newSession', `在「${label}」中新对话`, async () => {
      if (sessionActions.newBackgroundSession?.(p)) return;
      if (isActive) {
        sessionActions.newSession?.();
        return;
      }
      await activateForSessionAction(p, () => sessionActions.newSession?.());
    }));
    item.append(menuTrigger);

    el.projects.appendChild(item);

    /* 当前项目使用完整会话列表，其它项目按需加载只读预览。
     * 当前项目的会话块由 sessions.js 建在行后，并把切换控制器挂到
     * item.__pjToggle；非当前项目由 attachPreview() 做同样的事。
     * 两种情况的展开状态都写 sidebar-expansion 的路径 Map，因此可以同时
     * 展开多个项目，刷新后也保留。 */
    if (isActive && sessionsSlot) sessionsSlot(item, p);
    if (!isActive) attachPreview(item, p, index);
  }
  syncTitleProject();
}

export async function addProject(target, name) {
  const j = await createProject(target, name);
  if (!j.ok) return toast(j.error || '添加失败', 'error');
  await loadProjects();
  await activateProject(j.path, name || '');
}

/**
 * 移除项目前的确认。
 *
 * 三点菜单把「移除」藏进了二级入口，比原来那个常驻的 ✕ 更不容易被误点，
 * 但反过来说也更容易「点下去才发现是移除」。所以**必须**先说清楚：
 * 这是从 Pi GUI 的项目列表里移除，**不删除磁盘上的任何文件**。
 * 真正的动作仍然是既有的 `removeProject()`，这里不复制它的实现。
 */
async function confirmRemoveProject(target, label) {
  const ok = await confirmModal({
    title: '移除这个项目？',
    message: `「${label}」会从 Pi GUI 的项目列表里移除，不会删除磁盘上的项目文件。${samePath(target, S.cwd) ? '当前工作区将关闭，请先停止正在运行的工作。' : ''}`,
    okText: '移除项目',
    danger: true,
  });
  if (ok !== true) return;
  await removeProject(target);
}

export async function removeProject(target) {
  const requestedGeneration = S.workspaceGeneration;
  const task = activationQueue.catch(() => {}).then(async () => {
    const j = await deleteProject(target);
    if (!j.ok) return toast(j.error || '移除失败', 'error');
    if (!ownsWorkspace(requestedGeneration)) return;
    let generation = requestedGeneration;
    if (j.closedWorkspace) {
      saveClassicReadingPosition(classicThreadSessionId());
      pendingProjectAction = null;
      generation = beginWorkspaceSwitch(null);
      showChat();
      clearThread();
      setStreaming(false);
      S.models = [];
      S.state = null;
      S.stats = null;
      S.treeData = [];
      S.thinkingLevels = [];
      S.modelSwitchPending = false;
      S.attachments = [];
      renderAttachments();
      S.cwd = '';
      S.hasProject = false;
      projectData.active = '';
      S.switching = false;
      S.syncPending = null;
      clearSessionPlans();
      draftSync();
      el.title.textContent = '未选择项目';
      el.footName.textContent = '未选择项目';
      el.modelText.textContent = '模型不可用';
      el.btnModel.title = '切换模型';
      el.btnModel.setAttribute('aria-label', '切换模型');
      el.thinkText.textContent = '思考';
      el.btnThink.title = '思考强度';
      el.btnThink.setAttribute('aria-label', '思考强度');
      resetChanges();
      setBridgeState('no-project');
    }
    await Promise.all([loadProjects(generation), loadStatus(generation)]);
  });
  activationQueue = task;
  return task;
}

export function activateProject(target, label, activate = apiActivateProject) {
  if (sessionActions.browseProject?.({ path: target, name: label || target })) return Promise.resolve(false);
  saveClassicReadingPosition(classicThreadSessionId());
  pendingProjectAction = null;
  showChat();
  const generation = beginWorkspaceSwitch(target);
  clearThread();
  setStreaming(false);
  S.models = [];
  S.state = null;
  S.stats = null;
  resetChanges();
  const title = label || target;
  el.title.textContent = title;
  el.footName.textContent = title;
  setBridgeState('restarting');
  applyProjectState();
  // HTTP 激活按用户点击顺序串行；尚未发出的中间选择直接跳过。
  // 已在途的请求结束后，只有最后一次选择可以更新界面。
  const task = activationQueue.catch(() => {}).then(async () => {
    if (!ownsWorkspace(generation)) return;
    const j = await activate(target);
    if (!ownsWorkspace(generation)) return;
    if (!j.ok) {
      S.switching = false;
      S.syncPending = null;
      await Promise.all([loadStatus(generation), loadProjects(generation)]);
      setBridgeState(S.hasProject ? 'ready' : 'no-project');
      toast(j.error || '切换失败', 'error');
      return;
    }
    S.cwd = j.cwd || target;
    S.hasProject = true;
    await Promise.all([loadStatus(generation), loadProjects(generation), refreshGitNow()]);
    return ownsWorkspace(generation);
  });
  activationQueue = task;
  return task;
}

/* ---------- 目录选择器 ---------- */

export function openDirPicker() {
  let current = '';

  openModal((card, close) => {
    card.classList.add('wide');

    const h = document.createElement('h3');
    h.textContent = '选择项目文件夹';
    card.appendChild(h);

    const desc = document.createElement('div');
    desc.className = 'modal-desc';
    desc.textContent = '选一个目录作为 pi 的工作目录。切换后 pi 会以该目录重启，并尝试接上这里之前的工作。';
    card.appendChild(desc);

    const crumbs = document.createElement('div');
    crumbs.className = 'crumbs';
    card.appendChild(crumbs);

    const list = document.createElement('div');
    list.className = 'dir-list';
    card.appendChild(list);

    const selected = document.createElement('div');
    selected.className = 'selected-path';
    selected.textContent = '未选择';
    card.appendChild(selected);

    const actions = document.createElement('div');
    actions.className = 'modal-actions';

    const cancel = document.createElement('button');
    cancel.className = 'btn';
    cancel.textContent = '取消';
    cancel.onclick = close;

    const confirm = document.createElement('button');
    confirm.className = 'btn primary';
    confirm.textContent = '使用此目录';
    confirm.disabled = true;
    confirm.style.opacity = '.45';
    confirm.onclick = () => {
      if (!current) return;
      close();
      addProject(current, '');
    };

    actions.append(cancel, confirm);
    card.appendChild(actions);

    function renderCrumbs(p) {
      crumbs.innerHTML = '';
      const rootBtn = document.createElement('button');
      rootBtn.className = 'crumb';
      rootBtn.textContent = '此电脑';
      rootBtn.onclick = () => go('');
      crumbs.appendChild(rootBtn);

      if (!p) return;

      const isWin = /^[A-Za-z]:/.test(p);
      const parts = p.split(/[\\/]+/).filter(Boolean);
      let acc = isWin ? '' : '/';

      parts.forEach((part, i) => {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '/';
        crumbs.appendChild(sep);

        if (isWin) {
          acc = i === 0 ? part + '\\' : acc.replace(/[\\/]+$/, '') + '\\' + part;
        } else {
          acc = acc.replace(/\/+$/, '') + '/' + part;
        }

        const target = acc;
        const b = document.createElement('button');
        b.className = 'crumb';
        b.textContent = part;
        b.onclick = () => go(target);
        crumbs.appendChild(b);
      });
    }

    function renderList(data) {
      list.innerHTML = '';

      if (data.parent) {
        const up = document.createElement('div');
        up.className = 'dir-item up';
        up.innerHTML = '<span class="ic">' + SVG_UP + '</span><span class="dir-name">返回上级</span>';
        up.onclick = () => go(data.parent);
        list.appendChild(up);
      }

      if (!data.dirs || !data.dirs.length) {
        const empty = document.createElement('div');
        empty.className = 'dir-empty';
        empty.textContent = '该目录下没有子文件夹';
        list.appendChild(empty);
        return;
      }

      for (const d of data.dirs) {
        const item = document.createElement('div');
        item.className = 'dir-item';
        item.innerHTML = '<span class="ic">' + SVG_FOLDER + '</span><span class="dir-name"></span>';
        item.querySelector('.dir-name').textContent = d.name;
        item.onclick = () => go(d.path);
        list.appendChild(item);
      }
    }

    async function go(target) {
      const data = await listDirectory(target);
      if (!data || data.network) {
        toast('无法读取目录：' + ((data && data.error) || '网络异常'), 'error');
        return;
      }
      if (!data.ok) return toast(data.error || '读取失败', 'error');

      current = data.path || '';
      renderCrumbs(current);
      renderList(data);

      selected.textContent = current || '请选择一个目录';
      confirm.disabled = !current;
      confirm.style.opacity = current ? '1' : '.45';
    }

    go('');
  });
}
