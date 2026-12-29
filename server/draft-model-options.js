import fs from 'node:fs';
import { EMPTY_API_KEY_NOTICE, modelConfigurationIssue } from '../public/model-config-status.js';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectDraftCatalogModel } from './provider-auth-sdk.js';

const text = value => typeof value === 'string' && value.length <= 300 && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : '';
const stamp = file => { try { const stat = fs.statSync(file, { bigint: true }); return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`; } catch { return 'missing'; } };
const readSettings = file => { try { if (fs.statSync(file).size > 1024 * 1024) return {}; const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } };
const PROJECT_MODEL_KEYS = ['defaultProvider', 'defaultModel', 'defaultThinkingLevel', 'modelThinkingLevels', 'enabledModels'];
const projectModelSettingsUnknown = cwd => {
  if (!cwd || typeof cwd !== 'string') return false;
  const file = path.join(cwd, '.pi', 'settings.json');
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return true;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
    return PROJECT_MODEL_KEYS.some(key => Object.hasOwn(value, key));
  } catch (error) { return error?.code !== 'ENOENT'; }
};

export function createDraftModelOptions({ catalog, identityKey, settingsPath, modelsPath, authPath, readModelsConfig = () => null, env = process.env, now = Date.now } = {}) {
  let cached = null, flight = null;
  const identity = (cwd, config, projectUnknown) => JSON.stringify([identityKey(), stamp(modelsPath), stamp(authPath), stamp(settingsPath), cwd, projectUnknown,
    config.model, config.thinking, env.PI_PROVIDER, env.PI_MODEL, env.PI_THINKING]);
  async function directory(cwd, config) {
    const projectUnknown = projectModelSettingsUnknown(cwd), key = identity(cwd, config, projectUnknown);
    if (cached?.key === key && now() - cached.time < 60000) return cached;
    if (flight?.key === key) return flight.promise;
    const promise = (async () => {
      const result = await catalog({ globalSettings: readSettings(settingsPath),
        cli: { provider: text(env.PI_PROVIDER), model: text(env.PI_MODEL), thinking: text(env.PI_THINKING) },
        preferredModel: config.model || null, preferredThinking: text(config.thinking) || null, projectModelSettingsUnknown: projectUnknown });
      if (!result?.ok || !Array.isArray(result.models) || key !== identity(cwd, config, projectModelSettingsUnknown(cwd))) return null;
      const models = result.models.map(projectDraftCatalogModel).filter(model => model?.providerId && model?.modelId);
      const preferred = result.implicitDefaultModel;
      const selected = models.find(model => model.provider === preferred?.provider && model.id === preferred?.id);
      const implicitDefaultModel = selected ? { provider: selected.provider, id: selected.id } : null;
      cached = { key, time: now(), models, implicitDefaultModel, thinkingLevel: text(result.thinkingLevel) || null,
        modelOverride: result.modelOverride === true, thinkingOverride: text(result.thinkingOverride) || null,
        notice: result.modelOverride === true && !implicitDefaultModel ? '模型偏好当前不可用，请重新选择模型。' : '',
        revision: randomUUID() };
      return cached;
    })().catch(() => null).finally(() => { if (flight?.promise === promise) flight = null; });
    flight = { key, promise };
    return promise;
  }
  return {
    async read({ config = {}, cwd = null } = {}) {
      const unavailable = () => ({ ok: true, models: [], defaultModel: null, thinkingLevel: null,
        configurationIssue: 'empty_api_key', notice: EMPTY_API_KEY_NOTICE });
      if (modelConfigurationIssue(readModelsConfig()) === 'empty_api_key') return unavailable();
      const result = await directory(cwd, config);
      if (modelConfigurationIssue(readModelsConfig()) === 'empty_api_key') return unavailable();
      if (!result) return { ok: false, code: 'model_options_unavailable' };
      return { ok: true, models: result.models, defaultModel: result.implicitDefaultModel,
        modelOverride: result.modelOverride === true, thinkingOverride: result.thinkingOverride, notice: result.notice,
        thinkingLevel: result.implicitDefaultModel ? result.thinkingLevel : null, catalogRevision: result.revision };
    },
    invalidate() { cached = null; flight = null; },
  };
}
