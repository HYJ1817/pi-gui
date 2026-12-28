/* Targeted OAuth dialog. Credentials remain in Pi; this renderer only answers
 * the backend's closed public prompt contract and observes definitive states. */
import { confirmProviderAuth, loginProviderAuth, logoutProviderAuth, respondProviderAuth, cancelProviderAuth } from '../api.js';
import { safeAuthUrl } from '../provider-auth.js';
import { t as defaultTranslate } from '../provider-auth-copy.js';
import { openModal } from '../ui/modal.js';
import { h } from './dom.js';
import { createProviderOAuthSession } from './oauth-session.js';

// The legacy getJSON helper discards HTTP status. Terminal proof cannot accept
// a proxy's cached success body on a failed GET, even when the JSON says ok.
async function readOAuthSnapshot() {
  const response = await fetch('/api/provider-auth', { cache: 'no-store' });
  if (!Number.isInteger(response.status) || response.status < 200 || response.status >= 300) return { ok: false };
  return response.json();
}
const defaultApi = { read: readOAuthSnapshot, start: loginProviderAuth, respond: respondProviderAuth, cancel: cancelProviderAuth };
const defaultLogoutApi = { ...defaultApi, start: logoutProviderAuth };
const TERMINAL = new Set(['success', 'failed', 'cancelled']);
const STATE_KEYS = { starting: 'starting', 'waiting-browser': 'browserWaiting', 'waiting-device-code': 'deviceWaiting',
  'waiting-input': 'inputWaiting', verifying: 'verifying', cancelled: 'cancelled', failed: 'failed', unconfirmed: 'unconfirmed' };
const ERROR_KEYS = { busy: 'flowBusy', unsupported: 'unsupported', timeout: 'timeout', unconfirmed: 'unconfirmed',
  'secret-input-not-supported': 'secretUnsupported', 'unsafe-url': 'invalidResponse', 'invalid-response': 'invalidResponse',
  'read-failed': 'readFailed', 'respond-failed': 'respondFailed', 'cancel-failed': 'cancelFailed' };
// The server has one global flow. Remember only its last auto-open attempt,
// including failures: polling/reopening must not repeatedly launch the browser.
let autoOpened = null;
let dialogSerial = 0;

async function openAuthorizationUrl(url) {
  const target = safeAuthUrl(url);
  if (!target) return { ok: false };
  if (window.piGuiDesktop?.isDesktop) {
    try { return { ok: (await window.piGuiDesktop.openWebUrl?.(target))?.ok === true }; }
    catch { return { ok: false }; }
  }
  // Same web fallback as the existing provider-auth/Web Activity entry. The
  // browser may block automatic tabs; we never claim a launch was confirmed.
  const anchor = document.createElement('a');
  anchor.href = target; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
  anchor.hidden = true; document.body.append(anchor);
  try { anchor.click(); } finally { anchor.remove(); }
  return { ok: false };
}
function copyText(value) {
  return globalThis.navigator?.clipboard?.writeText
    ? navigator.clipboard.writeText(value).then(() => ({ ok: true }), () => ({ ok: false }))
    : Promise.resolve({ ok: false });
}
function invoke(callback, value) {
  try { Promise.resolve(callback(value)).catch(() => {}); } catch { /* Caller owns readback/render errors. */ }
}

/** Synchronous handle; finished resolves on actual closure, not on a failed
 * attempt. close/cancel/Escape/backdrop share native cancellation and readback.
 * Dependency injection is for offline fixtures, never for HTTP bypasses. */
export function openProviderOAuthLogin({ providerId, providerName = providerId, onAuthenticated = () => {},
  onReadback = () => {}, t = defaultTranslate, api = defaultApi, openBrowser = openAuthorizationUrl,
  copyText: copy = copyText, openModal: showModal = openModal, pollInterval = 800, releaseAttempts = 20, readTimeout = 15000 } = {}) {
  const translate = (key, params) => t(`pm.oauth.${key}`, params);
  let visible = true, closed = false, closeModal = null, ownClosing = false, closeRequest = null, finalResult = null;
  let view = null, unsubscribe = null, browserResult = null, opening = false, urlIdentity = null;
  let promptIdentity = null, promptInput = null, promptControls = [], resolveFinished, lastReadback = null;
  const finished = new Promise(resolve => { resolveFinished = resolve; });
  const titleId = `providerOAuthTitle-${++dialogSerial}`;
  let status, body, urlBox, codeBox, promptBox, feedback, cancelButton, retryButton;
  const result = () => finalResult || ({ providerId, operation: 'login', state: view?.state || 'unconfirmed',
    readbackFresh: view?.readbackFresh === true, flowId: view?.flow?.id || null, snapshot: view?.snapshot || null });

  function finish(value) {
    if (closed) return;
    closed = true; finalResult = value;
    if (visible) { ownClosing = true; visible = false; closeModal?.(); }
    unsubscribe?.(); session.dispose();
    if (value.state === 'unconfirmed' && value !== lastReadback) invoke(onReadback, value);
    resolveFinished(value);
  }
  const session = createProviderOAuthSession({ providerId, api, pollInterval, releaseAttempts, readTimeout, validateUrl: safeAuthUrl,
    onTerminal(event) {
      lastReadback = event;
      if (event.state === 'success' && event.readbackFresh === true && event.snapshot?.readbackFresh === true) {
        // Release the owned modal before callbacks can open another surface.
        finish(event);
        confirmProviderAuth(event);
        invoke(onReadback, event); invoke(onAuthenticated, event);
      } else invoke(onReadback, event);
    },
  });
  function showFeedback(key) {
    if (!visible || closed) return;
    feedback.textContent = translate(key); feedback.hidden = false;
  }
  async function copyValue(value, identity) {
    let response;
    try { response = await copy(value); } catch { response = { ok: false }; }
    if (!visible || closed || identity !== urlIdentity) return;
    showFeedback(response?.ok === true || response === true ? 'copied' : 'copyFailed');
  }
  async function launch(url, identity) {
    if (!visible || closed || opening || view?.closing || identity !== urlIdentity) return;
    opening = true;
    let response;
    try { response = await openBrowser(url); } catch { response = { ok: false }; }
    if (!visible || closed || identity !== urlIdentity) return;
    opening = false; browserResult = response?.ok === true;
    render(view);
  }
  function renderUrl(next) {
    const url = safeAuthUrl(next.flow?.url);
    const identity = url && !TERMINAL.has(next.flow.state) ? `${next.flow.id}:${next.flow.generation}:${url}` : null;
    if (urlIdentity !== identity) {
      urlIdentity = identity; browserResult = null; opening = false; urlBox.replaceChildren();
      feedback.hidden = true;
      if (identity) {
        // Explicit tab stop participates in the existing modal's focus trap.
        const open = h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener noreferrer', tabindex: '0', text: translate('openAgain') });
        open.addEventListener('click', event => {
          if (view?.closing) { event.preventDefault(); return; }
          if (window.piGuiDesktop?.isDesktop || openBrowser !== openAuthorizationUrl) { event.preventDefault(); void launch(url, identity); }
        });
        urlBox.append(h('span', { class: 'pm-oauth-host', text: new URL(url).hostname }),
          h('div', { class: 'pm-oauth-inline-actions' }, open,
            h('button', { class: 'btn ghost', type: 'button', text: translate('copyLink'), on: { click: () => copyValue(url, identity) } })));
      }
    }
    urlBox.hidden = !identity;
    if (identity && !next.closing && autoOpened !== identity) { autoOpened = identity; void launch(url, identity); }
  }
  function renderCode(next) {
    const value = typeof next.flow?.userCode === 'string' && /^[A-Za-z0-9 -]{1,64}$/.test(next.flow.userCode) ? next.flow.userCode : null;
    codeBox.hidden = !value;
    if (codeBox.dataset.code === (value || '')) return;
    codeBox.dataset.code = value || ''; codeBox.replaceChildren();
    if (!value) return;
    const identity = urlIdentity;
    codeBox.append(h('span', { class: 'pm-oauth-label', text: translate('deviceCode') }),
      h('div', { class: 'pm-oauth-code-row' }, h('output', { class: 'pm-oauth-code', 'aria-label': translate('deviceCode'), text: value }),
        h('button', { class: 'btn ghost', type: 'button', text: translate('copyCode'), on: { click: () => copyValue(value, identity) } })));
  }
  function renderPrompt(next) {
    const prompt = next.flow?.prompt;
    const allowed = next.flow?.state === 'waiting-input' && ['select', 'manual_code', 'text'].includes(prompt?.type)
      && !['secret-input-not-supported', 'unsafe-url'].includes(next.errorCode);
    const identity = allowed ? `${next.flow.id}:${next.flow.generation}:${prompt.id}:${prompt.type}` : null;
    if (identity !== promptIdentity) {
      const hadFocus = promptBox.contains(document.activeElement);
      promptIdentity = identity; promptInput = null; promptControls = []; promptBox.replaceChildren();
      if (identity) {
        const label = h('label', { class: 'pm-oauth-label', text: translate(prompt.type === 'select' ? 'inputWaiting' : 'answer') });
        promptBox.append(label);
        if (prompt.type === 'select') {
          const choices = h('div', { class: 'pm-oauth-choices', role: 'group', 'aria-label': translate('inputWaiting') });
          for (const option of (prompt.options || []).slice(0, 20)) {
            if (typeof option?.id !== 'string' || typeof option?.label !== 'string') continue;
            const button = h('button', { class: 'btn', type: 'button', text: option.label.slice(0, 200),
              on: { click: () => { void session.respond(prompt.id, option.id); } } });
            promptControls.push(button); choices.append(button);
          }
          promptBox.append(choices);
        } else {
          const form = h('form', { class: 'pm-oauth-answer' });
          promptInput = h('input', { class: 'ds-input', type: 'text', id: `providerOAuthAnswer-${dialogSerial}`,
            autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: '8192' });
          label.htmlFor = promptInput.id;
          const submit = h('button', { type: 'submit', class: 'btn primary', text: translate('submit'), disabled: true });
          const input = promptInput;
          input.addEventListener('input', () => { submit.disabled = !input.value.trim() || Boolean(view?.responding || view?.closing); });
          form.addEventListener('submit', event => {
            event.preventDefault();
            if (promptIdentity !== identity || !input.value.trim() || view?.closing) return;
            void session.respond(prompt.id, input.value);
          });
          promptControls.push(input, submit); form.append(input, submit); promptBox.append(form);
        }
        queueMicrotask(() => {
          if (visible && !closed && promptIdentity === identity && !view?.closing) promptControls[0]?.focus();
        });
      } else if (hadFocus && visible && !closed) cancelButton.focus();
    }
    promptBox.hidden = !identity;
    for (const control of promptControls) {
      control.disabled = Boolean(next.closing || next.responding || (control.type === 'submit' && !promptInput?.value.trim()));
    }
  }
  function render(next) {
    view = next;
    if (!visible || closed || !status) return;
    const key = next.closing ? 'cancelling' : ERROR_KEYS[next.errorCode]
      || (next.errorCode ? 'failed' : STATE_KEYS[next.state] || 'verifying');
    status.textContent = translate(key);
    status.dataset.state = next.errorCode ? 'error' : next.state;
    renderUrl(next); renderCode(next); renderPrompt(next);
    if (browserResult !== null && !next.errorCode && !next.closing && next.state === 'waiting-browser') {
      status.textContent = translate(browserResult ? 'browserOpened' : 'browserFailed');
    }
    cancelButton.textContent = translate(TERMINAL.has(next.flow?.state) || (!next.flow && next.state === 'unconfirmed') ? 'close' : 'cancel');
    cancelButton.disabled = next.closing;
    retryButton.hidden = !next.errorCode && !['failed', 'cancelled', 'unconfirmed'].includes(next.state);
    retryButton.textContent = translate(next.state === 'unconfirmed' && TERMINAL.has(next.flow?.state) ? 'retryReadback' : 'retry');
    retryButton.disabled = next.closing;
  }
  function requestClose() {
    if (closed) return Promise.resolve(result());
    if (closeRequest) return closeRequest;
    closeRequest = (async () => {
      const ended = await session.cancel();
      if (ended.state === 'unconfirmed' && view?.flow && !TERMINAL.has(view.flow.state)) return ended;
      finish(ended); return ended;
    })().finally(() => { closeRequest = null; });
    return closeRequest;
  }
  async function retry() {
    if (!visible || closed || closeRequest) return result();
    feedback.hidden = true; await session.retry(); return result();
  }
  showModal((card, close) => {
    closeModal = close;
    status = h('p', { class: 'pm-oauth-status', role: 'status', 'aria-live': 'polite' });
    urlBox = h('div', { class: 'pm-oauth-url', hidden: true });
    codeBox = h('div', { class: 'pm-oauth-device', hidden: true });
    promptBox = h('div', { class: 'pm-oauth-prompt', hidden: true });
    feedback = h('p', { class: 'pm-oauth-feedback', role: 'status', 'aria-live': 'polite', hidden: true });
    body = h('div', { class: 'pm-oauth-body' }, status, codeBox, urlBox, promptBox, feedback);
    cancelButton = h('button', { class: 'btn', type: 'button', text: translate('cancel'), on: { click: () => { void requestClose(); } } });
    retryButton = h('button', { class: 'btn', type: 'button', text: translate('retry'), hidden: true, on: { click: () => { void retry(); } } });
    card.append(h('h2', { class: 'pm-oauth-title', id: titleId, text: translate('title', { provider: providerName }) }), body,
      h('div', { class: 'modal-actions pm-oauth-actions' }, retryButton, cancelButton));
  }, () => {
    visible = false; unsubscribe?.();
    if (!ownClosing && !closed) void session.cancel().then(finish);
  }, { className: 'pm-oauth-dialog', surface: 'provider-oauth', labelledBy: titleId,
    meta: { providerId, operation: 'login' }, onCancel: () => { void requestClose(); } });
  unsubscribe = session.subscribe(render);
  void session.start();
  return { close: requestClose, cancel: requestClose, retry, finished };
}

/** Account-editor sibling, without a modal or a second polling implementation.
 * finished is the first final outcome; a later explicit action creates a new
 * handle. It never calls login's onAuthenticated, including after local logout. */
export function startProviderOAuthLogout({ providerId, onReadback = () => {}, api = defaultLogoutApi,
  pollInterval = 800, releaseAttempts = 20, readTimeout = 15000 } = {}) {
  let ended = null, latestOutcome = null, resolveFinished;
  const finished = new Promise(resolve => { resolveFinished = resolve; });
  function result() {
    const view = session.getState();
    return ended || latestOutcome || { providerId, operation: 'logout', state: view.state,
      readbackFresh: view.readbackFresh === true, flowId: view.flow?.id || null, snapshot: view.snapshot };
  }
  function observe(event) {
    latestOutcome = event;
    confirmProviderAuth(event);
    invoke(onReadback, event);
    if (event.state === 'unconfirmed') { resolveFinished(event); return event; }
    if (ended) return ended;
    ended = event; session.dispose(); resolveFinished(event); return event;
  }
  const session = createProviderOAuthSession({ providerId, operation: 'logout', api, pollInterval, releaseAttempts, readTimeout,
    onTerminal: observe, validateUrl: safeAuthUrl });
  async function start() {
    const response = await session.start();
    if (!ended && response?.ok !== true && !session.getState().flow && !latestOutcome) {
      observe({ ...result(), state: 'unconfirmed', readbackFresh: false });
    }
    return result();
  }
  async function cancel() {
    if (ended) return ended;
    await session.cancel();
    return result();
  }
  async function retry() {
    if (ended) return ended;
    // Only retry the terminal GET for a known flow; an unknown start outcome
    // must not silently dispatch another native logout.
    if (latestOutcome?.state === 'unconfirmed' && latestOutcome.flowId) {
      await session.retry(); return result();
    }
    if (latestOutcome?.state === 'unconfirmed') return latestOutcome;
    await session.retry(); return result();
  }
  void start();
  return { close: cancel, cancel, retry, finished };
}
