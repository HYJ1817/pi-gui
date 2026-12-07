import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { publicModel } from './provider-auth-sdk.js';

const text = value => typeof value === 'string' && value.length <= 300 && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : '';
const stamp = file => { try { const stat = fs.statSync(file, { bigint: true }); return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`; } catch { return 'missing'; } };
const readSettings = file => { try { if (fs.statSync(file).size > 1024 * 1024) return {}; const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } };

export function createDraftModelOptions({ catalog, identityKey, settingsPath, modelsPath, authPath, env = process.env, now = Date.now } = {}) {
  let cached = null, flight = null;
  const identity = () => JSON.stringify([identityKey(), stamp(modelsPath), stamp(authPath), stamp(settingsPath)]);
  async function directory() {
    const key = identity();
    if (cached?.key === key && now() - cached.time < 60000) return cached;
    if (flight?.key === key) return flight.promise;
    const promise = (async () => {
      const result = await catalog();
      if (!result?.ok || !Array.isArray(result.models) || key !== identity()) return null;
      const models = result.models.map(model => publicModel(model)).filter(model => model?.providerId && model?.modelId);
      const preferred = result.implicitDefaultModel;
      const implicitDefaultModel = models.find(model => model.provider === preferred?.provider && model.id === preferred?.id) || null;
      cached = { key, time: now(), models, implicitDefaultModel, revision: randomUUID() };
      return cached;
    })().catch(() => null).finally(() => { if (flight?.promise === promise) flight = null; });
    flight = { key, promise };
    return promise;
  }
  return {
    async read({ config = {}, cwd = null } = {}) {
      const result = await directory();
      if (!result) return { ok: false, code: 'model_options_unavailable' };
      const globalSettings = readSettings(settingsPath), projectSettings = cwd ? readSettings(path.join(cwd, '.pi', 'settings.json')) : {};
      const settings = { ...globalSettings, ...projectSettings, modelThinkingLevels: { ...globalSettings.modelThinkingLevels, ...projectSettings.modelThinkingLevels } };
      const provider = text(env.PI_PROVIDER) || text(config.model?.provider) || text(settings.defaultProvider);
      const modelId = text(env.PI_MODEL) || text(config.model?.id) || text(settings.defaultModel);
      const selected = result.models.find(model => model.provider === provider && model.id === modelId)
        || result.implicitDefaultModel;
      const modelOverride = Boolean((text(env.PI_MODEL) || text(config.model?.id)) && selected?.provider === provider && selected?.id === modelId);
      const thinkingOverride = text(env.PI_THINKING) || text(config.thinking) || null;
      return { ok: true, models: result.models, defaultModel: selected ? { provider: selected.provider, id: selected.id } : null,
        modelOverride, thinkingOverride,
        thinkingLevel: thinkingOverride || text(settings.modelThinkingLevels?.[`${selected?.provider}/${selected?.id}`]) || text(settings.defaultThinkingLevel) || null, catalogRevision: result.revision };
    },
    invalidate() { cached = null; flight = null; },
  };
}
