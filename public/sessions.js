import { resourceEl as el } from './ui/resource-dom.js';
import { createIcon, iconMarkup } from './ui/icons.js';
import { githubPullRequest } from './session-pull-request.js';
import { openExternal } from './update.js';
import { bindTooltip } from './ui/tooltip.js';
import { uiText } from './ui-language.js';
/* 侧栏的会话列表。
 *
 * ---------- 为什么不是弹窗 ----------
 *
 * 第一版做成了一个独立的「会话」面板（点侧栏入口开 Modal）。但会话本来就属于
 * 项目 —— 把它单开一个窗口，等于让用户先想「我要看会话」再想「是哪个项目的」，
 * 而且和项目列表分处两个地方，切项目之后还要重新打开。
 *
 * 现在照 Codex 的做法：**会话直接列在当前项目那一行下面**，随项目列表一起渲染。
 * 点一条即打开；运行中查看其它历史时保留原执行会话，当前项可返回实时输出。
 *
 * ---------- 为什么需要它 ----------
 *
 * Pi GUI 一直有「新对话」，却**没有入口切回旧会话** —— 用户点一下，旧对话就
 * 从界面上消失了。它其实完整躺在磁盘上（pi 把每个会话存成独立的 `.jsonl`），
 * 但界面上再也够不着，看起来就像「对话丢了」。
 *
 * pi 的 RPC 有 `switch_session` 但没有「列出会话」，所以列表由后端扫
 * `<agentDir>/sessions/` 得到（见 server/sessions.js）。
 *
 * ---------- 五条必须守住的规矩 ----------
 *
 * 1. **只传后端给的稳定 ID**，不传路径。后端在自己的索引里解析真实路径，
 *    并核对那条会话确实属于当前项目 ⇒ 不可能切到别的项目上去。
 * 2. **切换后必须走 afterSessionSwitch()**：清空对话区与变更账本再重建。
 *    不走这一步的话，切完界面还挂着上一个会话的消息，看着像「切了没生效」。
 * 3. **浏览与执行交接分离**：后台运行时只切视图，不能调用会中断 Pi 的 switch_session。
 * 4. ⚠️ **会话一变就必须重画这个列表。** 列表原本只在 renderProjects() 里渲染，
 *    而 new_session / fork / 切换都不触发它 —— 于是列表停在旧状态：旧会话仍然
 *    带着 `current` 标记，而当前项是**不给点**的（你已经在里面了），用户就再也
 *    回不到那条对话。这正是「开个新对话，旧对话就消失了」的真正原因。
 *    现在由 rpc.js 的 afterSessionSwitch() 通过 setSessionListRefresh() 回调触发。
 * 5. **归档 / 删除不能碰当前会话**：pi 正开着那个文件往里追加。后端也会拒，
 *    界面保留统一菜单，但禁用受限动作并说明原因。
 * 6. **搜索框只建一次，重画只画列表区。** 输入框挂在列表区上面；跟着列表区
 *    一起重建的话，每敲一个字都会丢焦点与光标位置。搜索状态本体在
 *    `session-search.js` 里，本模块只负责「按状态决定列表区画什么」。
 */
import { agentPlatformRequest, fetchSessions, switchSession, renameSession, archiveSession, deleteSession } from './api.js';
import { afterSessionSwitch } from './rpc.js';
import { S, el as shellElements, ownsWorkspace } from './state.js';
import { setTitleText } from './shell.js';
import { isNewSessionEntry, primaryDisplayTitle, primarySessionPreview, projectSessionTitle, sessionDisplayTitle, runtimeDisplayTitle } from './session-title.js';
import { fmtTime, sameProjectPath as samePath } from './util.js';
import { feedbackContext, toast } from './ui/toast.js';
import { confirmModal } from './ui/modal.js';
import { openActionMenu, MENU_ICONS } from './ui/action-menu.js';
import { classicThreadSessionId, clearClassicSessionView, setAfterHistoryRendered } from './messages.js';
import { scrollToUserTurn } from './conversation-nav.js';
import { clearSessionPlans, refreshSessionPlans } from './session-plans.js';
import { projectExpanded, setProjectExpanded, paintProjectDisclosure } from './sidebar-expansion.js';
import { showChat } from './ui/workspace-surface.js';
import { runtimeSubmissionPending, runtimeStore, onRuntimeChange, observeRuntimeFrame, refreshRuntimeViews } from './runtime-state.js';
import { provisionalAttachmentKey, readAttachmentSnapshot } from './runtime-attachment-draft.js';
import { clearRuntimeDraft, extractStableLocator, interruptedRuns, savedRuntimeInputs, captureRecoveredInputs, discardRecoveredInputs, finishProjectDraftSend, pendingProjectDraftSend, projectRuntimeDraftKey, restoreRuntimeDraft, runtimeDraftKey } from './runtime-draft.js';
import {
  generateAiTitle,
  isTitleGenerating,
  reconcileTitleSnapshot,
  renameSessionTitle,
  titleCapability,
} from './session-titles.js';
import {
  createSearchBar,
  renderSearchResults,
  searchViewMode,
  resetSearch,
  setSearchProject,
  refreshSearch,
  isSearchResultCurrent,
  setSearchChangeHandler,
  nativeHistoryWarning,
} from './session-search.js';
import { forgetTitleSnapshot, titleKey } from './title-revision.js';
import {
  launchRuntimeSession, refreshRuntimeResources, runtimeActionNotice,
  runtimeLifecyclePending, runRuntimeLifecycleAction, runtimeClosePrompt,
} from './runtime-resources.js';
import { runtimeSessionAction } from './api.js';
import { restartRuntimeSession, showRestartNotice } from './runtime-restart.js';
import { createLayoutMotion } from './ui/layout-motion.js';
import { createSessionOrbit } from './ui/session-orbit.js';
import { approvalSnapshot } from './approval.js';

/* P32.4：并行会话与经典会话共用同一块列表区，两边都要能独立决定这块存不存在。
 * runtime 状态变化由 runtime-nav 自己订阅（它不该依赖本模块替它接线）。 */
let currentProject = {};
let runtimeHistoryHandler = null;
let sessionOpenHandler = null;
export function setSessionOpenHandler(fn) { sessionOpenHandler = typeof fn === 'function' ? fn : null; }
let selectedConversation = null;
const primaryProjections = new WeakMap();
function previewKey(record) {
  const item = record.item;
  return JSON.stringify([runtimeStore.backendEpoch(), item.workspace?.workspaceEpoch,
    item.nativeSessionId, record.branchEpoch]);
}
function primaryProjection(record) {
  const cached = primaryProjections.get(record);
  return cached && cached.key === previewKey(record) ? cached : null;
}
export function updatePrimarySession(state) {
  const record = state?.conversationId && runtimeStore.get(state.conversationId);
  if (!record || !state.restored && !state.unknown) return;
  const prior = primaryProjection(record)?.sessionPreview;
  const next = state.sessionPreview;
  if (prior && prior.title === next.title && prior.hasMessages === next.hasMessages && prior.unknown === next.unknown) return;
  primaryProjections.set(record, { key: previewKey(record), sessionPreview: next });
  if (!prior && !next.hasMessages && !next.unknown && !record.item.primaryHistory) return;
  updateProjectedRows();
}

// On restart only the selected conversation restores its timeline. For other
// visible reserved drafts, read the existing ledger without selecting a chat,
// starting Pi or keeping message bodies in the sidebar. A reservation alone
// does not prove that the CLI received a message.
async function restorePrimaryPreview(id) {
  const record = runtimeStore.get(id);
  if (!record?.item.primaryHistory || !record.item.projectDraft || record.owner || primaryProjection(record)) return;
  const pending = { key: previewKey(record) };
  primaryProjections.set(record, pending);
  const { cwd, projectId, workspaceId, workspaceEpoch } = record.item.workspace;
  try {
    const response = await agentPlatformRequest(id, {
      area: 'primary', method: 'read', params: {}, owner: null, branchEpoch: record.branchEpoch,
      workspace: { cwd, projectId, workspaceId, workspaceEpoch },
    });
    if (response?.ok !== true || !Array.isArray(response.result?.turns) ||
        runtimeStore.get(id) !== record || primaryProjection(record) !== pending ||
        record.owner || !record.item.projectDraft || !record.item.primaryHistory) return;
    pending.sessionPreview = primarySessionPreview(response.result);
    updateProjectedRows();
  } catch { /* A later refresh or opening the conversation can retry the read. */ }
  finally {
    if (!pending.sessionPreview && primaryProjections.get(record) === pending) primaryProjections.delete(record);
  }
}
let selectionRevision = 0;
const explicitListMotions = new Set();
const sessionMotionAllowed = project => [...explicitListMotions].some(scope => samePath(scope.path, project));
/** Bound a user-initiated registration, including its synchronous store paint.
 * This is visual intent only; the existing registration owns data and scope. */
export function withSidebarSessionMotion(project, action) {
  const scope = { path: project?.path || '' };
  explicitListMotions.add(scope);
  let result;
  try { result = action(); }
  catch (error) { explicitListMotions.delete(scope); throw error; }
  return Promise.resolve(result).finally(() => { explicitListMotions.delete(scope); });
}
export function setSelectedSession(id) {
  if (selectedConversation !== id) selectionRevision++;
  selectedConversation = id;
  updateProjectedRows();
}
function updateProjectedRows(refreshProjects = []) {
  if (currentProject && refreshProjects.some(path => samePath(path, currentProject.path))) {
    void refreshSidebarSessions();
  } else if (searchViewMode() === 'list') paintList({ animate: sessionMotionAllowed(currentProject?.path) });
  document.dispatchEvent(new window.CustomEvent('pi-gui:session-rows', {
    detail: { refreshProjects, motionProjects: [...explicitListMotions].map(scope => scope.path) },
  }));
}
// A live row can predate the native file. When the owner goes away, the
// scanner becomes authoritative again. Observe accepted store changes, so a
// reconnect snapshot also covers a missed runtime_closed event. Never add a
// dormant row on the strength of a remembered id alone.
let liveProjectIds = new Set();
function retiredProjects() {
  const live = new Set(), refresh = new Set();
  for (const { item, owner } of runtimeStore.values()) {
    if (item.kind !== 'project') continue;
    if (owner) live.add(item.conversationId);
    else if (liveProjectIds.has(item.conversationId) && item.hasHistory && item.nativeSessionId
      && item.workspace?.cwd) refresh.add(item.workspace.cwd);
  }
  liveProjectIds = live;
  return [...refresh];
}
onRuntimeChange(frame => {
  if (frame?.type === 'runtime_event' && !['extension_ui_request', 'stop_state'].includes(frame.event?.type)) return;
  updateProjectedRows(!frame || frame.type === 'runtime_state' || frame.type === 'runtime_closed' ? retiredProjects() : []);
});
document.addEventListener('pi-gui:runtime-title', () => updateProjectedRows());

export function setRuntimeHistoryHandler(fn) { runtimeHistoryHandler = typeof fn === 'function' ? fn : null; }

/** 进行中的会话一次最多列几条，超出折叠（和 Codex 一样给个「展开显示」）。 */
const COLLAPSED = 6;

/**
 * 某个 pi 能力是否**已被证实**不可用（兼容层报告，见 server/pi-compat.js）。
 *
 * 没拿到兼容摘要时一律返回 false（= 按可用处理）。这是刻意的：**未验证 ≠ 不支持**，
 * 而且宁可让用户点一下发现不行，也不要在状态还没回来时先把功能藏了。
 */
function capMissing(name) {
  return Boolean(S.compat && Array.isArray(S.compat.missing) && S.compat.missing.indexOf(name) !== -1);
}

/* fmtTime 搬去了 util.js —— 搜索模块也要用同一套相对时间写法，
 * 各写一份会让同一个会话在侧栏和搜索结果里显示成两个时间。 */

/* 当前挂着的那块列表、它的「列表区」、以及这份会话数据。
 * 只可能有一块（会话只列在当前项目下面），所以用模块级状态就够。
 *
 * 为什么要把「列表区」单独拎出来：搜索框挂在列表区**上面**且只建一次，
 * 输入时只重画列表区 —— 否则每敲一个字都会重建输入框，光标和焦点全丢。 */
let boxRef = null;
let listRef = null;
let dataRef = null;
let loadToken = 0;
let expanded = false;
let archivedOpen = false;
const expandedWithoutHistory = new Set();
const listMotions = new WeakMap();
// Ordinary and search rows have different markup. Retain only the original
// ordinary nodes for the duration of that temporary search presentation.
const searchRowCaches = new WeakMap();
function listMotion(area) {
  let motion = listMotions.get(area);
  if (!motion) {
    motion = createLayoutMotion(area, {
      itemSelector: ':scope > .pj-sess[data-row-key]',
      keyFor: row => {
        // Clearing search can reattach thousands of rows at once. Keep the
        // full DOM and animate only the viewport plus a row at either edge.
        // Scrolling already cancels this list's position-based effects.
        const rect = row.getBoundingClientRect();
        if (rect.bottom < -rect.height || rect.top > window.innerHeight + rect.height) return null;
        return row.dataset.rowKey;
      },
    });
    listMotions.set(area, motion);
  }
  return motion;
}
/* 用户刚切过去的那条会话（稳定 ID）。列表异步回来时只认它，
 * 免得旧的 current 标记把顶部标题换成另一条会话。 */
let expectedSessionKey = null;
/* 新会话 / 分叉还没有稳定 ID。记住切换前的那条，列表如果仍把旧会话
 * 标成 current，就不能拿它覆盖「新会话」。 */
let awaitingNewSession = false;
let newSessionPreviousKey = null;
let newSessionKnownIds = new Set();

/* rpc.js 不能 import 本模块（会成环），所以切换事件经 DOM 传过来。 */
document.addEventListener('pi-gui:session-switch', (event) => {
  const detail = event.detail || {};
  if (detail.newSession) {
    awaitingNewSession = true;
    newSessionPreviousKey = expectedSessionKey;
    /* 记下切换前已经见过的会话 ID：列表如果还没更新，current 仍是其中
     * 一条旧会话 —— 不能把它当成新会话认领。 */
    newSessionKnownIds = new Set((dataRef?.sessions || []).map((s) => s.id));
    expectedSessionKey = null;
    return;
  }
  expectedSessionKey = detail.sessionKey || null;
  awaitingNewSession = false;
  newSessionPreviousKey = null;
  newSessionKnownIds = new Set();
});

/* ---------- 折叠（每个项目自己的会话列表）----------
 *
 * 用户要的是「项目 / 会话是一套紧凑层级」，而不是把「项目」分组整个折起来。
 * 项目标题区域（`.pj-select`）是唯一的折叠触发器：箭头、文件夹图标、名称和
 * 右侧空白都属于它；点它只隐藏 / 恢复 `.pj-sessions`，不切换项目、不碰对话区。
 *
 * 三件必须守住的事：
 *   1. **折叠用 [hidden]，不删 DOM。** 搜索、重命名、归档、删除都靠查询现有
 *      行工作，把行删掉会让它们的状态全丢；[hidden] 有 display:none !important
 *      兜底（见 styles.css 顶部），不会像别处那样被 display:flex 盖掉。
 *   2. **点击不得误触。** 标题按钮自己 stopPropagation；行尾的 + 与三点入口
 *      （`.pj-header-action` / `.pj-row-menu-trigger`）是它的兄弟节点，同样
 *      自己拦掉冒泡 —— 三条路互不影响。
 *   3. **项目展开状态按路径保留；重新进搜索会展开当前项目。**
 *      openSessionSearch()（sidebar-search.js）会显式调用
 *      expandSidebarSessions()，否则用户点了「搜索会话」却看不到输入框。
 */
/* 行尾的动作入口：三点（…）。**没有用 ✎ / ⤓ / ✕ / ↩ 这些字符当图标** ——
 * 字符图标在不同字体下大小与基线都不可控，换成自己画的三个圆。 */
const SVG_MORE =
  iconMarkup('more');

let collapsed = false;
let triggerRef = null;
let projectKey = '';
/** 折叠/展开：只碰 box.hidden 与标题触发器的 aria 状态，不动列表内容。 */
function toggleSessions() {
  if (!boxRef || !boxRef.isConnected) return;
  collapsed = !collapsed;
  setProjectExpanded(projectKey, !collapsed);
  applyCollapsed(true);
  /* 搜索框就在这块列表里；把它折起来后 search-open 不能继续亮着，
   * 否则用户再点搜索图标只会「关掉」一个已经看不见的搜索。统一交给
   * sidebar-search 的关闭入口处理（本模块不直接改 search-open）。 */
  if (collapsed) document.dispatchEvent(new CustomEvent('pi-gui:active-sessions-collapsed'));
}

function applyCollapsed(animate = false) {
  if (boxRef?.isConnected) paintProjectDisclosure(boxRef, triggerRef, !collapsed, animate);
}

/** 展开当前项目的会话列表（搜索入口要用它）。已经是展开态就什么都不做。 */
export function expandSidebarSessions() {
  if (!collapsed) return false;
  collapsed = false;
  setProjectExpanded(projectKey, true);
  applyCollapsed();
  return true;
}

/** 供测试用：当前是不是折叠着。 */
export function sessionsCollapsed() {
  return collapsed;
}

/* 点了搜索结果之后要跳到的那次提问。切会话是异步的（afterSessionSwitch 只是
 * setTimeout(boot,250)，还要等 get_messages 一个来回），所以**不能在点击处
 * 直接滚** —— 那时新历史还没渲染出来。存下来，等「历史渲染完成」的生命周期
 * 回调来消费。带时间戳是为了兜底：万一那个会话没渲染成功（切失败 / 文件没了），
 * 这个待办不能一直挂着等下一次重建时错误地生效。 */
let pendingLocate = null;
const LOCATE_TTL_MS = 15000;

setAfterHistoryRendered(sessionId => {
  const p = pendingLocate;
  if (!p) return false;
  if (Date.now() - p.at > LOCATE_TTL_MS) {
    pendingLocate = null;
    return false;
  }
  if (!p.switched || (p.sessionId && p.sessionId !== sessionId)) return false;
  pendingLocate = null;
  return scrollToUserTurn(p.userIndex);
});

/* ---------- 供行内命令复用（P24）----------
 *
 * 「切到某个会话」的命令**不自己拉一遍会话列表** —— 那是第二份数据。
 * 这里把已经渲染出来的那份数据（`dataRef`）只读地暴露出去，命令拿到的就是
 * 用户此刻在侧栏看到的那几条。 */
function currentProjectRows() {
  return projectSessionRows(dataRef?.sessions, currentProject.path, currentProject.worktreeProjectId, dataRef?.runtimeHistory);
}
export function knownSessions() {
  return currentProjectRows().map((s) => ({
    id: s.conversationId || s.id,
    title: s.title || '（无标题）',
    archived: Boolean(s.archived),
    current: Boolean(s.current),
  }));
}

/** 面板里「切换会话」走的也是侧栏那一条路径（含流式守卫与 afterSessionSwitch）。 */
export async function switchToSessionById(id) {
  const item = currentProjectRows().find(s => (s.conversationId || s.id) === id);
  if (item) return doSwitch(item);
  toast('这条会话已经不在列表里了，刷新后重试', 'warn');
  return false;
}

/* 搜索结果变化 → 重画列表区（不碰输入框）。 */
setSearchChangeHandler(() => {
  const returning = searchViewMode() === 'list' && listRef?.dataset.view === 'search';
  paintList({ animate: returning });
});

function moreBtn(text, onclick, cls, previous) {
  const b = previous || el('button', 'pj-sess-more' + (cls ? ' ' + cls : ''));
  if (!previous) b.type = 'button';
  if (b.textContent !== text) b.textContent = text;
  b.onclick = onclick;
  return b;
}

// Local presentation preference only. Never retain a path, title or message.
const PIN_KEY = 'pi-gui.sidebar-pins.v1';
function pinIds(s) {
  const ids = [];
  if (s.conversationId) ids.push('runtime:' + s.conversationId);
  if (s.id && (!s.conversationId || s.nativeListed)) ids.push('file:' + s.id);
  return ids;
}

function readPins() {
  const data = JSON.parse(localStorage.getItem(PIN_KEY) || '[]');
  if (!Array.isArray(data) || data.length > 512 || !data.every(group => Array.isArray(group)
    && group.length > 0 && group.length <= 2 && group.every(id => typeof id === 'string' && id.length <= 128))) {
    throw new Error('invalid_sidebar_pins');
  }
  return data;
}

function pinnedRows(rows) {
  let pins;
  try { pins = new Set(readPins().flat()); } catch { return rows; }
  if (!pins.size) return rows;
  const first = [], rest = [];
  for (const row of rows) {
    if (!row.archived && pinIds(row).some(id => pins.has(id))) first.push({ ...row, pinned: true });
    else rest.push(row);
  }
  return first.concat(rest);
}

function removePins(ids) {
  // A temporarily unavailable scanner can hide one of a row's aliases.
  // Remove the whole preference even when only one identity is visible.
  return readPins().filter(group => !group.some(id => ids.includes(id)));
}

function forgetPin(ids) {
  try {
    if (localStorage.getItem(PIN_KEY)) localStorage.setItem(PIN_KEY, JSON.stringify(removePins(ids)));
  } catch { /* A preference write cannot undo confirmed removal. */ }
}

function togglePin(s) {
  try {
    const ids = pinIds(s);
    const pins = removePins(ids);
    if (!s.pinned) pins.push(ids);
    if (pins.length > 512) return toast(uiText('置顶已满，请先取消部分置顶。', 'Unpin a conversation first.'), 'warn');
    localStorage.setItem(PIN_KEY, JSON.stringify(pins));
  } catch {
    toast(uiText('无法保存置顶设置，请检查本地存储。', 'Could not save pins. Check local storage.'), 'warn');
    return;
  }
  updateProjectedRows();
}

/**
 * 已落盘会话统一显示管理动作，受限项禁用并解释原因。
 *
 * **重命名不再要求先打开会话**：它调用 `/api/session-titles/rename`，只写
 * pi-GUI 自己的标题元数据，不 switch_session、不重启 Pi、不碰 Pi 的 JSONL。
 * 因此当前会话、历史会话、归档会话、其它项目的预览行都能直接改名。
 * 归档 / 删除仍然只作用于当前项目且不能碰当前会话（后端判据不变）。
 *
 * pending 没有落盘文件，也没有可确认的修订号，不显示三点。
 */
function sessionMenuItems(s, row, titleEl, project, preview = false, refresh = null) {
  if (s.pending) return [];
  const capturedProject = (currentProject?.ordinary || refresh) && typeof project === 'string' && project ? project : null;
  const mutationView = capturedProject ? captureMutationView(refresh ? row.closest('.pj-sessions') : null, refresh) : null;
  const previewBlocked = preview && !refresh;
  const mutationTarget = { id: s.id, sessionId: s.sessionId, title: s.title, pinIds: pinIds(s) };
  const lifecycle = runtimeMenu(s);
  const record = runtimeStore.get(s.conversationId);
  const backup = savedRuntimeInputs(record, runtimeStore.backendInstance());
  if (backup) lifecycle.push({ label: '复制暂存输入', onClick: async () => {
    if (runtimeStore.get(s.conversationId) !== record || savedRuntimeInputs(record, runtimeStore.backendInstance()) !== backup) return;
    try { await navigator.clipboard.writeText(backup); }
    catch { toast('复制失败', 'warn'); }
  } });
  const backend = runtimeStore.backendInstance(), snapshot = captureRecoveredInputs(record, backend);
  if (snapshot) {
    const selection = selectionRevision, generation = S.workspaceGeneration, epoch = runtimeStore.backendEpoch();
    const owner = JSON.stringify(record.owner);
    const current = () => selection === selectionRevision && ownsWorkspace(generation)
      && runtimeStore.backendEpoch() === epoch && runtimeStore.get(s.conversationId) === record
      && JSON.stringify(record.owner) === owner;
    const changed = uiText('会话或暂存输入已变化，请取消后重新打开会话菜单。',
      'The conversation or saved inputs changed. Cancel and reopen the session menu.');
    lifecycle.push({ label: uiText('丢弃暂存输入', 'Discard saved inputs'), icon: MENU_ICONS.trash, danger: true, onClick: async () => {
      if (!shellElements.confirmLayer.hidden) return;
      if (!current()) return toast(changed, 'warn');
      await confirmModal({
        title: uiText('丢弃这些暂存输入？', 'Discard these saved inputs?'),
        message: uiText('将下面列出的输入标记为已丢弃。原始本地记录可能继续保留；不会撤回已执行的任务，当前排队消息、其他会话和输入框草稿不受影响。',
          'Mark the inputs below as discarded. Original local records may remain. Executed tasks cannot be undone. Current queued messages, other conversations and composer drafts are kept.'),
        details: [{ text: snapshot.texts.join('\n\n') }],
        okText: uiText('丢弃暂存输入', 'Discard saved inputs'), danger: true,
        onDecide(answer) {
          if (answer !== true) return true;
          if (!current()) return { ok: false, error: changed };
          const result = discardRecoveredInputs(record, backend, snapshot);
          refreshRuntimeViews();
          if (result === 'discarded') return true;
          return { ok: false, error: result === 'changed' ? changed : uiText(
            '未能丢弃暂存输入，请检查本地存储后重试。',
            'Could not discard the saved inputs. Check local storage and retry.') };
        },
      });
    } });
  }
  const renameUnavailable = (!s.sessionId && !s.conversationId) || !project;
  const currentReason = '当前会话正在使用，请先切换到其它会话再归档或删除。';
  const previewReason = '请先打开这个项目的会话，再执行该操作。';
  const draft = runtimeStore.get(s.conversationId);
  const discardableDraft = draft?.item.independentDraft === true && !draft.item.primaryHistory && draft.item.provisional === true;
  const discardDisabled = discardableDraft && (Boolean(draft.owner) || runtimeSubmissionPending(s.conversationId));
  const unlisted = s.conversationId && !s.nativeListed;
  const reason = unlisted ? uiText('没有可安全操作的原生历史文件，无法归档或删除。', 'No verified history file is available to archive or delete.')
    : s.runtimeOwner ? uiText('请先在此菜单选择「关闭会话」，再归档或删除。', 'Choose Close session before archiving or deleting.')
    : s.current ? currentReason : previewReason;
  const blockedMutation = { disabledReason: reason, onDisabledPress: message => toast(message, 'warn') };
  return [
    ...lifecycle,
    ...aiTitleMenuItems(s, project),
    { label: '重命名', icon: MENU_ICONS.pencil, disabled: renameUnavailable,
      disabledReason: renameUnavailable ? '这条会话还没有可确认的 Pi 会话身份。' : '',
      onClick: () => startRename(row, titleEl, s, project) },
    ...(!s.archived && !s.withoutHistory && pinIds(s).length ? [{
      label: s.pinned ? uiText('取消置顶', 'Unpin') : uiText('置顶', 'Pin'),
      icon: iconMarkup('pin'), onClick: () => togglePin(s),
    }] : []),
    ...(discardableDraft ? [{ label: '丢弃草稿', icon: MENU_ICONS.trash, danger: true, disabled: discardDisabled,
      disabledReason: '请等发送状态确认，并关闭草稿的运行实例后再试。',
      onClick: () => void doDiscardRuntimeDraft(draft) }] : []),
    ...(discardableDraft ? [] : [s.archived
      ? { label: '取消归档', icon: MENU_ICONS.restore, disabled: s.current || previewBlocked || Boolean(s.runtimeOwner) || unlisted,
        ...blockedMutation, onClick: () => doArchive(mutationTarget, false, capturedProject, mutationView) }
      : { label: '归档', icon: MENU_ICONS.archive, disabled: s.current || previewBlocked || Boolean(s.runtimeOwner) || unlisted,
        ...blockedMutation, onClick: () => doArchive(mutationTarget, true, capturedProject, mutationView) },
    { separator: true },
    { label: '删除会话', icon: MENU_ICONS.trash, danger: true, disabled: s.current || previewBlocked || Boolean(s.runtimeOwner) || unlisted,
      ...blockedMutation, onClick: () => doDelete(mutationTarget, capturedProject, mutationView) }]),
  ];
}

/**
 * 手动「AI 生成标题」：与自动标题共用同一个后端服务，**不另起一套生成器**。
 *   - 能力探测明确为 false 时整项不出现（不留一个必然失败的入口）；
 *   - 还没验证（null）时照常显示 —— 未验证不等于不支持，点了由后端给出结论；
 *   - 正在生成时禁用，防止重复请求（后端还有一道 per-key 保护）；
 *   - **自动开关关掉也能用**：这是用户明确发起的动作。
 */
function runtimeStatus(s) {
  if (!s.conversationId) return '';
  if (s.primaryUnknown) return uiText('待核对', 'Unconfirmed');
  if (s.approval) return '待审批';
  if (s.activity === 'stopping') return '正在停止';
  if (s.activity === 'running' && !s.error) return '运行中';
  const outcome = ({ completed: '已完成', failed: '失败', interrupted: '已中断', unknown: '已结束' })[s.outcome] || '';
  const lifecycle = ({ error: '错误', starting: '启动中', disposing: '清理中' })[s.lifecycle];
  return outcome && lifecycle ? `${outcome} · ${lifecycle}` : outcome || lifecycle || (s.error ? '错误' : s.provisional ? '未发送' : '');
}

// Menus are disposable, but lifecycle requests share the resource owner's
// per-conversation flight with the command palette until readback finishes.
function runtimeMenu(s) {
  if (!s.conversationId) return [];
  const target = s.conversationId;
  async function run(action, captured) {
    if (runtimeLifecyclePending(target)) return;
    const selection = selectionRevision, generation = S.workspaceGeneration;
    const stillCurrent = () => selection === selectionRevision && ownsWorkspace(generation);
    return runRuntimeLifecycleAction(target, async () => {
      // The shared flight starts in a microtask. Recheck immediately before the
      // POST, not before waiting for that handoff or using an old menu's owner.
      const matches = current => current && (captured ? current.owner
        && Object.keys(captured).length === Object.keys(current.owner).length
        && Object.keys(captured).every(key => captured[key] === current.owner[key]) : !current.owner);
      const current = runtimeStore.get(target);
      if (action === 'close' && matches(current)) {
        if (!shellElements.confirmLayer.hidden || !await confirmModal(runtimeClosePrompt(current))) return;
        if (!stillCurrent()) return;
      }
      if (!matches(runtimeStore.get(target))) {
        if (stillCurrent()) toast('会话已变化，请重新打开菜单。', 'warn');
        return;
      }
      try {
        const result = await (action === 'restart' ? restartRuntimeSession(captured, stillCurrent)
          : captured ? runtimeSessionAction({ action, owner: captured })
          : launchRuntimeSession({ action: 'resume', conversationId: target }));
        if (result?.cancelled) return result;
        // Resume's launcher already reads back once. Restart can close successfully
        // before its new launch fails, so owner actions reconcile on either outcome.
        if (captured && !result?.checkedOnly) {
          try { await refreshRuntimeResources({ afterMutation: true }); }
          catch { /* Best-effort readback; never hide or retry the actual outcome. */ }
        }
        if (result?.ok !== true && stillCurrent()) {
          const message = runtimeActionNotice(result, action) || result?.error || '会话操作未完成。';
          if (action === 'restart') showRestartNotice(target, message);
          else toast(message, 'warn');
        }
        return result;
      } catch {
        if (stillCurrent()) toast('会话操作未完成，请重试。', 'warn');
      }
    });
  }
  const pending = { disabled: runtimeLifecyclePending(target), disabledReason: '会话操作正在进行，请稍候。' };
  const r = runtimeStore.get(target);
  if (!r?.owner) return [
    { label: '恢复会话', icon: MENU_ICONS.restore, ...pending, onClick: () => run('resume') }, { separator: true },
  ];
  const owner = { ...r.owner };
  const write = runtimeSubmissionPending(target)
    ? { disabled: true, disabledReason: '正在确认消息发送，请稍候。' } : pending;
  return [
    { label: '重启会话', icon: MENU_ICONS.restore, ...write, onClick: () => run('restart', owner) },
    { label: '关闭会话', ...write, onClick: () => run('close', owner) }, { separator: true },
  ];
}

function titleGenerationKey(session) {
  return session.conversationId ? 'runtime:' + session.conversationId : 'classic:' + session.id;
}

function aiTitleMenuItems(s, project) {
  if (titleCapability().supported === false) return [];
  const key = titleGenerationKey(s);
  const busy = isTitleGenerating(key);
  const noId = !s.sessionId;
  return [
    {
      label: busy ? 'AI 生成标题中…' : 'AI 生成标题',
      icon: MENU_ICONS.spark,
      disabled: busy || noId,
      disabledReason: busy ? '正在生成标题，请稍候。' : '这条会话还没有可读取的 Pi 会话记录。',
      onClick: () => {
        void generateAiTitle(s.conversationId ? { scope: 'runtime', conversationId: s.conversationId } : { scope: 'classic', id: s.id, sessionId: s.sessionId, project });
      },
    },
    { separator: true },
  ];
}

/**
 * 行尾的**唯一**入口：三点（…）。原来散落的 ✎ / ⤓ / ↩ / ✕ 四个字符按钮
 * 全部收进这一个菜单；菜单项调用的仍然是既有的 `startRename` / `doArchive` /
 * `doDelete`，**没有第二套实现**。
 */
function makeRowMenu(s, row, titleEl, preview = false, project = '', refresh = null) {
  row.oncontextmenu = null;
  // Only pending rows have no actions. Capture owner, permissions and saved
  // inputs on open, without materializing a disposable menu for every row.
  if (s.pending) return null;
  const acts = row.querySelector(':scope > .pj-sess-acts') || el('span', 'pj-sess-acts');
  const trigger = acts.querySelector('.pj-sess-menu-trigger') || el('button', 'pj-sess-menu-trigger row-action-trigger');
  trigger.type = 'button';
  trigger.title = '更多操作';
  trigger.setAttribute('aria-label', `会话操作：${s.title || '（无标题）'}`);
  trigger.setAttribute('aria-haspopup', 'menu');
  if (!trigger.parentElement) {
    trigger.setAttribute('aria-expanded', 'false');
    /* 常量 SVG 模板，不含用户数据。 */
    trigger.innerHTML = SVG_MORE;
  }
  trigger.onclick = (e) => {
    /* 点三点**绝不能**触发 doSwitch：`.pj-sess-primary` 才是切换入口，
     * 这里拦住冒泡，两个行为完全隔离。 */
    e.preventDefault();
    e.stopPropagation();
    openActionMenu(trigger, sessionMenuItems(s, row, titleEl, project, preview, refresh));
  };
  if (trigger.parentElement !== acts) acts.append(trigger);
  row.oncontextmenu = e => {
    // Reuse the exact same permissions and callbacks as the overflow button.
    // The row anchor keeps both pointer and keyboard menus in the viewport.
    if (e.target.closest('input,textarea')) return;
    e.preventDefault();
    e.stopPropagation();
    trigger.click();
  };
  return acts;
}

/**
 * 把当前项目的会话渲染到项目行下面。
 * 由 app.js 通过 projects.setSessionsSlot() 注入 —— projects.js 不 import 本模块，
 * 两边不互相依赖。
 *
 * @param projectEl 当前项目那一行的元素（`.project.active`）
 */
export async function renderSidebarSessions(projectEl, project = {}, { ordinary = false } = {}) {
  const parent = projectEl && projectEl.parentNode;
  if (!parent) return;

  const sameProject = boxRef?.isConnected && boxRef.parentElement === parent
    && samePath(currentProject?.path || '', project.path || '');
  if (sameProject) {
    const changedMode = Boolean(currentProject?.ordinary) !== Boolean(ordinary);
    const box = boxRef;
    if (projectEl.nextSibling !== box) parent.insertBefore(box, projectEl.nextSibling);
    projectKey = project.path || projectEl.title;
    currentProject = { ...project, ordinary };
    // Classic -> ordinary changes the query owner, not this project's DOM
    // identity. Reset the old mode's bookkeeping without detaching its rows.
    if (changedMode) {
      expanded = false;
      archivedOpen = false;
      expectedSessionKey = null;
      awaitingNewSession = false;
      newSessionPreviousKey = null;
      newSessionKnownIds = new Set();
      pendingLocate = null;
      setSearchProject(ordinary ? currentProject.path : null);
      resetSearch();
      if (!ordinary) clearSessionPlans();
    }
    collapsed = !projectExpanded(projectKey, true);
    triggerRef = projectEl.querySelector('.pj-select');
    if (triggerRef) {
      triggerRef.setAttribute('aria-controls', box.id);
      triggerRef.setAttribute('aria-expanded', String(!collapsed));
    }
    projectEl.__pjToggle = toggleSessions;
    applyCollapsed();
    await fill(box, ++loadToken);
    return;
  }

  const box = el('div', 'pj-sessions');
  box.id = 'pjSessionsBox';
  parent.insertBefore(box, projectEl.nextSibling);
  box.append(el('div', 'pj-sess-hint', '读取会话…'));

  boxRef = box;
  listRef = null;
  dataRef = null;
  expanded = false;
  archivedOpen = false;
  expectedSessionKey = null;
  awaitingNewSession = false;
  newSessionPreviousKey = null;
  newSessionKnownIds = new Set();
  /* 每个项目记住自己的展开状态；标题触发器由 projects.js 建好，这里只把
   * 会话块的控制关系和当前状态接上去（箭头只是触发器里的装饰）。 */
  projectKey = project.path || projectEl.title;
  currentProject = { ...project, ordinary };
  /* 换了项目 → 并行会话的归属与列表必须整块丢掉重来，不能拿着 A 的
   * conversationId 去画 B 的侧栏。 */
  collapsed = !projectExpanded(projectKey, true);
  triggerRef = projectEl.querySelector('.pj-select');
  if (triggerRef) {
    triggerRef.setAttribute('aria-controls', box.id);
    triggerRef.setAttribute('aria-expanded', String(!collapsed));
  }
  /* 行上的点击统一交给本模块的状态机；箭头 / 图标 / 名称 / 空白都走这一条。 */
  projectEl.__pjToggle = toggleSessions;
  applyCollapsed();
  /* 换了项目就丢掉上一个项目的搜索状态。searchViewMode() 是模块级的，
   * 不清的话会拿着 A 的结果去画 B 的侧栏（迟到的响应虽然会被 generation
   * 校验丢掉，但那只是「刚好没出错」）。 */
  pendingLocate = null;
  setSearchProject(ordinary ? currentProject.path : null);
  resetSearch();
  /* 换了项目就丢掉上一个项目的「关联任务」窄条（P7）。不清的话会短暂显示
   * A 项目的关联 —— 那条数据在后端是按项目过滤的，但**已经画出来的 DOM**
   * 不会自己消失。 */
  if (!ordinary) clearSessionPlans();
  await fill(box, ++loadToken);
}

/**
 * 会话变了（新开 / 分叉 / 切到别的会话）之后重画那块列表。
 *
 * 没有这一步，列表就停在旧状态：旧会话仍然标着「当前」，而当前项不给点 ——
 * 用户于是再也回不到那条对话，看起来就是「开个新对话，旧对话没了」。
 */
export async function refreshSidebarSessions({ animate = sessionMotionAllowed(currentProject?.path) } = {}) {
  const box = boxRef;
  if (!box || !box.isConnected) return;
  await fill(box, ++loadToken, { animate });
}

/** 当前列表里的「当前会话」行：优先刚切过去的那条，其次带 current 标记的。 */
function currentRow() {
  if (!dataRef || !Array.isArray(dataRef.sessions)) return null;
  return (expectedSessionKey && dataRef.sessions.find((s) => s.id === expectedSessionKey))
    || dataRef.sessions.find((s) => s.current)
    || null;
}

/** 顶部重命名弹窗的预填值：与侧栏同一个权威标题，不再读 get_state.sessionName。 */
export function currentSessionTitle() {
  const target = currentRow();
  return target ? sessionDisplayTitle(target, '') : '';
}

/**
 * 顶部「重命名会话」：复用与侧栏行完全相同的标题服务。
 *
 * - 已落盘会话：走 `/api/session-titles/rename`（只写 pi-GUI 元数据）；
 * - 还没落盘的 pending 会话：没有文件可定位，退回 Pi 的 `set_session_name`
 *   （这是唯一能给「未落盘会话」起名的方式，不是第二套标题存储）。
 *
 * 成功后标题事件已由服务层就地更新；返回 `native: true` 表示走的是 Pi 原生名，
 * 调用方需要同步 footName（元数据改名不改变 Pi 原生名，不能假称改了）。
 */
export async function renameCurrentSession(title) {
  const value = String(title || '').replace(/\s+/g, ' ').trim();
  if (!value) return { ok: false, code: 'invalid_title', error: '标题不能为空' };
  if (value.length > 80) return { ok: false, code: 'invalid_title', error: '标题不能超过 80 个字符' };
  const target = currentRow();
  if (!target) return { ok: false, code: 'no_session', error: '找不到当前会话' };
  if (target.pending || !target.sessionId) {
    try {
      const res = await renameSession(value);
      if (!res || res.ok !== true) {
        return res || { ok: false, code: 'failed', error: '改名失败，请重试' };
      }
      target.title = value;
      target.titleSource = 'manual';
      paintList();
      setTitleText(value);
      return { ok: true, native: true, title: value };
    } catch (err) {
      return { ok: false, code: 'failed', error: '改名失败：' + (err?.message || err) };
    }
  }
  const res = await renameSessionTitle({
    scope: 'classic',
    id: target.id,
    sessionId: target.sessionId,
    project: currentProject?.path || '',
    expectedRevision: target.titleRevision || 0,
  }, value);
  if (res?.ok === true) {
    target.title = res.title;
    target.titleSource = 'manual';
    target.titleRevision = res.revision;
  }
  return res;
}

async function fill(box, token, { animate = false } = {}) {
  const generation = S.workspaceGeneration;
  const project = currentProject;
  let data;
  try {
    data = await fetchSessions(project.ordinary ? project.path : null);
    if (data?.ok !== true) throw Error('session_list_unavailable');
  } catch {
    /* 读取失败不再把整块列表和标题触发器一起删掉：那会让项目看起来
     * 「不能展开」，也没有重试路径。保留块本身，就地显示错误与重试。 */
    if (token === loadToken && box.isConnected) {
      listRef = null;
      dataRef = null;
      const hint = el('div', 'pj-sess-hint', '读取会话失败。');
      const retry = el('button', 'pj-sess-more pj-sess-retry', '重试');
      retry.type = 'button';
      retry.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        void fill(box, ++loadToken);
      };
      box.replaceChildren(hint, retry);
    }
    return;
  }
  // 旧请求回来晚了，或者这块已经被项目列表重渲染带走了
  if (token !== loadToken || !box.isConnected || project !== currentProject
    || !project.ordinary && (!ownsWorkspace(generation) || !S.hasProject)) return;

  /* P7 §8：会话标题旁的「关联任务」。这里只把**当前会话的 pi 会话 id** 递过去 ——
   * 拉取与显隐由 session-plans.js 负责（它自己带 stale 保护）。
   * 注意用 `s.sessionId`（pi 的 UUID）而不是 `s.id`（我们那个路径 sha1）：
   * 任务元数据里存的是前者，两者不是一回事。 */
  /* 列表响应可能比本地刚采纳的标题旧：逐条过修订权威。旧修订不覆盖新值，
   * 同修订采用最新列表（首条消息 fallback 变化不递增修订，必须能看到）。 */
  for (const s of data.sessions || []) {
    const effective = reconcileTitleSnapshot('classic', s.sessionId, {
      title: s.title, source: s.titleSource, revision: s.titleRevision,
    });
    if (!effective || !effective.title) continue;
    s.title = effective.title;
    s.titleSource = effective.source || s.titleSource;
    s.titleRevision = effective.revision;
  }

  if (project.ordinary) { paint(box, data, { animate }); return; }
  const cur = (data.sessions || []).find((s) => s.current);

  /* 顶部标题与会话列表共用同一份数据（同一权威标题）。expectedSessionKey
   * 防止迟到的旧列表把标题改回上一条会话；不再读取 get_state.sessionName。 */
  if (awaitingNewSession) {
    /* 刚新建/分叉，等列表给出一个**不同于旧会话**的 current。旧列表
     * 回来时保持「新会话」，不能把上一条的标题画上去。 */
    const next = (data.sessions || []).find((s) => s.current);
    if (isNewSessionEntry(next, newSessionPreviousKey, newSessionKnownIds)) {
      awaitingNewSession = false;
      newSessionPreviousKey = null;
      newSessionKnownIds = new Set();
      expectedSessionKey = next.id;
      setTitleText(sessionDisplayTitle(next));
    }
  } else {
    const projected = projectSessionTitle({
      sessions: data.sessions,
      currentId: data.currentId,
      expectedKey: expectedSessionKey,
    });
    if (projected) {
      expectedSessionKey = projected.key;
      setTitleText(projected.title);
    }
  }

  refreshSessionPlans(cur ? cur.sessionId : '');
  paint(box, data, { animate });
}

function paint(box, data, { animate = false } = {}) {
  dataRef = data;
  if (listRef?.parentElement === box) {
    paintList({ animate });
    return;
  }
  box.replaceChildren();

  /* 搜索框**只在这里建一次**。列表区由 paintList() 反复重画，输入框始终不重建
   * —— 否则每敲一个字都会丢焦点、丢光标位置。 */
  box.append(createSearchBar());

  const listArea = el('div', 'pj-sess-list');
  box.append(listArea);
  listRef = listArea;
  paintList({ animate });
  /* 重画不是展开 —— 折叠状态在 box 自己身上，这里只是把它重新贴回去
   * （box 元素没换，但 applyCollapsed 顺带校正箭头的 aria 状态）。 */
  applyCollapsed();
}

/** 只重画列表区：搜索态画结果，否则画普通会话列表。 */
function paintList({ animate = false } = {}) {
  const area = listRef;
  const data = dataRef;
  if (!area || !area.isConnected || !data) return;

  /* 关键词非空时，整块列表区交给搜索视图（结果 / 正在搜索 / 没找到 / 失败 /
   * 「还差几个字」）。空关键词才回落到普通列表 —— 这正是「清空搜索恢复普通
   * 列表」那条要求的落点。 */
  if (searchViewMode() !== 'list') {
    if (area.dataset.view !== 'search') {
      searchRowCaches.set(area, new Map([...area.querySelectorAll(':scope > .pj-sess[data-row-key]')]
        .map(row => [row.dataset.rowKey, row])));
    }
    renderSearchResults(area, { onPick: pickResult });
    return;
  }

  if (area.dataset.view === 'search') renderSearchResults(area, { onPick: pickResult });
  if (area.dataset.view !== 'list') area.dataset.view = 'list';
  if (area.hasAttribute('aria-busy')) area.removeAttribute('aria-busy');
  return listMotion(area).update(() => paintOrdinaryRows(area), { animate, animateExits: animate });
}

function paintOrdinaryRows(area) {
  const all = currentProjectRows();
  const live = pinnedRows(all.filter(s => !s.archived && !s.withoutHistory));
  const arch = all.filter(s => s.archived);
  const withoutHistory = all.filter(s => !s.archived && s.withoutHistory);

  /* 空项目也要有可展开的内容：显示空态而不是空白，否则收起 / 展开
   * 看起来都像没反应。并行会话也是内容，不能把它们判成空。 */
  if (!all.length) {
    const empty = dataRef?.nativeHistoryIssue === 'secure_files_unsupported' ? nativeHistoryWarning() : '还没有会话';
    area.replaceChildren(el('div', 'pj-sess-hint', empty));
    searchRowCaches.delete(area);
    return;
  }

  const shown = expanded ? live : live.filter((session, index) => session.pinned || index < COLLAPSED
    || session.conversationId === selectedConversation || Boolean(session.activity && session.activity !== 'idle'));
  const existingRows = new Map([...area.children].map(row => [row.dataset.rowKey, row]));
  const rows = shown.map(session => cachedRow(area, existingRows, session, null, currentProject?.path));

  if (live.length > shown.length || expanded && live.length > COLLAPSED) {
    rows.push(
      moreBtn(expanded ? '收起' : `展开显示（还有 ${live.length - shown.length} 条）`, () => {
        expanded = !expanded;
        paintList();
      }, '', area.querySelector(':scope > .pj-sess-more:not(.pj-sess-arch-toggle):not(.pj-sess-no-history)'))
    );
  }

  if (arch.length) {
    rows.push(
      moreBtn(archivedOpen ? `已归档 ${arch.length} 条 · 收起` : `已归档 ${arch.length} 条`, () => {
        archivedOpen = !archivedOpen;
        paintList();
      }, 'pj-sess-arch-toggle', area.querySelector(':scope > .pj-sess-arch-toggle'))
    );
    if (archivedOpen || arch.some(session => session.current)) {
      // Archived sessions are still real history; no fixed display cap may make
      // older records unreachable.
      for (const session of arch) if (archivedOpen || session.current) rows.push(cachedRow(area, existingRows, session, null, currentProject?.path));
    }
  }
  rows.push(...rowsWithoutHistory(area, withoutHistory, currentProject.path, paintList,
    session => cachedRow(area, existingRows, session, null, currentProject?.path)));
  reconcileRows(area, rows);
  searchRowCaches.delete(area);
}

function rowsWithoutHistory(area, sessions, project, redraw, render) {
  if (!sessions.length) return [];
  const open = expandedWithoutHistory.has(project);
  const toggle = moreBtn(`无可读历史 ${sessions.length} 条`, null, 'pj-sess-no-history',
    area.querySelector(':scope > .pj-sess-no-history'));
  if (toggle.getAttribute('aria-expanded') !== String(open)) toggle.setAttribute('aria-expanded', String(open));
  toggle.onclick = () => {
    if (open) expandedWithoutHistory.delete(project);
    else expandedWithoutHistory.add(project);
    redraw();
  };
  return [toggle, ...sessions.filter(session => open || session.current).map(render)];
}

export function belongsToWithoutHistory(record) {
  return record?.item?.unstartedProjectSession === true && !record.owner && !record.draft?.trim()
    && record.item.titleRevision === 0 && record.item.hasHistory !== true
    && !interruptedRuns(record, runtimeStore.backendInstance())
    && pendingProjectDraftSend(record.item) !== record.item.conversationId && !restoreRuntimeDraft(runtimeDraftKey(extractStableLocator(record.item, null))).trim();
}

// A blank project slot is still addressable via New Chat. Do not discard
// its server identity or hide a draft with input or an unresolved upload.
function blankProjectSlot(record) {
  const { item, owner, draft } = record;
  const preview = primaryProjection(record)?.sessionPreview;
  if (!item.projectDraft || !item.provisional || owner || item.primaryHistory || item.hasHistory || item.draftUnavailable
    || preview?.hasMessages || preview?.unknown
    || draft || runtimeSubmissionPending(item.conversationId) || pendingProjectDraftSend(item)
    || restoreRuntimeDraft(projectRuntimeDraftKey(item)) || savedRuntimeInputs(record, runtimeStore.backendInstance())) return false;
  const uploads = readAttachmentSnapshot(provisionalAttachmentKey(record, runtimeStore.backendInstance()));
  return !uploads.unavailable && !uploads.missing && !uploads.items.length;
}

export function projectSessionRows(sessions, project, worktreeProjectId = null, runtimeHistory = []) {
  const verified = new Map(runtimeHistory.map(row => [row.conversationId, row.nativeSessionId]));
  const records = runtimeStore.values();
  // A cached disk listing can predate the child's runtime_state or a reconnect.
  const children = new Set(records.filter(({ item }) => item.kind === 'subagent' && item.nativeSessionId
    && samePath(item.workspace?.cwd, project)).map(({ item }) => item.nativeSessionId));
  const managed = records.filter(({ item }) => item.kind === 'project'
    ? samePath(item.workspace?.cwd, project)
    : item.kind === 'worktree' && (worktreeProjectId ? item.workspace?.projectId === worktreeProjectId : samePath(item.workspace?.cwd, project)));
  if (!sessionOpenHandler && managed.length === 0 && !children.size) return sessions || [];
  const byNative = new Map(managed.filter(record => record.item.nativeSessionId)
    .map(record => [record.item.nativeSessionId, record]));
  const listed = new Set();
  const rows = [];
  function projectRow(record, native) {
    const item = record.item;
    const primary = primaryProjection(record);
    const preview = primary?.sessionPreview;
    const primaryHistory = preview ? preview.hasMessages || preview.unknown : item.primaryHistory;
    const displayTitle = primaryDisplayTitle(item, item.title, primary,
      uiText('未命名会话', 'Untitled session'));
    return { ...native,
      id: native?.id || item.conversationId, conversationId: item.conversationId, sessionId: item.nativeSessionId,
      pending: false, provisional: item.provisional === true && !primaryHistory, current: item.conversationId === selectedConversation, lifecycle: item.lifecycle, activity: item.activity,
      primaryUnknown: preview?.unknown === true,
      withoutHistory: !native && belongsToWithoutHistory(record),
      title: runtimeDisplayTitle(item, displayTitle, uiText('未命名会话', 'Untitled session')),
      titleSource: item.titleSource, titleRevision: item.titleRevision, createdAt: native?.createdAt || item.createdAt,
      attention: item.attention, outcome: item.outcome?.kind, approval: record.approvals.length > 0, error: item.error,
      runtimeOwner: item.owner, pullRequestUrl: item.pullRequestUrl, nativeListed: Boolean(native), updatedAt: native?.updatedAt || Date.parse(item.createdAt),
    };
  }
  for (const session of sessions || []) {
    if (children.has(session.sessionId)) continue;
    if (session.pending && sessionOpenHandler) continue;
    listed.add(session.sessionId);
    const record = byNative.get(session.sessionId);
    rows.push(record ? projectRow(record, session) : sessionOpenHandler ? { ...session, current: false } : session);
  }
  for (const record of managed) {
    const item = record.item;
    // Once a durable file has appeared in the scanner, archive/delete ownership
    // stays with that listing. Keep unsaved and active records visible immediately.
    if (listed.has(item.nativeSessionId)) continue;
    const selected = item.conversationId === selectedConversation;
    if (!selected && blankProjectSlot(record)) continue;
    const recovered = item.nativeSessionId && verified.get(item.conversationId) === item.nativeSessionId;
    if (record.owner || !item.hasHistory || item.kind === 'worktree' || selected || recovered) rows.push(projectRow(record, null));
  }
  return rows.sort((a, b) => (Date.parse(b.createdAt) || b.updatedAt || 0) - (Date.parse(a.createdAt) || a.updatedAt || 0));
}

function cachedRow(area, existingRows, session, onPick, project, refresh = null) {
  if (session.conversationId && !session.current) void restorePrimaryPreview(session.conversationId);
  const key = session.conversationId || session.id;
  const previous = existingRows.get(key) || searchRowCaches.get(area)?.get(key);
  // Runtime selection changes only the row's selected paint and permissions.
  // Keep its WAAPI target and handlers alive through registration -> present.
  const signature = JSON.stringify(session.conversationId ? { ...session, current: undefined } : session);
  if (previous?._rowSignature === signature) {
    if (session.conversationId && previous._rowSession.current !== session.current) {
      previous._rowSession.current = session.current;
      previous.classList.toggle('on', Boolean(session.current));
      if (session.current) previous.setAttribute('aria-current', 'true');
      else previous.removeAttribute('aria-current');
    }
    // The signature includes all Runtime status/owner fields. Classic activity
    // and title generation also have independent owners. Search may detach a
    // row while they change, or dispose its orbit before it is reattached.
    if (previous.parentElement !== area || previous._sessionOrbit?.disposed
      || (session.current && !session.conversationId)
      || previous._titleGenerating !== isTitleGenerating(titleGenerationKey(session))) {
      paintSessionActivity(previous, session);
    }
    return previous;
  }
  if (previous?.querySelector('.pj-sess-input')) {
    // Only activity can be repainted while editing. Invalidate the previous
    // full signature even if the session later returns to that exact state.
    previous._rowSignature = null;
    paintSessionActivity(previous, session);
    return previous;
  }
  const row = makeRow(session, onPick, project, refresh, previous);
  row.dataset.rowKey = key;
  row._rowSignature = signature;
  row._rowSession = session;
  return row;
}

function reconcileRows(area, rows) {
  // A status/selection refresh with the same nodes and order is not a layout
  // transaction, and must not cancel an entry before its first painted frame.
  if (rows.length === area.children.length && rows.every((row, index) => area.children[index] === row)) return;
  const focused = document.activeElement;
  const active = focused?.closest?.('.pj-sess');
  const activeKey = active?.parentElement === area ? active.dataset.rowKey : null;
  const keep = new Set(rows);
  for (const node of [...area.children]) if (!keep.has(node)) node.remove();
  rows.forEach((node, index) => {
    const at = area.children[index] || null;
    if (at === node) return;
    if (typeof area.moveBefore === 'function' && node.parentElement === area) area.moveBefore(node, at);
    else area.insertBefore(node, at);
  });
  if (activeKey) {
    if (focused?.isConnected && area.contains(focused)) {
      if (document.activeElement !== focused) focused.focus({ preventScroll: true });
    } else {
      let replacement = rows.find(row => row.dataset.rowKey === activeKey);
      if (!replacement && active.dataset.sessionId) {
        // Registration replaces the history row's key with a conversation ID.
        const matches = rows.filter(row => row.dataset.sessionId === active.dataset.sessionId);
        if (matches.length === 1) replacement = matches[0];
      }
      replacement?.querySelector('.pj-sess-primary')?.focus({ preventScroll: true });
    }
  }
}

export function renderProjectPreviewRows(area, sessions, project, pick, worktreeProjectId, refresh = null, { animate = false, nativeUnavailable = false, runtimeHistory = [] } = {}) {
  return listMotion(area).update(() => {
    const sessionsForProject = projectSessionRows(sessions, project, worktreeProjectId, runtimeHistory).filter(session => !session.archived);
    const existingRows = new Map([...area.children].map(row => [row.dataset.rowKey, row]));
    const render = session => cachedRow(area, existingRows, session, pick, project, refresh);
    const rows = pinnedRows(sessionsForProject.filter(session => !session.withoutHistory)).map(render);
    rows.push(...rowsWithoutHistory(area, sessionsForProject.filter(session => session.withoutHistory), project,
      () => renderProjectPreviewRows(area, sessions, project, pick, worktreeProjectId, refresh, { nativeUnavailable, runtimeHistory }), render));
    reconcileRows(area, rows.length ? rows : [el('div', 'pj-sess-hint', nativeUnavailable ? nativeHistoryWarning() : '还没有会话')]);
  }, { animate, animateExits: animate });
}

export function createSidebarPreviewRow(s, onPick, project = '') {
  return makeRow(s, onPick, project);
}

export async function openSidebarPreviewSession(s) {
  return doSwitch(s);
}

function paintSessionActivity(row, session) {
  const classic = session.current && !session.conversationId;
  const approval = classic ? approvalSnapshot().pending.length > 0 : session.approval;
  const activity = classic ? S.stopping ? 'stopping' : S.streaming ? 'running' : 'idle' : session.activity;
  const status = classic ? approval ? '待审批' : S.stopping ? '正在停止' : S.streaming ? '运行中' : '' : runtimeStatus(session);
  const running = activity === 'running' && !approval && !session.error
    && (!session.conversationId || session.lifecycle === 'ready');
  const primary = row.querySelector('.pj-sess-primary');
  const time = primary?.querySelector('.pj-sess-time');
  if (!primary || !time) return;
  if (activity) row.dataset.activity = activity;
  row.dataset.attention = String(session.attention === true);
  const generating = isTitleGenerating(titleGenerationKey(session));
  row._titleGenerating = generating;
  const label = generating ? '生成标题中…' : '';
  if (generating) primary.setAttribute('aria-busy', 'true');
  else primary.removeAttribute('aria-busy');
  row.toggleAttribute('data-status', generating || (Boolean(status) && !running));
  time.textContent = [running ? '' : status, label].filter(Boolean).join(' · ') || (running ? '' : time.dataset.idleLabel || '');
  time.hidden = running && !generating;
  const title = primary.querySelector('.pj-sess-title')?.textContent || session.title || '（无标题）';
  const pinLabel = session.pinned ? uiText('，已置顶', ', pinned') : '';
  primary.setAttribute('aria-label', `切换会话：${title}${pinLabel}${status ? '，' + status : ''}${label ? '，' + label : ''}${session.attention ? '，未读' : ''}`);
  if (running) {
    if (session.attention === true) {
      if (!primary.querySelector('.pj-sess-dot')) {
        const dot = el('span', 'pj-sess-dot');
        dot.setAttribute('aria-hidden', 'true');
        primary.prepend(dot);
      }
    } else primary.querySelector('.pj-sess-dot')?.remove();
    if (!row._sessionOrbit || row._sessionOrbit.disposed) {
      row._sessionOrbit?.element.remove();
      row._sessionOrbit = createSessionOrbit(row.ownerDocument);
    }
    if (primary.lastElementChild !== row._sessionOrbit.element) primary.append(row._sessionOrbit.element);
  } else {
    row._sessionOrbit?.dispose();
    row._sessionOrbit?.element.remove();
    row._sessionOrbit = null;
    if (!primary.querySelector('.pj-sess-dot')) {
      const dot = el('span', 'pj-sess-dot');
      dot.setAttribute('aria-hidden', 'true');
      primary.prepend(dot);
    }
  }
}

function makeRow(s, onPick = null, project = '', refresh = null, retained = null) {
  const row = retained || el('div');
  const focused = row.contains(document.activeElement) ? document.activeElement : null;
  row.className = 'pj-sess' + (s.current ? ' on' : '') + (s.pending ? ' pending' : '');
  for (const name of ['data-session-id', 'data-conversation-id', 'data-activity', 'data-outcome', 'data-classic-current', 'aria-current']) row.removeAttribute(name);
  /* 标题就地更新按 **pi 的会话 id** 找行（`s.id` 是路径 sha1，只在本机列表里
   * 稳定；标题事件带的是会话文件 header 的 UUID）。 */
  if (s.sessionId) row.dataset.sessionId = s.sessionId;
  if (s.conversationId) row.dataset.conversationId = s.conversationId;
  if (s.activity) row.dataset.activity = s.activity;
  if (s.outcome) row.dataset.outcome = s.outcome;
  row.title = s.provisional ? '未发送草稿：首次发送后保存为会话历史' : s.pending
    ? '新会话：还没有消息，pi 还没把它写到磁盘上'
    : `${Number.isSafeInteger(s.messageCount) && s.messageCount >= 0
      ? uiText(`${s.messageCount} 条消息`, `${s.messageCount} messages`)
      : uiText('消息数未知', 'Message count unknown')} · ${fmtTime(s.updatedAt)}${s.createdAt ? ' · 创建于 ' + fmtTime(Date.parse(s.createdAt)) : ''}`;

  const canSwitch = !s.pending && (s.current || s.conversationId || sessionOpenHandler || !capMissing('switchSession'));
  const previousPrimary = row.querySelector(':scope > .pj-sess-primary');
  const primaryTag = canSwitch ? 'button' : 'span';
  const primary = previousPrimary?.localName === primaryTag ? previousPrimary : el(primaryTag, 'pj-sess-primary');
  if (canSwitch) {
    primary.type = 'button';
    primary.setAttribute('aria-label', `切换会话：${s.title || '（无标题）'}`);
    primary.onclick = () => onPick ? onPick(s) : doSwitch(s);
  }
  if (s.current) row.setAttribute('aria-current', 'true');
  if (s.current && !s.conversationId) {
    row.dataset.classicCurrent = 'true';
    row.dataset.activity = S.streaming ? 'running' : 'idle';
  }
  const dot = primary.querySelector('.pj-sess-dot') || el('span', 'pj-sess-dot');
  dot.setAttribute('aria-hidden', 'true');
  const title = primary.querySelector('.pj-sess-title') || el('span', 'pj-sess-title');
  title.textContent = s.title || '（无标题）';
  const status = runtimeStatus(s);
  const time = primary.querySelector('.pj-sess-time') || el('span', 'pj-sess-time');
  time.textContent = status || (s.current && S.streaming && !s.conversationId ? '运行中' : fmtTime(s.updatedAt));
  if (status) primary.setAttribute('aria-label', `切换会话：${s.title || '（无标题）'}，${status}`);
  time.dataset.idleLabel = fmtTime(s.updatedAt);
  const orbit = row._sessionOrbit?.element;
  primary.replaceChildren(dot, title, time, ...(orbit ? [orbit] : []));
  if (s.pinned) title.before(createIcon('pin', { size: 13 }));
  if (previousPrimary && previousPrimary !== primary) previousPrimary.replaceWith(primary);
  else if (primary.parentElement !== row) row.prepend(primary);
  row._rowSession = s;
  paintSessionActivity(row, s);

  const pr = s.conversationId && githubPullRequest(s.pullRequestUrl);
  let badge = row.querySelector(':scope > .pj-sess-pr');
  if (pr) {
    if (!badge) {
      badge = el('button', 'pj-sess-pr');
      badge.type = 'button';
      badge.append(createIcon('pullRequest', { size: 14 }));
      bindTooltip(badge, uiText('打开此会话检测到的 GitHub PR 链接', 'Open GitHub PR link detected in this session'));
      primary.after(badge);
    }
    badge.setAttribute('aria-label', uiText('打开此会话检测到的 GitHub PR 链接', 'Open GitHub PR link detected in this session') + ' #' + pr.number + ' · ' + pr.repository);
    badge.onclick = () => { void openExternal(pr.url); };
  } else badge?.remove();

  const acts = makeRowMenu(s, row, title, Boolean(onPick), project || currentProject?.path || '', refresh);
  if (acts) { if (acts.parentElement !== row) row.append(acts); }
  else row.querySelector(':scope > .pj-sess-acts')?.remove();

  /* 切换会话要 pi 的 `switch_session`。它被证实不可用时不给点，并在 title 里
   * 说明原因 —— 留一个点了毫无反应的入口比藏起来更让人困惑。 */
  if (!s.current && !s.pending) {
    if (!sessionOpenHandler && capMissing('switchSession')) {
      row.classList.add('pj-sess-off');
      row.title = '当前 pi 没有提供「切换会话」能力（详情见侧栏「诊断」）';
    }
  }

  // Content/status paints retain both the WAAPI target and focusable controls.
  // Only a real permission/tag change may need a corresponding focus handoff.
  if (focused && !focused.isConnected) (canSwitch ? primary : acts?.querySelector('button'))?.focus({ preventScroll: true });
  return row;
}

/**
 * 行内改名：不激活目标会话、不切项目、不刷新列表。
 *
 * Enter 保存、Escape 取消、失焦保存合法改动；空白/未变化不提交；保存期间
 * 输入框禁用防重复提交。失败恢复原标题并给出可重试的反馈 —— 输入框元素被
 * 换成标题后，下一次点「重命名」就是重试。
 *
 * 改名请求只带稳定身份（id / project / expectedRevision），后端自行解析
 * 真实文件；当前会话、历史会话、归档、其它项目预览全部走同一条路径。
 */
function startRename(row, titleEl, s, project) {
  if (!project || (!s.sessionId && !s.conversationId) || row.querySelector('.pj-sess-input')) return;
  const input = el('input', 'pj-sess-input');
  input.type = 'text';
  input.value = s.title || '';
  input.maxLength = 80;
  input.setAttribute('aria-label', `重命名会话：${s.title || '（无标题）'}`);
  titleEl.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const restore = () => {
    if (input.isConnected) input.replaceWith(titleEl);
  };
  const finish = async (save) => {
    if (done) return;
    const value = input.value.replace(/\s+/g, ' ').trim();
    if (!save || !value || value === s.title) {
      done = true;
      restore();
      if (save && !value) toast('会话名称不能为空，已保留原标题。', 'warn');
      return;
    }
    done = true;
    input.disabled = true;
    input.setAttribute('aria-busy', 'true');
    try {
      const res = await renameSessionTitle({
        scope: s.conversationId ? 'runtime' : 'classic',
        conversationId: s.conversationId,
        id: s.id,
        sessionId: s.sessionId,
        project,
        expectedRevision: s.titleRevision || 0,
      }, value);
      if (res?.ok !== true) {
        /* 修订冲突说明别处已经改过：把权威值带回这一行，下一次重试用的
         * 就是新修订，而不是拿旧修订反复撞墙。其余失败保留原标题。 */
        if (res?.code === 'revision_conflict' && typeof res.title === 'string' && res.title) {
          s.title = res.title;
          s.titleRevision = Number.isSafeInteger(res.revision) ? res.revision : s.titleRevision;
          titleEl.textContent = s.title;
        }
        restore();
        toast((res && res.error) || '改名失败，已保留原标题', 'error');
        return;
      }
      s.title = res.title;
      s.titleSource = 'manual';
      s.titleRevision = res.revision;
      restore();
      titleEl.textContent = res.title;
      toast('已改名：' + res.title, 'info');
    } catch (err) {
      restore();
      toast('改名失败：' + (err?.message || err), 'error');
    }
  };
  /* 输入框在按钮内部：拦掉点击/按键冒泡，避免“正在改名”被当成“切换会话”。 */
  input.onclick = (e) => e.stopPropagation();
  input.onpointerdown = (e) => e.stopPropagation();
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  };
  input.onblur = () => finish(true);
}

let busy = false;
document.addEventListener('pi-gui:title-generating', event => {
  for (const row of document.querySelectorAll('.pj-sess')) {
    if (row._rowSession && titleGenerationKey(row._rowSession) === event.detail.key) paintSessionActivity(row, row._rowSession);
  }
});
document.addEventListener('pi-gui:classic-activity', () => {
  for (const row of document.querySelectorAll('[data-classic-current]')) paintSessionActivity(row, row._rowSession);
});
document.addEventListener('pi-gui:classic-approval', () => {
  for (const row of document.querySelectorAll('[data-classic-current]')) paintSessionActivity(row, row._rowSession);
});

/* AI / 手动标题落地后就地更新这一行与顶部标题。
 * 刻意**不调 paintList()**：重画会丢焦点、抖滚动位置，还会把正在行内改名的
 * 输入框换掉；标题也不属于排序键，没有任何理由重排列表。 */
document.addEventListener('pi-gui:classic-title', (e) => {
  const sessionId = e?.detail?.sessionId;
  const title = e?.detail?.title;
  if (typeof sessionId !== 'string' || !sessionId) return;
  if (typeof title !== 'string' || !title) return;
  const revision = Number.isSafeInteger(e?.detail?.revision) ? e.detail.revision : 0;
  const source = typeof e?.detail?.source === 'string' ? e.detail.source : null;
  if (dataRef && Array.isArray(dataRef.sessions)) {
    for (const s of dataRef.sessions) {
      if (s.sessionId !== sessionId) continue;
      if (s.title !== title) s.title = title;
      if (source) s.titleSource = source;
      if (revision > (s.titleRevision || 0)) s.titleRevision = revision;
    }
  }
  for (const row of document.querySelectorAll('.pj-sess[data-session-id]')) {
    if (row.dataset.sessionId !== sessionId) continue;
    const titleEl = row.querySelector('.pj-sess-title');
    if (titleEl) titleEl.textContent = title;
    const primary = row.querySelector('.pj-sess-primary');
    if (primary) primary.setAttribute('aria-label', `切换会话：${title}`);
    const trigger = row.querySelector('.pj-sess-menu-trigger');
    if (trigger) trigger.setAttribute('aria-label', `会话操作：${title}`);
  }
  /* 顶部标题只在这一条确实是当前会话时改；旁边的运行/空闲状态不受影响。 */
  if (S.state?.sessionId === sessionId) setTitleText(title);
});

/* Pi 原生会话名变化（用户在 Pi TUI / 其它入口改名，或 get_state 首次读到
 * 一个新名字）。**不直接写顶部标题** —— 原生名只是后端裁决的输入之一，
 * 重新拉一次权威列表，让顶部 / 侧栏 / 搜索拿到同一个答案。 */
document.addEventListener('pi-gui:native-title', () => {
  void refreshSidebarSessions();
});

/* 首条用户消息发出后立刻把「新会话」换成临时兜底标题。
 * 就地改这一行与顶部标题，**不重扫、不重画、不排序**；等 AI 标题回来时
 * 再被同一条管线替换。已有手动/自动标题时一律不动 —— 它们比首条消息权威。 */
document.addEventListener('pi-gui:classic-prompt-sent', (e) => {
  const text = typeof e?.detail?.text === 'string' ? e.detail.text.replace(/\s+/g, ' ').trim() : '';
  if (!text || !dataRef || !Array.isArray(dataRef.sessions)) return;
  const target = dataRef.sessions.find((s) => s.current);
  if (!target || target.titleSource !== 'default') return;
  const title = text.slice(0, 80);
  const sessionId = target.sessionId || '';
  target.title = title;
  target.titleSource = 'fallback';
  for (const row of document.querySelectorAll('.pj-sess')) {
    if (sessionId ? row.dataset.sessionId !== sessionId : !row.classList.contains('on')) continue;
    if (row.classList.contains('pj-runtime')) continue;
    const titleEl = row.querySelector('.pj-sess-title');
    if (titleEl) titleEl.textContent = title;
    const primary = row.querySelector('.pj-sess-primary');
    if (primary) primary.setAttribute('aria-label', `切换会话：${title}`);
    break;
  }
  if (S.state?.sessionId === sessionId || !sessionId) setTitleText(title);
});

/**
 * 切到某个会话。
 * @param s               会话（来自普通列表或搜索结果；只要有 id / title）
 * @param locateUserIndex 可选：切过去之后跳到第 N 次提问（搜索结果带的 userIndex）
 */
async function doSwitch(s, locateUserIndex = null) {
  if (sessionOpenHandler?.(s, currentProject, locateUserIndex)) return;
  if (s.current) return showChat({ focusComposer: true });
  if (busy) return;
  busy = true;
  const previousSessionId = classicThreadSessionId();
  /* **先挂待办再切** —— 顺序反了就可能挂在「历史已重建」回调之后，
   * 那一次定位永远等不到。 */
  pendingLocate = Number.isInteger(locateUserIndex)
    ? { userIndex: locateUserIndex, sessionId: s.sessionId, at: Date.now(), switched: false }
    : null;
  try {
    const r = await switchSession(s.id);
    if (!r.ok) {
      pendingLocate = null; // 没切成功就把待办撤掉，别留给下一次重建
      toast(r.error || '切换失败', 'error');
      return;
    }
    // 换会话之后必须清界面再重建，否则旧消息还挂在上面。
    // 列表的重画由 afterSessionSwitch 的回调负责（见文件头规矩 4）；
    // 「跳到第 N 次提问」由 messages.js 的「历史渲染完成」回调消费（规矩 6）。
    if (pendingLocate) {
      pendingLocate.sessionId = r.sessionId || pendingLocate.sessionId;
      pendingLocate.switched = true;
    }
    /* switch_session 的应答已经带回目标会话的权威标题与修订号。先并入
     * 修订权威（防止更早发出的旧列表响应随后把它改回去），再画它。
     * 不要等 get_state 的 sessionName —— 原生名只是后端裁决的输入之一。 */
    const switched = reconcileTitleSnapshot('classic', r.sessionId || s.sessionId, {
      title: r.title || s.title,
      source: r.titleSource || s.titleSource || 'manual',
      revision: r.titleRevision,
    });
    afterSessionSwitch(previousSessionId, {
      title: sessionDisplayTitle({ ...s, title: switched?.title || r.title || s.title }),
      sessionKey: r.id || s.id,
    });
  } catch (err) {
    pendingLocate = null;
    toast('切换失败：' + err.message, 'error');
  } finally {
    busy = false;
  }
}

/**
 * 点了一条搜索结果：切到那个会话，并尽量跳到命中的那次提问。
 *
 * 定位用 `match.userIndex`（后端扫文件时算好的「第几次用户提问」），
 * **不用消息 ID** —— 前端的 nav id（`msg-N`）是渲染时按顺序现发的计数器，
 * 跨重建不稳定；只有「第 N 次提问」这个序号在两边语义一致
 * （见 conversation-nav.js 的 scrollToUserTurn）。
 */
function pickResult(res, match) {
  if (!res || !isSearchResultCurrent(res)) return;
  if (res.locator) {
    const locator = res.locator;
    if (!['projectId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'nativeSessionId'].every(k => typeof locator[k] === 'string' && locator[k])) return;
    runtimeHistoryHandler?.({ ...locator }, match ? { ...match } : null);
    return;
  }
  if (!sessionOpenHandler && capMissing('switchSession')) {
    toast('当前 pi 没有提供「切换会话」能力（详情见侧栏「诊断」）', 'warn');
    return;
  }
  doSwitch({ id: res.id, sessionId: res.sessionId, title: res.title, archived: res.archived }, match ? match.userIndex : null);
}

function captureMutationView(previewBox = null, refresh = null) {
  const project = currentProject, box = previewBox || boxRef, selection = selectedConversation, context = feedbackContext();
  return { context, refresh: refresh || refreshSidebarSessions,
    current: () => (previewBox || currentProject === project && boxRef === box) && selectedConversation === selection
      && Boolean(box?.isConnected) && feedbackContext() === context };
}

async function doArchive(s, archived, project = null, capturedView = null) {
  const view = capturedView || captureMutationView();
  try {
    const r = await archiveSession(s.id, archived, project, s.sessionId);
    if (!view.current()) return;
    if (!r.ok) {
      toast(r.error || '操作失败', 'error', { context: view.context });
      return;
    }
    toast(archived ? '已归档：' + s.title : '已取消归档：' + s.title, 'info', { context: view.context });
    // The mutation is authoritative now; its retained search row must stop
    // activating immediately, including while the ordinary list refreshes.
    refreshSearch({ invalidatedId: s.id });
    // Only refresh the still-owning project view; a late response must not paint a new one.
    await view.refresh({ animate: true });
  } catch (err) {
    if (view.current()) toast('操作失败：' + err.message, 'error', { context: view.context });
  }
}

async function doDiscardRuntimeDraft(draft) {
  const id = draft.item.conversationId;
  if (await confirmModal({ title: '丢弃这个草稿？', message: '这会移除这条未发送的草稿和本地正文。',
    okText: '丢弃草稿', danger: true }) !== true) return;
  if (runtimeStore.get(id) !== draft || draft.owner || !draft.item.provisional
    || runtimeSubmissionPending(id)) return;
  const key = projectRuntimeDraftKey(draft.item);
  try {
    const result = await runtimeSessionAction({ action: 'discard-draft', conversationId: id });
    if (result.ok && result.event?.conversationId === id) {
      forgetPin(pinIds({ conversationId: id }));
      observeRuntimeFrame(result.event);
      clearRuntimeDraft(key);
      finishProjectDraftSend(draft.item, id);
    } else toast('草稿未能丢弃，请刷新后重试。', 'warn');
  } catch { toast('草稿未能丢弃，请刷新后重试。', 'warn'); }
}

async function doDelete(s, project = null, capturedView = null) {
  const view = capturedView || captureMutationView();
  const ok = await confirmModal({
    title: '删除这个会话？',
    message:
      `「${s.title || '（无标题）'}」会从列表里消失。\n\n` +
      '会话文件**不会被抹掉** —— 它会移到 Pi GUI 的回收站目录，事后仍可人工找回。',
    okText: '删除会话',
    danger: true,
  });
  if (ok !== true) return;
  try {
    const r = await deleteSession(s.id, project, s.sessionId);
    if (r.ok) forgetPin(s.pinIds);
    if (!view.current()) return;
    if (!r.ok) {
      toast(r.error || '删除失败', 'error', { context: view.context });
      return;
    }
    toast('已删除：' + (s.title || '（无标题）'), 'info', { context: view.context });
    refreshSearch({ invalidatedId: s.id });
    if (s.sessionId) {
      clearClassicSessionView(s.sessionId);
      /* 会话已删除：清掉前端的标题修订快照，避免同 id 的迟到事件被旧修订挡住。 */
      forgetTitleSnapshot(titleKey('classic', s.sessionId));
    }
    await view.refresh({ animate: true });
  } catch (err) {
    if (view.current()) toast('删除失败：' + err.message, 'error', { context: view.context });
  }
}
