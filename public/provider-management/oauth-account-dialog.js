/* A Pi account is a single provider credential slot, not a second account DB.
 * Account metadata, native sign-out and provider configuration remain separate. */
import { fetchProviderManagement, saveProviderDraft, commitProviderDraft } from '../api.js';
import { applyPickerServiceReceipt } from './picker-visibility.js';
import { t as defaultTranslate } from '../provider-auth-copy.js';
import { confirmModal, openModal } from '../ui/modal.js';
import { startProviderOAuthLogout } from './oauth-login.js';
import { draftFromService, newRequestId, needsInheritedSelectionConfirmation, toDraftPayload } from './state.js';
import { validateProviderRequest } from './contract.js';
import { authReadbackFresh, oauthAvailability, oauthCredentialStored } from './catalog.js';
import { button, field, h } from './dom.js';

const DEFAULT_API = { fetchProviderManagement, saveProviderDraft, commitProviderDraft };
let serial = 0;

export function openProviderAccountDialog({ service, snapshot, present = openModal, t = defaultTranslate,
  api = DEFAULT_API, startLogout = startProviderOAuthLogout, confirm = confirmModal,
  onLogin = () => {}, onEditConfiguration = () => {}, onSaved = () => {}, onReadback = () => {}, onClosed = () => {} } = {}) {
  if (!service || service.authMode !== 'oauth') return null;
  const providerId = service.providerId;
  const titleId = `providerAccountTitle-${++serial}`;
  let current = service, latest = snapshot, disposed = false, busy = false, closing = null;
  let readGeneration = 0, closeCard = () => {}, card, status, facts, name, enabled;
  let logoutHandle = null, logoutNeedsReadback = false, saveAttempt = null, controls = [];
  const translate = (key, params) => t(`pm.account.${key}`, params);
  const invoke = (fn, value) => { try { Promise.resolve(fn(value)).catch(() => {}); } catch { /* Callers own page errors. */ } };
  const nativeOnly = () => current.connection === null;

  function notify(text, tone = 'info') {
    if (disposed) return;
    status.hidden = !text;
    status.className = `pm-account-status is-${tone}`;
    status.textContent = text;
  }
  function setBusy(value, saving = false) {
    busy = value;
    const login = oauthAvailability(latest, { providerId, authMode: 'oauth' });
    for (const control of controls) {
      const action = control.dataset.accountAction;
      control.disabled = value || (current.readOnly === true && ['save', 'edit-models'].includes(action))
        || (action === 'login' && !login.available);
      if (action === 'login') control.title = login.reason;
      if (action === 'logout') control.textContent = translate(logoutNeedsReadback ? 'retryReadback' : 'logout');
    }
    // Native cancellation is still available through close/Escape/backdrop.
    // Only a metadata commit (which cannot be cancelled) blocks closing.
    if (saving && value) card.setAttribute('aria-busy', 'true');
    else card.removeAttribute('aria-busy');
    name.disabled = value || current.readOnly === true;
    enabled.disabled = value || current.readOnly === true;
  }
  function renderFacts() {
    if (disposed) return;
    const stored = oauthCredentialStored(latest, providerId, current);
    facts.replaceChildren(
      h('p', { class: 'pm-account-identity', text: translate('identity', { provider: providerId }) }),
      h('p', { class: 'pm-account-credential', 'data-account-credential': stored === true ? 'stored' : stored === false ? 'absent' : 'unknown',
        text: translate(stored === true ? 'stored' : stored === false ? 'notStored' : 'unknown') }),
      h('p', { class: 'pm-account-note', text: translate('remoteUnknown') }),
      h('p', { class: 'pm-account-note', text: translate((current.models || []).length ? 'models' : 'noModels', { count: (current.models || []).length }) }),
    );
    if ((current.models || []).length) facts.appendChild(h('ul', { class: 'pm-account-models' },
      ...current.models.map(model => h('li', { text: model.effectiveValues?.name || model.modelId }))));
    if (['pending', 'syncing', 'error'].includes(latest?.sync?.state)) {
      facts.appendChild(h('p', { class: 'pm-account-note', 'data-account-sync': latest.sync.state, text: translate('syncPending') }));
    }
  }
  async function refresh({ resetForm = false, notifyFailure = true } = {}) {
    const generation = ++readGeneration;
    let response;
    try { response = await api.fetchProviderManagement(); } catch { response = null; }
    if (disposed || generation !== readGeneration) return false;
    if (response?.ok !== true || !Array.isArray(response.services) || !Array.isArray(response.auth?.providers)
      || response.status !== undefined && (!Number.isInteger(response.status) || response.status < 200 || response.status >= 300)) {
      latest = { ...latest, readbackFresh: false };
      current = { ...current, authentication: { credentialStored: null, configured: null, remoteVerified: null } };
      renderFacts(); setBusy(busy);
      if (notifyFailure) notify(translate('unknown'));
      return false;
    }
    latest = response;
    const found = response.services?.find(item => item.providerId === providerId);
    if (found) current = found;
    else {
      const auth = response.auth?.providers?.find(item => item.providerId === providerId);
      // Retain this account's identity after sign-out, but not a stale claim
      // that its previously stored credentials or models still exist.
      current = { ...current, models: [], authentication: {
        credentialStored: auth?.credentialStored ?? null, configured: auth?.authConfigured ?? null, remoteVerified: null,
      } };
    }
    const fresh = authReadbackFresh(response);
    if (!fresh) {
      current = { ...current, authentication: { credentialStored: null, configured: null, remoteVerified: null } };
    }
    if (resetForm) { name.value = current.displayName || providerId; enabled.checked = current.enabled !== false; saveAttempt = null; }
    renderFacts(); setBusy(busy);
    if (!fresh && notifyFailure) notify(translate('unknown'));
    return fresh;
  }
  async function close() {
    if (disposed) return;
    if (closing) return closing;
    if (busy && !logoutHandle) return;
    closing = (async () => {
      if (logoutHandle) {
        const result = await logoutHandle.cancel();
        if (disposed) return result;
        if (result.state === 'unconfirmed') {
          notify(translate('logoutUnconfirmed')); closing = null; return result;
        }
        logoutHandle = null;
      }
      closeCard();
    })();
    return closing;
  }
  function leave(action) {
    if (busy || disposed || (action === onLogin && !oauthAvailability(latest, { providerId, authMode: 'oauth' }).available)) return;
    const target = current;
    closeCard();
    invoke(action, target);
  }
  async function save() {
    if (disposed || busy || current.readOnly) return;
    name.setCustomValidity('');
    if (!name.reportValidity()) return;
    const displayName = name.value.trim();
    if (!displayName || /[\u0000-\u001f\u007f]/u.test(displayName)) {
      name.setCustomValidity(translate('saveFailed')); name.reportValidity(); return;
    }
    const draft = draftFromService(current, latest);
    draft.displayName = displayName; draft.enabled = enabled.checked;
    if (needsInheritedSelectionConfirmation(draft)) {
      const ok = await confirm({ title: t('pm.account.selectionTitle'), message: t('pm.account.selectionBody'),
        okText: translate('save'), cancelText: translate('cancel') });
      if (!ok || disposed || busy) return;
    }
    let payload;
    try { payload = toDraftPayload(draft); } catch { notify(translate('saveFailed'), 'error'); return; }
    const key = JSON.stringify([latest.revision, payload]);
    if (saveAttempt?.key !== key) saveAttempt = { key, draftRequest: newRequestId('account-draft'), commitRequest: newRequestId('account-commit'), handle: null };
    const attempt = saveAttempt;
    setBusy(true, true); notify(translate('saving'));
    try {
      if (!attempt.handle) {
        const request = validateProviderRequest('drafts', { requestId: attempt.draftRequest, expectedRevision: latest.revision,
          serviceId: current.serviceId, draft: payload });
        const result = await api.saveProviderDraft(request);
        if (disposed) return;
        if (!result?.ok) { notify(translate('saveFailed'), 'error'); return; }
        attempt.handle = result;
      }
      const result = await api.commitProviderDraft(validateProviderRequest('commit', {
        requestId: attempt.commitRequest, expectedRevision: latest.revision, action: 'update', serviceId: current.serviceId,
        draftId: attempt.handle.draftId, draftRevision: attempt.handle.draftRevision, credentialAction: { type: 'keep' },
      }));
      if (disposed) return;
      if (result?.ok !== true || result.saved !== true) { notify(translate('saveFailed'), 'error'); return; }
      applyPickerServiceReceipt(result, payload);
      setBusy(false); closeCard(); invoke(onSaved, result);
    } catch { notify(translate('saveFailed'), 'error'); }
    finally { if (!disposed) setBusy(false); }
  }
  async function settleLogout(handle, result) {
    if (disposed || logoutHandle !== handle) return;
    // Keep the action reserved until a separate management GET corroborates
    // the terminal event. A fulfilled promise or an old success is not proof.
    const managementFresh = await refresh({ notifyFailure: false });
    if (disposed || logoutHandle !== handle) return;
    const eventFresh = result.providerId === providerId && result.operation === 'logout'
      && result.readbackFresh === true && result.snapshot?.readbackFresh === true;
    const confirmed = eventFresh && result.state === 'success' && managementFresh
      && result.snapshot.providers?.find(item => item.providerId === providerId)?.credentialStored === false
      && oauthCredentialStored(latest, providerId, current) === false;
    const uncertain = !eventFresh || !managementFresh || result.state === 'success' && !confirmed;
    const state = confirmed ? 'success' : uncertain ? 'unconfirmed' : result.state;
    logoutNeedsReadback = state === 'unconfirmed' && Boolean(result.flowId);
    if (!logoutNeedsReadback) logoutHandle = null;
    setBusy(false); saveAttempt = null;
    notify(translate(confirmed ? 'logoutSuccess' : state === 'cancelled' ? 'logoutCancelled'
      : state === 'failed' ? 'logoutFailed' : 'logoutUnconfirmed'), confirmed ? 'success' : 'info');
    invoke(onReadback, { ...result, state, readbackFresh: Boolean(eventFresh && managementFresh && !uncertain) });
  }
  async function logout() {
    if (disposed || busy) return;
    if (logoutNeedsReadback && logoutHandle) {
      const handle = logoutHandle;
      setBusy(true); notify(translate('loggingOut'));
      let result;
      try { result = await handle.retry(); } catch { result = { providerId, operation: 'logout', state: 'unconfirmed', readbackFresh: false }; }
      await settleLogout(handle, result);
      return;
    }
    // Reserve the action before awaiting confirmation to prevent double-clicks.
    setBusy(true);
    const ok = await confirm({ title: translate('logoutTitle', { provider: current.displayName || providerId }),
      message: translate('logoutBody'), okText: translate('logout'), cancelText: translate('cancel'), danger: true });
    if (disposed) return;
    if (!ok) { setBusy(false); return; }
    notify(translate('loggingOut'));
    const handle = startLogout({ providerId });
    logoutHandle = handle;
    let result;
    try { result = await handle.finished; } catch { result = { providerId, operation: 'logout', state: 'unconfirmed', readbackFresh: false }; }
    if (disposed || logoutHandle !== handle) return;
    await settleLogout(handle, result);
  }

  present((node, closeModal) => {
    card = node; closeCard = closeModal;
    card.classList.add('pm-account-dialog');
    card.setAttribute('data-account-provider', providerId);
    card.setAttribute('aria-labelledby', titleId);
    name = h('input', { class: 'pm-input ds-input', type: 'text', value: current.displayName || providerId,
      maxlength: 200, required: true, 'data-account-name': '' });
    enabled = h('input', { class: 'pm-checkbox', type: 'checkbox', checked: current.enabled !== false, 'data-account-enabled': '' });
    facts = h('div', { class: 'pm-account-facts' });
    status = h('div', { class: 'pm-account-status', role: 'status', hidden: true });
    const action = (key, handler, classes = '') => button(translate(key === 'edit-models' ? 'editModels' : key), classes, handler, { 'data-account-action': key });
    const saveButton = action('save', save, 'pm-primary');
    const loginButton = action('login', () => leave(onLogin));
    const logoutButton = action('logout', logout);
    const refreshButton = action('refresh', async () => {
      if (busy) return; setBusy(true); try { await refresh({ resetForm: true }); } finally { if (!disposed) setBusy(false); }
    });
    controls = [saveButton, loginButton, logoutButton, refreshButton];
    const extra = [];
    if (!nativeOnly()) {
      const editButton = action('edit-models', () => leave(onEditConfiguration));
      controls.push(editButton); extra.push(editButton);
    }
    card.append(
      h('header', { class: 'pm-account-head' }, h('h2', { id: titleId, class: 'pm-dialog-title', text: translate('title', { provider: current.displayName || providerId }) })),
      h('div', { class: 'pm-account-body' }, facts,
        field(translate('name'), name), h('label', { class: 'pm-account-enabled' }, enabled, h('span', { text: translate('enabled') })),
        h('p', { class: 'pm-account-note', text: translate(nativeOnly() ? 'metadataOnly' : 'configuration') }), status,
        h('div', { class: 'pm-account-tools' }, ...extra, loginButton, logoutButton, refreshButton)),
      h('footer', { class: 'pm-account-actions' }, action('close', () => { void close(); }, 'pm-btn-ghost'), saveButton),
    );
    renderFacts(); setBusy(false);
  }, () => {
    disposed = true; readGeneration += 1;
    // Replacement by another surface must still cancel this account's flow.
    // The helper owns cancellation/readback; its result cannot touch a new card.
    if (logoutHandle) { try { void logoutHandle.cancel(); } catch { /* Unknown is not success. */ } }
    invoke(onClosed);
  }, { className: 'pm-account-dialog', labelledBy: titleId, onCancel: () => { void close(); } });
  return { close, refresh };
}
