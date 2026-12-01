/* Live-only config preparation. Offline tests inject a public-SDK-shaped factory.
 * Pi 1.7.0 model-config.js / resolve-config-value.js: !command executes a shell;
 * headers resolve the same way as apiKey. Never hand the real file to the SDK. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const fail = code => { throw Object.assign(Error(code), { safeCode: code }); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const modelFields = ['id', 'name', 'api', 'baseUrl', 'reasoning', 'input', 'inputLimits', 'cost', 'contextWindow', 'maxTokens', 'compat', 'thinkingLevelMap', 'promptCache', 'samplingParams', 'samplingParamsByThinkingLevel'];
function rejectExecutable(value, depth = 0) {
  if (depth > 40) fail('model_config_too_deep');
  if (typeof value === 'string' && /^\s*!/.test(value)) fail('executable_model_config_rejected');
  if (value && typeof value === 'object') for (const item of Object.values(value)) rejectExecutable(item, depth + 1);
}
function readSelectedConfig(file, provider, modelId) {
  // Deliberately strict JSON; JSONC/unknown auth shapes are not guessed at.
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) fail('model_config_unreadable');
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }
  catch { fail('model_config_invalid_json'); }
  const config = value?.providers?.[provider];
  if (!plain(config)) fail('selected_provider_unavailable');
  rejectExecutable(config);
  const allowed = ['name', 'baseUrl', 'apiKey', 'api', 'oauth', 'headers', 'compat', 'authHeader', 'models', 'modelOverrides'];
  if (Object.keys(config).some(name => !allowed.includes(name))) fail('unknown_provider_config');
  if (config.oauth !== undefined) fail('oauth_requires_fixture_auth');
  const selected = (config.models || []).filter(item => item?.id === modelId);
  if (selected.length !== 1) fail('selected_model_unavailable');
  const override = config.modelOverrides?.[modelId];
  if (override !== undefined && !plain(override)) fail('invalid_model_override');
  for (const headers of [config.headers, selected[0].headers, override?.headers]) {
    if (headers !== undefined && (!plain(headers) || Object.keys(headers).length)) fail('custom_headers_unsupported');
  }
  const model = { ...selected[0], ...override, id: modelId };
  if (Object.keys(model).some(name => name !== 'headers' && !modelFields.includes(name))) fail('unknown_model_config');
  if (typeof config.apiKey !== 'string' || !config.apiKey) fail('explicit_model_key_required');
  const environmentReference = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})$/.test(config.apiKey);
  // Composite templates may contain literal secret fragments. Do not copy them
  // to disk or reimplement Pi's template parser; request a simple config instead.
  if (!environmentReference && config.apiKey.includes('$')) fail('composite_key_template_unsupported');
  const safeModel = Object.fromEntries(modelFields.filter(name => model[name] !== undefined).map(name => [name, model[name]]));
  const safeProvider = Object.fromEntries(['name', 'baseUrl', 'api', 'compat', 'authHeader'].filter(name => config[name] !== undefined).map(name => [name, config[name]]));
  return { safeProvider, safeModel, rawKey: config.apiKey, source: environmentReference ? 'models-json-environment-reference' : 'models-json-literal' };
}
async function prepareIsolatedModel({ sourceModels, agent, provider, modelId, loadSdk, env = process.env }) {
  // Preflight precedes even importing the SDK. No auth file in sourceModels'
  // directory is opened, checked, copied, or passed as an SDK default.
  const selected = readSelectedConfig(sourceModels, provider, modelId);
  const modelsPath = path.join(agent, 'models.json');
  const privateEnv = 'PI_GUI_NATIVE_PREFLIGHT_' + randomUUID().replace(/-/g, '');
  const reference = selected.source === 'models-json-literal' ? '$' + privateEnv : selected.rawKey;
  const isolated = { providers: { [provider]: { ...selected.safeProvider, apiKey: reference, models: [selected.safeModel] } } };
  fs.writeFileSync(modelsPath, JSON.stringify(isolated), { mode: 0o600, flag: 'wx' });
  if (selected.source === 'models-json-literal') env[privateEnv] = selected.rawKey;
  try {
    const sdk = await loadSdk();
    const runtime = await sdk.ModelRuntime.create({ authPath: path.join(agent, 'auth.json'), modelsPath,
      modelsStore: { async read() {}, async write() {}, async delete() {} }, allowModelNetwork: false, refreshOnCreate: false });
    if (runtime.isUsingOAuth(provider)) fail('oauth_requires_fixture_auth');
    const model = runtime.getModel(provider, modelId);
    if (model?.id !== modelId || model?.provider !== provider) fail('selected_model_unavailable');
    const auth = await runtime.getAuth(model);
    const key = auth?.auth?.apiKey;
    if (typeof key !== 'string' || !key || (key !== provider && Buffer.byteLength(key) < 8)) fail('model_key_unavailable');
    if (Object.keys(auth.auth.headers || {}).length) fail('custom_headers_unsupported');
    // The disk config contains references only, including during SDK parsing.
    isolated.providers[provider].apiKey = '$PI_GUI_NATIVE_LIVE_KEY';
    fs.writeFileSync(modelsPath, JSON.stringify(isolated), { mode: 0o600 });
    return { key, source: selected.source, publicProviderSentinel: key === provider };
  } finally {
    delete env[privateEnv];
    // A failed resolution must not leave the private preflight env reference as
    // a usable configuration, nor any literal credentials on disk.
    isolated.providers[provider].apiKey = '$PI_GUI_NATIVE_LIVE_KEY';
    fs.writeFileSync(modelsPath, JSON.stringify(isolated), { mode: 0o600 });
  }
}
module.exports = { readSelectedConfig, prepareIsolatedModel };
