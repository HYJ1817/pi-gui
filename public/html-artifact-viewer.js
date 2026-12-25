import { readHtmlArtifact } from './api.js';
import { logRendererEvent } from './log-client.js';
import { onThemeChange } from './theme.js';
import { projectHtmlArtifactReference, HTML_ARTIFACT_MAX_BYTES } from './html-artifact-model.js';
import { captureReadingPosition, restoreReadingPosition, findScrollContainer } from './reading-position.js';
import { readHtmlArtifactTheme } from './html-artifact-theme.js';
import { htmlArtifactDocument, HTML_ARTIFACT_FRAME_NAME, HTML_ARTIFACT_PERMISSIONS } from './html-artifact-frame.js';
import { createHtmlArtifactResizeController, createHtmlArtifactVisibilityController } from './html-artifact-layout.js';
import { createArtifactDialog } from './html-artifact-dialog.js';
import { createArtifactInteractions, validArtifactMessage } from './html-artifact-interactions.js';
import { createHtmlWidgetController, unsupportedWidgetStorageText } from './html-widget-controller.js';
import { createHtmlWidgetControls } from './html-widget-controls.js';
import { createHtmlWidgetPanel } from './html-widget-panel.js';
import { createHtmlWidgetSubmissions } from './html-widget-submissions.js';

const viewers = new WeakMap(); // DOM resource ownership, never an HTML/message cache.
const REGISTER_TIMEOUT_MS = 3000;
const READY_TIMEOUT_MS = 8000;
const READ_TIMEOUT_MS = 12000;
const PENDING_RETRIES = 3;
const PRESENTATION_TIMEOUT_MS = 1200;
const TRANSIENT_READ_CODES = new Set(['reference_pending', 'html_artifact_storage_busy']);

function reportArtifactFailure(phase, code, count = 0) {
  try {
    logRendererEvent('ui.html_artifact_failed', {
      phase,
      code: typeof code === 'string' && code ? code : 'unknown',
      ...(Number.isSafeInteger(count) && count > 0 ? { count } : {}),
    });
  } catch { /* logging is observation only */ }
}

function artifactFailureText(result) {
  if (!result) return '可视化加载超时，请重试。';
  if (result.network === true) return '可视化读取失败，请重试。';
  if (result.code === 'reference_pending') return '可视化仍在保存，请重试。';
  if (result.code === 'html_artifact_storage_busy') return '可视化存储繁忙，请重试。';
  if (result.code === 'stale_runtime') return '会话状态已变化，请重试。';
  if (result.code === 'html_artifact_not_found') return '可视化文件已缺失，无法加载。';
  if (result.code === 'html_artifact_storage_corrupt') return '可视化文件已损坏，无法加载。';
  if (result.code === 'html_artifact_storage_unsafe') return '可视化文件无法安全读取。';
  return '可视化暂时无法加载。';
}

function randomNonce(view) {
  const bytes = new Uint8Array(16);
  view.crypto.getRandomValues(bytes);
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
function captureScope(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const copy = {};
  for (const key of ['conversationId', 'sessionId']) if (typeof scope[key] === 'string' && scope[key]) copy[key] = scope[key];
  if (scope.owner && typeof scope.owner === 'object') copy.owner = Object.freeze({ ...scope.owner });
  return Object.keys(copy).length ? Object.freeze(copy) : null;
}
const sameReference = (left, right) => right && Object.keys(left).every(key => left[key] === right[key]);

export function createHtmlArtifactViewer(reference, {
  scope, deferred = false, unavailableCode = null, isCurrent = () => true, document: doc = globalThis.document,
  fetcher = readHtmlArtifact, widgetRequest, preserveLayout = null,
} = {}) {
  let artifact = projectHtmlArtifactReference(reference);
  const capturedScope = captureScope(scope);
  if (!artifact || !doc?.defaultView) return null;
  const view = doc.defaultView;
  const wrapper = doc.createElement('div');
  wrapper.className = 'html-artifact';
  wrapper.dataset.artifactId = artifact.id;
  wrapper.dataset.state = 'loading';
  wrapper.setAttribute('aria-busy', 'true');
  const status = doc.createElement('div');
  status.className = 'html-artifact-loading';
  status.setAttribute('role', 'status');
  const caption = doc.createElement('span');
  caption.textContent = '正在加载可视化…';
  const retry = doc.createElement('button');
  retry.type = 'button'; retry.className = 'btn ghost tiny html-artifact-retry'; retry.textContent = '重试'; retry.hidden = true;
  status.append(caption, retry);
  wrapper.append(status);

  const bridge = view.piGuiDesktop?.htmlArtifacts;
  let frame = null, disposed = false, started = false, registered = false, inFlight = false;
  let nonce = null, controller = null, attempt = 0, resizer = null;
  let visibility = null, visible = false, lastEscape = -Infinity;
  let presentationSequence = 0, pendingPresentation = null;
  let presentationTask = null;
  let unsubscribeTheme = null, themeObserver = null, lastTheme = '';
  let latest = artifact, widgetInfo = null, widgetControls = null, panel = null, submissions = null;
  let historySelected = false, selection = 0, loadTask = null, scrollCapture = null;
  let retainedScroll = null;
  const timers = new Map();
  const current = () => !disposed && wrapper.isConnected && isCurrent();
  const clearTimer = key => {
    const timer = timers.get(key);
    if (!timer) return;
    clearTimeout(timer.id); timers.delete(key); timer.resolve?.(null);
  };
  const later = (key, ms, callback) => {
    clearTimer(key);
    timers.set(key, { id: setTimeout(() => { timers.delete(key); callback(); }, ms) });
  };
  const bounded = async (key, promise, ms) => {
    const timeout = new Promise(resolve => {
      timers.set(key, { id: setTimeout(() => { timers.delete(key); resolve(null); }, ms), resolve });
    });
    try { return await Promise.race([promise, timeout]); }
    finally { clearTimer(key); }
  };
  const delay = ms => bounded('pending', new Promise(resolve => {
    later('pending-delay', ms, () => resolve(true));
  }), ms + 50);
  const layout = (action, options = {}) => {
    if (!current()) return;
    if (preserveLayout && options.isPinned !== false) return preserveLayout(action);
    const scroller = findScrollContainer(wrapper);
    const bookmark = scroller?.clientHeight > 0 ? captureReadingPosition(scroller, scroller, { isPinned: false }) : null;
    action();
    if (bookmark) restoreReadingPosition(scroller, scroller, bookmark);
  };
  const notice = doc.createElement('div');
  notice.className = 'html-artifact-notice'; notice.setAttribute('role', 'status'); notice.hidden = true;
  let noticeId = 0;
  const report = text => {
    const shown = ++noticeId;
    notice.textContent = text; notice.hidden = false;
    return () => {
      if (shown === noticeId) { notice.textContent = ''; notice.hidden = true; }
    };
  };
  const dialog = createArtifactDialog({ wrapper, title: artifact.title, document: doc, layout,
    present: requestPresentation, cancelPresentation: () => settlePresentation(false), isCurrent: current, report,
    onChange: () => { sendVisibility(); visibility?.refresh(); } });
  wrapper.append(notice);
  const interactions = createArtifactInteractions({ document: doc, isCurrent: current, getFrame: () => frame,
    closeExpanded: () => dialog.close(), report });
  const postWidget = value => {
    if (!current() || !registered || !nonce || !frame) return;
    frame.contentWindow?.postMessage({ schemaVersion: 1, type: 'widget', id: artifact.id, nonce, ...value }, '*');
  };
  const widget = artifact.widgetId ? createHtmlWidgetController({ reference: artifact, scope: capturedScope,
    document: doc, isCurrent: current, ...(widgetRequest ? { request: widgetRequest } : {}), post: postWidget, report,
    onRetry: value => widgetControls?.setRetry(value),
    onPendingSubmissions: values => submissions?.update(values),
    onWidget: info => {
      latest = info.latest; widgetInfo = info; widgetControls?.update(artifact, info);
      // Metadata from a heartbeat may discover a new version. Let the current
      // hydration settle first; history is never interrupted by this update.
      if (!historySelected && latest.id !== artifact.id) queueMicrotask(() => {
        if (current() && latest.id !== artifact.id && !historySelected) void selectReference(latest, false);
      });
    },
  }) : null;
  if (widget) {
    wrapper.dataset.widgetId = artifact.widgetId;
    widgetControls = createHtmlWidgetControls({ document: doc, reference: artifact,
      onSelect: (next, historical) => { void selectReference(next, historical); },
      onPanel: () => { dialog.close(); void panel?.open(); }, onRetry: () => widget.retry() });
    wrapper.prepend(widgetControls.node);
    submissions = createHtmlWidgetSubmissions(doc); wrapper.append(submissions.node);
    panel = createHtmlWidgetPanel({ wrapper, nodes: [...wrapper.children], document: doc,
      id: artifact.widgetId, title: artifact.title, isCurrent: current,
      present: expanded => requestPresentation(expanded, 'panel'), report,
      onChange: () => { sendVisibility(); visibility?.refresh(); } });
  }
  function captureWidgetScroll() {
    if (!widget || wrapper.dataset.state !== 'ready' || !frame) return Promise.resolve(retainedScroll);
    if (scrollCapture) { scrollCapture.resolve(null); scrollCapture = null; }
    return new Promise(resolve => {
      const requestId = randomNonce(view); scrollCapture = { requestId, resolve };
      later('widget-scroll', 250, () => { scrollCapture = null; resolve(retainedScroll); });
      postWidget({ action: 'capture-scroll', requestId });
    });
  }
  async function selectReference(next, historical = false) {
    if (!widget || !current() || next.widgetId !== artifact.widgetId) return false;
    historySelected = historical;
    if (artifact.id === next.id) { widgetControls.update(artifact, widgetInfo); return true; }
    const selected = ++selection;
    const scroll = await captureWidgetScroll();
    if (loadTask) await loadTask;
    if (!current() || selected !== selection) return false;
    dialog.close();
    retainedScroll = scroll; artifact = next; wrapper.dataset.artifactId = next.id;
    if (frame) frame.title = artifact.title;
    dialog.surface.setAttribute('aria-label', artifact.title);
    widgetControls.update(artifact, widgetInfo); panel?.sync();
    return load();
  }
  async function update(reference) {
    const next = projectHtmlArtifactReference(reference);
    if (!next || disposed) return false;
    if (!widget) return next.id === artifact.id && sameReference(artifact, next);
    if (next.widgetId !== artifact.widgetId) return false;
    if (next.widgetVersion >= latest.widgetVersion) latest = next;
    widget.setLatest(latest);
    if (widgetInfo) widgetInfo = { ...widgetInfo, latest, versions: [...new Map(
      [...widgetInfo.versions, next].map(item => [item.id, item])).values()].slice(-128) };
    widgetControls.update(artifact, widgetInfo || { latest, versions: [artifact, next], title: latest.title });
    if (historySelected || artifact.id === latest.id || !started || !current()) return true;
    return selectReference(latest, false);
  }
  function settlePresentation(ok) {
    if (!pendingPresentation) return;
    const pending = pendingPresentation; pendingPresentation = null;
    clearTimer('presentation'); pending.resolve(ok);
  }
  function requestPresentation(expanded, layer) {
    const candidate = frame, generation = attempt, token = nonce;
    // A restore ACK follows two frame-local rAFs. A different presentation must
    // wait for it before saving scroll or changing geometry, even across layers.
    const prepare = () => {
      if (!current() || generation !== attempt || candidate !== frame || token !== nonce
        || !registered || !frame?.contentWindow || !nonce
        || presentationSequence >= Number.MAX_SAFE_INTEGER) return false;
      const sequence = ++presentationSequence;
      return new Promise(resolve => {
        pendingPresentation = { sequence, expanded, resolve, deadline: view.performance.now() + PRESENTATION_TIMEOUT_MS };
        later('presentation', PRESENTATION_TIMEOUT_MS, () => settlePresentation(false));
        try {
          frame.contentWindow.postMessage({ schemaVersion: 1, type: 'presentation', id: artifact.id,
            nonce, expanded, sequence, ...(layer ? { layer } : {}) }, '*');
        } catch { settlePresentation(false); }
      });
    };
    const task = presentationTask ? presentationTask.then(prepare, prepare) : Promise.resolve(prepare());
    presentationTask = task;
    const release = () => { if (presentationTask === task) presentationTask = null; };
    void task.then(release, release);
    return task;
  }
  function sendVisibility() {
    widget?.setVisible(!doc.hidden && (visible || dialog.isExpanded() || panel?.isOpen()));
    panel?.sync();
    if (!current() || !registered || !frame || !nonce) return;
    frame.contentWindow?.postMessage({ schemaVersion: 1, type: 'visibility', id: artifact.id, nonce,
      visible: !doc.hidden && (visible || dialog.isExpanded() || panel?.isOpen()) }, '*');
  }
  const releaseRegistration = () => {
    try { Promise.resolve(bridge?.releaseFrame?.({ name: HTML_ARTIFACT_FRAME_NAME })).catch(() => {}); }
    catch { /* best-effort cleanup; native guards never unprotect a live frame */ }
  };
  const removeFrame = () => {
    widget?.setReady(false);
    settlePresentation(false);
    resizer?.dispose(); resizer = null;
    interactions.closeImage(); dialog.close();
    if (frame) { frame.remove(); frame.removeAttribute('srcdoc'); frame = null; }
    dialog.setFrame(null);
    if (registered) releaseRegistration(); // Removal MUST precede release.
    registered = false; nonce = null;
  };
  const fail = (text, { phase = 'read', code = 'unavailable', retryable = true, attempts = 0 } = {}) => {
    if (!current()) return;
    reportArtifactFailure(phase, code, attempts);
    clearTimer('ready');
    controller?.abort();
    layout(() => {
      removeFrame(); wrapper.dataset.state = 'error'; wrapper.setAttribute('aria-busy', 'false');
      status.hidden = false; caption.textContent = text; retry.hidden = !retryable; retry.disabled = !retryable;
    });
    panel?.sync();
  };
  const sendTheme = (force = false) => {
    if (!current() || !registered || !nonce || !frame) return;
    const theme = readHtmlArtifactTheme(doc);
    const signature = JSON.stringify(theme);
    if (!force && lastTheme === signature) return;
    lastTheme = signature;
    // Opaque srcdoc has no target origin. Only this exact frame receives these
    // resolved theme values, never host handles, commands, HTML or credentials.
    frame.contentWindow?.postMessage({ schemaVersion: 1, type: 'theme', id: artifact.id, nonce, theme }, '*');
  };
  const onMessage = event => {
    if (!current() || !registered || !nonce || !frame || event.source !== frame.contentWindow || event.origin !== 'null') return;
    const value = event.data;
    if (!value || value.id !== artifact.id || value.nonce !== nonce || !validArtifactMessage(value)) return;
    if (value.type === 'ready') {
      if (wrapper.dataset.state === 'ready') return;
      clearTimer('ready');
      layout(() => { wrapper.dataset.state = 'ready'; wrapper.setAttribute('aria-busy', 'false'); status.hidden = true; });
      sendTheme(true); sendVisibility();
      widget?.setReady(true);
    } else if (value.type === 'resize') {
      resizer?.accept(value);
    } else if (value.type === 'presentation-ready') {
      const pending = pendingPresentation;
      if (!pending || value.sequence !== pending.sequence || value.expanded !== pending.expanded) return;
      settlePresentation(view.performance.now() < pending.deadline);
    } else if (value.type === 'widget' && widget && wrapper.dataset.state === 'ready') {
      if (value.action === 'scroll' && scrollCapture?.requestId === value.requestId) {
        const pending = scrollCapture; scrollCapture = null; clearTimer('widget-scroll');
        retainedScroll = { ...value.scroll }; pending.resolve(retainedScroll);
      } else widget.handle(value);
    } else if (wrapper.dataset.state === 'ready') {
      if (value.type === 'escape' && view.performance.now() - lastEscape >= 250) {
        lastEscape = view.performance.now();
        if (interactions.hasImage()) interactions.closeImage();
        else if (!dialog.close()) panel?.close();
      } else if (value.type === 'link') void interactions.link(value.href);
      else if (value.type === 'image') interactions.image(value.src, value.alt);
    }
  };
  function appendEmptyFrame() {
    frame = doc.createElement('iframe');
    frame.className = 'html-artifact-frame'; frame.title = artifact.title;
    frame.name = HTML_ARTIFACT_FRAME_NAME;
    frame.setAttribute('sandbox', ''); // No scripts until native qualification.
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('allow', HTML_ARTIFACT_PERMISSIONS);
    frame.style.height = `${artifact.height}px`;
    // No src attribute: the default empty about:blank must be in the real frame
    // tree before registration can acknowledge this specific child identity.
    dialog.stage.append(frame);
    dialog.setFrame(frame, artifact.height);
    resetResizer();
  }
  function resetResizer() {
    resizer?.dispose();
    const candidate = frame, generation = attempt;
    resizer = createHtmlArtifactResizeController({ view,
      isCurrent: () => current() && frame === candidate && attempt === generation,
      apply: value => dialog.resize(value) });
  }
  async function register(generation) {
    if (!capturedScope || typeof bridge?.registerFrame !== 'function') return false;
    const candidate = frame;
    const registration = Promise.resolve().then(() => bridge.registerFrame({ name: HTML_ARTIFACT_FRAME_NAME }));
    const result = await bounded('register', registration, REGISTER_TIMEOUT_MS);
    if (!result) registration.then(late => {
      if (late?.ok === true) { candidate.remove(); releaseRegistration(); }
    }, () => {});
    if (!current() || generation !== attempt) {
      candidate.remove(); if (result?.ok === true) releaseRegistration(); return false;
    }
    if (result?.ok !== true || result.javascriptEnabled !== true) {
      candidate.remove(); if (result?.ok === true) releaseRegistration(); return false;
    }
    return true;
  }
  async function read(signal) {
    let attempts = 0;
    for (let index = 0; index <= PENDING_RETRIES; index++) {
      if (!current() || signal.aborted) return null;
      attempts = index + 1;
      const result = await fetcher(artifact.id, capturedScope, { signal });
      if (!current() || signal.aborted) return null;
      const transient = result?.ok !== true && (TRANSIENT_READ_CODES.has(result?.code)
        || (result?.network === true && result?.aborted !== true));
      if (result?.ok === true || !transient || index === PENDING_RETRIES) return { result, attempts };
      if (!await delay(120 * (index + 1))) return null;
    }
    return null;
  }
  function load() {
    if (loadTask) return loadTask;
    loadTask = loadCurrent().finally(() => { loadTask = null; });
    return loadTask;
  }
  async function loadCurrent() {
    if (!current() || inFlight || deferred) return false;
    if (!capturedScope && unavailableCode) {
      fail(artifactFailureText({ code: unavailableCode }), { phase: 'scope', code: unavailableCode, retryable: true });
      return false;
    }
    inFlight = true;
    const generation = ++attempt;
    try {
      layout(() => {
        if (!widget || !frame) { removeFrame(); appendEmptyFrame(); }
        else {
          widget.setReady(false); dialog.resetPresentation(); resetResizer(); clearTimer('ready');
        }
        wrapper.dataset.state = 'loading'; wrapper.setAttribute('aria-busy', 'true'); panel?.sync();
        status.hidden = false; caption.textContent = '正在加载可视化…'; retry.hidden = true; retry.disabled = true;
      });
      if (!registered) registered = await register(generation);
      if (!current() || generation !== attempt) return false;
      if (!registered) { fail('可视化安全环境不可用。', { phase: 'register', code: 'security_unavailable' }); return false; }
      controller = new AbortController();
      const hydrated = widget ? await bounded('widget-hydrate', widget.hydrate(artifact), READ_TIMEOUT_MS) : null;
      if (!current() || generation !== attempt) return false;
      if (hydrated?.code === 'secure_files_unsupported') {
        fail(unsupportedWidgetStorageText(), { phase: 'read', code: 'secure_files_unsupported', retryable: false });
        return false;
      }
      if (widget && !hydrated) { fail('组件状态读取失败，请重试。', { phase: 'read', code: 'html_store_unavailable' }); return false; }
      const fetched = await bounded('read', read(controller.signal), READ_TIMEOUT_MS);
      if (!current() || generation !== attempt || controller.signal.aborted) return false;
      if (!fetched || !fetched.result) { fail('可视化加载超时，请重试。', { phase: 'read', code: 'read_timeout' }); return false; }
      const { result, attempts } = fetched;
      const returned = projectHtmlArtifactReference(result.artifact);
      if (result.ok !== true) {
        const permanent = ['html_artifact_not_found', 'html_artifact_storage_corrupt', 'html_artifact_storage_unsafe'].includes(result.code);
        fail(artifactFailureText(result), {
          phase: 'read',
          code: result.network ? 'network' : (result.code || 'html_store_unavailable'),
          retryable: !permanent,
          attempts,
        });
        return false;
      }
      if (!sameReference(artifact, returned) || typeof result.html !== 'string'
        || new TextEncoder().encode(result.html).length !== artifact.bytes
        || artifact.bytes > HTML_ARTIFACT_MAX_BYTES) {
        fail('可视化内容校验未通过，无法加载。', { phase: 'verify', code: 'integrity_mismatch', retryable: true, attempts });
        return false;
      }
      nonce = randomNonce(view); lastTheme = '';
      frame.setAttribute('sandbox', 'allow-scripts');
      // The fetched HTML remains only in this call and the isolated srcdoc;
      // ordinary state, tool details, diagnostics and caches never own it.
      frame.srcdoc = htmlArtifactDocument(result.html, { id: artifact.id, nonce,
        hostOrigin: view.location.origin, theme: readHtmlArtifactTheme(doc),
        ...(hydrated ? { widget: { ...hydrated, ...(retainedScroll ? { scroll: retainedScroll } : {}) } } : {}) });
      later('ready', READY_TIMEOUT_MS, () => fail('可视化未能显示，请重试。', { phase: 'handshake', code: 'ready_timeout' }));
      return true;
    } catch { if (current()) fail('可视化暂时无法加载。', { phase: 'load', code: 'unexpected_error' }); return false; }
    finally { inFlight = false; clearTimer('read'); }
  }
  function mount() {
    if (!current() || started) return;
    started = true;
    if (deferred) return;
    view.addEventListener('message', onMessage);
    view.addEventListener('pagehide', dispose, { once: true });
    unsubscribeTheme = onThemeChange(sendTheme);
    themeObserver = new view.MutationObserver(sendTheme);
    for (const target of [doc.documentElement, doc.body]) if (target) themeObserver.observe(target,
      { attributes: true, attributeFilter: ['data-theme', 'data-theme-preference', 'style', 'class'] });
    visibility = createHtmlArtifactVisibilityController({ node: wrapper, document: doc,
      onVisibility: next => {
        visible = next;
        if (next && !frame && !inFlight && wrapper.dataset.state === 'loading') void load();
        else sendVisibility();
      } });
  }
  function dispose() {
    if (disposed) return;
    disposed = true; ++attempt; settlePresentation(false);
    controller?.abort(); controller = null;
    ++selection;
    if (scrollCapture) { scrollCapture.resolve(null); scrollCapture = null; }
    for (const key of [...timers.keys()]) clearTimer(key);
    unsubscribeTheme?.(); themeObserver?.disconnect(); visibility?.dispose();
    view.removeEventListener('message', onMessage); view.removeEventListener('pagehide', dispose);
    retry.onclick = null;
    panel?.dispose(); widgetControls?.dispose(); submissions?.dispose(); widget?.dispose();
    interactions.dispose(); dialog.dispose();
    removeFrame();
    viewers.delete(wrapper);
  }
  retry.onclick = () => { void load(); };
  function reopen({ panel: inPanel = false } = {}) {
    if (!current()) return false;
    if (inPanel && panel) { void panel.open(); return true; }
    if (panel?.isOpen()) { void panel.open(); return true; }
    wrapper.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
    return true;
  }
  const viewer = { node: wrapper, mount, update, reopen, dispose };
  viewers.set(wrapper, viewer);
  return viewer;
}

function artifactNodes(root) {
  return [...(root?.matches?.('.html-artifact') ? [root] : []), ...root?.querySelectorAll?.('.html-artifact') || []];
}
export function mountHtmlArtifacts(root) {
  for (const node of artifactNodes(root)) viewers.get(node)?.mount();
}
export function disposeHtmlArtifacts(root) {
  for (const node of artifactNodes(root)) viewers.get(node)?.dispose();
}
