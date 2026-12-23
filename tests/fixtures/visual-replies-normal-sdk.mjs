// Offline public-SDK double, copied into the fixture's own TEMP Pi package.
// Shapes checked against installed Pi 1.11.0 public model-runtime/settings/sdk
// declarations. No real providers, credentials, network or model calls.
export const MODEL = Object.freeze({ provider: 'fixture', id: 'no-model', name: 'Offline visual replies fixture',
  api: 'openai-completions', reasoning: false, input: ['text', 'image'], contextWindow: 128000, maxTokens: 4096 });
export class ModelRuntime {
  static async create(options) {
    if (options.allowModelNetwork !== false || options.refreshOnCreate !== false) throw Error('fixture_network_policy_required');
    return new ModelRuntime();
  }
  getProviders() { return [{ id: MODEL.provider, name: MODEL.name, auth: {} }]; }
  async getAvailable() { return [MODEL]; }
  getAvailableSnapshot() { return [MODEL]; }
  getModels() { return [MODEL]; }
  getModel(provider, id) { return provider === MODEL.provider && id === MODEL.id ? MODEL : undefined; }
  async listCredentials() { return []; }
  async checkAuth() { return undefined; }
  async login() { throw Error('fixture_auth_disabled'); }
  async logout() { throw Error('fixture_auth_disabled'); }
}
export const SettingsManager = {
  fromStorage(storage) {
    let settings; storage.withLock('global', value => { settings = JSON.parse(value || '{}'); });
    return { getDefaultProvider: () => settings.defaultProvider, getDefaultModel: () => settings.defaultModel,
      getEnabledModels: () => settings.enabledModels };
  },
};
export const SessionManager = { inMemory: () => ({ fixtureInMemory: true }) };
export const createExtensionRuntime = () => ({});
export async function createAgentSession(options) {
  const loader = options.resourceLoader;
  if (options.noTools !== 'all' || options.tools.length || !options.sessionManager.fixtureInMemory
    || loader.getExtensions().extensions.length || loader.getSkills().skills.length
    || loader.getPrompts().prompts.length || loader.getAgentsFiles().agentsFiles.length) throw Error('fixture_resources_disabled');
  const model = options.model || options.modelRuntime.getModel(options.settingsManager.getDefaultProvider(), options.settingsManager.getDefaultModel()) || MODEL;
  return { session: { model, thinkingLevel: 'off', getAvailableThinkingLevels: () => [],
    async setModel(next) { if (next.provider !== MODEL.provider || next.id !== MODEL.id) throw Error('fixture_model_unavailable'); this.model = MODEL; },
    setThinkingLevel(level) { if (level !== 'off') throw Error('fixture_thinking_unavailable'); }, dispose() {} } };
}
