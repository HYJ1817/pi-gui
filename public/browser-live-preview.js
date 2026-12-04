import { runtimeStore, onRuntimeChange } from './runtime-state.js';
import { iconMarkup } from './ui/icons.js';

const SCOPE_FIELDS = ['backendInstance', 'runtimeId', 'runtimeGeneration', 'projectId', 'workspaceId', 'workspaceEpoch', 'conversationId'];
const operationLabels = { open: '正在打开网页', navigate: '正在打开网页', snapshot: '正在读取页面', screenshot: '正在查看页面',
  click: '正在点击', fill: '正在输入', press: '正在操作', back: '正在返回', forward: '正在前进', reload: '正在刷新',
  create_tab: '正在打开标签页', switch_tab: '正在切换标签页', close_tab: '正在关闭标签页',
  scroll: '正在滚动', wait: '正在等待页面', hover: '正在查看页面', drag: '正在拖动', key: '正在操作',
  upload: '等待文件选择', download: '等待保存位置', dialog: '等待确认' };
const scopeOf = owner => owner && Object.fromEntries([...SCOPE_FIELDS, 'sessionId'].filter(key => owner[key] != null).map(key => [key, owner[key]]));
const sameScope = (scope, owner) => Boolean(scope && owner && SCOPE_FIELDS.every(key => typeof scope[key] === 'string'
  && scope[key].length > 0 && scope[key] === owner[key]) && (scope.sessionId == null || scope.sessionId === owner.sessionId));
const ownerKey = owner => JSON.stringify(scopeOf(owner));
const running = record => Boolean(record?.owner && record.item?.lifecycle === 'ready' && !record.item.error
  && (record.settled === false || record.settledAt == null && ['running', 'stopping'].includes(record.item.activity)));

async function decodeJpeg(frame, { signal } = {}) {
  const bytes = Uint8Array.from(atob(frame.data), char => char.charCodeAt(0));
  const src = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
  const image = new Image();
  let released = false;
  const dispose = () => { if (!released) { released = true; URL.revokeObjectURL(src); } };
  const abort = () => { image.src = ''; dispose(); };
  signal?.addEventListener('abort', abort, { once: true });
  image.src = src;
  let timer;
  try {
    if (signal?.aborted) throw Error('cancelled');
    // Leave time for the renderer to acknowledge a stuck image before the
    // host's five-second receipt deadline closes the entire subscription.
    await Promise.race([image.decode(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('preview_decode_timeout')), 1500);
    })]);
    if (signal?.aborted) throw Error('cancelled');
  } catch (error) { abort(); throw error; }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  return { src, dispose };
}

/** Browser metadata and decoded frames are view state. Run/owner/lifecycle facts
 * always come from the supplied, already validated Runtime Store. No polling,
 * historical tool replay, native view creation, or browser control lives here. */
export function createBrowserLivePreview({ getHost, onExpand, store = runtimeStore, subscribe = onRuntimeChange,
  api = window.piGuiDesktop?.runtimeBrowser, decodeFrame = decodeJpeg } = {}) {
  const document = getHost?.()?.ownerDocument || window.document;
  const make = (tag, className, text) => { const node = document.createElement(tag); node.className = className;
    if (text !== undefined) node.textContent = text; return node; };
  const element = make('section', 'browser-live-preview'); element.hidden = true;
  element.setAttribute('aria-label', '浏览活动');
  const head = make('div', 'browser-live-preview-head');
  const badge = make('span', 'browser-live-preview-icon'); badge.innerHTML = iconMarkup('globe');
  const details = make('div', 'browser-live-preview-details');
  const title = make('span', 'browser-live-preview-title');
  const site = make('span', 'browser-live-preview-site'); details.append(title, site);
  const button = (label, icon, attribute) => { const node = make('button', 'btn ghost micro'); node.type = 'button';
    node.setAttribute('aria-label', label); node.title = label; node.setAttribute(attribute, ''); node.innerHTML = iconMarkup(icon); return node; };
  const expand = button('展开浏览器', 'external', 'data-browser-preview-expand');
  const collapse = button('收起浏览预览', 'chevronDown', 'data-browser-preview-collapse');
  head.append(badge, details, expand, collapse);
  const viewport = make('div', 'browser-live-preview-viewport');
  const image = make('img', 'browser-live-preview-frame'); image.alt = '浏览器实时画面'; image.hidden = true;
  const empty = make('span', 'browser-live-preview-placeholder', '等待页面画面…'); viewport.append(image, empty);
  const footer = make('div', 'browser-live-preview-footer');
  const status = make('span', 'browser-live-preview-status'); status.setAttribute('role', 'status');
  const take = make('button', 'btn ghost micro', '接管'); take.type = 'button'; take.setAttribute('data-browser-preview-take-control', '');
  footer.append(status, take); element.append(head, viewport, footer);

  const entries = new Map(), knownSubscriptions = new Map();
  let id = null, visible = false, history = false, alive = true, stream = null, queued = null, decoding = null;
  let preferences = { livePreviewAutoShow: true, livePreviewDefaultExpanded: true, livePreviewSize: 'medium',
    livePreviewRetainLastFrame: true, livePreviewReopen: 'next-task' };
  let preferencesReady = !api?.preferences, preferencesRevision = 0;
  const current = () => entries.get(id);
  const validEntry = entry => entry && sameScope(entry.scope, store.get(entry.scope.conversationId)?.owner);
  function entryFor(conversationId) {
    const record = store.get(conversationId);
    if (!record?.owner || !SCOPE_FIELDS.every(key => typeof record.owner[key] === 'string' && record.owner[key])) return null;
    let entry = entries.get(conversationId);
    if (entry && entry.key !== ownerKey(record.owner)) { retire(entry); entry = null; }
    if (!entry) {
      entry = { scope: scopeOf(record.owner), key: ownerKey(record.owner), revision: -1, used: false, browsing: false,
        preview: null, tab: null, frame: null, collapsed: !preferences.livePreviewDefaultExpanded, userCollapsed: null,
        taskActive: running(record), focusRevision: 0, error: '', statusSerial: 0 };
      entries.set(conversationId, entry);
    }
    return entry;
  }
  function call(name, ...args) {
    try { return Promise.resolve(api?.[name]?.(...args)).catch(() => null); }
    catch { return Promise.resolve(null); }
  }
  function ack(item) {
    if (!item || item.acked) return;
    item.acked = true;
    void call('ackPreview', item.scope, item.frame.subscriptionId, item.frame.sequence);
  }
  function stopStream() {
    const prior = stream; stream = null;
    if (queued) { ack(queued); queued = null; }
    if (!prior) return;
    prior.cancelled = true;
    if (decoding?.request === prior) { decoding.abort?.abort(); ack(decoding); }
    if (prior.early) { ack(prior.early); prior.early = null; }
    if (prior.subscriptionId) void call('unsubscribePreview', prior.scope, prior.subscriptionId);
  }
  function retire(entry) {
    clearFrame(entry);
    entries.delete(entry.scope.conversationId);
  }
  function clearFrame(entry) {
    if (stream?.entry === entry) stopStream();
    entry.frame?.dispose?.(); entry.frame = null;
  }
  function updateTab(entry, tabId, tabs) {
    const tab = tabs?.find(tab => tab.id === tabId);
    const previous = entry.tab;
    if (previous && (previous.id !== tabId || tab && tab.documentGeneration !== previous.documentGeneration)) clearFrame(entry);
    if (stream?.entry === entry && stream.stale && previous?.loading && tab?.loading === false) stopStream();
    entry.tab = tab ? { ...tab } : previous?.id === tabId ? { ...previous, open: false } : null;
  }
  function wanted(entry) {
    return alive && preferencesReady && preferences.livePreviewAutoShow && visible && !history && !document.hidden && validEntry(entry) && entry === current()
      && entry.used && entry.browsing && running(store.get(id)) && !entry.collapsed && entry.tab?.open !== false
      && typeof entry.preview?.tabId === 'string' && entry.preview.tabId === entry.tab?.id
      && entry.tab?.control !== 'user' && entry.agent?.enabled !== false;
  }
  function requestStream(entry, retriedStale = false) {
    if (!wanted(entry)) { if (stream) stopStream(); return; }
    const tabId = entry.preview?.tabId;
    if (stream?.entry === entry && stream.tabId === tabId) return;
    stopStream();
    if (!api?.subscribePreview || !api?.onPreviewFrame) { entry.error = '实时预览不可用'; return; }
    const request = { entry, scope: { ...entry.scope }, tabId, sequence: -1, early: null, focusRevision: entry.focusRevision };
    stream = request; entry.error = '';
    void call('subscribePreview', request.scope, tabId).then(result => {
      if (result?.ok && typeof result.subscriptionId === 'string') {
        knownSubscriptions.set(result.subscriptionId, request.scope);
        while (knownSubscriptions.size > 32) knownSubscriptions.delete(knownSubscriptions.keys().next().value);
      }
      if (request.cancelled || stream !== request || !wanted(entry) || result?.ok && result.tabId !== tabId) {
        if (result?.ok && result.subscriptionId) void call('unsubscribePreview', request.scope, result.subscriptionId);
        if (request.early) ack(request.early);
        if (stream === request) stream = null;
        return;
      }
      if (!result?.ok || !result.subscriptionId) {
        request.stale = result?.code === 'stale_preview' || result?.code === 'stale_browser_generation';
        if (request.stale && !retriedStale) { stopStream(); requestStream(entry, true); return; }
        request.waitingForFocus = result?.code === 'not_focused';
        entry.error = '实时预览不可用'; request.failed = true;
        if (request.early) { ack(request.early); request.early = null; }
        if (resumeAfterFocus(request)) return;
      } else {
        request.subscriptionId = result.subscriptionId;
        const terminal = request.earlyTerminal; request.earlyTerminal = null;
        if (terminal?.subscriptionId === request.subscriptionId) { receiveFrame(terminal); return; }
        if (request.early) { const item = request.early; request.early = null;
          if (item.frame.subscriptionId === request.subscriptionId) enqueue(item, request); else ack(item); }
      }
      render();
    });
  }
  function resumeAfterFocus(request) {
    // A focus event and an invoke reply travel on separate IPC channels. A
    // matching confirmation renews only a refused lease, once per event, even
    // when the confirmation arrived before that refusal. Redraws never retry.
    if (stream !== request || !request.waitingForFocus || request.entry.focusRevision <= request.focusRevision
      || !wanted(request.entry)) return false;
    stopStream(); requestStream(request.entry); return true;
  }
  function acceptTabs(frame, fromStatus = false) {
    const entry = entryFor(frame?.scope?.conversationId);
    if (!entry || !sameScope(frame.scope, store.get(entry.scope.conversationId)?.owner)) return;
    const state = frame.state, preview = state?.preview;
    if (Number.isSafeInteger(state?.revision)) {
      if (state.revision < (entry.snapshotRevision ?? -1)) return;
      entry.snapshotRevision = state.revision;
    }
    if (!preview || !Number.isSafeInteger(preview.revision) || preview.revision < entry.revision) return;
    if (preview.revision === entry.revision) {
      // Navigation/title/loading/manual control can change between operations.
      // The activity revision does not suppress its own current Tab metadata.
      if (entry.used) {
        updateTab(entry, entry.preview?.tabId, state.tabs);
        if (entry === current()) { render(); requestStream(entry); }
      }
      return;
    }
    entry.revision = preview.revision;
    const record = store.get(entry.scope.conversationId);
    const active = running(record);
    if (preview.state === 'running' && active) entry.activityId = preview.activityId;
    // A status read may include a completed activity from a previous task.
    // Only an observed start (or its own terminal event) can activate a card.
    const observed = active && (preview.state === 'running' || entry.activityId === preview.activityId
      || !fromStatus && entry.browsing);
    if (!observed && !entry.used) return;
    updateTab(entry, preview.tabId, state.tabs);
    if (observed) entry.browsing = true;
    entry.preview = { ...preview };
    if (entry.tab && entry.tab.open !== false && observed) entry.used = true;
    if (entry === current()) { render(); requestStream(entry); }
  }
  function enqueue(item, request) {
    if (stream !== request || !wanted(request.entry) || item.frame.sequence <= request.sequence) { ack(item); return; }
    request.sequence = item.frame.sequence;
    item.request = request;
    if (queued) ack(queued);
    queued = item;
    drain();
  }
  function drain() {
    if (decoding || !queued) return;
    const item = queued; queued = null; decoding = item;
    item.abort = new AbortController();
    let work;
    try { work = decodeFrame(item.frame, { signal: item.abort.signal }); } catch (error) { work = Promise.reject(error); }
    void Promise.resolve(work).then(decoded => {
      const request = item.request, entry = request.entry;
      if (!decoded?.src || stream !== request || request.failed || !wanted(entry)) { decoded?.dispose?.(); return; }
      entry.frame?.dispose?.(); entry.frame = decoded;
      entry.error = ''; render();
    }, () => {
      if (stream === item.request && validEntry(item.request.entry)) { item.request.entry.error = '画面暂不可用'; render(); }
    }).finally(() => { ack(item); decoding = null; drain(); });
  }
  function receiveFrame(frame) {
    const known = knownSubscriptions.get(frame?.subscriptionId);
    const request = stream;
    if (!request || request.failed || !sameScope(frame?.scope, request.scope) || frame.tabId !== request.tabId
      || (request.subscriptionId ? frame.subscriptionId !== request.subscriptionId : known)) {
      if (known && Number.isSafeInteger(frame?.sequence)) ack({ frame, scope: known });
      return;
    }
    const item = { frame, scope: request.scope };
    if (frame.code) {
      // Cross-channel IPC may deliver the old lease's end before the new
      // invoke reply. Only the confirmed subscription may change the UI.
      if (!request.subscriptionId) { request.earlyTerminal = frame; return; }
      if (frame.code === 'stale_browser_generation') {
        const entry = request.entry;
        clearFrame(entry);
        // A navigation fences the old CDP document, while the same task/Tab
        // remains live. Renew once for this terminal signal after host cleanup.
        queueMicrotask(() => { if (alive && wanted(entry) && !stream) requestStream(entry); });
      } else {
        request.failed = true; request.entry.error = '实时预览已暂停';
        if (decoding?.request === request) { decoding.abort?.abort(); ack(decoding); }
        if (queued) { ack(queued); queued = null; }
        request.waitingForFocus = frame.code === 'not_focused';
        if (resumeAfterFocus(request)) return;
      }
      render();
      return;
    }
    if (frame.mimeType !== 'image/jpeg' || typeof frame.data !== 'string' || frame.data.length > 8 * 1024 * 1024
      || !Number.isSafeInteger(frame.sequence) || frame.sequence < 0) { ack(item); return; }
    if (!request.subscriptionId) {
      if (request.early && frame.sequence <= request.early.frame.sequence) { ack(item); return; }
      if (request.early) ack(request.early);
      request.early = item;
    } else enqueue(item, request);
  }
  function mount() {
    const host = getHost?.();
    if (!host || element.hidden) { element.remove(); return; }
    const turns = host.querySelectorAll('[data-execution-turn]');
    const turn = turns[turns.length - 1];
    const answer = turn?.querySelector(':scope > [data-execution-part="answer"]');
    if (answer) { if (element.nextSibling !== answer) turn.insertBefore(element, answer); return; }
    const logs = host.querySelectorAll(':scope > [data-conversation-work]');
    const log = logs[logs.length - 1];
    if (log) { if (element.previousSibling !== log) log.after(element); }
    else if (element.parentNode !== host) host.append(element);
  }
  function render() {
    const entry = current();
    element.hidden = !alive || !preferencesReady || !preferences.livePreviewAutoShow || !visible || history || !validEntry(entry) || !entry.used
      || !preferences.livePreviewRetainLastFrame && !entry.browsing;
    if (element.hidden) { image.removeAttribute('src'); mount(); return; }
    element.dataset.collapsed = String(entry.collapsed);
    element.dataset.size = preferences.livePreviewSize;
    element.dataset.conversationId = id;
    title.textContent = String(entry.tab?.title || '浏览器').slice(0, 200); title.title = title.textContent;
    try { site.textContent = new URL(entry.tab?.url).hostname; } catch { site.textContent = ''; }
    viewport.hidden = entry.collapsed;
    collapse.setAttribute('aria-expanded', String(!entry.collapsed));
    collapse.setAttribute('aria-label', entry.collapsed ? '恢复浏览预览' : '收起浏览预览');
    collapse.title = collapse.getAttribute('aria-label');
    image.hidden = !entry.frame;
    empty.hidden = Boolean(entry.frame);
    if (entry.frame) { if (image.getAttribute('src') !== entry.frame.src) image.src = entry.frame.src; }
    else image.removeAttribute('src');
    const failed = entry.preview?.state === 'failed';
    const controlled = entry.tab?.control === 'user';
    const live = entry.browsing && running(store.get(id));
    const text = failed ? '浏览操作失败' : entry.preview?.state === 'cancelled' ? '浏览已中断'
      : !live ? '浏览已结束' : controlled ? '你正在控制此标签页'
      : entry.agent?.enabled === false ? 'Agent 控制已关闭'
      : operationLabels[entry.preview?.name || entry.preview?.operation] || '正在浏览';
    status.textContent = [entry.routePending ? '正在打开浏览器…' : text, entry.error, entry.routeError].filter(Boolean).join(' · ');
    element.dataset.state = failed || entry.error ? 'error' : live ? 'running' : 'ended';
    empty.textContent = entry.error || (live ? '等待页面画面…' : '没有可保留的画面');
    take.hidden = !live || controlled || !onExpand;
    const hasTarget = typeof entry.preview?.tabId === 'string' && entry.preview.tabId === entry.tab?.id;
    expand.disabled = !onExpand || !hasTarget || entry.tab?.open === false || entry.routePending === true;
    take.disabled = !hasTarget || entry.tab?.open === false || entry.routePending === true;
    mount();
  }
  function refresh() {
    if (!alive) return;
    for (const entry of [...entries.values()]) {
      if (!validEntry(entry)) { retire(entry); continue; }
      const active = running(store.get(entry.scope.conversationId));
      if (active && !entry.taskActive && preferences.livePreviewReopen === 'next-task') entry.userCollapsed = null;
      entry.taskActive = active;
      entry.collapsed = entry.userCollapsed ?? !preferences.livePreviewDefaultExpanded;
      if (!active) { entry.browsing = false; entry.activityId = null; }
      if (!active && !preferences.livePreviewRetainLastFrame) clearFrame(entry);
    }
    render(); requestStream(current());
  }
  function route(takeControl = false) {
    const entry = current();
    if (!alive || !visible || history || !onExpand || !validEntry(entry) || !entry.used || entry.routePending
      || entry.tab?.id !== entry.preview?.tabId || entry.tab?.open === false) return;
    const tabId = entry.preview.tabId;
    entry.routePending = true; entry.routeError = ''; render();
    let action;
    try { action = onExpand({ scope: { ...entry.scope }, tabId, ...(takeControl && { takeControl: true }) }); }
    catch { action = null; }
    void Promise.resolve(action).then(result => {
      if (!alive || !validEntry(entry) || entry.preview.tabId !== tabId) return;
      if (result?.ok) {
        entry.userCollapsed = entry.collapsed = true;
        if (stream?.entry === entry) stopStream();
      } else entry.routeError = '打开浏览器失败，可重试';
    }, () => { if (alive && validEntry(entry)) entry.routeError = '打开浏览器失败，可重试'; })
      .finally(() => { entry.routePending = false; if (alive && entry === current()) refresh(); });
  }
  expand.onclick = () => route(); take.onclick = () => route(true);
  collapse.onclick = () => { const entry = current(); if (!entry) return; entry.userCollapsed = !entry.collapsed; refresh(); };
  const unsubscribe = subscribe(refresh);
  const offTabs = api?.onTabs?.(frame => acceptTabs(frame));
  const offAgent = api?.onAgentState?.(frame => {
    const entry = entries.get(frame?.scope?.conversationId);
    if (!entry || !sameScope(frame.scope, store.get(entry.scope.conversationId)?.owner)) return;
    entry.agent = frame.state;
    if (entry === current()) refresh();
  });
  const offFrame = api?.onPreviewFrame?.(receiveFrame);
  const offFocus = api?.onFocus?.(frame => {
    const entry = current();
    if (!alive || !validEntry(entry) || !sameScope(frame?.scope, entry.scope)) return;
    entry.focusRevision++;
    if (stream?.entry === entry) resumeAfterFocus(stream);
  });
  function applyPreferences(value) {
    if (!alive || value?.ok !== true) return;
    preferences = { ...preferences, ...Object.fromEntries(['livePreviewAutoShow', 'livePreviewDefaultExpanded', 'livePreviewRetainLastFrame']
      .filter(key => typeof value[key] === 'boolean').map(key => [key, value[key]])),
    ...(['small', 'medium', 'large'].includes(value.livePreviewSize) && { livePreviewSize: value.livePreviewSize }),
    ...(['next-task', 'never'].includes(value.livePreviewReopen) && { livePreviewReopen: value.livePreviewReopen }) };
    preferencesReady = true; refresh();
  }
  const offPreferences = api?.onPreferences?.(value => { preferencesRevision++; applyPreferences(value); });
  if (api?.preferences) {
    const revision = preferencesRevision;
    void call('preferences').then(value => {
      if (!alive || preferencesRevision !== revision) return;
      applyPreferences(value?.ok ? value : { ok: true });
    });
  }
  document.addEventListener('visibilitychange', refresh);
  return {
    element,
    show(conversationId, options = {}) {
      if (!alive) return;
      const resumed = id !== conversationId || !visible;
      if (id !== conversationId) stopStream();
      id = conversationId; visible = options.visible !== false; history = options.history === true;
      const entry = entryFor(id); refresh();
      if (!visible || history || !entry || !api?.status || entry.statusPending || entry.statusRead && !resumed) return;
      entry.statusRead = true;
      entry.statusPending = true;
      const serial = ++entry.statusSerial;
      void call('status', entry.scope).then(result => {
        entry.statusPending = false;
        if (!alive || !validEntry(entry) || serial !== entry.statusSerial || !result?.ok) return;
        acceptTabs({ scope: entry.scope, state: result }, true);
      });
    },
    refresh,
    leave() { visible = false; stopStream(); render(); },
    dispose() {
      alive = false; stopStream(); unsubscribe(); offTabs?.(); offAgent?.(); offFrame?.(); offFocus?.(); offPreferences?.();
      document.removeEventListener('visibilitychange', refresh);
      for (const entry of [...entries.values()]) retire(entry);
      image.removeAttribute('src'); element.remove();
    },
  };
}
