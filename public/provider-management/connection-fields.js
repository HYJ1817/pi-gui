/* 服务身份与凭据区。
 *
 * API Key 在这里直接录入，沿用 Pi 原生凭据槽。表单草稿和模型配置只保留
 * 凭据状态，不保留输入值；环境变量引用仍由高级设置管理。 */

import {
  credentialSourceLabel,
  isOAuth,
  oauthAccountLabel,
  oauthCredentialStored,
  serviceCredentialText,
} from './catalog.js';
import { credentialClearSupport } from './state.js';
import { CREDENTIAL_REASON } from './credentials.js';
import { button, field, h, icon } from './dom.js';
import { createPicker } from '../ui/picker.js';
import { EMPTY_API_KEY_NOTICE, EMPTY_API_KEY_NOTICE_EN } from '../model-config-status.js';
import { uiText } from '../ui-language.js';

export const API_OPTIONS = Object.freeze([
  { value: 'openai-completions', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'google-generative-ai', label: 'Google Gemini' },
]);

/* 本地输入独立于 Pi SDK；暂存与保存分别检查 SDK 和本机存储。 */
function credentialCapability(snapshot, { legacy = false, credentialStatus = null } = {}) {
  if (legacy) {
    return { available: false, reason: '兼容模式不支持 API Key 输入；可在高级设置配置环境变量。' };
  }
  const capabilities = snapshot?.capabilities || {};
  const bridge = globalThis.window?.piGuiDesktop?.providerCredentials;
  if (!bridge || typeof bridge.status !== 'function') {
    return { available: false, reason: CREDENTIAL_REASON.web };
  }
  const stagingAvailable = capabilities.privateDesktopBridge === true && capabilities.keyStaging === true &&
    (!credentialStatus || credentialStatus.available === true && credentialStatus.keyStaging === true);
  const inputAvailable = credentialStatus ? credentialStatus.available === true &&
    (credentialStatus.keyInput ?? credentialStatus.keyStaging) === true : stagingAvailable;
  if (!inputAvailable) {
    return {
      available: false,
      nativePersistence: false,
      reason: credentialStatus?.reason || '暂时无法输入 API Key。请检查桌面连接及凭据存储权限后重试。',
    };
  }
  return { available: true,
    keyStaging: stagingAvailable,
    operationReason: !stagingAvailable ? credentialStatus?.reason || CREDENTIAL_REASON.sdk_unqualified : '',
    nativePersistence: capabilities.nativeCredentialPersistence === true && credentialStatus?.nativePersistence === true,
    storageReason: credentialStatus?.reason || '' };
}

function cloneCredentialRow() {
  return h('div', { class: 'pm-credential-block pm-clone-credential' },
    h('div', { class: 'pm-credential-head' },
      h('div', {},
        h('div', { class: 'pm-field-label', text: 'API Key' }),
        h('div', { class: 'pm-credential-status', text: '复制不携带凭据' }),
      ),
    ),
    h('div', { class: 'pm-credential-note' },
      icon('lock', 14),
      h('span', { text: '源服务的密钥、环境变量引用与 Pi 本机凭据都不会复制；保存后再为新服务配置。' }),
    ),
  );
}

function credentialRow({ draft, snapshot, legacy = false, credentialStatus, keyInputState, onKeyInput, onRetryCredentials, onRepairCredentials, onClearCredential, onDiscardStage, error }) {
  const capability = credentialCapability(snapshot, { legacy, credentialStatus });
  const source = draft.credentialState?.source || 'none';
  const configOwned = ['env', 'literal', 'command'].includes(source);
  const unknownSource = !configOwned && source !== 'pi-credential' && source !== 'none';
  // 清除按钮只暂存用户意图；实际保存仍复核私有存储，不能提前显示已清除。
  const persistenceReady = capability.available && capability.nativePersistence === true;
  const clear = credentialClearSupport(draft, {
    native: capability.keyStaging === true && source === 'pi-credential',
    unavailableReason: source === 'pi-credential' && !capability.keyStaging ? capability.reason || capability.operationReason : '',
  });
  const hasCredential = draft.credentialState
    && draft.credentialState.state !== 'none'
    && draft.credentialState.source !== 'none';
  const nativeClearing = draft.nativeStage?.action === 'clear';
  const clearing = draft.credentialAction?.type === 'none' || nativeClearing;
  const canClear = clear.supported && !legacy;
  // 只有 Pi 本机凭据才用“本机”二字；未知来源或兼容模式不能借用这个说法。
  const clearLabel = clear.native ? '清除本机凭据' : canClear ? '清除配置凭据' : clear.source === 'pi-credential' ? '清除本机凭据' : '清除凭据';
  const clearReason = legacy
    ? clear.supported
      ? '兼容模式不会写入清除操作；如需移除配置凭据，请开启管理接口或直接检查 Pi 配置。'
      : clear.reason
    : clear.reason;
  const staged = draft.nativeStage?.action === 'set';
  const statusText = nativeClearing
    ? '保存后清除密钥'
    : clearing
      ? `保存后移除配置中的${clear.label || '凭据'}`
      : hasCredential ? serviceCredentialText({ credentialState: draft.credentialState }) : '未配置凭据';
  const inputBlockedReason = !capability.available ? capability.reason
    : configOwned ? '请先清除现有配置凭据并保存；环境变量引用可在高级设置修改。'
    : unknownSource ? '凭据来源未知，无法安全替换；请先检查 Pi 中的认证来源。' : '';
  const committing = keyInputState?.committing === true;
  const waitingNote = '等待保存结果，完成后可继续编辑密钥。';
  const inputDisabled = Boolean(inputBlockedReason) || draft.readOnly === true || keyInputState?.busy === true || committing;
  const repairAvailable = !legacy && !persistenceReady && credentialStatus?.storageRepairAvailable === true;
  const problemText = credentialStatus?.storageRepairError || (credentialStatus?.reasonCode === 'storage_unqualified'
    ? '凭据存储权限需要修复' : capability.available ? 'API Key 暂时无法保存或使用' : 'API Key 输入暂不可用');
  const key = keyInputState || { value: '', revealed: false };
  const placeholder = hasCredential ? '输入新的 API Key' : '输入 API Key';
  const keyInput = h('input', {
    class: 'pm-input ds-input pm-api-key-input',
    type: key.revealed === true ? 'text' : 'password',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    disabled: inputDisabled,
    'aria-label': 'API Key',
    'aria-describedby': 'pmCredentialNote',
    'data-provider-api-key': 'true',
    placeholder: inputBlockedReason || placeholder,
    title: committing ? waitingNote : inputBlockedReason,
  });
  keyInput.value = String(key.value || '');
  const status = h('div', { class: 'pm-credential-status', text: statusText, title: statusText, hidden: Boolean(keyInput.value) });
  const hint = h('span', { id: 'pmCredentialNote', class: 'pm-field-hint', text: '本地无密钥服务可留空。', hidden: Boolean(keyInput.value) });
  keyInput.addEventListener('input', () => {
    if (!keyInput.isConnected) { keyInput.value = ''; return; }
    if (keyInput.disabled) { keyInput.value = String(key.value || ''); return; }
    onKeyInput?.(keyInput.value);
    status.hidden = hint.hidden = Boolean(keyInput.value);
    reveal.disabled = inputDisabled || !keyInput.value;
    cancelInput.hidden = !keyInput.value;
    if (!keyInput.value) {
      key.revealed = false;
      keyInput.type = 'password';
      reveal.setAttribute('aria-label', '显示 API Key');
      reveal.title = '显示 API Key';
    }
  });
  const reveal = h('button', {
    type: 'button', class: 'pm-icon-btn pm-api-key-visibility',
    'aria-label': key.revealed === true ? '隐藏 API Key' : '显示 API Key',
    title: key.revealed === true ? '隐藏 API Key' : '显示 API Key',
    disabled: inputDisabled || !keyInput.value,
    'data-toggle-api-key-visibility': 'true',
    on: { click: () => {
      key.revealed = !key.revealed;
      keyInput.type = key.revealed ? 'text' : 'password';
      const label = key.revealed ? '隐藏 API Key' : '显示 API Key';
      reveal.setAttribute('aria-label', label);
      reveal.title = label;
    } },
  }, icon('eye', 15));
  const cancelInput = button('取消输入', 'pm-btn-ghost pm-btn-small pm-cancel-key-input' + (staged ? ' pm-discard-stage' : ''), () => {
    if (staged) return onDiscardStage?.();
    keyInput.value = '';
    keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    keyInput.focus();
  }, { hidden: !keyInput.value, disabled: inputDisabled });

  return h('div', { class: 'pm-credential-block' },
    h('div', { class: 'pm-credential-head' },
      h('div', { class: 'pm-field-label', text: 'API Key' }),
      status,
    ),
    h('div', { class: 'pm-credential-controls' },
      h('div', { class: 'pm-api-key-control' }, keyInput, reveal),
    ),
    h('div', { class: 'pm-credential-controls pm-credential-actions-row' },
      h('div', { class: 'pm-credential-actions' },
        cancelInput,
        nativeClearing && !legacy
          ? button('撤销清除', 'pm-btn-ghost pm-btn-small pm-discard-stage', () => onDiscardStage?.(), { disabled: committing })
          : null,
        hasCredential && !clearing
          ? button(clearLabel, 'pm-btn-ghost pm-btn-small pm-clear-credential', () => onClearCredential?.({ native: clear.native === true }), {
            disabled: !canClear || committing,
            title: committing ? waitingNote : clearReason,
          })
          : null,
      ),
    ),
    error ? h('div', { class: 'pm-field-error', role: 'alert', text: error }) : null,
    hasCredential && !canClear && capability.available
      ? h('details', { class: 'pm-credential-note pm-clear-note' },
        h('summary', { text: '凭据清除说明' }),
        h('div', { class: 'pm-credential-detail' },
        icon('info', 14),
        h('span', { text: clearReason })),
      )
      : null,
    committing
      ? h('span', { id: 'pmCredentialNote', class: 'pm-field-hint', role: 'status', text: waitingNote })
      : capability.available && !repairAvailable && !capability.operationReason
        ? hint
      : [h('div', { class: 'pm-credential-recovery' },
        h('span', { class: 'pm-credential-problem', role: 'status', text: problemText }),
        repairAvailable ? button('修复存储权限', 'pm-btn pm-btn-small pm-credential-repair', () => onRepairCredentials?.()) : null),
      h('details', { class: `pm-credential-note${hasCredential && !canClear ? ' pm-clear-note' : ''}`, id: 'pmCredentialNote' },
        h('summary', { text: '查看详情' }),
        h('div', { class: 'pm-credential-detail' },
          h('span', { text: capability.reason || capability.operationReason }),
          !legacy && globalThis.window?.piGuiDesktop?.providerCredentials
            ? button('重试', 'pm-btn-ghost pm-btn-small pm-credential-retry', () => onRetryCredentials?.()) : null))],
  );
}

export function renderConnectionFields({
  draft,
  snapshot,
  item,
  legacy = false,
  credentialStatus = null,
  errors = {},
  keyInputState = null,
  onDispatch = () => {},
  onOpenAuth = () => {},
  onKeyInput = () => {},
  onRetryCredentials = () => {},
  onRepairCredentials = () => {},
  onClearCredential = () => {},
  onDiscardStage = () => {},
}) {
  const root = h('div', { class: 'pm-connection-fields' });
  const subscription = draft.mode !== 'clone' && (draft.authMode === 'oauth' || isOAuth(item));
  if (subscription) {
    const stored = oauthCredentialStored(snapshot, draft.providerId);
    root.appendChild(h('div', { class: 'pm-oauth-panel' },
      h('div', { class: 'pm-oauth-status' },
        icon('lock', 16),
        h('div', {},
          h('div', { class: 'pm-oauth-title', text: `${oauthAccountLabel(item || { authMode: 'oauth' })} · ${stored === true ? '本机已保存' : stored === false ? '未保存本机凭据' : '认证状态未知'}` }),
          h('div', { class: 'pm-oauth-detail', text: '账户状态来自 Pi 认证；这里不显示、也不接收令牌。' }),
        ),
      ),
      button('管理登录', 'pm-btn pm-btn-small', onOpenAuth),
      h('div', { class: 'pm-oauth-pending' },
        icon('info', 14),
        h('span', { text: 'OAuth 账户的模型候选来自 Pi；这里不写入 API Key，也不会伪造模型列表。' }),
      ),
    ));
    return root;
  }

  const locked = draft.readOnly === true;
  if (draft.configurationIssue === 'empty_api_key') root.append(h('div', {
    class: 'pm-current-model-warning', role: 'alert', 'data-model-config-issue': 'empty_api_key',
  }, h('p', { text: uiText(EMPTY_API_KEY_NOTICE, EMPTY_API_KEY_NOTICE_EN) })));
  const nameInput = h('input', {
    class: 'pm-input ds-input', type: 'text', value: draft.displayName,
    placeholder: '例如：我的中转服务', 'aria-label': '服务名称', disabled: locked,
    readOnly: legacy,
  });
  nameInput.addEventListener('input', () => onDispatch({ type: 'field', field: 'displayName', value: nameInput.value }));
  const baseInput = h('input', {
    class: 'pm-input ds-input', type: 'url', value: draft.connection?.baseUrl || '',
    placeholder: 'https://api.example.com/v1', spellcheck: 'false', autocomplete: 'off',
    disabled: locked, 'aria-label': 'Base URL', 'data-connection-base-url': 'true',
  });
  baseInput.addEventListener('input', () => onDispatch({ type: 'connection-field', field: 'baseUrl', value: baseInput.value }));
  const picker = createPicker({ value: draft.connection?.api || 'openai-completions', options: API_OPTIONS,
    label: 'API 类型', tabBehavior: 'advance', disabled: locked,
    onSelect: value => { onDispatch({ type: 'connection-field', field: 'api', value }); },
  });
  root.dispose = () => {
    const input = root.querySelector('[data-provider-api-key]');
    if (input) input.value = '';
    picker.destroy();
  };
  root.append(
    h('div', { class: 'pm-config-primary' },
      field('服务名称', nameInput, { error: errors.displayName }),
      draft.mode === 'clone' ? cloneCredentialRow() : credentialRow({ draft, snapshot, legacy, credentialStatus,
        keyInputState, onKeyInput, onRetryCredentials, onRepairCredentials, onClearCredential, onDiscardStage, error: errors.envReference })),
    h('div', { class: 'pm-connection-grid' },
      field('Base URL', baseInput, { error: errors.connection }),
      field('API 类型', picker.element, { error: errors.connectionApi })),
  );
  return root;
}

export function credentialSummary(draft) {
  if (draft.nativeStage?.action === 'set') return 'API Key';
  if (draft.nativeStage?.action === 'clear') return '保存后清除 Pi 本机凭据';
  const text = serviceCredentialText({ credentialState: draft.credentialState });
  if (draft.credentialAction?.type === 'none') return '保存后清除凭据';
  if (draft.envReference) return `环境变量 ${draft.envReference}`;
  return text;
}

export function credentialSourceText(state) {
  return credentialSourceLabel(state);
}
