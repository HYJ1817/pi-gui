/* Offline SDK double. Public shapes were checked against Pi 1.6.0:
 * pi-ai/dist/auth/types.d.ts:33-37,94-165,220-247 (optional isSubscription) and
 * pi-coding-agent/dist/core/model-runtime.d.ts:4-20,68-113.
 * This is not Pi, OAuth protocol implementation, or a remote-auth test.
 * The caller copies this trusted fixture into its own os.tmpdir() package.
 */
import fs from 'node:fs';
import path from 'node:path';
import atomic from './provider-auth-rebuild-atomic.cjs';
const { replaceFixtureFile } = atomic;

const SECRET = process.env.AUTH_REBUILD_SENTINEL || 'provider-auth-rebuild-offline-sentinel';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const abortError = () => Object.assign(Error(SECRET), { name: 'AbortError' });

export class ModelRuntime {
  static async create(options) {
    if (options.allowModelNetwork !== false || options.refreshOnCreate !== false) throw Error('offline policy required');
    if (process.env.PI_GUI_TOKEN) throw Error('renderer token inherited');
    if (!options.authPath || !options.modelsPath) throw Error('explicit fixture paths required');
    const world = path.dirname(options.authPath);
    const runtime = new ModelRuntime(options.authPath, path.join(world, 'control.json'));
    runtime.record('create', { network: false, explicitPaths: true });
    // Deliberate private noise: production worker must drain rather than forward.
    console.log(SECRET);
    console.error(SECRET);
    return runtime;
  }

  constructor(authPath, controlPath) {
    this.authPath = authPath;
    this.controlPath = controlPath;
  }
  control() { return read(this.controlPath); }
  record(kind, data = {}) {
    fs.appendFileSync(path.join(path.dirname(this.authPath), 'sdk-events.jsonl'), JSON.stringify({ kind, ...data }) + '\n');
  }
  getProviders() {
    this.record('providers');
    return this.control().providers.map(provider => ({ id: provider.id, name: provider.name,
      ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}),
      auth: {
        ...(provider.oauth ? { oauth: { name: provider.loginLabel || 'OAuth',
          ...(typeof provider.isSubscription === 'boolean' ? { isSubscription: provider.isSubscription } : {}),
          login() {} } } : {}),
        ...(provider.apiKey ? { apiKey: { name: 'API Key', login() {} } } : {}),
      }, getModels: () => [],
    }));
  }
  async listCredentials() {
    this.record('list');
    if (this.control().holdList === true) {
      this.record('list-waiting');
      await this.waitFor(control => control.holdList !== true);
    }
    if (this.control().listFails) throw Error(SECRET);
    return Object.entries(read(this.authPath)).map(([providerId, credential]) => ({ providerId, type: credential.type }));
  }
  afterMutation(providerId) {
    // Deliberate offline fault controls, not additional public SDK fields. The
    // native write really happens before its mandatory read becomes unavailable.
    const control = this.control(), fault = control.afterMutationRead;
    if (!['list-failure', 'unknown'].includes(fault)) return;
    const next = this.controlPath + '.sdk-next';
    write(next, { ...control, afterMutationRead: null,
      ...(fault === 'list-failure' ? { listFails: true }
        : { unknown: [...new Set([...(control.unknown || []), providerId])] }) });
    let diagnostic, failure;
    try { replaceFixtureFile(next, this.controlPath, { observe: value => { diagnostic = value; } }); }
    catch (error) { failure = error; throw error; }
    finally {
      try { this.record('fixture-rename', diagnostic); }
      catch (error) { if (!failure) throw error; /* Preserve the original rename failure. */ }
    }
    this.record('read-fault', { providerId, mode: fault });
  }
  async checkAuth(providerId) {
    this.record('check', { providerId });
    const control = this.control();
    if (control.unknown?.includes(providerId)) throw Error(SECRET);
    const credential = read(this.authPath)[providerId];
    if (credential?.type === 'api_key') throw Error('stored API key check must be skipped');
    if (credential?.type === 'oauth') return { type: 'oauth', source: 'OAuth' };
    if (control.environment?.includes(providerId)) return { type: 'api_key', source: 'FIXTURE_KEY' };
    return undefined;
  }
  getProviderAuthStatus(providerId) {
    return { source: this.control().environment?.includes(providerId) ? 'environment' : 'pi' };
  }
  async waitFor(predicate, signal) {
    while (!predicate(this.control())) {
      if (signal?.aborted) throw abortError();
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (signal?.aborted) throw abortError();
  }
  async login(providerId, type, interaction) {
    const { signal, prompt, notify } = interaction;
    this.record('login', { providerId, type });
    if (type !== 'oauth') throw Error('only native OAuth is exercised');
    const control = this.control();
    const scenario = control.scenario || 'browser';
    const url = 'https://127.0.0.1:33441/provider-auth-rebuild-fixture/authorize';
    notify({ type: 'progress', message: SECRET });
    if (scenario === 'failure') throw Error(SECRET);
    if (scenario === 'secret') { await prompt({ type: 'secret', message: SECRET }); return; }
    if (scenario === 'unsafe-url') {
      notify({ type: 'auth_url', url: url + '?access_token=' + SECRET });
      await this.waitFor(() => false, signal);
    }
    let method = scenario;
    if (scenario === 'method') method = await prompt({ type: 'select', message: SECRET, options: [
      { id: 'browser', label: 'Use browser / 浏览器登录', description: SECRET },
      { id: 'device', label: 'Use device code / 使用设备码', description: SECRET },
    ] });
    if (method === 'browser' || method === 'hold') {
      notify({ type: 'auth_url', url, instructions: SECRET });
      if (control.duplicateNotify) notify({ type: 'auth_url', url, instructions: SECRET });
      await this.waitFor(value => value.release === true, signal);
    } else if (method === 'device') {
      notify({ type: 'device_code', verificationUri: url.replace('/authorize', '/device'), userCode: 'TEST-ONLY',
        intervalSeconds: 5, expiresInSeconds: 600, openBrowserOnConfirm: false, copyCodeOnConfirm: false });
      await this.waitFor(value => value.release === true, signal);
    } else if (method === 'manual' || method === 'text') {
      await prompt({ type: method === 'text' ? 'text' : 'manual_code', message: SECRET, placeholder: SECRET });
    } else if (method === 'callback-race') {
      const callback = new AbortController();
      notify({ type: 'auth_url', url, instructions: SECRET });
      const answer = prompt({ type: 'manual_code', message: SECRET, signal: callback.signal }).then(() => 'answered', () => 'aborted');
      await this.waitFor(value => value.callback === true, signal);
      callback.abort();
      await answer;
      this.record('callback-won', { providerId });
    }
    if (signal?.aborted) throw abortError();
    const credential = { type: 'oauth', access: SECRET, refresh: SECRET, expires: Date.now() + 3_600_000 };
    if (scenario !== 'no-commit' && control.noCommit !== true) {
      // Provider-local serialized storage is represented only in this disposable
      // fake SDK. Product code never reads/writes these raw credentials.
      const credentials = read(this.authPath);
      credentials[providerId] = credential;
      write(this.authPath, credentials);
      this.record('stored', { providerId, type: credential.type });
      this.afterMutation(providerId);
    }
    return credential;
  }
  async logout(providerId, { signal } = {}) {
    signal?.throwIfAborted();
    this.record('logout', { providerId });
    if (this.control().logoutFails) throw Error(SECRET);
    const credentials = read(this.authPath);
    delete credentials[providerId];
    write(this.authPath, credentials);
    this.record('removed', { providerId });
    this.afterMutation(providerId);
  }
}
