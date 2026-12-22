import { resourceEl as node } from './ui/resource-dom.js';
import { createIcon } from './ui/icons.js';
import { uiText } from './ui-language.js';
/* 会话搜索：输入框 + 范围筛选 + 结果视图。
 *
 * ---------- 它挂在哪 ----------
 *
 * 不新开面板，也不做独立的「会话管理后台」—— **就挂在当前项目那一行下面的
 * 会话区域里**（与 sessions.js 同一块 `.pj-sessions`）。会话本来就属于项目，
 * 搜索也一样，把这个前提保持住，用户不需要先想「我要搜什么」再想「哪个项目」。
 *
 * 三种视图状态（由 sessions.js 的列表区按 searchViewMode() 决定）：
 *   list   关键词为空        → 原样显示普通会话列表
 *   hint   未满 MIN_QUERY    → 提示再输几个字，**不发请求**
 *   search 可以搜了          → 显示结果 / 正在搜索 / 没找到 / 搜索失败
 *
 * ---------- 四件必须守住的事 ----------
 *
 * 1. **debounce**：每敲一个字就扫磁盘是不可接受的。停下来 220ms 才发请求。
 * 2. **stale response 二次校验**：`requestId` 挡住「abcd 先回来、abc 后回来」
 *    （旧结果不许覆盖新结果）；`S.workspaceGeneration` 挡住「在 A 搜索、切到 B、
 *    A 的结果才回来」（跨项目的旧结果必须丢弃）。两者缺一不可 —— 它们挡的是
 *    两类不同的竞态。
 * 3. **snippet 只走文本节点**。它是会话正文，属于不可信输入。高亮用
 *    `createElement('mark')` + `textContent`，**一次 `innerHTML` 都不用** ——
 *    不能因为「要加个高亮」把 XSS 防线重新打开。
 * 4. **不显示文件名、不显示路径**。后端也不回，这里是第二道。
 *
 * ---------- 与 sessions.js 的分工 ----------
 *
 * sessions.js 拥有那块 `.pj-sessions` 容器与普通列表；本模块拥有搜索状态与
 * 结果视图。两边用一个注册进来的回调通信（`setSearchChangeHandler`），
 * 而不是互相 import —— sessions.js 已经 import 本模块，反向 import 会成环
 * （ESM 链接器会把环断掉，症状是「某个导出是 undefined」）。
 */
import { searchSessions } from './api.js';
import { S, ownsWorkspace } from './state.js';
import { fmtTime } from './util.js';
import { createLayoutMotion } from './ui/layout-motion.js';

/** 输入停下多久才真的发请求。 */
const DEBOUNCE_MS = 220;
/** 少于这个长度不发请求（1 个字符几乎必然命中一切）。 */
const MIN_QUERY = 2;
/** 后端也会截断，这里先拦一道。 */
const MAX_QUERY = 64;

export const SCOPES = [
  { id: 'active', label: '活跃', title: '只在未归档的会话里搜' },
  { id: 'archived', label: '已归档', title: '只在已归档的会话里搜' },
  { id: 'all', label: '全部', title: '活跃与已归档都搜' },
];

/* ---------- 模块级状态（与 sessions.js 的 expanded / archivedOpen 同一风格）---------- */

let query = '';
let scope = 'active';
let project = null;
export function setSearchProject(path) {
  const next = path || null;
  if (next === project) return;
  project = next;
  retireRequest();
  syncResultInteractivity();
}
/** idle | loading | ready | error */
let status = 'idle';
let results = [];
let errorText = '';
/** 递增的请求号：回来晚了的一律丢弃。 */
let requestId = 0;
let activeRequest = null;
let timer = null;
/** 真实输入框只在列表区重建时替换；关闭搜索要把它一起清干净。 */
let inputRef = null;
let composing = false;
let notifiedQuery = '';
let resultsQuery = '';
// Completed results keep their own owner while the next request is pending.
// A newer same-owner request does not invalidate still-usable old results.
let resultsOwner = null;
// The backend can still return verified Runtime matches without a native file reader.
export const nativeHistoryWarning = () => uiText('当前平台不支持安全读取原生历史，请在 Windows 端查看。',
  'This platform cannot safely read native session history. Use Pi GUI on Windows to view it.');
const invalidatedIds = new Set();
const resultMotions = new WeakMap();
/** 范围按钮同样只建一次；复位范围时要更新这份 DOM，不能等下一次重建。 */
let scopeButtons = null;
/** 状态变化后请宿主重画列表区（由 sessions.js 注入）。 */
let changeHandler = () => {};

function retireRequest() {
  requestId++;
  const previous = activeRequest;
  activeRequest = null;
  previous?.controller.abort();
}

function retireSearchTransport() {
  if (timer) { clearTimeout(timer); timer = null; }
  retireRequest();
  syncResultInteractivity();
}
document.addEventListener('pi-gui:workspace-generation', retireSearchTransport);
window.addEventListener('pagehide', retireSearchTransport);

export function setSearchChangeHandler(fn) {
  changeHandler = typeof fn === 'function' ? fn : () => {};
}

const notify = () => {
  syncResultInteractivity();
  try {
    changeHandler();
  } catch {
    /* 宿主重画失败不该带塌搜索 */
  }
};

export const currentQuery = () => query;
export const currentScope = () => scope;

const normalizedQuery = () => query.trim().slice(0, MAX_QUERY);

function ownsResults(owner) {
  return Boolean(owner && owner.query === normalizedQuery() && owner.scope === scope
    && owner.project === project && ownsWorkspace(owner.generation));
}

/** Activation is checked again at the actual handler, including queued native
 * button clicks and detached rows whose old closures are still reachable. */
export function isSearchResultCurrent(result, owner = resultsOwner) {
  return owner === resultsOwner && ownsResults(owner) && results.includes(result)
    && !invalidatedIds.has(result.id) && !invalidatedIds.has(result.sessionId);
}

function updateResultInteractivity(box) {
  const current = isSearchResultCurrent(box._searchResult, box._searchOwner);
  for (const button of box.querySelectorAll('.pj-sr-head, .pj-sr-hit')) {
    if (current) {
      button.removeAttribute('aria-disabled');
      button.removeAttribute('tabindex');
    } else {
      // Native disabled/inert would change visuals or drop a focused result.
      // Keep the frame and focus, remove stale rows from keyboard navigation,
      // and guard mouse/native keyboard activation in the handlers below.
      button.setAttribute('aria-disabled', 'true');
      button.tabIndex = -1;
    }
  }
}

function syncResultInteractivity() {
  for (const box of document.querySelectorAll('.pj-sr')) {
    if (box._searchResult) updateResultInteractivity(box);
  }
}

function activateResult(box, match) {
  if (isSearchResultCurrent(box._searchResult, box._searchOwner)) box._searchPick(box._searchResult, match);
}

// 用原生按钮承接焦点和 Enter/Space。标题和首条命中指向同一位置，
// 方向键只经过一次；Tab 仍可逐个访问标题、范围按钮及每一处命中。
function navigateSearch(event) {
  const { key, currentTarget: from } = event;
  const openFirst = from === inputRef && key === 'Enter' && !event.repeat;
  if (!openFirst && key !== 'ArrowUp' && key !== 'ArrowDown') return;
  if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229
      || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  const list = inputRef?.closest('.pj-search')?.nextElementSibling;
  const hidden = '[hidden], [inert], [aria-hidden="true"]';
  if (!list?.isConnected || list.dataset.view !== 'search' || list.closest(hidden) || inputRef.closest(hidden)) return;
  const targets = [];
  for (const row of list.querySelectorAll(':scope > .pj-sr')) {
    if (!isSearchResultCurrent(row._searchResult, row._searchOwner) || row.matches(hidden)) continue;
    const header = row.querySelector('.pj-sr-head');
    const hits = row.querySelectorAll('.pj-sr-hit');
    if (header && (!hits.length || header === from)) targets.push(header);
    targets.push(...hits);
  }
  if (!targets.length) return;
  const index = from === inputRef ? -1 : targets.indexOf(from);
  if (from !== inputRef && index < 0) return;
  event.preventDefault();
  event.stopPropagation();
  if (openFirst) { targets[0].click(); return; }
  const next = key === 'ArrowDown' ? index + 1 : (from === inputRef ? targets.length - 1 : index - 1);
  (targets[next] || inputRef).focus();
}

function guardResultKey(box, event) {
  if ((event.key === 'Enter' || event.key === ' ') && !isSearchResultCurrent(box._searchResult, box._searchOwner)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  navigateSearch(event);
}

/** 范围按钮的选中态由 `scope` 唯一决定；复位时同步已有 DOM，避免
 *  内部状态已是 active、界面上还亮着「已归档 / 全部」。 */
function syncScopeButtons() {
  if (!scopeButtons || !scopeButtons.isConnected) return;
  for (const button of scopeButtons.children) {
    const selected = button.dataset.scope === scope;
    button.classList.toggle('on', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
}

/** list | hint | search —— 由宿主据此决定列表区画什么。 */
export function searchViewMode() {
  const q = query.trim();
  if (!q) return 'list';
  if (q.length < MIN_QUERY) return 'hint';
  return 'search';
}

/**
 * 清空搜索状态。
 *
 * **切项目与关闭搜索时必须调**：否则会拿着 A 项目的结果去渲染 B 项目的侧栏。
 * （就算不调，generation 校验也会丢弃迟到的响应，但那是一个「刚好没出错」，
 * 不是「结构上不会错」。）
 *
 * 关闭搜索不是「CSS 藏起来」：这里同时取消 debounce、作废在途请求、
 * 同步真实输入框，并请宿主把列表区重画回普通会话列表。
 */
export function resetSearch() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  retireRequest(); // 让在途请求全部作废，并停止旧 owner 的读取
  query = '';
  notifiedQuery = '';
  resultsQuery = '';
  resultsOwner = null;
  invalidatedIds.clear();
  composing = false;
  /* 关闭 / 切项目后重新打开必须是默认范围。范围是搜索状态的一部分，
   * 只清关键词不清它，会让下一次打开沿用上一次的「已归档 / 全部」。 */
  scope = 'active';
  syncScopeButtons();
  status = 'idle';
  results = [];
  errorText = '';
  if (inputRef && inputRef.isConnected && inputRef.value !== '') inputRef.value = '';
  notify();
}

/** 会话变了（切会话 / 归档 / 删除）之后重搜一次，让结果跟上当前状态。 */
export function refreshSearch({ invalidatedId = null } = {}) {
  if (invalidatedId) {
    invalidatedIds.add(invalidatedId);
    retireRequest(); // a pre-mutation response cannot make that row usable again
    notify();
  }
  if (!composing && searchViewMode() === 'search') run(0);
}

/**
 * 标题就地更新（AI 自动标题 / 手动重命名）。
 *
 * 搜索结果缓存里存的是发请求那一刻的标题；不更新它，下一次
 * `refreshSearch()` 之前显示的还是旧标题。这里只改数据与已渲染节点，
 * **不重排、不重新请求** —— 标题不属于排序键，也不该让搜索抖动。
 * 返回 false 表示当前结果里没有这条会话（不在屏幕上就什么都不用做）。
 */
export function applySearchTitle(sessionId, title) {
  if (typeof sessionId !== 'string' || !sessionId) return false;
  if (typeof title !== 'string' || !title) return false;
  let changed = false;
  for (const r of results) {
    if (r.sessionId !== sessionId) continue;
    if (r.title !== title) { r.title = title; changed = true; }
  }
  for (const box of document.querySelectorAll('.pj-sr[data-native-session-id]')) {
    if (box.dataset.nativeSessionId !== sessionId) continue;
    const titleEl = box.querySelector('.pj-sr-title');
    if (titleEl) titleEl.textContent = title;
    const head = box.querySelector('.pj-sr-head');
    if (head) head.setAttribute('aria-label', `${searchAction(box)}：${title}`);
    changed = true;
  }
  return changed;
}

/* ---------- 输入框 ---------- */

export function createSearchBar() {
  const wrap = document.createElement('div');
  wrap.className = 'pj-search';

  const row = document.createElement('div');
  row.className = 'pj-search-row ds-search-field';

  const icon = document.createElement('span');
  icon.className = 'pj-search-ic';
  icon.append(createIcon('search', { size: 14 }));
  icon.setAttribute('aria-hidden', 'true');

  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'pj-search-input';
  input.placeholder = uiText('搜索标题和正文…', 'Search titles and messages…');
  input.setAttribute('aria-label', uiText('在当前项目里搜索会话标题和正文', 'Search conversation titles and messages in this project'));
  input.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Enter');
  input.value = query;
  input.maxLength = MAX_QUERY;
  inputRef = input;
  composing = false;
  notifiedQuery = query;
  /* 点右上角的 ✕（type=search 自带）会触发 search 事件 */
  const updateQuery = event => {
    query = input.value;
    // Composition changes the visible query without running a disk search or
    // rebuilding the input. Its retained results still lose stale activation.
    syncResultInteractivity();
    if (composing || event?.isComposing || query === notifiedQuery) return;
    notifiedQuery = query;
    onQueryChanged();
  };
  input.addEventListener('input', updateQuery);
  input.addEventListener('search', updateQuery);
  input.addEventListener('compositionstart', () => {
    composing = true;
    notifiedQuery = null;
    if (timer) { clearTimeout(timer); timer = null; }
    retireRequest();
  });
  input.addEventListener('compositionend', event => {
    composing = false;
    updateQuery(event);
  });
  input.addEventListener('keydown', navigateSearch);
  /* Esc 清空并回到普通列表 —— 与「弹层 Esc 关闭」同一个心气 */
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (composing || e.isComposing || e.keyCode === 229)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === 'Escape' && query) {
      e.preventDefault();
      e.stopPropagation();
      input.value = '';
      query = '';
      notifiedQuery = '';
      onQueryChanged();
    }
  });

  row.append(icon, input);
  wrap.append(row);

  const scopes = document.createElement('div');
  scopes.className = 'pj-search-scopes';
  scopeButtons = scopes;
  for (const s of SCOPES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pj-search-scope' + (s.id === scope ? ' on' : '');
    b.textContent = s.label;
    b.title = s.title;
    b.dataset.scope = s.id;
    b.setAttribute('aria-pressed', String(s.id === scope));
    b.onclick = () => {
      if (scope === s.id) return;
      scope = s.id;
      syncScopeButtons();
      /* 换范围立刻重搜（不受 debounce 影响：这是明确的用户动作） */
      if (searchViewMode() === 'search') run(0);
      else notify();
    };
    scopes.append(b);
  }
  wrap.append(scopes);
  return wrap;
}

function onQueryChanged() {
  if (timer) { clearTimeout(timer); timer = null; }
  // Invalidate immediately, not after the next debounce: the previous request
  // must never publish under a newly typed query or an active composition.
  retireRequest();
  const mode = searchViewMode();
  if (mode !== 'search') {
    /* 回到 list / hint：**立即**反馈，不等 debounce —— 让用户马上看到
     * 「列表回来了」或「还差几个字」。 */
    status = 'idle';
    results = [];
    resultsOwner = null;
    invalidatedIds.clear();
    errorText = '';
    requestId++; // 作废在途请求，免得它回来又把结果画上
    notify();
    return;
  }
  /* 已经搜过一轮、现在只是多敲了一个字：先把「正在搜索…」摆出来，
   * 否则界面会停在上一轮的结果上，看起来像没反应。 */
  if (status !== 'loading') {
    status = 'loading';
    notify();
  }
  timer = setTimeout(() => {
    timer = null;
    run(0);
  }, DEBOUNCE_MS);
}

/**
 * 发一次搜索。
 * @param delayMs 0 = 立刻（换范围 / 手动刷新时用）
 */
function run(delayMs) {
  const q = normalizedQuery();
  if (q.length < MIN_QUERY) return;

  /* 记下发请求时的工作区代号 —— 切项目之后它会对不上，结果直接丢。 */
  const gen = S.workspaceGeneration, target = project, requestedScope = scope;
  if (activeRequest && activeRequest.id === requestId && activeRequest.query === q
    && activeRequest.scope === requestedScope && activeRequest.project === target && activeRequest.generation === gen) return;
  retireRequest();
  const myId = requestId;
  const flight = { id: myId, query: q, scope: requestedScope, project: target, generation: gen, controller: new AbortController() };
  activeRequest = flight;
  status = 'loading';
  errorText = '';
  notify();

  const fire = () => {
    Promise.resolve()
      .then(() => flight.controller.signal.aborted ? { aborted: true } : searchSessions(q, requestedScope, target, { signal: flight.controller.signal }))
      .catch((err) => ({ ok: false, error: String(err && err.message ? err.message : err), network: true }))
      .then((res) => {
        /* ---- 两次校验，两类竞态 ---- */
        if (myId !== requestId) return; // abc / abcd：旧的那次回来晚了
        if (target !== project || !ownsWorkspace(gen)) return; // 已经切走了项目或工作区
        if (flight.controller.signal.aborted || res?.aborted) return;
        if (res?.ok === true && Array.isArray(res.results) && res.hasProject !== false) {
          status = 'ready';
          results = res.results;
          resultsQuery = q;
          resultsOwner = { query: q, scope: requestedScope, project: target, generation: gen, requestId: myId,
            nativeUnavailable: res.nativeHistoryIssue === 'secure_files_unsupported',
            incomplete: res.scanned?.skipped > 0 || res.scanned?.truncated === true || res.flagsUnavailable === true };
          invalidatedIds.clear();
          errorText = '';
        } else {
          status = 'error';
          errorText = res?.hasProject === false ? uiText('请先打开项目', 'Open a project first')
            : res?.error || uiText('暂时无法读取会话，请重试', 'Cannot read sessions. Try again.');
          results = [];
          resultsOwner = null;
          invalidatedIds.clear();
        }
        notify();
      })
      .finally(() => { if (activeRequest === flight) activeRequest = null; });
  };

  if (delayMs > 0) setTimeout(fire, delayMs);
  else fire();
}

/* ---------- 结果视图 ---------- */

const TYPE_LABEL = { title: '标题', user: '你问的', assistant: 'Pi 回的' };

/**
 * 把 text 填进 parent，并把 q 的每一处命中包成 <mark>。
 *
 * **全程文本节点 + createElement，零 innerHTML** —— snippet 是会话正文，
 * 属于不可信输入。不要为了高亮换回拼字符串。
 */
function fillHighlight(parent, text, q) {
  const needle = String(q || '').toLowerCase();
  const hay = String(text == null ? '' : text);
  if (!needle) {
    parent.textContent = hay;
    return;
  }
  const lower = hay.toLowerCase();
  let i = 0;
  let at = lower.indexOf(needle, i);
  while (at !== -1) {
    if (at > i) parent.append(document.createTextNode(hay.slice(i, at)));
    const mk = document.createElement('mark');
    mk.textContent = hay.slice(at, at + needle.length);
    parent.append(mk);
    i = at + needle.length;
    at = lower.indexOf(needle, i);
  }
  if (i < hay.length) parent.append(document.createTextNode(hay.slice(i)));
}

function statusLine(text, cls) {
  return node('div', 'pj-sess-hint' + (cls ? ' ' + cls : ''), text);
}

// A locator selects the historical hit. It says nothing about a live owner.
function searchAction(box) {
  return box.dataset.conversationId ? uiText('查看历史', 'View history') : '打开会话';
}

function updateResult(box, res, onPick) {
  box.classList.toggle('archived', Boolean(res.archived));
  box.dataset.sessionId = res.id;
  if (res.sessionId) box.dataset.nativeSessionId = res.sessionId;
  else delete box.dataset.nativeSessionId;
  if (res.locator) box.dataset.conversationId = res.locator.conversationId;
  else delete box.dataset.conversationId;
  box.dataset.rowKey = res.locator?.conversationId || res.id;
  box._searchResult = res;
  box._searchPick = onPick;
  box._searchOwner = resultsOwner;

  const head = box.querySelector('.pj-sr-head') || node('button', 'pj-sr-head');
  head.type = 'button';
  const action = searchAction(box);
  head.setAttribute('aria-label', `${action}：${res.title || '（无标题）'}`);
  head.onclick = () => activateResult(box, (box._searchResult.matches || [])[0] || null);
  head.onkeydown = event => guardResultKey(box, event);
  const title = head.querySelector('.pj-sr-title') || node('span', 'pj-sr-title');
  title.textContent = res.title || '（无标题）';
  const heading = [title];
  if (res.locator) heading.push(node('span', 'pj-sr-badge', action));
  if (res.archived) heading.push(node('span', 'pj-sr-badge', '已归档'));
  const time = head.querySelector('.pj-sr-time') || node('span', 'pj-sr-time');
  time.textContent = fmtTime(res.updatedAt);
  heading.push(time);
  reconcileSearchNodes(head, heading);

  const meta = box.querySelector('.pj-sr-meta') || node('div', 'pj-sr-meta');
  meta.textContent = `${res.matchCount || (res.matches || []).length} 处命中 · ${res.messageCount || 0} 条消息`;
  const parts = [head, meta];
  const hits = new Map([...box.querySelectorAll('.pj-sr-hit')].map(hit => [hit.dataset.matchKey, hit]));

  for (const m of res.matches || []) {
    // messageId is native identity. Legacy search entries without IDs carry a
    // stable message position from the server, never a result-array index.
    const key = `${m.type}:${m.messageId || (m.type === 'title' ? 'title' : m.index)}`;
    const line = hits.get(key) || node('button', 'pj-sr-hit');
    line.type = 'button';
    line.dataset.matchKey = key;
    line.setAttribute('aria-label', `定位会话命中：${m.snippet || ''}`);
    line.dataset.matchType = m.type;
    const type = line.querySelector('.pj-sr-type') || node('span', 'pj-sr-type');
    type.textContent = TYPE_LABEL[m.type] || m.type;
    const snip = line.querySelector('.pj-sr-snip') || node('span', 'pj-sr-snip');
    const signature = JSON.stringify([m.snippet, resultsQuery]);
    if (snip._searchSignature !== signature) {
      snip.replaceChildren();
      fillHighlight(snip, m.snippet || '', resultsQuery);
      snip._searchSignature = signature;
    }
    reconcileSearchNodes(line, [type, snip]);
    line.onclick = () => activateResult(box, m);
    line.onkeydown = event => guardResultKey(box, event);
    parts.push(line);
  }
  reconcileSearchNodes(box, parts);
  updateResultInteractivity(box);
  return box;
}

function reconcileSearchNodes(container, nodes) {
  const focused = container.contains(container.ownerDocument.activeElement) ? container.ownerDocument.activeElement : null;
  const keep = new Set(nodes);
  for (const child of [...container.children]) if (!keep.has(child)) child.remove();
  nodes.forEach((child, index) => {
    const at = container.children[index] || null;
    if (at === child) return;
    if (typeof container.moveBefore === 'function' && child.parentElement === container) container.moveBefore(child, at);
    else container.insertBefore(child, at);
  });
  if (focused?.isConnected && container.ownerDocument.activeElement !== focused) focused.focus({ preventScroll: true });
}

/**
 * 把当前搜索状态画进列表区。
 *
 * @param container 列表区元素（sessions.js 建的 `.pj-sess-list`）
 * @param onPick    点某条命中时调用：onPick(sessionResult, match)
 */
export function renderSearchResults(container, { onPick }) {
  let record = resultMotions.get(container);
  const animate = Boolean(record && (document.activeElement === inputRef || container.contains(document.activeElement)));
  if (!record) {
    record = createLayoutMotion(container, {
      itemSelector: ':scope > .pj-sr', keyFor: box => box.dataset.rowKey,
      durationToken: '--motion-duration-search-results', duration: 260,
    });
    resultMotions.set(container, record);
  }
  record.update(() => paintSearchResults(container, onPick), { animate, animateExits: true });
}

function paintSearchResults(container, onPick) {
  container.dataset.view = 'search';
  const mode = searchViewMode();
  container.setAttribute('aria-busy', String(status === 'loading' && mode === 'search'));
  const render = nodes => reconcileSearchNodes(container, nodes);
  if (mode === 'hint') {
    render([statusLine(`再输入至少 ${MIN_QUERY} 个字符（支持中文与英文，不区分大小写）`)]);
    return;
  }
  if (mode === 'list') { render([]); return; }

  if (status === 'loading') {
    // Retain the last completed result nodes during the existing debounce and
    // request. Overlapping queries move the survivors instead of replaying an
    // exit/entrance for the entire list on each character.
    render([statusLine(uiText('正在搜索…', 'Searching…'), 'pj-sr-loading'), ...container.querySelectorAll(':scope > .pj-sr')]);
    return;
  }
  if (status === 'error') {
    render([statusLine(uiText('搜索失败：', 'Search failed: ') + errorText, 'pj-sr-error')]);
    return;
  }
  const notices = [];
  if (resultsOwner?.nativeUnavailable) notices.push(statusLine(nativeHistoryWarning()));
  if (resultsOwner?.incomplete) notices.push(statusLine(uiText('部分会话未能完整搜索。', 'Some sessions could not be fully searched.')));
  if (!results.length) {
    const empty = notices.length
      ? uiText('在可搜索的会话中未找到匹配', 'No matches in searchable sessions')
      : uiText('没有找到相关会话', 'No matching sessions');
    render([statusLine(empty), ...notices]);
    return;
  }

  const existing = new Map([...container.querySelectorAll(':scope > .pj-sr')].map(box => [box.dataset.rowKey, box]));
  const n = results.reduce((a, r) => a + ((r.matches || []).length || 0), 0);
  const rows = [statusLine(`找到 ${results.length} 个会话、${n} 处命中`), ...notices];
  for (const r of results) {
    const key = r.locator?.conversationId || r.id;
    rows.push(updateResult(existing.get(key) || node('div', 'pj-sr'), r, onPick));
  }
  render(rows);
}
