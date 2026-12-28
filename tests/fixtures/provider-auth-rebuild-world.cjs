/* Real production HTTP/router/auth/controller/worker/store/sync with a disposable
 * public SDK double. No real Pi, auth directory, provider request or model call.
 * The GUI may reuse this backend; unrelated app boot is an explicitly simulated
 * visual-harness concern, not evidence of real OAuth or RPC authentication.
 */
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
const { replaceFixtureFile } = require('./provider-auth-rebuild-atomic.cjs');
const ROOT = path.resolve(__dirname, '../..');
const SECRET = 'provider-auth-rebuild-fixture-secret-NEVER-PUBLIC';
const TOKEN = 'provider-auth-rebuild-loopback-access';
const BASE_PROVIDERS = [
  { id: 'openai', name: 'ChatGPT', oauth: true, isSubscription: true, apiKey: true },
  { id: 'extension-subscription', name: 'Dynamic subscription / 动态订阅服务', oauth: true, isSubscription: true },
  { id: 'ordinary-oauth', name: 'Dynamic ordinary OAuth / 普通 OAuth', oauth: true, isSubscription: false, apiKey: true },
  { id: 'unknown-classification-oauth', name: 'Dynamic OAuth / 登录分类未知', oauth: true },
  { id: 'misleading-key-only', name: 'ChatGPT subscription OAuth / 只是 API Key', apiKey: true },
  { id: 'deepseek', name: 'DeepSeek', apiKey: true },
  { id: 'opencode', name: 'OpenCode', apiKey: true },
];
const load = name => import(pathToFileURL(path.join(ROOT, name)).href);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value, diagnostics) => {
  const pending = file + '.next';
  fs.writeFileSync(pending, JSON.stringify(value));
  replaceFixtureFile(pending, file, { observe: observation => diagnostics.push({ target: path.basename(file), ...observation }) });
};
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
async function until(predicate, label = 'fixture condition', timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  do { if (await predicate()) return; await tick(); } while (Date.now() < deadline);
  throw Error('timed out waiting for ' + label);
}

async function createWorld(options = {}) {
  const world = options.world || fs.mkdtempSync(path.join(os.tmpdir(), 'provider-auth-rebuild-'));
  const canonical = fs.realpathSync(world);
  if (fs.lstatSync(world).isSymbolicLink() || !path.basename(canonical).startsWith('provider-auth-rebuild-')
    || path.dirname(canonical).toLowerCase() !== fs.realpathSync(os.tmpdir()).toLowerCase()) throw Error('invalid temporary auth fixture root');
  const packageDir = path.join(world, 'public-sdk');
  const authPath = path.join(world, 'auth.json');
  const modelsPath = path.join(world, 'models.json');
  const metadataPath = path.join(world, 'provider-management.json');
  const controlPath = path.join(world, 'control.json');
  const atomicWrites = [];
  fs.mkdirSync(packageDir, { recursive: true });
  if (!fs.existsSync(authPath)) write(authPath, options.credentials || {}, atomicWrites);
  if (!fs.existsSync(modelsPath)) write(modelsPath, options.config || { providers: {} }, atomicWrites);
  if (!fs.existsSync(controlPath)) write(controlPath, { providers: BASE_PROVIDERS, scenario: 'browser', ...options.control }, atomicWrites);
  fs.copyFileSync(path.join(__dirname, 'provider-auth-rebuild-sdk.mjs'), path.join(packageDir, 'index.mjs'));
  fs.copyFileSync(path.join(__dirname, 'provider-auth-rebuild-atomic.cjs'), path.join(packageDir, 'provider-auth-rebuild-atomic.cjs'));
  write(path.join(packageDir, 'package.json'), { name: '@earendil-works/pi-coding-agent', version: '1.6.0', type: 'module', exports: { '.': './index.mjs' } }, atomicWrites);

  const [{ createAuth }, { createAuthSdk }, { createProviderAuth }, { createProviders }, { createProviderManagement },
    { createProviderConfigSync, runtimeSessionWitness }, { createRouter }] = await Promise.all([
    load('server/auth.js'), load('server/provider-auth-sdk.js'), load('server/provider-auth.js'), load('server/providers.js'),
    load('server/provider-management.js'), load('server/provider-config-sync.js'), load('server/router.js'),
  ]);
  const workerMessages = [];
  const workerEnvironments = [];
  const responses = [];
  const calls = [], inspectorCalls = [];
  let releaseOAuthGate = null, releaseOAuthStartedResolve;
  const releaseOAuthStarted = new Promise(resolve => { releaseOAuthStartedResolve = resolve; });
  let sdkIdentity = 'provider-auth-rebuild-fixture';
  const inspectCredential = async providerId => {
    const control = read(controlPath), credential = read(authPath)[providerId];
    const mode = control.inspector?.[providerId] || 'actual';
    inspectorCalls.push({ providerId, mode });
    // Public inspect DTO checked in server/provider-credential-sdk.js:14,142-147.
    // Only this injected boundary changes; the production management projection
    // must independently qualify it and must not infer facts from source hints.
    if (mode === 'throw') throw Error(SECRET);
    if (mode === 'unavailable') return { ok: false, present: null, type: null, builtIn: null, credentialRevision: null };
    const result = { ok: true, present: Boolean(credential), type: credential?.type || null,
      builtIn: control.providers.some(provider => provider.id === providerId), credentialRevision: credential ? 'fixture-stored' : null };
    if (mode === 'presence-mismatch') result.present = !result.present;
    if (mode === 'type-mismatch') result.type = result.type === 'oauth' ? 'api_key' : 'oauth';
    if (mode === 'missing-type') result.type = null;
    return result;
  };
  const providers = createProviders({ modelsJson: modelsPath, metadataPath, inspectCredential });
  const adapter = createAuthSdk({ resolvePackageDir: () => packageDir, identityKey: () => sdkIdentity, authPath, modelsPath,
    env: { PI_GUI_TOKEN: SECRET, AUTH_REBUILD_SENTINEL: SECRET }, workerFactory(source, workerData, env) {
      workerEnvironments.push(Object.keys(env));
      const worker = new Worker(source, { eval: true, workerData, env, stdout: true, stderr: true });
      worker.on('message', message => workerMessages.push(message));
      return worker;
    } });
  let authController;
  let models = options.models || [];
  let targets = [];
  const runtimeCalls = [];
  const sync = createProviderConfigSync({ store: providers.store, authMutationActive: () => authController?.inFlight(),
    hasLiveRuntime: () => targets.length > 0, targets: () => targets });
  const acquireMutation = async providerId => {
    const release = await providers.store.acquireOAuthWrite(providerId);
    if (options.control?.holdOAuthRelease !== true) return release;
    return async (...args) => {
      releaseOAuthStartedResolve();
      await new Promise(resolve => { releaseOAuthGate = resolve; });
      return release(...args);
    };
  };
  authController = createProviderAuth({ adapter, readModels: async () => models,
    acquireMutation, timeoutMs: options.timeoutMs || 15_000,
    runtimeSync: () => sync.oauthSnapshot(), retryRuntimeSync: () => sync.retry(), observeRuntimeSync: () => sync.observe() });
  const management = createProviderManagement({ enabled: true, store: providers.store, inspectCredential,
    readAuth: () => authController.snapshot(), refreshAuth: () => authController.read(), runtimeSync: sync });
  let route;
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://fixture').pathname;
    calls.push({ method: req.method, route: pathname, hasOwner: Boolean(req.headers['x-pi-gui-owner']) });
    // Browser-only host: provider/auth/management still enter the real router.
    // Other app boot/static endpoints use the explicitly simulated visual host.
    // Legacy model discovery is excluded because it could contact a supplier.
    const providerRoute = ['/api/provider-auth', '/api/provider-management', '/api/providers']
      .some(prefix => pathname === prefix || pathname.startsWith(prefix + '/'));
    const dispatch = options.handleOther && (!providerRoute || pathname === '/api/providers/models') ? options.handleOther : route;
    try { Promise.resolve(dispatch(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      if (!res.writableEnded) res.end('{"ok":false,"code":"fixture_dispatch_failed"}');
    }); } catch {
      res.writeHead(500, { 'Content-Type': 'application/json' }); res.end('{"ok":false,"code":"fixture_dispatch_failed"}');
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  const token = options.token === undefined ? TOKEN : options.token;
  route = createRouter({ auth: createAuth({ token, port, appId: 'pi-gui', protocol: 1, version: '0.35.1' }),
    providerAuth: authController, providerManagement: management, providers,
    requireLegacyScope: () => true, legacyScope: () => ({ id: 'classic-fixture', epoch: 7 }),
    rpc: { getState: () => ({ piRunning: true, hasProject: true, cwd: world }),
      restart() { runtimeCalls.push('restart'); throw Error('fixture forbids restarts'); },
      send(command) { runtimeCalls.push(command.type); return Promise.resolve(); } },
    sse: { subscribe(_req, res) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(': no model events\n\n'); } },
  });

  async function request(routePath, { method = 'GET', body, headers = {}, noToken = false } = {}) {
    return new Promise((resolve, reject) => {
      const requestHeaders = { ...(token && !noToken ? { Authorization: 'Bearer ' + token } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers };
      const req = http.request({ host: '127.0.0.1', port, path: routePath, method, headers: requestHeaders }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.once('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed;
          try { parsed = JSON.parse(text); } catch { reject(Error('fixture expected JSON')); return; }
          responses.push(parsed);
          resolve({ status: res.statusCode, body: parsed });
        });
      });
      req.once('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  async function runtime({ fresh = true, fail = false, busy = false, model = null, availableModels = models } = {}) {
    const sessionFile = path.join(world, 'session.jsonl');
    if (!fs.existsSync(sessionFile)) fs.writeFileSync(sessionFile, '{"type":"session","id":"auth-fixture-session"}\n');
    const state = { sessionId: 'auth-fixture-session', sessionFile, model, thinkingLevel: 'off',
      isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
    const target = { id: 'auth-fixture-runtime', kind: 'runtime', key: 'runtime-owner-1', ready: true,
      launch: fresh ? (await sync.capture({ identity: 'fixture-pi', version: '1.6.0', agent: world })) : { native: 'pre-auth-snapshot' },
      current: () => true, busy: () => busy,
      session: value => runtimeSessionWitness(value, () => ({ file: sessionFile })),
      async request(type) {
        runtimeCalls.push(type);
        if (fail) return { __error: true };
        if (type === 'get_state') return structuredClone(state);
        if (type === 'get_available_models') return { models: availableModels };
        if (type === 'get_available_thinking_levels') return { levels: model ? ['off'] : [] };
        throw Error('runtime mutation forbidden');
      } };
    targets = [target];
    return target;
  }
  let closed = false;
  async function close({ preserve = options.keepWorld === true } = {}) {
    if (closed) return;
    closed = true;
    authController.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    // Worker termination is asynchronous. Let the worker stop reading fixture
    // control files before removing only the root created by this helper.
    await new Promise(resolve => setImmediate(resolve));
    if (!preserve) fs.rmSync(world, { recursive: true, force: true, maxRetries: 10, retryDelay: 30 });
  }
  return { world, packageDir, authPath, modelsPath, metadataPath, controlPath, port, baseUrl: `http://127.0.0.1:${port}`,
    request, close, adapter, controller: authController, management, store: providers.store, sync, runtime,
    workerMessages, workerEnvironments, responses, calls, runtimeCalls, inspectorCalls, atomicWrites,
    rotateIdentity() { sdkIdentity += ':rotated'; },
    readCredentials: () => read(authPath), setCredentials: value => write(authPath, value, atomicWrites),
    control: () => read(controlPath), patchControl: patch => write(controlPath, { ...read(controlPath), ...patch }, atomicWrites),
    setModels: value => { models = value; },
    async waitOAuthRelease() { await releaseOAuthStarted; },
    releaseOAuth() { releaseOAuthGate?.(); releaseOAuthGate = null; },
    sdkEvents: () => { const file = path.join(world, 'sdk-events.jsonl'); return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []; },
    async settled() { await until(() => !authController.inFlight(), 'native worker drain'); return authController.snapshot(); },
    async state(state) { await until(() => authController.snapshot().flow?.state === state, state); return authController.snapshot(); },
  };
}

module.exports = { createWorld, until, SECRET, TOKEN, BASE_PROVIDERS, ROOT };
