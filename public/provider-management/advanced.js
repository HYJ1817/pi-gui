/* Low-frequency, non-secret provider settings. */
import { field, h, button } from './dom.js';

export function renderAdvanced({ draft, legacy = false, errors = {}, onDispatch = () => {}, onBack = () => {}, onImport = () => {} }) {
  const root = h('div', { class: 'pm-advanced-view', 'data-advanced-view': 'true' });
  const fields = h('div', { class: 'pm-advanced-fields' });
  const input = (label, value, attrs, action, hint = '', error = '') => {
    const control = h('input', { class: 'pm-input ds-input', type: 'text', value, autocomplete: 'off', spellcheck: 'false', 'aria-label': label, ...attrs });
    control.addEventListener('input', () => onDispatch({ ...action, value: control.value }));
    fields.append(field(label, control, { hint, error }));
  };
  input('供应商标识', draft.providerId, { class: 'pm-input ds-input pm-provider-id', readOnly: draft.mode === 'update', 'data-advanced-field': 'providerId' },
    { type: 'field', field: 'providerId' }, draft.mode === 'update' ? '保存后保持不变。' : '写入 Pi 配置的唯一标识。', errors.providerId);
  if (draft.authMode !== 'oauth') {
    for (const [name, key] of [['User-Agent', 'userAgent'], ['Originator', 'originator']]) {
      input(name, draft.connection?.headers?.[name] || '', { maxLength: 256, 'data-advanced-field': key },
        { type: 'connection-header', name }, '可选的客户端标识，将随目录和模型请求发送；请勿填写密钥。', name === 'User-Agent' ? errors.headers : '');
    }
    input('Models URL', draft.connection?.modelsUrl || '', { type: 'url', placeholder: '留空时根据 Base URL 自动推导', 'data-advanced-field': 'modelsUrl' },
      { type: 'connection-field', field: 'modelsUrl' }, '独立目录地址不改变推理地址；跨域目录不会携带 API Key。', errors.modelsUrl);
    input('环境变量引用', draft.envReference || '', { class: 'pm-input ds-input pm-env-input', placeholder: '$OPENAI_API_KEY 或 ${OPENAI_API_KEY}', 'data-advanced-field': 'envReference', disabled: draft.mode === 'clone' },
      { type: 'env-reference' }, '可选。普通 API Key 请返回配置页，通过密钥入口输入。', errors.envReference);
    if (draft.piRegistrationReference) input('本机注册引用', draft.piRegistrationReference,
      { 'data-advanced-field': 'piRegistrationReference' }, { type: 'field', field: 'piRegistrationReference' }, '保留已有的本机注册引用。', errors.piRegistrationReference);
  }
  const enabled = h('input', { type: 'checkbox', class: 'pm-checkbox', checked: draft.enabled !== false, disabled: legacy });
  enabled.addEventListener('change', () => onDispatch({ type: 'field', field: 'enabled', value: enabled.checked }));
  fields.append(h('label', { class: 'pm-check-line' }, enabled, h('span', { text: '启用这个服务' })));
  root.append(fields, h('div', { class: 'pm-advanced-foot' },
    button('导入 JSON 配置', 'pm-btn-small', onImport, { disabled: legacy }),
    button('返回服务配置', 'pm-btn-small', onBack)));
  return root;
}
