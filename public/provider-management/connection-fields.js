/* 服务身份与凭据区。
 *
 * 关键边界：**主页面永远没有密钥输入框**。
 * 这里只展示凭据状态、固定的安全触发器（P5 接入前 disabled），
 * 以及非秘密的环境变量引用 $NAME。 */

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

export const API_OPTIONS = Object.freeze([
  { value: 'openai-completions', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'google-generative-ai', label: 'Google Gemini' },
]);

/* 凭据入口的真实可用性 = 私有桥 API 存在 + 快照能力（握手/SDK/存储资格）
 * 都成立。网页版、未握手、未开启输入或存储资格不足都必须禁用并说明原因，
 * 不能为了「按钮看起来能用」而放宽 P2/P3 的安全条件。存储不合格时连暂存
 * 都不允许——密钥不能先进入受限窗，再指望保存阶段拒绝。 */
function credentialCapability(snapshot, { legacy = false, credentialStatus = null } = {}) {
  if (legacy) {
    return { available: false, reason: '兼容模式不提供安全凭据窗口；这里只写 $NAME 环境变量引用。' };
  }
  const capabilities = snapshot?.capabilities || {};
  const bridge = globalThis.window?.piGuiDesktop?.providerCredentials;
  if (!bridge || typeof bridge.open !== 'function') {
    return { available: false, reason: CREDENTIAL_REASON.web };
  }
  if (capabilities.privateDesktopBridge !== true || capabilities.keyStaging !== true ||
      capabilities.nativeCredentialPersistence !== true || (credentialStatus &&
        (credentialStatus.available !== true || credentialStatus.nativePersistence !== true))) {
    return {
      available: false,
      nativePersistence: false,
      reason: credentialStatus?.reason || '暂时无法输入 API Key。请检查桌面连接及凭据存储权限后重试。',
    };
  }
  return { available: true, nativePersistence: true, storageReason: '' };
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

function credentialRow({ draft, snapshot, legacy = false, credentialStatus, onCredentialTrigger, onRetryCredentials, onRepairCredentials, onClearCredential, onDiscardStage, error }) {
  const capability = credentialCapability(snapshot, { legacy, credentialStatus });
  const source = draft.credentialState?.source || 'none';
  const configOwned = ['env', 'literal', 'command'].includes(source);
  const unknownSource = !configOwned && source !== 'pi-credential' && source !== 'none';
  // 本机凭据的清除同样要经过私有桥与存储安全资格；资格不足时不能假装已清除。
  const persistenceReady = capability.available && capability.nativePersistence === true;
  const clear = credentialClearSupport(draft, {
    native: persistenceReady && source === 'pi-credential',
    // 桌面端存储资格不足时，不能把原因说成“网页版或私有桥不可用”。
    unavailableReason: source === 'pi-credential' && !capability.available ? capability.reason : '',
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
    : staged
      ? '新密钥已就绪，保存后生效'
      : clearing
        ? `保存后移除配置中的${clear.label || '凭据'}`
        : hasCredential ? serviceCredentialText({ credentialState: draft.credentialState }) : '未配置凭据';
  // 配置内的 env/literal/command 凭据不能由本机凭据窗口替换；否则保存会
  // 被后端以 credential_target_conflict 拒绝，界面必须先把原因说清楚。
  const triggerBlockedReason = !capability.available ? capability.reason
    : configOwned ? '请先清除现有配置凭据，再更换 API Key；环境变量引用可在高级设置修改。'
      : unknownSource ? '凭据来源未知，无法安全判断要替换哪个槽位；请先确认 Pi 中的认证来源。'
        : '';
  const triggerDisabled = Boolean(triggerBlockedReason);
  const repairAvailable = !legacy && !capability.available && credentialStatus?.storageRepairAvailable === true;
  const problemText = credentialStatus?.storageRepairError || (credentialStatus?.reasonCode === 'storage_unqualified'
    ? '凭据存储权限需要修复' : 'API Key 输入暂不可用');

  const trigger = h('button', {
    type: 'button',
    class: `pm-btn pm-credential-trigger${triggerDisabled ? ' is-disabled' : ''}`,
    id: 'pmCredentialTrigger',
    'data-credential-trigger': 'true',
    disabled: triggerDisabled,
    'aria-describedby': 'pmCredentialNote',
    title: triggerDisabled ? triggerBlockedReason : '打开安全凭据输入',
  }, icon('key', 15), h('span', { text: hasCredential || staged ? '更换 API Key' : '粘贴 API Key' }));

  if (!triggerDisabled) trigger.addEventListener('click', () => onCredentialTrigger?.());
  else trigger.addEventListener('click', event => event.preventDefault());

  return h('div', { class: 'pm-credential-block' },
    h('div', { class: 'pm-credential-head' },
      h('div', { class: 'pm-field-label', text: 'API Key' }),
      h('div', { class: 'pm-credential-status', text: statusText, title: statusText }),
    ),
    h('div', { class: 'pm-credential-controls' },
      h('div', { class: 'pm-credential-actions' },
        draft.nativeStage && !legacy
          ? button('放弃暂存', 'pm-btn-ghost pm-btn-small pm-discard-stage', () => onDiscardStage?.())
          : null,
        hasCredential && !clearing
          ? button(clearLabel, 'pm-btn-ghost pm-btn-small pm-clear-credential', () => onClearCredential?.({ native: clear.native === true }), {
            disabled: !canClear,
            title: clearReason,
          })
          : null,
        trigger,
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
    capability.available
      ? h('span', { id: 'pmCredentialNote', class: 'pm-field-hint', text: '不使用密钥的本地服务可留空。' })
      : [h('div', { class: 'pm-credential-recovery' },
        h('span', { class: 'pm-credential-problem', role: 'status', text: problemText }),
        repairAvailable ? button('修复存储权限', 'pm-btn pm-btn-small pm-credential-repair', () => onRepairCredentials?.()) : null),
      h('details', { class: `pm-credential-note${hasCredential && !canClear ? ' pm-clear-note' : ''}`, id: 'pmCredentialNote' },
        h('summary', { text: '查看详情' }),
        h('div', { class: 'pm-credential-detail' },
          h('span', { text: capability.reason }),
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
  onDispatch = () => {},
  onOpenAuth = () => {},
  onCredentialTrigger = () => {},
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
  root.dispose = () => picker.destroy();
  root.append(
    h('div', { class: 'pm-config-primary' },
      field('服务名称', nameInput, { error: errors.displayName }),
      draft.mode === 'clone' ? cloneCredentialRow() : credentialRow({ draft, snapshot, legacy, credentialStatus,
        onCredentialTrigger, onRetryCredentials, onRepairCredentials, onClearCredential, onDiscardStage, error: errors.envReference })),
    h('div', { class: 'pm-connection-grid' },
      field('Base URL', baseInput, { error: errors.connection }),
      field('API 类型', picker.element, { error: errors.connectionApi })),
  );
  return root;
}

export function credentialSummary(draft) {
  if (draft.nativeStage?.action === 'set') return '已暂存 Pi 本机凭据';
  if (draft.nativeStage?.action === 'clear') return '保存后清除 Pi 本机凭据';
  const text = serviceCredentialText({ credentialState: draft.credentialState });
  if (draft.credentialAction?.type === 'none') return '保存后清除凭据';
  if (draft.envReference) return `环境变量 ${draft.envReference}`;
  return text;
}

export function credentialSourceText(state) {
  return credentialSourceLabel(state);
}
