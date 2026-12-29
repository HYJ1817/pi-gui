export const EMPTY_API_KEY_NOTICE = 'models.json 中存在空 apiKey，Pi 会拒绝整份模型配置。请在供应商设置打开问题服务，确认认证方式后重新保存，再重新加载受影响会话的配置。';
export const EMPTY_API_KEY_NOTICE_EN = 'An empty apiKey in models.json makes Pi reject the entire model configuration. Open the affected service in Providers, confirm its authentication method, save it again, then reload configuration in the affected sessions.';
export const EMPTY_API_KEY_SUMMARY = '空 apiKey 导致整份模型配置无效，请重新保存该服务。';
export const EMPTY_API_KEY_SUMMARY_EN = 'Empty apiKey: all models unavailable. Save again.';

// Inspect privately on the server. Only the closed issue code crosses to UI;
// provider IDs, configuration paths and credential values are never included.
export function modelConfigurationIssue(config) {
  const providers = config?.providers;
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return null;
  return Object.values(providers).some(provider => provider && typeof provider === 'object' && provider.apiKey === '')
    ? 'empty_api_key' : null;
}
