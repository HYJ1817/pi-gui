import { getJSON, sendJSON } from './api.js';
import { onUiLanguageChange, uiText } from './ui-language.js';
import { createSettingsRow, createSettingsToggle } from './ui/primitives.js';

/* Application-scoped tool permission preference. The server remains the
 * authority, so an unavailable or stale read never appears as an enabled
 * switch in the settings page. */
export function createToolApprovalRow({ setStatus = () => {} } = {}) {
  let disposed = false;
  let request = 0;
  let confirmed = false;
  let known = false;
  let phase = 'loading';
  let feedback = null;
  const controller = new AbortController();
  const detail = document.createElement('span');
  const control = document.createElement('div');
  control.className = 'appearance-font-control appearance-tool-approval-control';
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'btn tiny ghost';
  reset.hidden = true;
  reset.onclick = () => { void save(false, { reset: true }); };
  const toggle = createSettingsToggle({
    checked: false,
    disabled: true,
    ariaLabel: '',
    onChange: next => save(next),
  });
  control.append(toggle.element, reset);

  const row = createSettingsRow({
    label: uiText('执行工具前确认', 'Confirm before running tools'),
    detail,
    control,
    extraClass: 'appearance-tool-approval-row',
    flat: true,
    divider: false,
  });
  const label = row.querySelector('.settings-row-title > span');

  function detailText() {
    if (phase === 'loading') return uiText('正在读取工具审批状态…', 'Loading tool approval status…');
    if (phase === 'resetting') return uiText('正在重置为关闭…', 'Resetting to off…');
    if (phase === 'load-error' || phase === 'reset-error' || phase === 'saving' && !known) {
      return uiText('状态不可读，可尝试重置为关闭。', 'Status unavailable. You can try resetting to off.');
    }
    if (phase === 'save-error') {
      return uiText('设置未能保存。若状态不可读，可重置为关闭。', 'Could not save. Reset to off if the status cannot be read.');
    }
    return uiText(
      'bash、write、edit 等工具执行前显示确认。部分只读调用可在本会话内记住相同参数。更改设置会清除记忆。',
      'Ask before running tools such as bash, write, and edit. Identical read-only calls can be allowed for this session. Changing this setting clears decisions.'
    );
  }

  function feedbackText() {
    if (feedback?.type === 'load-error') return uiText('工具审批状态不可用，请重试。', 'Tool approval status is unavailable. Try again.');
    if (feedback?.type === 'reset-error') return uiText('工具审批状态重置失败，请重试。', 'Could not reset tool approval settings. Try again.');
    if (feedback?.type === 'saving') return uiText('正在保存工具审批设置…', 'Saving tool approval setting…');
    if (feedback?.type === 'resetting') return uiText('正在重置工具审批设置…', 'Resetting tool approval setting…');
    if (feedback?.type === 'save-error') return uiText('工具审批设置未能保存，请重试。', 'Could not save tool approval settings. Try again.');
    if (feedback?.type === 'saved') {
      return feedback.enabled
        ? uiText('已开启执行前工具确认。', 'Tool confirmation is on.')
        : uiText('已关闭执行前工具确认。', 'Tool confirmation is off.');
    }
    return '';
  }

  function renderLanguage() {
    label.textContent = uiText('执行工具前确认', 'Confirm before running tools');
    toggle.element.setAttribute('aria-label', uiText('执行工具前确认', 'Confirm before running tools'));
    reset.textContent = uiText('重置为关闭', 'Reset to off');
    reset.setAttribute('aria-label', uiText('重置工具审批为关闭', 'Reset tool approval to off'));
    detail.textContent = detailText();
    const resetVisible = ['load-error', 'save-error', 'reset-error', 'resetting'].includes(phase);
    reset.hidden = !resetVisible;
    reset.disabled = phase === 'loading' || phase === 'saving' || phase === 'resetting';
    toggle.setDisabled(phase === 'loading' || phase === 'saving' || phase === 'resetting' || !known);
    if (feedback) setStatus(feedbackText(), feedback.type.endsWith('error') ? 'error' : '');
  }

  renderLanguage();
  const unsubscribeLanguage = onUiLanguageChange(renderLanguage);

  function setFeedback(type, enabled) {
    feedback = type ? { type, enabled } : null;
    if (!disposed) renderLanguage();
  }

  async function save(next, { reset: resetting = false } = {}) {
    if (phase === 'saving' || phase === 'resetting') return false;
    const ticket = ++request;
    const wasKnown = known;
    const previous = confirmed;
    phase = resetting ? 'resetting' : 'saving';
    setFeedback(resetting ? 'resetting' : 'saving');
    const result = await sendJSON('/api/approvals/settings', {
      method: 'PUT',
      body: { enabled: next === true },
      applicationScoped: true,
      signal: controller.signal,
    });
    if (disposed || ticket !== request) return false;
    if (!result?.ok || typeof result.enabled !== 'boolean') {
      known = wasKnown;
      confirmed = wasKnown ? previous : false;
      phase = wasKnown ? 'save-error' : resetting ? 'reset-error' : 'save-error';
      toggle.setChecked(confirmed);
      setFeedback(phase === 'reset-error' ? 'reset-error' : 'save-error');
      return false;
    }
    known = true;
    confirmed = result.enabled;
    phase = 'ready';
    toggle.setChecked(confirmed);
    setFeedback('saved', confirmed);
    return true;
  }

  async function load() {
    const ticket = ++request;
    const result = await getJSON('/api/approvals/settings', undefined, { signal: controller.signal });
    if (disposed || ticket !== request) return;
    if (!result?.ok || typeof result.enabled !== 'boolean') {
      phase = 'load-error';
      known = false;
      confirmed = false;
      toggle.setDisabled(true);
      setFeedback('load-error');
      return;
    }
    known = true;
    confirmed = result.enabled;
    phase = 'ready';
    toggle.setChecked(confirmed);
    setFeedback(null);
  }

  void load();
  return {
    row,
    dispose() {
      disposed = true;
      request++;
      unsubscribeLanguage();
      controller.abort();
    },
  };
}
