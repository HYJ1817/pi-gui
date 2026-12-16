/* 供应商目录的展示层。
 * snapshot.catalog 提供配置方式，snapshot.auth 提供 Runtime 公开认证方法。
 * OAuth 资格与订阅分类分开；缺少分类证据保持中性，不按名称猜测能力。 */
import { t as defaultTranslate } from '../provider-auth-copy.js';

const ALIASES = Object.freeze({
  custom: 'custom 自定义 端点 endpoint 兼容',
  openai: 'openai gpt chatgpt 平台',
  anthropic: 'anthropic claude 克劳德',
  google: 'google gemini 谷歌',
  deepseek: 'deepseek 深度求索',
  openrouter: 'openrouter 聚合',
  ollama: 'ollama 本地 local 离线',
  'moonshotai-cn': 'moonshot kimi 月之暗面',
  siliconflow: 'siliconflow 硅基流动',
  zhipu: 'zhipu glm 智谱',
  dashscope: 'dashscope 百炼 qwen 千问 阿里',
});

const MONOGRAMS = Object.freeze({
  custom: '自',
  openai: 'O',
  anthropic: 'A',
  google: 'G',
  deepseek: 'D',
  openrouter: 'R',
  ollama: 'L',
  'moonshotai-cn': 'K',
  siliconflow: '硅',
  zhipu: '智',
  dashscope: '阿',
});

export function monogram(item) {
  if (!item) return '?';
  return MONOGRAMS[item.id] || (String(item.name || item.id || '?').trim().charAt(0) || '?').toUpperCase();
}

export function isOAuth(item) {
  return item?.authMode === 'oauth';
}

export function oauthClassification(item) {
  if (!isOAuth(item)) return null;
  // Explicit unknown must not fall back to a label, marker or an older value.
  const value = Object.hasOwn(item, 'isSubscription') ? item.isSubscription
    : item.auth?.methods?.find(method => method.type === 'oauth')?.isSubscription;
  return typeof value === 'boolean' ? value : null;
}

export function isSubscription(item) {
  return oauthClassification(item) === true;
}

export function oauthAccountLabel(item, t = defaultTranslate) {
  const classification = oauthClassification(item);
  return t(classification === true ? 'pm.management.accounts'
    : classification === false ? 'pm.management.oauthAccounts' : 'pm.management.oauth');
}

export function endpointLabel(connection) {
  if (!connection || typeof connection.baseUrl !== 'string' || !connection.baseUrl) return '';
  try {
    const url = new URL(connection.baseUrl);
    const path = url.pathname && url.pathname !== '/' ? url.pathname.replace(/\/$/, '') : '';
    return url.host + path;
  } catch {
    return connection.baseUrl;
  }
}

export function catalogEndpointText(item, t = defaultTranslate) {
  if (isOAuth(item)) return `${oauthAccountLabel(item, t)} · ${t('pm.management.piLogin')}`;
  if (item.id === 'custom' || !item.connection) return '任何兼容协议的端点';
  return endpointLabel(item.connection);
}

export function catalogDescription(item, t = defaultTranslate) {
  if (isOAuth(item)) return t('pm.management.piAccount');
  if (item.id === 'custom') return '手动填写服务地址与协议';
  if (item.suggestedEnvReference) return `API Key 环境变量 ${item.suggestedEnvReference}`;
  return '本机服务，无需 API Key';
}

function haystack(item, authProviders) {
  const auth = authProviders.find(provider => provider.providerId === (item.providerId || item.id));
  return [
    item.id,
    item.providerId,
    item.name,
    item.category,
    ALIASES[item.id] || ALIASES[item.providerId] || '',
    isOAuth(item) ? 'oauth 登录 账户 account' : '',
    isSubscription(item) ? 'subscription 订阅' : '',
    item.connection?.baseUrl || '',
    item.connection?.api || '',
    auth?.displayName || '',
    auth?.status || '',
  ].filter(Boolean).join(' ').toLowerCase();
}

export function normalizeCatalog(snapshot) {
  const catalog = Array.isArray(snapshot?.catalog) ? snapshot.catalog : [];
  const authProviders = Array.isArray(snapshot?.auth?.providers) ? snapshot.auth.providers : [];
  const seen = new Set();
  const items = [];
  for (const raw of catalog) {
    if (!raw || typeof raw.id !== 'string' || seen.has(raw.id)) continue;
    seen.add(raw.id);
    items.push({
      ...raw,
      ...(isOAuth(raw) ? { auth: authProviders.find(provider => provider.providerId === raw.providerId) || null } : {}),
    });
  }
  return items;
}

export function authenticateCatalog(items, snapshot) {
  const authProviders = Array.isArray(snapshot?.auth?.providers) ? snapshot.auth.providers : [];
  return items.map(item => (isOAuth(item)
    ? { ...item, auth: authProviders.find(provider => provider.providerId === item.providerId) || null }
    : item));
}

export function filterCatalog(items, query, authProviders = []) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return items;
  return items.filter(item => haystack(item, authProviders).includes(q));
}

export function groupCatalog(items) {
  const groups = { subscription: [], oauthAccount: [], oauth: [], apiKey: [] };
  for (const item of items) {
    const classification = oauthClassification(item);
    const group = !isOAuth(item) ? 'apiKey' : classification === true ? 'subscription'
      : classification === false ? 'oauthAccount' : 'oauth';
    groups[group].push(item);
  }
  return groups;
}

/** Only public Runtime OAuth methods prove a login capability. Stored identity,
 * credentials, display names and subscription classification cannot grant it. */
export function oauthAvailability(snapshot, item) {
  if (!isOAuth(item)) return { available: false, reason: '不是 OAuth 认证方式' };
  if (item.enabled === false || item.disabledReason) {
    return { available: false, reason: subscriptionReason(item.disabledReason) };
  }
  // Directory credential freshness may be false because an unrelated Runtime
  // extension is unknown. Login eligibility is the target's public method;
  // credential facts and terminal success still require their strict readback.
  const oauth = snapshot?.capabilities?.oauthLogin;
  if (oauth === false) return { available: false, reason: '当前 Pi 版本未开放 OAuth 登录' };
  if (oauth !== true) return { available: false, reason: '正在确认 Pi 认证能力' };
  if (snapshot?.auth?.sdkAvailable === false || snapshot?.auth?.capability?.sdkAvailable === false) {
    return { available: false, reason: snapshot.auth.capability?.reason || 'Pi 认证 SDK 不可用' };
  }
  const auth = Array.isArray(snapshot?.auth?.providers)
    ? snapshot.auth.providers.find(provider => provider.providerId === item.providerId) : null;
  if (!auth) return { available: false, reason: '未找到对应的 Pi 认证供应商' };
  const method = auth.methods?.find(entry => entry.type === 'oauth');
  if (!method) return { available: false, reason: 'Pi 未公开此供应商的 OAuth 方法' };
  if (auth.canLogin === true && method.canLogin !== false) return { available: true, reason: '' };
  return { available: false, reason: auth.canLogin === false ? '该 OAuth 登录不可用' : 'OAuth 登录能力未知' };
}

export function subscriptionReason(code) {
  switch (code) {
    case 'oauth_unavailable': return '该 OAuth 登录在当前 Pi 版本不可用';
    case 'oauthLogin': return 'OAuth 登录尚未接通';
    case 'p2_pending': return '桌面凭据输入待接通';
    case 'discovery_transport_pending': return '自动发现尚未接通';
    default: return code ? `暂不可用（${code}）` : '暂不可用';
  }
}

// Management's top-level and auth projection must describe the same fresh GET.
// A source marker, connected label or legacy credentialState is identity only.
export function authReadbackFresh(snapshot) {
  return snapshot?.ok === true && snapshot.readbackFresh === true && snapshot.auth?.readbackFresh === true
    && !snapshot.network && (snapshot.status === undefined || Number.isInteger(snapshot.status) && snapshot.status >= 200 && snapshot.status < 300);
}

export function oauthCredentialStored(snapshot, providerId, service = null) {
  if (!authReadbackFresh(snapshot)) return null;
  const target = service?.providerId === providerId ? service : snapshot.services?.find(item => item.providerId === providerId);
  const value = target ? target.authentication?.credentialStored
    : snapshot.auth?.providers?.find(item => item.providerId === providerId)?.credentialStored;
  return typeof value === 'boolean' ? value : null;
}

export function authStatusLabel(auth, snapshot) {
  const stored = oauthCredentialStored(snapshot, auth?.providerId);
  if (stored === true) return '本机已保存';
  if (stored === false) return '未保存本机凭据';
  return '认证状态未知';
}

export function catalogItemByService(snapshot, service) {
  const items = normalizeCatalog(snapshot);
  return items.find(item => item.id === (service?.catalogId || service?.providerId)) || null;
}

export function catalogItemDisplayName(item, fallback = '') {
  return (item && item.name) || fallback;
}

export function serviceDisplayName(service, snapshot) {
  return service?.displayName || catalogItemByService(snapshot, service)?.name || service?.providerId || service?.serviceId || '';
}

// 名称是可编辑的展示信息，不是保存/导入使用的身份。只在重名时展示各自的稳定标识。
export function hasServiceNameCollision(snapshot, name, exceptId) {
  const key = String(name || '').trim().toLowerCase();
  return !!key && (snapshot?.services || []).some(service =>
    service.serviceId !== exceptId && serviceDisplayName(service, snapshot).trim().toLowerCase() === key);
}

export function suggestProviderId(name, existingIds = [], fallback = 'provider') {
  const taken = new Set(existingIds);
  let base = String(name || '').trim().toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 56);
  if (!base || /^(__proto__|prototype|constructor|\.|\.\.)$/.test(base)) base = fallback;
  if (!/^[a-z0-9]/.test(base)) base = `p-${base}`.slice(0, 56);
  if (!taken.has(base)) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}-${index}`.slice(0, 64);
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`.slice(0, 64);
}

export function credentialSourceLabel(state) {
  if (!state || state.source === 'none' || state.state === 'none') return '未配置凭据';
  if (state.source === 'env') return '环境变量引用';
  if (state.source === 'pi-credential') return 'Pi 本机凭据';
  // literal/command 仍在 models.json 的 apiKey 字段里，不是 Pi 原生槽；
  // 混称“本机凭据”会让用户以为清除操作会调用 Pi logout。
  if (state.source === 'literal' || state.source === 'command') return '配置内凭据';
  if (state.state === 'unknown') return '凭据状态未知';
  return '凭据状态未知';
}

export function serviceCredentialText(service) {
  const credential = service?.credentialState;
  if (!credential) return '凭据状态未知';
  if (credential.state === 'none' || credential.source === 'none') return '未配置凭据';
  return credentialSourceLabel(credential);
}

export function serviceModelCount(service) {
  const selected = Array.isArray(service?.modelOrder)
    ? service.modelOrder.length
    : Array.isArray(service?.selectedModelIds)
      ? service.selectedModelIds.length
      : Array.isArray(service?.models) ? service.models.length : 0;
  return selected;
}

export function serviceSelectable(service) {
  return Boolean(service && !service.readOnly);
}
