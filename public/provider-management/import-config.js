/* Import is a local draft operation. No storage or network side effects. */
import { isModelId, isProviderId, validateConnection, validateModelValues } from './contract.js';
import { draftFromCatalog, reduceDraft } from './state.js';
import { suggestProviderId } from './catalog.js';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const topFields = new Set(['displayName', 'name', 'providerId', 'baseUrl', 'api', 'modelsUrl', 'headers', 'models']);
const modelFields = new Set(['id', 'name', 'contextWindow', 'maxTokens', 'reasoning', 'input']);
const invalid = () => { throw new Error('配置包含不支持的字段或凭据；密钥请通过 API Key 入口配置。'); };
function only(value, fields) {
  if (!record(value) || Object.keys(value).some(key => !fields.has(key))) invalid();
}

export function importProviderDraft(text, snapshot) {
  if (typeof text !== 'string' || text.length > 1_000_000) throw new Error('配置 JSON 不能超过 1 MB。');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('请输入有效的 JSON 配置。'); }
  only(data, topFields);
  const displayName = data.displayName ?? data.name;
  if (typeof displayName !== 'string' || !displayName.trim() || displayName.length > 200 || /[\u0000-\u001f\u007f]/u.test(displayName)) throw new Error('服务名称无效。');
  if (!isProviderId(data.providerId)) throw new Error('供应商标识无效。');
  let connection;
  try { connection = validateConnection({ baseUrl: data.baseUrl, api: data.api,
    ...(Object.hasOwn(data, 'headers') ? { headers: data.headers } : {}),
    ...(data.modelsUrl ? { modelsUrl: data.modelsUrl } : {}) }); }
  catch { throw new Error('Base URL、Models URL、API 类型或客户端请求头无效。'); }
  if (!Array.isArray(data.models) || data.models.length > 3000) throw new Error('models 必须是最多 3000 项的模型列表。');
  const models = new Map();
  for (const entry of data.models) {
    const model = typeof entry === 'string' ? { id: entry } : entry;
    only(model, modelFields);
    if (!isModelId(model.id)) throw new Error('模型 ID 无效。');
    const { id, ...values } = model;
    try { validateModelValues(values); } catch { throw new Error('模型参数无效，请检查容量、输入类型和推理能力。'); }
    if (!models.has(id)) models.set(id, values);
  }
  const existing = (snapshot?.services || []).map(service => service.providerId);
  const providerId = suggestProviderId(data.providerId, existing, 'imported');
  let draft = draftFromCatalog(snapshot, { id: 'custom', name: displayName.trim(), providerId, connection });
  for (const [modelId, values] of models) {
    draft = reduceDraft(draft, { type: 'add-model', modelId });
    for (const [field, value] of Object.entries(values)) draft = reduceDraft(draft, { type: 'model-field', modelId, field, value });
  }
  return { draft, renamed: providerId !== data.providerId };
}
