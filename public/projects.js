import { uiText } from './ui-language.js';
import { sessionSelectionKey } from './session-selection.js';
import { iconMarkup } from './ui/icons.js';
/* 项目（= pi 的工作目录）管理 + 目录选择器。
 *
 * 关键前提：pi 的 RPC 协议**没有**切换工作目录的命令，所以「切换项目」
 * 等于用新的 cwd 重启子进程；会话则按 cwd 分目录存在
 * ~/.pi/agent/sessions/--<转义cwd>--/ 下。 */

import { el, S, beginWorkspaceSwitch, ownsWorkspace } from './state.js';
import { showChat } from './ui/workspace-surface.js';
import { projectDisplayName, sameProjectPath as samePath } from './util.js';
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
import { applyProjectState, loadStatus, setBridgeState, setTitleText, syncTitleProject, setWorktreeProjectResolver } from './shell.js';
import { refreshGitNow, resetChanges } from './git.js';
import { classicThreadSessionId, clearThread, saveClassicReadingPosition, setStreaming } from './messages.js';
import { clearSessionPlans } from './session-plans.js';
import { renderAttachments } from './attachments.js';
import { draftSync } from './draft.js';
import { openWorktreeManager } from './worktrees.js';
import { createLayoutMotion } from './ui/layout-motion.js';

let projectData = { active: '', items: [] };
let activationQueue = Promise.resolve();
let projectLoadState = 'loading';
let projectLoadOrder = 0;
let projectLoadError = '';
let manifestExpected = false;
let pendingProjectAction = null;
let conversationProjectPath = '';
let managedOpen = null;
const previewPainters = new Set();
const projectMotion = createLayoutMotion(el.projects, {
  itemSelector: ':scope > .project[data-project-path]',
  keyFor: item => item.dataset.projectPath,
});
document.addEventListener('pi-gui:session-rows', event => {
  for (const paint of previewPainters) paint(event.detail || {});
});

export function registeredProjects() {
  return projectLoadState === 'content' ? projectData.items.slice() : [];
}

export function registeredProject(path) {
  return projectData.items.find(project => samePath(project.path, path)) || null;
}

export function projectForConversation(item) {
  if (item?.kind === 'worktree') {
    const id = item.workspace?.projectId;
    return id ? projectData.items.find(project => project.worktreeProjectId === id) || null : null;
  }
  return registeredProject(item?.workspace?.cwd);
}

// A managed Classic worktree has a distinct cwd and active parent in the
// same inventory response. Never infer that relation from a UUID-like path.
setWorktreeProjectResolver((cwd, workspace) => {
  if (workspace) return projectForConversation({ kind: 'worktree', workspace });
  if (samePath(cwd, projectData.cwd) && !samePath(cwd, projectData.active)) return registeredProject(projectData.active);
  return null;
});

export function setConversationProject(project) {
  const next = project?.path || '';
  if (samePath(next, conversationProjectPath) || next === conversationProjectPath) return;
  conversationProjectPath = next;
  renderProjects();
}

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

export function expandConversationProject(path) {
  const item = [...el.projects.querySelectorAll('.project')]
    .find(row => samePath(row.dataset.projectPath, path));
  if (item?.querySelector('.pj-select')?.getAttribute('aria-expanded') === 'false') item.__pjToggle?.();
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
  sessionActions = actions;
}

const HEADER_ICONS = {
  newSession: 'plus',
  search: 'search',
};
const SVG_CHEV = iconMarkup('chevronRight');

function projectPreviewId(path) {
  // Encode the whole identity without lossy slugging or a collision-prone hash.
  return 'pjPreview-' + Array.from(path, char => char.codePointAt(0).toString(16)).join('-');
}

function attachPreview(item, p, controls) {
  const box = document.createElement('div');
  box.className = 'pj-sessions pj-preview';
  box.id = controls;
  item.after(box);
  let request = 0;
  let loading = false;
  let loaded = false;
  let sessions = [];
  let nativeUnavailable = false, runtimeHistory = [];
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
  const pick = async selected => {
    if (sessionActions.openBackgroundSession?.(selected, p)) return;
    await activateForSessionAction(p, () => sessionActions.openPreviewSession(selected));
  };
  function draw({ animate = false, motionProjects = [], refreshProjects = [] } = {}) {
    if (!box.isConnected) return;
    if (refreshProjects.some(path => samePath(path, p.path))) {
      if (box.hidden) { ++request; loading = loaded = false; }
      else void load();
      return;
    }
    if (!loaded) return;
    animate ||= motionProjects.some(project => samePath(project, p.path));
    if (sessionActions.renderPreviewRows) sessionActions.renderPreviewRows(box, sessions, p.path, pick, p.worktreeProjectId, load, { animate, nativeUnavailable, runtimeHistory });
    else {
      const rows = sessions.filter(session => !session.archived);
      box.replaceChildren(...(rows.length
        ? rows.map(session => sessionActions.previewRow(session, pick, p.path))
        : [status('还没有会话')]));
    }
  }
  previewPainters.add(draw);
  async function load({ animate = false } = {}) {
    const token = ++request;
    loading = true;
    if (!loaded) box.replaceChildren(status('读取会话…'));
    try {
      const result = await fetchSessions(p.path);
      /* 迟到的响应只认自己这一次：重画 / 收起后已经换过 token 或节点
       * 不再连接时，一律丢弃 —— 否则 A 的列表会盖到 B 的预览上。 */
      if (!box.isConnected || token !== request) return;
      if (!result || result.ok !== true) throw new Error();
      sessions = result.sessions || [];
      runtimeHistory = result.runtimeHistory || [];
      nativeUnavailable = result.nativeHistoryIssue === 'secure_files_unsupported';
      loaded = true;
      draw({ animate });
    } catch {
      if (!box.isConnected || token !== request) return;
      loaded = false;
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
  if (!box.hidden) void load();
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

export async function loadProjects(generation = S.workspaceGeneration, { animate = false } = {}) {
  const order = ++projectLoadOrder;
  projectLoadState = 'loading';
  renderProjects();
  const j = await fetchProjects();
  if (!ownsWorkspace(generation) || order !== projectLoadOrder) return;
  let hadSelection = false;
  try { hadSelection = Boolean(localStorage.getItem(sessionSelectionKey)); } catch { /* optional */ }
  projectLoadError = '';
  if (j && j.ok !== false) {
    projectData = { active: j.active || '', cwd: j.cwd || '', items: j.items || [] };
    // A missing file returns an empty list. Retain evidence of the prior
    // manifest without keeping stale project rows available for activation.
    manifestExpected = j.manifestMissing ? manifestExpected || hadSelection : projectData.items.length > 0;
    if (j.manifestMissing && manifestExpected) {
      projectLoadError = uiText('未找到原来的项目清单。请检查数据目录，或重新添加项目文件夹。', 'Project list missing. Check the data directory or add the folder again.');
    }
  } else {
    if (j?.code === 'projects_corrupt') manifestExpected = true;
    projectLoadError = j?.code === 'projects_corrupt'
      ? uiText('项目清单损坏。请从备份恢复 projects.json 后重试。', 'The project list is damaged. Restore projects.json from a backup.') : '项目列表加载失败。';
  }
  projectLoadState = projectLoadError ? 'error' : 'content';
  renderProjects({ animate });
}

export function renderProjects({ animate = false } = {}) {
  return projectMotion.update(() => renderProjectsNow(), { animate, animateExits: animate });
}

function renderProjectsNow() {
  previewPainters.clear();
  pruneProjectExpansion(projectData.items.map(p => p.path));
  const prefix = [];

  if (projectLoadState === 'loading' && !projectData.items.length) {
    el.projects.replaceChildren(Object.assign(document.createElement('div'), { className: 'hint-empty', textContent: '正在加载项目…' }));
    return;
  }
  if (projectLoadState === 'error') {
    const notice = document.createElement('div');
    notice.className = 'hint-empty';
    notice.textContent = projectLoadError;
    notice.setAttribute('role', 'alert');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn';
    retry.textContent = '重试';
    retry.onclick = () => loadProjects();
    notice.appendChild(retry);
    prefix.push(notice);
  }

  if (el.welcomeNoProj) {
    let hint = el.welcomeNoProj.querySelector('.pj-restore-hint');
    if (!hint) {
      hint = document.createElement('p');
      hint.className = 'pj-restore-hint';
      el.welcomeNoProj.querySelector('button')?.before(hint);
    }
    hint.textContent = uiText('已有项目？在左侧展开项目选择会话，或点项目旁的 + 新建对话。', 'Expand a project in the sidebar to pick a conversation, or use + to start a new one.');
    hint.hidden = !projectData.items.length;
  }
  if (!projectData.items.length) {
    if (projectLoadState !== 'error') {
      const hint = document.createElement('div'); hint.className = 'hint-empty'; hint.textContent = '还没有项目，点下面的「添加文件夹」。';
      prefix.push(hint);
    }
    const add = document.createElement('button');
    add.id = 'projectEmptyAdd';
    add.type = 'button';
    add.className = 'btn';
    add.textContent = '+ 添加文件夹';
    add.onclick = openDirPicker;
    prefix.push(add);
    el.projects.replaceChildren(...prefix);
    return;
  }

  const previousItems = new Map([...el.projects.querySelectorAll(':scope > .project[data-project-path]')]
    .map(item => [item.dataset.projectPath, item]));
  const keep = [];
  let cursor = el.projects.firstElementChild;
  for (const p of projectData.items) {
    const isActive = samePath(p.path, projectData.active);
    const showsList = samePath(p.path, conversationProjectPath || projectData.active);
    const label = p.name || p.path;
    const controls = showsList ? 'pjSessionsBox' : projectPreviewId(p.path);

    const item = previousItems.get(p.path) || document.createElement('div');
    const focusedAction = item.contains(document.activeElement)
      ? [...document.activeElement.classList].find(name => ['pj-select', 'pj-header-action', 'pj-row-menu-trigger'].includes(name))
      : null;
    if (item !== cursor) el.projects.insertBefore(item, cursor);
    item.replaceChildren();
    item.className = 'project' + (showsList ? ' active' : '');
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
    select.setAttribute('aria-label', `${showsList ? '当前项目' : '项目'}：${label}${ariaPath}，展开或收起会话`);
    select.setAttribute('aria-controls', controls);
    select.setAttribute('aria-expanded', String(projectExpanded(p.path, isActive)));
    if (showsList) select.setAttribute('aria-current', 'true');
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
       * ⚠️「项目设置」**只对当前项目**出现。Runtime 里「切换到此项目」打开该文件夹的
       * 会话，不调用 Classic `/api/projects/activate`，也不重启 Pi。真正要启动
       * Classic 工作区的调用方必须传入自己的 activate 函数。
       * 「移除项目」按**这一行的 path** 操作，与是不是当前项目无关。 */
      openActionMenu(menuTrigger, [
        { label: '工作区管理', icon: MENU_ICONS.archive, onClick: () => openWorktreeManager(p, {
          activateWorkspace: (workspace, run, ownsDialog) => {
            const title = `${label} · ${workspace.branch || '主工作区'}`;
            return activateManagedWorktree(workspace.cwd, title, run, ownsDialog);
          },
        }) },
        ...(showsList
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
    /* 每个项目（含当前项目）都有自己的新增对话入口。当前项目直接走既有
     * newSession()（它内部已有「后台草稿 / 新会话」分支）；非当前项目先尝试
     * 后台草稿，否则按既有会话动作路径激活该项目后再发 new_session。
     * 加号是标题触发按钮的兄弟节点，不参与折叠。 */
    item.append(headerAction('newSession', `在「${label}」中新对话`, async () => {
      if (sessionActions.newBackgroundSession?.(p)) return;
      if (isActive) {
        sessionActions.newSession?.();
        return;
      }
      await activateForSessionAction(p, () => sessionActions.newSession?.());
    }));
    item.append(menuTrigger);

    /* 当前项目使用完整会话列表，其它项目按需加载只读预览。
     * 当前项目的会话块由 sessions.js 建在行后，并把切换控制器挂到
     * item.__pjToggle；非当前项目由 attachPreview() 做同样的事。
     * 两种情况的展开状态都写 sidebar-expansion 的路径 Map，因此可以同时
     * 展开多个项目，刷新后也保留。 */
    if (showsList && sessionsSlot) sessionsSlot(item, p, { ordinary: Boolean(conversationProjectPath) });
    else attachPreview(item, p, controls);

    if (focusedAction) item.querySelector('.' + focusedAction)?.focus({ preventScroll: true });
    keep.push(item);
    const following = item.nextElementSibling;
    if (following?.classList.contains('pj-sessions')) keep.push(following);
    cursor = following?.nextElementSibling || item.nextSibling;
  }
  for (let i = prefix.length - 1; i >= 0; i--) el.projects.insertBefore(prefix[i], el.projects.firstChild);
  const keepNodes = new Set([...prefix, ...keep]);
  for (const child of [...el.projects.children]) if (!keepNodes.has(child)) child.remove();
  syncTitleProject();
}

export async function addProject(target, name) {
  const j = await createProject(target, name);
  if (!j.ok) return toast(j.error || '添加失败', 'error');
  await loadProjects(S.workspaceGeneration, { animate: true });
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
  await confirmModal({
    title: '移除这个项目？',
    message: `「${label}」会从 Pi GUI 的项目列表里移除，不会删除磁盘上的项目文件。${samePath(target, projectData.active) ? '当前工作区将关闭。' : ''}`,
    risk: '移除不会自动停止后台任务。请先停止本项目的任务和终端，再关闭相关会话。',
    okText: '移除项目',
    danger: true,
    submittingText: '正在检查项目并移除…',
    onDecide: async answer => {
      if (answer !== true) return true;
      return await removeProject(target);
    },
  });
}

export async function removeProject(target) {
  const requestedGeneration = S.workspaceGeneration;
  const task = activationQueue.catch(() => {}).then(async () => {
    const j = await deleteProject(target);
    if (j?.network || j?.code === 'projects_commit_unknown' || typeof j?.ok !== 'boolean') {
      return { ok: false, uncertain: true, error: '无法确认项目是否已移除，请刷新列表核对。' };
    }
    if (!j.ok) return { ok: false, error: j.error || '移除失败，请重试。' };
    if (!ownsWorkspace(requestedGeneration)) return j;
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
    await Promise.all([loadProjects(generation, { animate: true }), loadStatus(generation)]);
    return j;
  });
  activationQueue = task;
  return task;
}

function startProjectSwitch(target, label, { foreground = true } = {}) {
  saveClassicReadingPosition(classicThreadSessionId());
  pendingProjectAction = null;
  if (foreground) showChat();
  const generation = beginWorkspaceSwitch(target);
  clearThread();
  setStreaming(false);
  S.models = [];
  S.state = null;
  S.stats = null;
  if (foreground) resetChanges();
  const title = label || target;
  setTitleText(title);
  if (foreground) el.footName.textContent = title;
  setBridgeState('restarting');
  applyProjectState();
  return generation;
}

// A confirmed Classic cwd change always retires the previous draft and uploads.
// A newer dialog may have replaced the POST whose bridge event is arriving now.
// Only the still-selected open may bring Classic to the foreground.
export function reconcileManagedWorktree(cwd) {
  const open = ownsWorkspace(managedOpen?.source) ? managedOpen : null;
  const pending = samePath(cwd, open?.target) ? open : null;
  const intermediate = !pending && samePath(cwd, open?.previous);
  if (!pending && (!cwd || !S.cwd || (S.switching && !intermediate) || samePath(cwd, S.cwd))) return;
  if (pending) managedOpen = null;
  const selected = open?.current();
  const foreground = Boolean(pending && selected);
  const generation = startProjectSwitch(cwd, pending?.title || projectDisplayName(cwd), { foreground });
  // A lost earlier receipt can be confirmed while the next POST is in flight.
  // Retire the old drafts/uploads now, but carry the newer open across this
  // specific generation change (which also closes the manager).
  if (intermediate) {
    open.previous = null;
    open.source = generation;
    if (selected) open.current = open.ownsSelection;
  }
  if (pending) pending.generation = generation;
  S.cwd = cwd;
  S.hasProject = true;
  draftSync();
  // Readbacks are generation-guarded. They must not hold the write queue if
  // a server sends headers but never finishes a status or inventory response.
  void loadProjects(generation);
  void refreshGitNow();
}

function activateManagedWorktree(target, title, open, ownsDialog) {
  const ownsSelection = sessionActions.beginSelectionIntent?.()
    || sessionActions.captureSelectionIntent?.() || (() => true);
  const current = () => ownsDialog() && ownsSelection();
  const task = activationQueue.catch(() => {}).then(async () => {
    if (!current()) return false;
    const previous = ownsWorkspace(managedOpen?.source) ? managedOpen.target : null;
    const record = { target, title, current, ownsSelection, previous, source: S.workspaceGeneration };
    managedOpen = record;
    const result = await open();
    if (result?.ok !== true) {
      // Malformed JSON values are as inconclusive as a missing response.
      if (managedOpen === record && result?.ok === false && !result.network) managedOpen = null;
      if (!ownsSelection()) return { ok: false, staleIntent: true };
      return result;
    }
    // Only a bridge snapshot can announce a different Classic cwd. A receipt
    // for another directory is inconclusive for this particular open.
    if (typeof result.cwd !== 'string' || !samePath(result.cwd, target)) {
      return { ok: false, network: true, code: 'worktree_open_unknown' };
    }
    if (managedOpen === record && ownsWorkspace(record.source) && record.current()) reconcileManagedWorktree(result.cwd);
    if (managedOpen === record) managedOpen = null;
    if (ownsWorkspace(record.generation)) void loadStatus(record.generation);
    return result;
  });
  activationQueue = task;
  return task;
}

export function activateProject(target, label, activate = apiActivateProject) {
  if (activate === apiActivateProject && sessionActions.browseProject?.({ path: target, name: label || target })) return Promise.resolve(false);
  const generation = startProjectSwitch(target, label);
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
      if (!ownsWorkspace(generation)) return;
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
  let request = 0;

  openModal((card, close) => {
    card.classList.add('wide');

    const h = document.createElement('h3');
    h.textContent = uiText('选择项目文件夹', 'Choose project folder');
    card.appendChild(h);

    const desc = document.createElement('div');
    desc.className = 'modal-desc';
    desc.textContent = uiText('点击文件夹进入，确认下方路径后添加。添加后会打开这个文件夹的会话，不会重启当前对话，也不会改动磁盘上的文件。',
      'Open a folder and check the path below. Adding it opens a conversation for that folder. It does not restart the current chat or change files on disk.');
    card.appendChild(desc);

    const crumbs = document.createElement('div');
    crumbs.className = 'crumbs';
    card.appendChild(crumbs);

    const list = document.createElement('div');
    list.className = 'dir-list';
    card.appendChild(list);

    const selected = document.createElement('div');
    selected.className = 'selected-path';
    selected.setAttribute('role', 'status');
    card.appendChild(selected);

    const actions = document.createElement('div');
    actions.className = 'modal-actions';

    const cancel = document.createElement('button');
    cancel.className = 'btn';
    cancel.textContent = uiText('取消', 'Cancel');
    cancel.onclick = close;

    const confirm = document.createElement('button');
    confirm.className = 'btn primary';
    confirm.textContent = uiText('添加当前文件夹', 'Add current folder');
    confirm.disabled = true;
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
      rootBtn.textContent = uiText('此电脑', 'This PC');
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
        up.innerHTML = '<span class="ic">' + SVG_UP + '</span><span class="dir-name"></span>';
        up.querySelector('.dir-name').textContent = uiText('返回上级', 'Go up');
        up.onclick = () => go(data.parent);
        list.appendChild(up);
      }

      if (!data.dirs || !data.dirs.length) {
        const empty = document.createElement('div');
        empty.className = 'dir-empty';
        empty.textContent = uiText('该目录下没有子文件夹', 'No subfolders');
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
      const ticket = ++request;
      current = '';
      confirm.disabled = true;
      selected.textContent = uiText('正在读取文件夹…', 'Loading folder…');
      const data = await listDirectory(target);
      if (ticket !== request) return;
      if (!data?.ok) {
        selected.textContent = uiText('无法打开文件夹，请重新选择。', 'Could not open the folder. Choose again.');
        if (data?.error) toast(data.error, 'error');
        return;
      }

      current = data.path || '';
      renderCrumbs(current);
      renderList(data);

      selected.textContent = current ? uiText('将添加：', 'Folder to add: ') + current : uiText('请选择一个目录', 'Choose a folder');
      confirm.disabled = !current;
    }

    go('');
  }, () => { request++; });
}
