import { loadPromptSuggestionSettings, promptSuggestionSettings, promptSuggestionsEnabled,
  onPromptSuggestionSettings } from './prompt-suggestion-settings.js';
import { normalizePromptSuggestion } from './prompt-suggestion-model.js';
import { uiText, onUiLanguageChange } from './ui-language.js';

const OWNER_KEYS = ['backendInstance','projectId','repoId','workspaceId','workspaceEpoch','conversationId','runtimeId','runtimeGeneration','sessionId'];
const ownerKey = owner => owner ? JSON.stringify(OWNER_KEYS.map(key => owner[key] ?? null)) : null;

function failureText(reason) {
  switch (reason) {
    case 'no_suggestion': return uiText('本次预测没有可用建议，可直接输入。', 'No usable suggestion this time. You can keep typing.');
    case 'not_enabled': return uiText('服务端未确认开启预测，请检查预测设置。', 'Suggestions are not confirmed on the server. Check your settings.');
    case 'context_unavailable': return uiText('本轮内容不适合预测或已过期，可直接输入。', 'This turn is ineligible or too old for a suggestion. You can keep typing.');
    case 'session_unavailable': return uiText('无法核实当前会话，已跳过预测。', 'Could not verify this session. Suggestion skipped.');
    case 'route_unverified': return uiText('无法核实当前模型，已跳过预测。请检查模型设置。', 'Could not verify the current model. Check your model settings.');
    case 'profile_unverified': return uiText('无法确认模型配置与会话一致，请重新连接会话。', 'Could not verify the model configuration. Reconnect this session.');
    case 'busy': return uiText('预测服务繁忙，本轮已跳过。', 'The suggestion service is busy. This turn was skipped.');
    case 'duplicate': return uiText('本轮预测请求已处理，不会重复请求。', 'This turn’s suggestion request was already handled.');
    case 'timeout': return uiText('下一条消息预测超时，可直接输入。', 'Suggestion timed out. You can keep typing.');
    case 'unsupported': return uiText('当前 Pi 不支持独立预测。', 'This Pi version does not support standalone suggestions.');
    case 'model_unavailable': return uiText('预测失败，当前模型不可用。请检查模型配置。', 'Suggestion failed. Check the current model configuration.');
    case 'unavailable': return uiText('预测服务暂时不可用，可直接输入。', 'Suggestions are temporarily unavailable. You can keep typing.');
    case 'output_limit': return uiText('预测结果超出长度限制，未显示建议。', 'The suggestion exceeded the output limit.');
    case 'generation_failed': return uiText('下一条消息预测失败，可直接输入。', 'Suggestion failed. You can keep typing.');
    default: return '';
  }
}

export function createRuntimePromptSuggestion({ input, scope, request, delay = 300 }) {
  const doc = input.ownerDocument, win = doc.defaultView;
  const button = doc.createElement('button'), copy = doc.createElement('span'), hint = doc.createElement('kbd');
  const announcement = doc.createElement('span'), spoken = doc.createTextNode('');
  announcement.className = 'rtc-prompt-announcer';
  announcement.setAttribute('role', 'status');
  announcement.setAttribute('aria-live', 'polite');
  announcement.setAttribute('aria-atomic', 'true');
  announcement.append(spoken);
  button.className = 'rtc-prompt-suggestion';
  button.type = 'button';
  button.hidden = true;
  hint.textContent = 'Tab';
  button.append(copy, hint);
  let observation = null, suggestion = '', timer = null, requestAbort = null, composed = false, disposed = false, visibility = null;
  let pendingSettings = null;
  let expiry = null;
  function stopWatching() {
    if (expiry !== null) win.clearTimeout(expiry);
    expiry = null;
    visibility?.disconnect();
    visibility = null;
  }
  function watchComposer(until) {
    if (visibility || typeof win.MutationObserver !== 'function') return;
    visibility = new win.MutationObserver(refresh);
    visibility.observe(doc.body, { subtree: true, attributes: true,
      attributeFilter: until === undefined ? ['hidden','aria-expanded','class','inert','style'] : ['hidden','aria-expanded'] });
    visibility.observe(input, { attributes: true, attributeFilter: ['readonly','disabled','aria-expanded'] });
    if (until !== undefined) expiry = win.setTimeout(clear, Math.max(0, until - Date.now()));
  }
  const clear = () => {
    pendingSettings = null;
    observation = null;
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
    requestAbort?.abort();
    requestAbort = null;
    stopWatching();
    suggestion = '';
    if (spoken.data) spoken.data = '';
    render();
  };
  const identityMatches = current => observation && current && current.epoch === observation.epoch
    && current.branch === observation.branch && ownerKey(current.owner) === observation.ownerId;
  const currentObservation = current => !disposed && promptSuggestionsEnabled() && identityMatches(current) && !composed;
  const emptyObservation = current => currentObservation(current) && !input.value.length;
  const valid = current => emptyObservation(current) && !input.disabled && !input.readOnly;
  function visible(current = scope()) {
    return !!suggestion && valid(current) && current.eligible && !current.competing;
  }
  function render() {
    const current = scope();
    const failure = observation?.failure && valid(current) && current.eligible && !current.competing
      ? failureText(observation.failure) : '';
    if (failure) {
      if (announcement.className !== 'rtc-draft-notice') announcement.className = 'rtc-draft-notice';
      if (spoken.data !== failure) spoken.data = failure;
    } else if (announcement.className !== 'rtc-prompt-announcer') {
      spoken.data = '';
      announcement.className = 'rtc-prompt-announcer';
    }
    const hidden = !visible(current);
    if (button.hidden !== hidden) button.hidden = hidden;
    if (!button.hidden) {
      copy.textContent = suggestion;
      button.setAttribute('aria-label', uiText('补全建议：', 'Insert suggestion: ') + suggestion);
      button.title = uiText('填入输入框，不会自动发送', 'Insert into the draft without sending');
      if (doc.activeElement === input && !observation.announced && announcement.isConnected) {
        observation.announced = true;
        spoken.data = uiText('有一条建议，按 Tab 补全。', 'A suggestion is available. Press Tab to insert it.');
      }
    } else {
      copy.textContent = '';
      button.removeAttribute('aria-label');
    }
  }
  function refresh() {
    const current = scope();
    if ((current?.competing || !current?.eligible || !valid(current)) && requestAbort) {
      clear(); // dispatched, so do not repeat it after closing the competing owner
      return;
    }
    if (observation && (observation.waiting
      ? !currentObservation(current) || input.value.length > 0 && observation.waiting !== current?.pendingSubmission
      : !emptyObservation(current))) clear();
    else { maybeFetch(current); render(); }
  }
  function listen(frame, until = Date.now() + 8000) {
    if (disposed || frame?.type !== 'runtime_event') { refresh(); return; }
    const current = scope();
    if (!current || ownerKey(frame.owner) !== ownerKey(current.owner)) { refresh(); return; }
    const event = frame.event;
    if (['execution_submission','execution_branch','execution_stop','agent_start','stop_state','message_edit','bridge_status'].includes(event?.type)) clear();
    if (frame._replay) return;
    if (event?.type === 'agent_start' && !promptSuggestionSettings()) void loadPromptSuggestionSettings();
    const terminal = event?.generationResult;
    if (event?.type !== 'agent_settled' || event.aborted || terminal?.outcome !== 'success'
      || terminal.hasVisibleOutput !== true || !Number.isSafeInteger(frame.eventSequence)
      || (event.generationRequestId && event.generationRequestId !== terminal.requestId)
      || current.branch !== frame.execution?.branchEpoch || composed) return;
    if (!promptSuggestionSettings()) {
      // Keep just one live turn within the same 8 s freshness budget. A
      // switch, new run or user edit revokes it even if the owner returns.
      if (input.value.length && current.pendingSubmission?.promptId !== terminal.requestId) return;
      const candidate = pendingSettings = { epoch: current.epoch, until: Date.now() + 8000 };
      void loadPromptSuggestionSettings().then(() => {
        if (disposed || pendingSettings !== candidate) return;
        pendingSettings = null;
        if (!promptSuggestionsEnabled() || Date.now() > candidate.until || scope()?.epoch !== candidate.epoch) return;
        // GET can already reflect a newer opt-in even before its SSE
        // notification. Both timestamps come from the same backend.
        const settings = promptSuggestionSettings();
        if (settings.revision && settings.changedAt === null) return;
        listen(frame, candidate.until);
      });
      return;
    }
    if (!promptSuggestionsEnabled()) return;
    const { changedAt } = promptSuggestionSettings();
    if (changedAt && !(frame.execution.observedAt > changedAt)) return;
    if (observation?.cursor === frame.eventSequence && identityMatches(current)) return;
    const admitted = current.pendingSubmission?.promptId && current.pendingSubmission.promptId === terminal.requestId
      ? current.pendingSubmission : null;
    if (input.value.length && !admitted) return;
    clear();
    observation = { owner: { ...frame.owner }, ownerId: ownerKey(frame.owner), cursor: frame.eventSequence,
      epoch: current.epoch, branch: current.branch, waiting: admitted, until };
    maybeFetch(current);
  }
  function confirm(lease, accepted) {
    if (!observation || observation.waiting !== lease) return;
    // The receipt can precede the draw that unlocks the empty composer.
    if (!accepted || !emptyObservation(scope())) { clear(); return; }
    observation.waiting = null;
    maybeFetch(scope());
  }
  function readyToFetch(current) {
    if (!emptyObservation(current) || !current.eligible || Date.now() > observation.until) return false;
    // Closing a modal/popover or unlocking the input need not redraw Runtime.
    if (current.competing || input.disabled || input.readOnly) {
      watchComposer(observation.until);
      return false;
    }
    return true;
  }
  function maybeFetch(current) {
    const captured = observation;
    if (!captured || captured.waiting || captured.attempted || timer !== null || !readyToFetch(current)) return;
    stopWatching();
    timer = win.setTimeout(async () => {
      timer = null;
      if (observation !== captured || !readyToFetch(scope())) return;
      captured.attempted = true;
      const controller = requestAbort = new AbortController();
      watchComposer();
      try {
        let result;
        try { result = await request(captured.owner, captured.cursor, controller.signal); }
        catch { result = { ok: false }; }
        if (observation !== captured || controller.signal.aborted || result?.aborted) return;
        const current = scope();
        if (!valid(current) || current.competing || !current.eligible) return;
        if (result?.ok !== true) captured.failure = 'unavailable';
        else {
          suggestion = normalizePromptSuggestion(result.suggestion) || '';
          // Also handle older servers returning a bare null. Never render
          // unrecognized server strings or revive revoked requests.
          if (!suggestion && !['cancelled','stale'].includes(result.reason)) {
            captured.failure = failureText(result.reason) ? result.reason : 'no_suggestion';
          }
        }
        render();
      } finally {
        if (requestAbort === controller) {
          requestAbort = null;
          stopWatching();
        }
      }
    }, delay);
  }
  function accept() {
    if (!visible()) return false;
    const value = suggestion;
    clear();
    input.focus({ preventScroll: true });
    // Chromium/Electron's insertText is a single native undo entry. Fallback
    // integrations still get the normal input event, never a send action.
    try { if (doc.execCommand?.('insertText', false, value) && input.value === value) return true; } catch { /* portable fallback */ }
    input.setRangeText(value, 0, input.value.length, 'end');
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    return true;
  }
  function handleKeydown(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.shiftKey
      || event.altKey || event.metaKey || event.ctrlKey || !visible()) return false;
    if (event.key === 'Escape') { event.preventDefault(); clear(); return true; }
    if (event.key !== 'Tab' || event.repeat || doc.activeElement !== input) return false;
    if (!accept()) return false;
    event.preventDefault();
    return true;
  }
  const edit = () => { if (pendingSettings || observation?.waiting) clear(); else refresh(); };
  const start = () => { composed = true; clear(); };
  const end = () => { composed = false; refresh(); };
  button.addEventListener('click', accept);
  input.addEventListener('input', edit);
  input.addEventListener('focus', render);
  input.addEventListener('compositionstart', start);
  input.addEventListener('compositionend', end);
  const offSettings = onPromptSuggestionSettings((_, fromRead) => {
    // Later consent changes (including a broadcast while GET is pending)
    // must never authorize a turn that finished before the user opted in.
    if (!fromRead) pendingSettings = null;
    refresh();
  });
  const offLanguage = onUiLanguageChange(render);
  return { button, announcement, listen, confirm, refresh, clear, handleKeydown, dispose() {
    disposed = true; clear(); offLanguage();
    offSettings();
    input.removeEventListener('input', edit);
    input.removeEventListener('focus', render);
    input.removeEventListener('compositionstart', start);
    input.removeEventListener('compositionend', end);
    button.removeEventListener('click', accept);
    announcement.remove();
    button.remove();
  } };
}
