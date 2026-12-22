import { createIcon } from './ui/icons.js';
import { createFileIcon } from './ui/file-icons.js';
import { createBadge } from './ui/primitives.js';
import { iconButton } from './files-layout.js';
import { pathKey } from './files-state.js';

const DIRECTORY_LIMIT_NOTICE = '目录仅显示部分条目，可按文件名或路径搜索。';
const SEARCH_LIMIT = 100;
const ENTRY_LIMIT = 4000;
const node = (tag, cls, text) => {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (text !== undefined) element.textContent = text;
  return element;
};
const safePath = (path) => typeof path === 'string' && path.length <= 4096 && !/[\x00-\x1f]/.test(path)
  && !/^(?:[\\/]|[a-z]:)/i.test(path) && !path.split(/[\\/]/).includes('..');
const normalize = (entries, budget) => (Array.isArray(entries) ? entries : []).slice(0, budget)
  .filter((entry) => safePath(entry?.path) && ['dir', 'file', 'symlink'].includes(entry.type))
  .map((entry) => ({ name: String(entry.name || entry.path.split('/').pop()).slice(0, 512),
    path: entry.path, type: entry.type, bytes: Number.isFinite(entry.bytes) ? entry.bytes : null }));

/* Workspace-only, directory-at-a-time tree. Search is a bounded server query,
 * never a recursive renderer walk, and never uses external grants. */
export function createFilesTree(sidebar, { transport, getIdentity, isCurrent, state = {}, onOpen, onRoot = () => {}, onChange = () => {} }) {
  let alive = true;
  let workspace = null;
  let roots = [];
  let dirs = new Map();
  let selected = state.selected || null;
  let focused = selected;
  let hidden = state.hidden === true;
  let status = 'loading';
  let epoch = 0;
  let rootSequence = 0;
  let revealSequence = 0;
  let rootPromise = null;
  let querySequence = 0;
  let searchTimer = null;
  let searchAbort = null;
  let searchRows = null;
  let searchMessage = '';
  let directoryNotice = false;
  let refreshingExpanded = [];
  let rootAbort = null;
  let recheckFlight = null;
  let waitingRecheck = null;
  let revealing = 0;
  function cancelRecheck(keep = false) {
    const flight = recheckFlight;
    recheckFlight = null;
    waitingRecheck = keep ? waitingRecheck || flight?.intent || null : null;
    flight?.controller.abort();
  }
  function pauseRecheck() { cancelRecheck(true); }
  /* Scroll intent is remembered apart from the DOM value. Replacing the tree
   * content with the loading placeholder shrinks the scroller and the browser
   * clamps scrollTop to 0 *before* any data arrives; reading the DOM back would
   * therefore treat a refresh as "the user is at the top". Scroll events are
   * ignored only while that restore is in progress (the placeholder can shrink
   * under the cursor). After it completes, every event is a real position —
   * including one the user caused just before a re-render, whose asynchronous
   * event may arrive after the re-render wrote the same value back. Suppressing
   * those by value equality would silently drop the user's gesture. */
  let scrollIntent = Number(state.scrollTop) || 0;
  let restoring = false;
  /* Directories the user collapsed during the current deferred history restore.
   * The restore loop must not re-expand an ancestor it is still walking through. */
  let userCollapsed = new Set();
  /* Fields the user explicitly changed since this tree was installed. A boolean
   * preference like `hidden` cannot merge by value alone — `false` is both the
   * untouched default and a deliberate user choice — so the merge that adopts a
   * settled session snapshot needs to know which fields carry real user intent
   * and which are still the install-time default. Only genuine user gestures mark
   * a field touched; restoring a snapshot or programmatic reveal/expand does not. */
  const touched = new Set();
  const pending = new Set();
  const equal = (a, b) => pathKey(a || '', getIdentity().cwd) === pathKey(b || '', getIdentity().cwd);
  const current = (run = epoch) => alive && isCurrent() && run === epoch;
  const controls = node('div', 'files-tree-controls');
  const searchWrap = node('div', 'files-tree-search');
  const search = node('input', 'ds-input files-search-input');
  search.type = 'search';
  search.maxLength = 200;
  search.placeholder = '文件名或路径';
  search.title = '按文件名或路径查找，不搜索文件内容。';
  search.setAttribute('aria-description', search.title);
  search.setAttribute('aria-label', '按文件名或路径搜索项目');
  searchWrap.append(createIcon('search'), search);
  const refresh = iconButton('刷新文件树', 'refresh');
  refresh.classList.add('files-refresh');
  const hiddenToggle = iconButton('显示隐藏项', 'eye');
  hiddenToggle.classList.add('files-hidden-toggle');
  hiddenToggle.setAttribute('aria-pressed', String(hidden));
  const collapse = iconButton('全部折叠', 'minus');
  collapse.classList.add('files-collapse-all');
  controls.append(searchWrap, collapse, hiddenToggle, refresh);
  const message = node('p', 'files-message');
  message.hidden = true;
  const tree = node('div', 'files-tree rp-scroll');
  tree.setAttribute('role', 'tree');
  tree.setAttribute('aria-label', '项目文件');
  sidebar.append(controls, message, tree);

  function setMessage(text, error = false) {
    message.textContent = text || '';
    directoryNotice = text === DIRECTORY_LIMIT_NOTICE;
    message.hidden = !text || (directoryNotice && searchRows !== null);
    message.setAttribute('role', error ? 'alert' : 'status');
    if (error) message.dataset.tone = 'error'; else delete message.dataset.tone;
  }
  function visibleRows() { return [...tree.querySelectorAll('.files-entry')]; }
  function writeScroll(value) { tree.scrollTop = value; }
  /* Expanded directories that are actually reachable from the root. A child
   * left expanded under a folder the user collapsed is not visible state and
   * must not be replayed by a refresh; otherwise the union of `expanded` would
   * silently reopen the collapsed ancestor. */
  function expandedState() {
    const union = new Set([...refreshingExpanded, ...[...dirs].filter(([, dir]) => dir.expanded).map(([path]) => path)]);
    for (const path of [...union]) {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) {
        const dir = dirs.get(parts.slice(0, i).join('/'));
        if (dir && !dir.expanded) { union.delete(path); break; }
      }
    }
    return [...union].slice(0, 96);
  }
  function focusPath(path) {
    focused = path;
    for (const row of visibleRows()) row.tabIndex = equal(row.dataset.filePath, path) ? 0 : -1;
    visibleRows().find((row) => equal(row.dataset.filePath, path))?.focus();
  }
  function render() {
    const oldScroll = tree.scrollTop;
    const hadFocus = tree.contains(document.activeElement);
    if (directoryNotice) message.hidden = searchRows !== null;
    collapse.hidden = searchRows !== null || !roots.some(entry => entry.type === 'dir');
    collapse.disabled = status === 'loading' || !expandedState().length;
    tree.replaceChildren();
    tree.setAttribute('aria-busy', String(status === 'loading' || searchMessage === '正在搜索…'));
    if (searchRows !== null) {
      if (searchMessage) {
        const statusLine = node('div', 'files-tree-status', searchMessage);
        statusLine.setAttribute('role', 'status'); tree.append(statusLine);
      }
      for (const entry of searchRows) tree.append(entryRow(entry, 0, true));
    } else if (status === 'loading') tree.append(node('div', 'files-tree-status', '正在读取项目文件…'));
    else if (status === 'no-project') tree.append(node('div', 'files-tree-status', '还没有打开项目。'));
    else if (status === 'empty') tree.append(node('div', 'files-tree-status', '这个目录没有可显示的文件。'));
    else if (status !== 'error') {
      const visit = (entries, depth) => {
        for (const entry of entries) {
          tree.append(entryRow(entry, depth));
          const dir = dirs.get(entry.path);
          if (entry.type !== 'dir' || !dir?.expanded) continue;
          if (dir.loading) tree.append(node('div', 'files-tree-status files-tree-indent', '读取中…'));
          else if (dir.error) {
            const retry = node('button', 'btn ghost tiny files-dir-retry', '读取失败，重试');
            retry.title = dir.error;
            retry.onclick = () => void loadDirectory(entry, dir);
            tree.append(retry);
          } else visit(dir.entries, depth + 1);
        }
      };
      visit(roots, 0);
    }
    const rows = visibleRows();
    let stop = rows.find((row) => equal(row.dataset.filePath, focused)) || rows.find((row) => equal(row.dataset.filePath, selected)) || rows[0];
    if (stop) {
      focused = stop.dataset.filePath;
      stop.tabIndex = 0;
      if (hadFocus) stop.focus({ preventScroll: true });
    } else if (hadFocus) search.focus({ preventScroll: true });
    writeScroll(oldScroll);
  }
  function entryRow(entry, depth, result = false) {
    const row = node('button', 'files-entry');
    row.type = 'button';
    row.tabIndex = -1;
    row.dataset.filePath = entry.path;
    row.style.setProperty('--files-depth', depth);
    row.title = entry.path;
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', String(depth + 1));
    row.setAttribute('aria-selected', String(equal(entry.path, selected)));
    row.onfocus = () => { focused = entry.path; for (const item of visibleRows()) item.tabIndex = item === row ? 0 : -1; };
    if (entry.type === 'dir') {
      row.classList.add('files-entry-dir');
      row.setAttribute('aria-expanded', String(Boolean(dirs.get(entry.path)?.expanded)));
      row.append(createIcon(dirs.get(entry.path)?.expanded ? 'chevronDown' : 'chevronRight', { className: 'files-entry-chev' }));
      row.onclick = () => void toggleDirectory(entry);
    } else {
      row.classList.add('files-entry-file');
      row.setAttribute('aria-current', equal(entry.path, selected) ? 'page' : 'false');
      row.append(createFileIcon(document, entry.path, 'files-entry-mark file-kind-icon'));
      row.onclick = () => { focused = entry.path; onOpen(entry); };
    }
    row.append(node('span', 'files-entry-name', result ? entry.path : entry.name));
    if (entry.type === 'symlink') row.append(createBadge({ text: '符号链接' }));
    return row;
  }
  tree.onkeydown = (event) => {
    const row = event.target.closest('.files-entry');
    if (!row) return;
    const rows = visibleRows();
    const index = rows.indexOf(row);
    let next = null;
    if (event.key === 'ArrowDown') next = rows[Math.min(index + 1, rows.length - 1)];
    else if (event.key === 'ArrowUp') next = rows[Math.max(0, index - 1)];
    else if (event.key === 'Home') next = rows[0];
    else if (event.key === 'End') next = rows.at(-1);
    else if (event.key === 'ArrowRight') {
      if (row.hasAttribute('aria-expanded')) {
        if (row.getAttribute('aria-expanded') === 'false') row.click();
        else if (Number(rows[index + 1]?.getAttribute('aria-level')) > Number(row.getAttribute('aria-level'))) next = rows[index + 1];
      }
    } else if (event.key === 'ArrowLeft') {
      if (row.getAttribute('aria-expanded') === 'true') row.click();
      else {
        const parts = row.dataset.filePath.split('/'); parts.pop();
        next = rows.find((item) => equal(item.dataset.filePath, parts.join('/')));
      }
    } else if (event.key === 'Enter' || event.key === ' ') row.click();
    else return;
    event.preventDefault();
    if (next) { focusPath(next.dataset.filePath); next.scrollIntoView?.({ block: 'nearest' }); }
  };
  function directoryState(path) {
    let dir = dirs.get(path);
    if (!dir && dirs.size < 128) { dir = { expanded: false, loaded: false, loading: false, entries: [], request: 0 }; dirs.set(path, dir); }
    return dir;
  }
  function entryBudget() { return Math.max(0, ENTRY_LIMIT - roots.length - [...dirs.values()].reduce((sum, dir) => sum + dir.entries.length, 0)); }
  async function loadDirectory(entry, dir) {
    if (!dir || !workspace) return false;
    if (dir.promise) return dir.promise;
    pauseRecheck();
    const run = epoch;
    const request = ++dir.request;
    const controller = new AbortController(); pending.add(controller);
    dir.loading = true; dir.error = ''; render();
    dir.promise = (async () => {
      let result;
      try { result = await transport.list(entry.path, { workspace, generation: workspace.generation, hidden, conversationId: getIdentity().conversationId, signal: controller.signal }); }
      catch { result = { ok: false }; }
      pending.delete(controller);
      try {
        if (!current(run) || dirs.get(entry.path) !== dir || request !== dir.request) return false;
        dir.loading = false; dir.promise = null;
        if (!result?.ok || (workspace && result.workspace?.id !== workspace.id)) {
          dir.error = '无法读取目录，请重试。'; render(); return false;
        }
        dir.entries = normalize(result.entries, entryBudget());
        dir.loaded = true;
        if (result.truncated || entryBudget() === 0) setMessage(DIRECTORY_LIMIT_NOTICE);
        render(); onChange(); return true;
      } finally { resumeRecheck(); }
    })();
    return dir.promise;
  }
  async function toggleDirectory(entry) {
    pauseRecheck();
    const dir = directoryState(entry.path);
    if (!dir) { setMessage('已达文件树缓存上限，请刷新。'); resumeRecheck(); return; }
    touched.add('expanded');
    dir.expanded = !dir.expanded;
    if (dir.expanded) userCollapsed.delete(entry.path);
    else {
      // A collapse is the user's final word for this restore pass: the deferred
      // expansion loop must not walk through this directory again, and the
      // pending expansion list must stop reporting it as expanded.
      userCollapsed.add(entry.path);
      refreshingExpanded = refreshingExpanded.filter((path) => path !== entry.path && !path.startsWith(entry.path + '/'));
    }
    focused = entry.path;
    render(); onChange();
    if (dir.expanded && !dir.loaded) await loadDirectory(entry, dir);
    resumeRecheck();
  }
  async function expandPath(path, { targetIsDirectory = false, run = epoch, skipCollapsed = false } = {}) {
    let entries = roots;
    const parts = path.replace(/\\/g, '/').split('/');
    const count = Math.min(parts.length - (targetIsDirectory ? 0 : 1), 32);
    for (let i = 0; i < count; i++) {
      if (!current(run)) return;
      const prefix = parts.slice(0, i + 1).join('/');
      const entry = entries.find((item) => item.type === 'dir' && equal(item.path, prefix));
      if (!entry) return;
      const dir = directoryState(entry.path);
      if (!dir) return;
      if (skipCollapsed && userCollapsed.has(entry.path)) return;
      dir.expanded = true;
      if (!dir.loaded && !await loadDirectory(entry, dir)) return;
      if (!current(run)) return;
      entries = dir.entries;
    }
  }
  async function reveal(path) {
    if (!safePath(path)) return;
    pauseRecheck();
    selected = path;
    const reveal = ++revealSequence;
    revealing = reveal;
    try {
      if (path.split(/[\\/]/).some((part) => part.startsWith('.')) && !hidden) {
        hidden = true; hiddenToggle.setAttribute('aria-pressed', 'true'); await loadRoot();
      } else if (rootPromise) await rootPromise;
      const run = epoch;
      if (!current(run) || reveal !== revealSequence) return;
      await expandPath(path, { run });
      if (!current(run) || reveal !== revealSequence || !equal(path, selected)) return;
      render();
      visibleRows().find((row) => equal(row.dataset.filePath, path))?.scrollIntoView?.({ block: 'nearest' });
      onChange();
    } finally {
      if (revealing === reveal) { revealing = 0; resumeRecheck(); }
    }
  }

  function cancelSearch() {
    clearTimeout(searchTimer); searchTimer = null;
    searchAbort?.abort(); searchAbort = null; querySequence++;
  }
  async function runSearch({ parentSignal, visible = () => true } = {}) {
    cancelSearch();
    const q = search.value.trim().slice(0, 200);
    if (!q) { searchRows = null; searchMessage = ''; render(); return; }
    const background = !!parentSignal && searchRows !== null;
    // Revalidation keeps settled results interactable until a complete, owned
    // response is ready. An empty loading screen would drop the focused row.
    if (!background) { searchRows = []; searchMessage = '正在搜索…'; render(); }
    if (!workspace || typeof transport.search !== 'function') { searchMessage = '搜索暂不可用。'; render(); return; }
    const sequence = querySequence;
    const run = epoch;
    const owner = getIdentity();
    const controller = new AbortController(); searchAbort = controller;
    const abort = () => {
      controller.abort();
      if (searchAbort === controller) searchAbort = null;
    };
    parentSignal?.addEventListener('abort', abort, { once: true });
    let result;
    try { result = await transport.search(q, owner.conversationId, { workspace, generation: workspace.generation, hidden, signal: controller.signal }); }
    catch { result = { ok: false }; }
    finally { parentSignal?.removeEventListener('abort', abort); }
    if (!current(run) || sequence !== querySequence || controller.signal.aborted) return;
    searchAbort = null;
    if (!visible()) return;
    const matches = result?.matches || result?.entries;
    if (!result?.ok || !Array.isArray(matches) || (result.workspace && result.workspace.id !== workspace.id)
        || (background && (result.workspace?.id !== workspace.id || result.workspace.generation !== workspace.generation))) {
      if (background) searchMessage = '未能更新搜索，仍显示上次结果。';
      else { searchRows = []; searchMessage = '搜索失败，请重试。'; }
    } else if (background && result.truncated) {
      searchMessage = '更新时只搜索了部分路径，仍显示上次结果。';
    } else {
      searchRows = normalize(matches.slice(0, SEARCH_LIMIT).map((item) => typeof item === 'string' ? { path: item, type: 'file' } : item), SEARCH_LIMIT);
      const count = searchRows.length;
      if (count === SEARCH_LIMIT && (result.moreMatches === true || matches.length > SEARCH_LIMIT)) {
        searchMessage = `结果较多，仅显示前 ${count} 项。`;
      } else if (result.truncated || matches.length > count) {
        searchMessage = count ? `仅搜索了部分路径，找到 ${count} 项。` : '仅搜索了部分路径，暂未找到匹配项。';
      } else searchMessage = count ? '' : '没有匹配的文件名或路径。';
    }
    render();
  }
  search.oninput = () => { cancelSearch(); searchTimer = setTimeout(() => { searchTimer = null; void runSearch(); }, 180); };
  search.onkeydown = (event) => {
    if (event.key === 'Escape' && search.value) { event.preventDefault(); event.stopPropagation(); search.value = ''; cancelSearch(); searchRows = null; searchMessage = ''; render(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); visibleRows()[0]?.focus(); }
    else if (event.key === 'Enter') { event.preventDefault(); void runSearch(); }
  };
  // Background refresh reads only the existing workspace and its reachable
  // expanded directories. Do not run loadRoot:
  // its error and owner-change paths can tear down a perfectly valid editor.
  function recheck(stillVisible, { refreshSearch = true } = {}) {
    if (!alive) return;
    // Periodic probes never queue behind a slow read. An explicit change
    // after dispatch must observe a new snapshot, even if this read fails.
    if (recheckFlight && !refreshSearch) return;
    // Coalesce events while a drawer or folder is busy. Visibility and the
    // operation's own completion wake the same epoch.
    if (!waitingRecheck) {
      const { cwd, conversationId } = getIdentity();
      waitingRecheck = { run: epoch, cwd, conversationId, workspace, stillVisible, refreshSearch };
    } else if (refreshSearch) waitingRecheck.refreshSearch = true;
    if (!recheckFlight && !waitingRecheck.scheduled) {
      waitingRecheck.scheduled = true;
      queueMicrotask(() => {
        if (waitingRecheck) waitingRecheck.scheduled = false;
        resumeRecheck();
      });
    }
  }
  function resumeRecheck() {
    if (!waitingRecheck || recheckFlight) return;
    const intent = waitingRecheck;
    const { cwd, conversationId } = getIdentity();
    const owned = current(intent.run) && intent.cwd === cwd && intent.conversationId === conversationId
      && (!intent.workspace || (workspace?.id === intent.workspace.id && workspace?.generation === intent.workspace.generation));
    if (!owned) { waitingRecheck = null; return; }
    if (restoring || revealing || pending.size || !intent.stillVisible()) return;
    waitingRecheck = null;
    if (!workspace?.id || workspace.generation == null) return;
    const controller = new AbortController();
    const flight = recheckFlight = { intent, controller };
    void runRecheck(flight, workspace);
  }
  async function runRecheck(flight, token) {
    const { intent, controller } = flight;
    const query = querySequence;
    const valid = () => current(intent.run) && recheckFlight === flight && !controller.signal.aborted
      && intent.stillVisible() && workspace === token && intent.conversationId === getIdentity().conversationId
      && intent.cwd === getIdentity().cwd;
    const options = { workspace: token, generation: token.generation, hidden,
      conversationId: intent.conversationId, signal: controller.signal };
    const queue = [''];
    const next = new Map();
    let budget = ENTRY_LIMIT, truncated = false, changed = false;
    try {
      // The queue can never exceed the directory cache. A removed folder, a
      // replacement link or a collapsed subtree cannot authorize another read.
      for (const path of queue) {
        if (!valid()) return;
        const result = await transport.list(path, options);
        if (!valid() || !result?.ok || !Array.isArray(result.entries)
          || result.workspace?.id !== token.id || result.workspace.generation !== token.generation) return;
        const entries = normalize(result.entries, budget);
        const previous = path ? dirs.get(path).entries : roots;
        changed ||= previous.length !== entries.length || entries.some((entry, i) => {
          const old = previous[i];
          return entry.path !== old.path || entry.type !== old.type || entry.name !== old.name || entry.bytes !== old.bytes;
        });
        truncated ||= Boolean(result.truncated) || result.entries.length > budget;
        budget -= entries.length;
        next.set(path, entries);
        for (const entry of entries) {
          if (entry.type === 'dir' && dirs.get(entry.path)?.expanded && !queue.includes(entry.path)) queue.push(entry.path);
        }
      }
      // One synchronous publication; no partial tree and no preview remount.
      roots = next.get('');
      status = roots.length ? 'success' : 'empty';
      for (const [path, dir] of dirs) {
        if (!next.has(path)) { dirs.delete(path); continue; }
        changed ||= Boolean(dir.error);
        Object.assign(dir, { entries: next.get(path), loaded: true, error: '' });
      }
      setMessage(truncated ? DIRECTORY_LIMIT_NOTICE : '');
      if (changed) { if (searchRows === null) render(); onChange(); }
      if ((intent.refreshSearch || changed) && query === querySequence && search.value.trim() && !searchTimer && !searchAbort) {
        await runSearch({ parentSignal: controller.signal, visible: valid });
      }
    } catch { /* Retain the last good snapshot on transient failures. */ }
    finally {
      if (recheckFlight === flight) {
        recheckFlight = null;
        resumeRecheck();
      }
    }
  }
  function loadRoot({ reopening = false } = {}) {
    cancelRecheck();
    const pendingExpansion = [...new Set([...expandedState(), ...(Array.isArray(state.expanded) ? state.expanded : [])])].slice(0, 96);
    refreshingExpanded = pendingExpansion;
    state = {};
    const oldScroll = tree.scrollTop;
    /* A refresh starts while the real tree is on screen: keep exactly what the
     * user is looking at. When a second refresh interrupts loading, the DOM is
     * the placeholder and `scrollIntent` already holds the last real position. */
    if (status !== 'loading') scrollIntent = oldScroll;
    userCollapsed = new Set();
    const run = ++epoch;
    const request = ++rootSequence;
    cancelSearch(); rootAbort?.abort();
    for (const controller of pending) controller.abort(); pending.clear();
    rootAbort = new AbortController();
    dirs = new Map(); status = 'loading'; searchRows = null; setMessage(''); restoring = true; render();
    rootPromise = (async () => {
      try {
        let result;
        try { result = await transport.list('', { hidden, conversationId: getIdentity().conversationId, signal: rootAbort.signal }); }
        catch { result = { ok: false }; }
        if (!current(run) || request !== rootSequence) return null;
        const previous = workspace;
        workspace = result?.ok ? result.workspace || null : null;
        roots = result?.ok ? normalize(result.entries, ENTRY_LIMIT) : [];
        status = result?.noProject === true ? 'no-project' : !result?.ok ? 'error' : roots.length ? 'success' : 'empty';
        if (status === 'error') setMessage('无法读取项目文件，请刷新后重试。', true);
        else if (result?.truncated) setMessage(DIRECTORY_LIMIT_NOTICE);
        render();
        onRoot({ status, workspace, previous, reopening });
        if (!current(run)) return null;
        for (const path of pendingExpansion.sort((a, b) => a.split('/').length - b.split('/').length)) {
          await expandPath(path, { targetIsDirectory: true, run, skipCollapsed: true });
          if (!current(run)) return null;
        }
        if (status !== 'error') refreshingExpanded = [];
        render(); writeScroll(scrollIntent);
        if (search.value.trim()) void runSearch();
        return workspace;
      } finally {
        // Only the run that still owns the tree may end its restore window; a
        // superseded run must not re-enable scroll capture for its successor.
        if (run === epoch) { restoring = false; resumeRecheck(); }
      }
    })();
    return rootPromise;
  }
  collapse.onclick = () => {
    pauseRecheck();
    // Retire cached owners before a pending folder read or reveal can reopen
    // the branch. A delayed history merge must also respect this gesture.
    revealSequence++; revealing = 0;
    for (const entry of roots) if (entry.type === 'dir') userCollapsed.add(entry.path);
    for (const controller of pending) controller.abort();
    pending.clear(); dirs.clear(); refreshingExpanded = [];
    touched.add('expanded'); touched.add('scrollTop');
    focused = roots[0]?.path || null; scrollIntent = 0;
    render(); writeScroll(0);
    if (focused) focusPath(focused);
    onChange(); resumeRecheck();
  };
  refresh.onclick = () => { document.dispatchEvent(new window.CustomEvent('pi-gui:files-refresh')); void loadRoot(); };
  hiddenToggle.onclick = () => { touched.add('hidden'); hidden = !hidden; hiddenToggle.setAttribute('aria-pressed', String(hidden)); onChange(); void loadRoot(); };
  // Scrolling is a user gesture on navigation ephemera; marking it touched keeps
  // a settle from rolling the user's position back to a stale snapshot. Only the
  // refresh restore window is exempt — there the DOM position is our own
  // placeholder clamp, not a gesture.
  tree.addEventListener('scroll', () => {
    if (restoring) return;
    scrollIntent = tree.scrollTop;
    touched.add('scrollTop');
    onChange();
  }, { passive: true });
  return {
    tree, search, refresh, hiddenToggle, loadRoot, reveal, recheck, resumeRecheck, pauseRecheck,
    get workspace() { return workspace; },
    get ready() { return rootPromise; },
    select(path, { user = false } = {}) { if (user) touched.add('selected'); selected = path; render(); },
    getState: () => ({ selected, hidden, expanded: expandedState(), scrollTop: scrollIntent, touched: [...touched] }),
    dispose() { alive = false; epoch++; cancelRecheck(); rootAbort?.abort(); cancelSearch(); for (const controller of pending) controller.abort(); pending.clear(); dirs.clear(); roots = []; },
  };
}
