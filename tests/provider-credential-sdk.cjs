const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Readable } = require('node:stream');
const { Worker } = require('node:worker_threads');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const fakeSdk = String.raw`
import fs from 'node:fs';
export class CredentialSynchronizationError extends Error {
  constructor(credential) { super(credential.key); this.credential = credential; this.cause = { raw: credential.key }; }
}
export function readStoredCredential(id, authPath) {
  try { return JSON.parse(fs.readFileSync(authPath, 'utf8').replace(/^\uFEFF/, ''))[id]; } catch { return undefined; }
}
export class ModelRuntime {
  static async create(opts) {
    if (opts.allowModelNetwork !== false || opts.refreshOnCreate !== false || process.env.PI_GUI_TOKEN) throw new Error('invalid fixture isolation');
    return new ModelRuntime(opts);
  }
  constructor({ credentials, authPath, modelsPath }) {
    this.credentials = credentials; this.authPath = authPath; this.ids = new Set(['builtin-fixture']);
    if (modelsPath) {
      const models = fs.readFileSync(modelsPath, 'utf8');
      if (models.includes('apiKey') || models.includes('headers')) throw new Error('unsafe registration');
      for (const id of Object.keys(JSON.parse(models).providers)) this.ids.add(id);
    }
  }
  getProviders() { return [...this.ids].map(id => ({ id, auth: { apiKey: { login() {} } } })); }
  registerProvider(id, options) {
    if (!this.credentials || !options.baseUrl || !Array.isArray(options.models)) throw new Error('invalid provider registration');
    this.ids.add(id);
  }
  read() { try { return JSON.parse(fs.readFileSync(this.authPath, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } }
  async listCredentials(opts) {
    opts?.signal?.throwIfAborted();
    if (this.credentials) return this.credentials.list(opts);
    return Object.entries(this.read()).map(([providerId, c]) => ({ providerId, type: c.type }));
  }
  async login(id, type, interaction) {
    if (type !== 'api_key' || !this.ids.has(id)) throw new Error('wrong login');
    const key = await interaction.prompt({ type: 'secret', signal: interaction.signal });
    const credential = { type, key };
    interaction.signal.throwIfAborted();
    if (this.credentials) await this.credentials.modify(id, () => credential, { signal: interaction.signal });
    else {
      if (key === 'fixture-write-fails') throw new Error(key);
      if (key === 'fixture-cooperative-stop') {
        fs.writeFileSync(this.authPath + '.entered', 'fixture');
        await new Promise(resolve => interaction.signal.addEventListener('abort', resolve, { once: true }));
        interaction.signal.throwIfAborted();
      }
      const data = this.read(); data[id] = credential;
      fs.writeFileSync(this.authPath, JSON.stringify(data), { mode: 0o600 });
      if (key === 'fixture-saved-sync-error') throw new CredentialSynchronizationError(credential);
    }
    return credential;
  }
  async logout(id, options) {
    options.signal.throwIfAborted();
    const data = this.read(); delete data[id]; fs.writeFileSync(this.authPath, JSON.stringify(data));
  }
  async getAuth() { throw new Error('default credential resolver is forbidden'); }
}
`;
const binding = { draftId: 'draft-a', providerId: 'fixture', connectionRevision: 1,
  connection: { baseUrl: 'https://fixture.invalid/v1', api: 'openai-completions' } };
// Default tests use offline fixture SDKs. Set this only for a separately installed
// genuine SDK; the same worker and isolation assertions then run against it.
const realPi110 = process.env.PI_GUI_TEST_PI_110_PACKAGE;
const realPiPackage = process.env.PI_GUI_TEST_PI_PACKAGE;
const installedPiVariants = realPiPackage ? [{ label: 'installed Pi public SDK',
  version: JSON.parse(fs.readFileSync(path.join(realPiPackage, 'package.json'), 'utf8')).version, realPackage: realPiPackage }] : [];
const pi110Variants = [{ label: 'fixture Pi 1.10.0', version: '1.10.0' },
  ...(realPi110 ? [{ label: 'real Pi 1.10.0', version: '1.10.0', realPackage: realPi110 }] : []), ...installedPiVariants];

async function setup(t, { version = '1.5.0', sdkSource = fakeSdk, realPackage, ...overrides } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-provider-sdk-'));
  const pkg = realPackage ? path.resolve(realPackage) : path.join(root, 'pi');
  if (realPackage) {
    const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
    assert.equal(manifest.name, '@earendil-works/pi-coding-agent');
    assert.equal(manifest.version, version);
  } else {
    fs.mkdirSync(pkg);
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version, exports: { '.': { import: './sdk.mjs' } } }));
    fs.writeFileSync(path.join(pkg, 'sdk.mjs'), sdkSource);
  }
  const authPath = path.join(root, 'auth.json');
  const { createProviderCredentialSdk } = await import('../server/provider-credential-sdk.js');
  const sdk = createProviderCredentialSdk({ resolvePackageDir: () => pkg, identityKey: () => 'fixture-install', authPath,
    env: { ...process.env, PI_GUI_TOKEN: 'must-not-reach-worker', ...(realPackage &&
      { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, TEMP: root, TMP: root }) }, enabled: true, authorizeStorage: () => true, ...overrides });
  t.after(async () => { await sdk.dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  return { sdk, authPath };
}
async function stage(sdk, key, context = binding, confirmOAuthReplacement = false) {
  const state = await sdk.inspect(context.providerId);
  return sdk.stageNativeLogin(context, key, { expectedCredentialRevision: state.credentialRevision, confirmOAuthReplacement });
}

function managementPost(management, route, value) {
  return new Promise((resolve, reject) => {
    const req = Readable.from([Buffer.from(JSON.stringify(value))]);
    req.method = 'POST';
    management.handle(req, { writeHead() {}, end(body) { resolve(JSON.parse(body)); } },
      new URL(`/api/provider-management/${route}`, 'http://localhost')).catch(reject);
  });
}

test('Pi 1.6 private public contract qualifies and round-trips literal input without resolving or leaking secrets', async t => {
  const { sdk, authPath } = await setup(t, { version: '1.6.0' });
  assert.equal(await sdk.qualified(), true);
  assert.equal(fs.existsSync(authPath), false, 'qualification never creates auth storage');
  const oauth = { type: 'oauth', access: 'fixture-access', refresh: 'fixture-refresh', expires: 1700000000000 };
  const other = { type: 'api_key', key: 'other-fixture' };
  fs.writeFileSync(authPath, JSON.stringify({ fixture: oauth, other }), { mode: 0o600 });
  const inspected = await sdk.inspect('fixture');
  assert.equal(inspected.present, true); assert.equal(inspected.type, 'oauth');
  assert.ok(!JSON.stringify(inspected).includes('fixture-access'));
  assert.equal((await stage(sdk, 'replacement')).code, 'oauth_conflict');
  const literal = '!must-not-run-$ENV-${VALUE}-$$-$!';
  const staged = await stage(sdk, literal, binding, true);
  assert.equal(staged.credentialState, 'staged');
  assert.deepEqual(JSON.parse(fs.readFileSync(authPath)).fixture, oauth);
  const saved = await sdk.persistNative(binding, staged.stagedRevision);
  assert.equal(saved.credentialSaved, true); assert.ok(!JSON.stringify(saved).includes('must-not-run'));
  assert.equal(JSON.parse(fs.readFileSync(authPath)).fixture.key, '$!must-not-run-$$ENV-$${VALUE}-$$$$-$$!');
  const state = await sdk.inspect('fixture');
  const cleared = await sdk.stageClear(binding, { confirmed: true, expectedCredentialRevision: state.credentialRevision });
  assert.equal((await sdk.clearNative(binding, cleared.stagedRevision)).credentialState, 'cleared');
  assert.deepEqual(JSON.parse(fs.readFileSync(authPath)), { other });
});

for (const variant of [...['1.8.0', '1.10.0', '1.11.0', '1.11.1', '2.0.0', '2.0.0-beta.1'].map(version => ({ version })), ...installedPiVariants]) test(`compatible Pi ${variant.label || variant.version} credential contract supports staging, persistence and clear without exposing the key`, async t => {
  const { sdk, authPath } = await setup(t, variant);
  assert.equal(await sdk.qualified(), true);
  assert.equal(fs.existsSync(authPath), false, 'qualification remains offline and does not create storage');
  const sentinel = 'sk-provider-overhaul-fixture-key';
  const staged = await stage(sdk, sentinel);
  assert.equal(staged.credentialState, 'staged');
  assert.equal(fs.existsSync(authPath), false, 'staging must remain memory only');
  const saved = await sdk.persistNative(binding, staged.stagedRevision);
  assert.equal(saved.credentialSaved, true);
  assert.equal(JSON.parse(fs.readFileSync(authPath)).fixture.key, sentinel);
  assert.equal(JSON.stringify([staged, saved, await sdk.inspect('fixture')]).includes(sentinel), false);
  const discovery = await sdk.inspectDiscovery('fixture');
  assert.equal(discovery.literal, true, 'stored discovery proves a custom literal without returning the key');
  assert.ok(!JSON.stringify(discovery).includes(sentinel));
  const beforeClear = await sdk.inspect('fixture');
  const clear = await sdk.stageClear(binding, { confirmed: true, expectedCredentialRevision: beforeClear.credentialRevision });
  assert.equal((await sdk.clearNative(binding, clear.stagedRevision)).credentialState, 'cleared');
  assert.deepEqual(JSON.parse(fs.readFileSync(authPath)), {});
});

for (const version of ['1.10.0', '1.11.0', '2.0.0']) test(`Pi ${version} checks custom IDs offline and keeps built-in model overrides separately guarded`, async t => {
  const authorizeStorage = t.mock.fn(() => true);
  const { sdk, authPath } = await setup(t, { version, authorizeStorage });
  const { createProviderConfigStore } = await import('../server/provider-config-store.js');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const folder = path.dirname(authPath);
  const modelsJson = path.join(folder, 'models.json');
  const metadataPath = path.join(folder, 'provider-management.json');
  const store = createProviderConfigStore({ modelsJson, metadataPath });
  const management = createProviderManagement({ store, enabled: true, inspectCredential: sdk.inspect });
  const expectedRevision = store.read().revision;
  const connection = { baseUrl: 'https://invalid.example.local/v1', api: 'openai-completions' };
  const form = { providerId: 'r3fake', displayName: 'r3-fake-provider', authMode: 'none', connection, enabled: true,
    modelPatches: [{ modelId: 'fake-model-1', operation: 'upsert', set: { name: 'Model' } }],
    selectedModelIds: ['fake-model-1'], modelOrder: ['fake-model-1'] };
  const draft = await managementPost(management, 'drafts', { requestId: 'create-r3', expectedRevision, draft: form });
  assert.equal(draft.ok, true);
  const save = requestId => managementPost(management, 'commit', { requestId, action: 'create', expectedRevision,
    draftId: draft.draftId, draftRevision: draft.draftRevision });

  assert.equal((await sdk.inspect('builtin-fixture')).builtIn, true);
  assert.equal(fs.existsSync(authPath), false);
  const builtin = await managementPost(management, 'drafts', { requestId: 'builtin-draft', expectedRevision,
    draft: { ...form, providerId: 'builtin-fixture', confirmBuiltinOverride: true } });
  const override = await managementPost(management, 'commit', { requestId: 'builtin-commit', action: 'create',
    expectedRevision, draftId: builtin.draftId, draftRevision: builtin.draftRevision });
  assert.equal(override.code, 'unsupported', 'read-only inspection cannot authorize built-in model overrides');
  fs.writeFileSync(authPath, '{}');
  const empty = await sdk.inspect('r3fake');
  assert.equal(empty.present, false);
  assert.equal(empty.builtIn, false);
  assert.equal(await sdk.qualified(), true, 'built-in model override eligibility does not gate the credential worker');
  assert.equal((await sdk.inspectDiscovery('r3fake')).literal, false);
  assert.equal(authorizeStorage.mock.callCount(), 0);
  assert.equal(fs.readFileSync(authPath, 'utf8'), '{}');

  fs.writeFileSync(authPath, '{bad');
  assert.equal((await save('unknown-r3')).code, 'credential_unavailable');
  fs.writeFileSync(authPath, '[]');
  assert.equal((await save('invalid-r3')).code, 'credential_unavailable');
  const occupied = { type: 'api_key', key: 'fixture-only' };
  fs.writeFileSync(authPath, JSON.stringify({ r3fake: occupied }));
  assert.equal((await save('occupied-r3')).code, 'credential_conflict');
  assert.equal(fs.existsSync(modelsJson), false);
  assert.equal(fs.existsSync(metadataPath), false);
  const other = '\uFEFF' + JSON.stringify({ other: occupied });
  fs.writeFileSync(authPath, other);
  assert.equal((await save('free-r3')).saved, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(modelsJson)).providers.r3fake,
    { ...connection, models: [{ id: 'fake-model-1', name: 'Model' }] });
  assert.equal(fs.readFileSync(authPath, 'utf8'), other);
});

test('successful SDK probes are shared per worker identity without qualifying persistence', async t => {
  let probes = 0;
  const { sdk } = await setup(t, { authorizeStorage: () => { throw Error('not a read capability'); },
    workerFactory(entry, options) {
      const worker = new Worker(entry, options);
      const post = worker.postMessage.bind(worker);
      worker.postMessage = value => { if (value.action === 'probe') probes++; return post(value); };
      return worker;
    } });
  assert.deepEqual(await Promise.all([sdk.qualified(), sdk.qualified(), sdk.qualified()]), [true, true, true]);
  assert.equal(await sdk.qualified(), true);
  assert.equal(probes, 1);
  await sdk.dispose();
  assert.equal(await sdk.qualified(), true);
  assert.equal(probes, 2, 'a retired worker cannot lend qualification to its replacement');
});

test('fresh storage preparation may replace an unchanged auth file before native persistence', async t => {
  let authFile;
  const { sdk, authPath } = await setup(t, { authorizeStorage: () => {
    const old = fs.existsSync(authFile) ? fs.readFileSync(authFile) : Buffer.from('{}\n');
    fs.writeFileSync(authFile + '.private', old, { mode: 0o600 });
    fs.renameSync(authFile + '.private', authFile);
    return true;
  } });
  authFile = authPath;
  const other = { type: 'api_key', key: 'fixture-other-preserved' };
  fs.writeFileSync(authPath, JSON.stringify({ other }), { mode: 0o600 });
  await stage(sdk, 'fixture-after-private-copy');
  assert.equal((await sdk.persistNative(binding)).credentialSaved, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(authPath)), { other, fixture: { type: 'api_key', key: 'fixture-after-private-copy' } });
});

for (const exports of [{ './listed': './sdk.mjs' }, { '.': null }, { '.': { require: './sdk.mjs' } },
  { '.': { import: null, default: './sdk.mjs' } }, null, { '.': './sdk.mjs', import: './sdk.mjs' },
  { '.': { 0: './sdk.mjs', import: './sdk.mjs' } },
  { '.': { import: 17, default: './sdk.mjs' } },
  { '.': { import: [], default: './sdk.mjs' } },
  { '.': { import: '../invalid.mjs', default: './sdk.mjs' } },
  { '.': [null, { browser: './sdk.mjs' }] },
  { '.': [17, { browser: './sdk.mjs' }] },
  { '.': [{ 0: './sdk.mjs' }, './sdk.mjs'] },
  { '.': { 4294967294: './sdk.mjs', default: './sdk.mjs' } },
  { '.': { '1.5': './sdk.mjs', default: './sdk.mjs' } },
  { '.': { import: [null, { browser: './sdk.mjs' }], default: './sdk.mjs' } }]) {
  test('credentials reject a non-public root instead of falling back to main: ' + JSON.stringify(exports), async t => {
    let workers = 0;
    const { sdk, authPath } = await setup(t, { version: '2.0.0', workerFactory(entry, options) { workers++; return new Worker(entry, options); } });
    const manifest = path.join(path.dirname(authPath), 'pi/package.json');
    fs.writeFileSync(manifest, JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '2.0.0', exports, main: './sdk.mjs' }));
    assert.equal(nativePublicRoot(path.dirname(manifest)), null, 'Node also rejects this root import');
    assert.equal(await sdk.qualified(), false);
    assert.equal(workers, 0, 'an unexported main cannot receive credentials');
    assert.equal(fs.existsSync(authPath), false);
  });
}
for (const exports of ['./sdk.mjs', { '.': { types: './sdk.d.ts', import: './sdk.mjs' } },
  { import: { node: './sdk.mjs' } }, { '.': { browser: './absent.mjs', default: './sdk.mjs' } }, ['./sdk.mjs'],
  { '.': [null, './sdk.mjs'] },
  { '.': { import: [{ browser: './absent.mjs' }], default: './sdk.mjs' } },
  { '.': ['../invalid.mjs', './sdk.mjs'] },
  { '.': [[null], './sdk.mjs'] },
  { '.': [17, './sdk.mjs'] },
  { '.': [{ import: '../invalid.mjs' }, './sdk.mjs'] },
  { '.': ['./nested/../sdk.mjs', './sdk.mjs'] },
  { '.': ['./node_modules/sdk.mjs', './sdk.mjs'] },
  { '.': ['./%2e%2e/sdk.mjs', './sdk.mjs'] },
  { '.': { 4294967295: './preferred.mjs', default: './sdk.mjs' } },
  { '.': [{ 4294967295: './preferred.mjs' }, './sdk.mjs'] },
  { '.': { 4294967296: './preferred.mjs', default: './sdk.mjs' } }]) {
  test('credentials use a matching public import condition: ' + JSON.stringify(exports), async t => {
    const { sdk, authPath } = await setup(t, { version: '2.0.0' });
    fs.writeFileSync(path.join(path.dirname(authPath), 'pi/package.json'), JSON.stringify({
      name: '@earendil-works/pi-coding-agent', version: '2.0.0', exports, main: './absent.mjs' }));
    assert.equal(nativePublicRoot(path.join(path.dirname(authPath), 'pi')),
      pathToFileURL(path.join(path.dirname(authPath), 'pi/sdk.mjs')).href, 'Node selects the same public file');
    assert.equal(await sdk.qualified(), true);
    assert.equal(fs.existsSync(authPath), false);
  });
}
function nativePublicRoot(packageDir) {
  // Resolve without importing/executing the fixture SDK. Never use Node internals
  // as the oracle; this exercises the public import resolver in its own process.
  const source = 'try { process.stdout.write(import.meta.resolve("@earendil-works/pi-coding-agent")); } catch { process.stdout.write("null"); }';
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: packageDir, encoding: 'utf8', windowsHide: true, timeout: 10_000,
    env: { SystemRoot: process.env.SystemRoot || '', WINDIR: process.env.WINDIR || '' },
  });
  return output === 'null' ? null : output;
}
for (const target of ['./%73dk.mjs', './sdk.mjs#private.mjs',
  ...(process.features.require_module ? [{ 'module-sync': './sdk.mjs', import: null },
    { 'module-sync': null, import: './sdk.mjs' }] : []), './folder%2fsdk.mjs']) {
  test('credentials preserve public import URL and active conditions: ' + JSON.stringify(target), async t => {
    let workers = 0;
    const { sdk, authPath } = await setup(t, { version: '2.0.0',
      workerFactory(entry, options) { workers++; return new Worker(entry, options); } });
    const packageDir = path.join(path.dirname(authPath), 'pi');
    for (const literal of ['sdk.mjs#private.mjs', 'folder%2fsdk.mjs']) {
      fs.writeFileSync(path.join(packageDir, literal), fakeSdk);
    }
    fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({
      name: '@earendil-works/pi-coding-agent', version: '2.0.0', exports: { '.': target }, main: './sdk.mjs' }));
    const expected = nativePublicRoot(packageDir);
    const { resolveAuthSdk } = await import('../server/provider-auth-sdk.js');
    assert.equal(resolveAuthSdk(packageDir)?.entry ?? null, expected, 'preserve the actual import URL, never a similarly named literal file');
    assert.equal(await sdk.qualified(), expected !== null);
    assert.equal(workers, expected === null ? 0 : 1);
    assert.equal(fs.existsSync(authPath), false);
  });
}
for (const [flags, nodeOptions, conditions, config] of [
  [['--no-addons'], '', { 'node-addons': './sdk.mjs', import: null }],
  [['--conditions=review-deny'], '', { 'review-deny': null, import: './sdk.mjs' }],
  [['--conditions', 'review-deny'], '', { 'review-deny': null, import: './sdk.mjs' }],
  [['-C', 'review-deny'], '', { 'review-deny': null, import: './sdk.mjs' }],
  [['--no_addons'], '', { 'node-addons': './sdk.mjs', import: null }],
  [['--no-addons=false'], '', { 'node-addons': './sdk.mjs', import: null }],
  [[], '--no-addons', { 'node-addons': './sdk.mjs', import: null }],
  [[], '"--no_addons"', { 'node-addons': './sdk.mjs', import: null }],
  [[], '"--conditions=review-deny"', { 'review-deny': null, import: './sdk.mjs' }],
  [[], '--conditions review-deny', { 'review-deny': null, import: './sdk.mjs' }],
  [[], '-C review-deny', { 'review-deny': null, import: './sdk.mjs' }],
  [['--experimental-config-file=node.config.json'], '', { 'review-deny': null, import: './sdk.mjs' }, { conditions: ['review-deny'] }],
  [['--experimental-default-config-file'], '', { 'review-deny': null, import: './sdk.mjs' }, { conditions: ['review-deny'] }],
  [['--experimental-config-file=node.config.json'], '', { 'node-addons': './sdk.mjs', import: null }, { addons: false }],
  [['--experimental-default-config-file'], '', { 'node-addons': './sdk.mjs', import: null }, { addons: false }],
  [['--experimental_config_file=node.config.json'], '', { 'review-deny': null, import: './sdk.mjs' }, { conditions: ['review-deny'] }],
]) {
  test('credentials refuse unqualified runtime resolution conditions: ' + JSON.stringify([flags, nodeOptions, config]), async t => {
    const { authPath } = await setup(t, { version: '2.0.0' });
    const root = path.dirname(authPath), packageDir = path.join(root, 'pi');
    fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({
      name: '@earendil-works/pi-coding-agent', version: '2.0.0', exports: { '.': conditions } }));
    if (config) fs.writeFileSync(path.join(root, 'node.config.json'), JSON.stringify({ nodeOptions: config }));
    const probe = path.join(root, 'runtime-probe.mjs');
    fs.writeFileSync(probe, `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { createAuthSdk, resolveAuthSdk } from ${JSON.stringify(pathToFileURL(path.resolve(__dirname, '../server/provider-auth-sdk.js')).href)};
      import { createProviderCredentialSdk } from ${JSON.stringify(pathToFileURL(path.resolve(__dirname, '../server/provider-credential-sdk.js')).href)};
      const packageDir = process.argv[2], authPath = process.argv[3];
      let workers = 0;
      const opts = { resolvePackageDir: () => packageDir, identityKey: () => 'fixture', authPath,
        enabled: true, workerFactory() { workers++; throw Error('unexpected worker'); } };
      const credential = createProviderCredentialSdk(opts), auth = createAuthSdk(opts);
      try {
        assert.equal(resolveAuthSdk(packageDir), null);
        assert.equal(await credential.qualified(), false);
        assert.equal((await auth.list()).capability.sdkAvailable, false);
        assert.equal(workers, 0); assert.equal(fs.existsSync(authPath), false);
        process.stdout.write('runtime-resolution-denied');
      } finally { await credential.dispose(); auth.dispose(); }
    `);
    const output = execFileSync(process.execPath, [...flags, probe, packageDir, authPath], { cwd: root,
      env: { SystemRoot: process.env.SystemRoot || '', WINDIR: process.env.WINDIR || '', NODE_OPTIONS: nodeOptions },
      windowsHide: true, encoding: 'utf8', timeout: 10_000 });
    assert.equal(output, 'runtime-resolution-denied', 'the probe must execute all assertions');
  });
}
test('runtime resolution conditions ignore eval source text', async t => {
  const { authPath } = await setup(t, { version: '2.0.0' });
  const packageDir = path.join(path.dirname(authPath), 'pi');
  const source = `const flagText = '--conditions=review-deny --no-addons -C review-deny';
    const { resolveAuthSdk } = await import(${JSON.stringify(pathToFileURL(path.resolve(__dirname, '../server/provider-auth-sdk.js')).href)});
    if (!resolveAuthSdk(${JSON.stringify(packageDir)})) throw Error('eval source was treated as a runtime flag');`;
  execFileSync(process.execPath, ['--input-type=module', '--eval', source], {
    cwd: packageDir, encoding: 'utf8', windowsHide: true, timeout: 10_000,
    env: { SystemRoot: process.env.SystemRoot || '', WINDIR: process.env.WINDIR || '' },
  });
  assert.equal(fs.existsSync(authPath), false);
});
for (const version of ['1.4.9', '1.6.1', '1.6.0-beta.1', '1.10.0-beta.1', '1.10.1', '2.0.0']) {
  test('version alone does not block compatible credentials or grant built-in model overrides: ' + version, async t => {
    let workers = 0;
    const { sdk, authPath } = await setup(t, { version, workerFactory(entry, options) { workers++; return new Worker(entry, options); } });
    fs.writeFileSync(authPath, JSON.stringify({ fixture: { type: 'api_key', key: 'qualification-fixture' } }));
    const before = fs.readFileSync(authPath);
    assert.equal(await sdk.qualified(), true);
    const inspection = await sdk.inspect('fixture');
    assert.equal(inspection.present, true);
    assert.equal(inspection.inspectionOnly, true);
    assert.equal((await sdk.stageNativeLogin(binding, 'must-not-write', { expectedCredentialRevision: 'a'.repeat(64) })).ok, false);
    assert.equal((await sdk.persistNative(binding)).credentialSaved, false);
    assert.equal(workers, 1); assert.deepEqual(fs.readFileSync(authPath), before);
  });
}
for (const [label, source] of [
  ['missing raw helper', fakeSdk.replace('export function readStoredCredential', 'function readStoredCredential')],
  ['missing public mutation method', fakeSdk + '\nModelRuntime.prototype.logout = undefined;'],
  ['invalid provider shape', fakeSdk + '\nModelRuntime.prototype.getProviders = () => [{id: 1}];'],
  ['invalid credential list shape', fakeSdk + '\nModelRuntime.prototype.listCredentials = async () => ({providerId:"fixture",type:"api_key"});'],
]) {
  test('Pi 1.6 credential qualification fails closed for ' + label, async t => {
    const { sdk, authPath } = await setup(t, { version: '1.6.0', sdkSource: source });
    fs.writeFileSync(authPath, JSON.stringify({ fixture: { type: 'api_key', key: 'qualification-fixture' } }));
    const before = fs.readFileSync(authPath);
    assert.equal(await sdk.qualified(), false);
    assert.equal((await sdk.inspect('fixture')).present, null);
    assert.equal((await sdk.stageNativeLogin(binding, 'must-not-write', { expectedCredentialRevision: 'a'.repeat(64) })).ok, false);
    assert.equal((await sdk.persistNative(binding)).credentialSaved, false);
    assert.deepEqual(fs.readFileSync(authPath), before);
  });
}

test('raw helper invalid OAuth shape never authorizes metadata or credential replacement', async t => {
  const { sdk, authPath } = await setup(t, { version: '1.6.0' });
  fs.writeFileSync(authPath, JSON.stringify({ fixture: { type: 'oauth', access: 1, refresh: 'fixture-only', expires: 'tomorrow' } }));
  const before = fs.readFileSync(authPath);
  assert.equal((await sdk.inspect('fixture')).present, null);
  assert.equal((await sdk.stageNativeLogin(binding, 'must-not-write', { expectedCredentialRevision: 'a'.repeat(64), confirmOAuthReplacement: true })).ok, false);
  assert.deepEqual(fs.readFileSync(authPath), before);
});

test('private discovery worker preserves only the validated main proxy capability, not ambient proxies or GUI secrets', async t => {
  const gateway = 'http://pi-gui:pi-proxy-token-' + 'a'.repeat(64) + '@127.0.0.1:1234';
  let workerEnv, workerData;
  const { sdk } = await setup(t, { env: { ...process.env, PI_GUI_TOKEN: 'SECRET', PI_GUI_SYSTEM_PROXY: gateway,
    HTTPS_PROXY: 'http://ambient:SECRET@example.invalid', NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    workerFactory(entry, options) { ({ env: workerEnv, workerData } = options); return new Worker(entry, options); } });
  await sdk.inspect('builtin-fixture');
  assert.equal(workerData.systemProxy, gateway); assert.equal(workerEnv.PI_OFFLINE, '1');
  for (const key of ['PI_GUI_SYSTEM_PROXY', 'PI_GUI_TOKEN', 'HTTPS_PROXY', 'NODE_TLS_REJECT_UNAUTHORIZED']) assert.equal(workerEnv[key], undefined);
  const { systemWorkerProxy } = await import('../server/system-network-agent.js');
  assert.equal(systemWorkerProxy({ PI_GUI_SYSTEM_PROXY: 'http://not-a-main-capability' }), undefined);
});

for (const variant of [{ label: 'fixture Pi 1.5.0', version: '1.5.0' }, ...pi110Variants])
test(`the private discovery worker admits no requester after revocation even if its cancel frame is delayed (${variant.label})`, async t => {
  const counts = new Int32Array(new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT));
  const testModule = String.raw`
import dns from 'node:dns';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { workerData } from 'node:worker_threads';
const { counts, workerEntry } = workerData;
dns.promises.lookup = async () => {
  Atomics.add(counts, 0, 1);
  Atomics.notify(counts, 0);
  await Atomics.waitAsync(counts, 2, 0).value;
  return [{ address: '93.184.216.34' }];
};
https.request = options => {
  Atomics.add(counts, 1, 1);
  if (options.headers.authorization === 'Bearer synthetic-private-discovery') Atomics.store(counts, 3, 1);
  const req = new EventEmitter();
  req.end = body => queueMicrotask(() => {
    const res = new EventEmitter();
    const reply = options.method === 'POST' && options.path === '/v1/chat/completions' &&
      JSON.parse(body).model === 'fixture-model' && options.headers.authorization === 'Bearer synthetic-private-discovery'
      ? {choices:[{message:{role:'assistant',content:'ok'}}]}
      : {data:[{id:'fixture-model',object:'model',created:1,owned_by:'fixture'}]};
    Object.assign(res, { statusCode: 200, headers: {}, destroy() {} });
    req.emit('response', res);
    res.emit('data', Buffer.from(JSON.stringify(reply)));
    res.emit('end');
  });
  return req;
};
await import(workerEntry);
`;
  const { sdk, authPath } = await setup(t, { ...variant, workerFactory(entry, options) {
    const worker = new Worker(new URL(`data:text/javascript;base64,${Buffer.from(testModule).toString('base64')}`),
      { ...options, workerData: { ...options.workerData, counts, workerEntry: entry.href } });
    const send = worker.postMessage.bind(worker);
    worker.postMessage = message => { if (message.action !== 'cancel-discovery') send(message); };
    return worker;
  } });
  const { createDiscoveryConsentStore } = await import('../server/provider-discovery-consent.js');
  const consents = createDiscoveryConsentStore({ strict: true });
  t.after(() => consents.dispose());
  const staged = await stage(sdk, 'synthetic-private-discovery');
  const issued = consents.issue({ ...binding, draftRevision: 1, api: binding.connection.api, credentialSource: 'staged',
    credentialRevision: staged.stagedRevision, workerEpoch: staged.workerEpoch });
  assert.equal(issued.ok, true);
  const grant = consents.get(issued.consentId);
  Atomics.store(counts, 2, 1);
  const first = await sdk.discoverNative(binding, grant, { deadline: performance.now() + 5000 });
  assert.deepEqual(first.models, [{ id: 'fixture-model' }]);
  assert.equal(Atomics.load(counts, 3), 1);
  assert.ok(!JSON.stringify(first).includes('synthetic-private-discovery'));
  Atomics.store(counts, 2, 0);
  const abort = new AbortController();
  const pending = sdk.discoverNative(binding, grant, { deadline: performance.now() + 5000, signal: abort.signal });
  await Atomics.waitAsync(counts, 0, 1, 3000).value;
  assert.equal(Atomics.load(counts, 0), 2);
  abort.abort();
  Atomics.store(counts, 2, 1);
  Atomics.notify(counts, 2);
  assert.equal((await pending).code, 'invalid_target');
  assert.equal(Atomics.load(counts, 1), 1);

  const writeFixture = key => fs.writeFileSync(authPath, JSON.stringify({ fixture: { type: 'api_key', key } }), { mode: 0o600 });
  for (const expression of ['$FAKE_KEY', '!fixture-command']) {
    writeFixture(expression);
    const observed = await sdk.inspectDiscovery(binding.providerId);
    assert.equal(observed.present, true);
    assert.equal(observed.literal, false);
    assert.equal(Object.hasOwn(observed, 'key'), false);
  }
  writeFixture('synthetic-private-discovery');
  const stored = await sdk.inspectDiscovery(binding.providerId);
  assert.equal(stored.literal, true);
  const storedGrant = consents.get(consents.issue({ ...binding, draftRevision: 1, api: binding.connection.api, credentialSource: 'stored',
    credentialRevision: stored.credentialRevision, workerEpoch: stored.workerEpoch }).consentId);
  assert.deepEqual((await sdk.discoverNative(binding, storedGrant, { deadline: performance.now() + 5000 })).models, first.models);
  Atomics.store(counts, 2, 0);
  const beforeRotation = sdk.discoverNative(binding, storedGrant, { deadline: performance.now() + 5000 });
  await Atomics.waitAsync(counts, 0, 3, 3000).value;
  assert.equal(Atomics.load(counts, 0), 4);
  writeFixture('synthetic-replacement-after-dns');
  Atomics.store(counts, 2, 1);
  Atomics.notify(counts, 2);
  assert.equal((await beforeRotation).code, 'invalid_target');
  await sdk.dispose();
  assert.equal((await sdk.discoverNative(binding, storedGrant, { deadline: performance.now() + 5000 })).code, 'invalid_target');
  assert.equal(Atomics.load(counts, 1), 2);

  const modelId = 'fixture-model';
  const nextStage = await stage(sdk, 'synthetic-private-discovery');
  const testPermit = consents.issue({ ...binding, draftRevision: 1, api: binding.connection.api, credentialSource: 'staged',
    credentialRevision: nextStage.stagedRevision, workerEpoch: nextStage.workerEpoch, purpose: 'model-test', modelId });
  assert.equal(testPermit.ok, true);
  const verified = await sdk.discoverNative(binding, consents.get(testPermit.consentId),
    { deadline: performance.now() + 5000, kind: 'model-test', modelId });
  assert.deepEqual(verified, { ok: true, status: 200, inferenceVerified: true });
  assert.equal(Atomics.load(counts, 1), 3);
});

test('commit can use only the exact private stage generation, including clear', async t => {
  const { sdk, authPath } = await setup(t);
  const first = await stage(sdk, 'first-fixture');
  const latest = await stage(sdk, 'second-fixture');
  assert.equal((await sdk.persistNative(binding, first.stagedRevision)).code, 'credential_conflict');
  assert.equal(fs.existsSync(authPath), false);
  assert.equal((await sdk.persistNative(binding, latest.stagedRevision)).credentialSaved, true);
  const observed = await sdk.inspect(binding.providerId);
  const cleared = await sdk.stageClear(binding, { confirmed: true, expectedCredentialRevision: observed.credentialRevision });
  assert.match(cleared.stagedRevision, /^[a-f0-9-]{36}$/);
  assert.equal((await sdk.clearNative(binding, latest.stagedRevision)).code, 'credential_conflict');
  assert.equal((await sdk.clearNative(binding, cleared.stagedRevision)).credentialState, 'cleared');
});

for (const action of ['persistNative', 'clearNative']) {
  test(`an already cancelled ${action} confirms no dispatch without preparing storage`, async t => {
    let preparations = 0, workers = 0, stopped = 0;
    const { sdk, authPath } = await setup(t, { authorizeStorage: () => { preparations++; return true; },
      workerFactory(entry, options) { workers++; return new Worker(entry, options); } });
    const controller = new AbortController(); controller.abort();
    const result = await sdk[action](binding, 'fixture-staged-revision', { signal: controller.signal, onQuiesced() { stopped++; } });
    assert.equal(result.code, 'cancelled'); assert.equal(result.credentialSaved, false);
    assert.equal(stopped, 1); assert.equal(preparations, 0); assert.equal(workers, 0);
    assert.equal(fs.existsSync(authPath), false);
  });
}

for (const action of ['persist', 'clear']) for (const preparation of ['qualified', 'refused', 'rejected']) {
  test(`commit deadline during ${action} storage preparation converges without worker mutation (${preparation})`, async t => {
    const entered = Promise.withResolvers(), storage = Promise.withResolvers();
    let signal, eventual, recovery, workerMutations = 0, quiescenceChecks = 0;
    const { sdk, authPath } = await setup(t, {
      authorizeStorage: async ({ prepare }) => {
        if (!prepare) return true;
        entered.resolve();
        return storage.promise;
      },
      workerFactory(entry, options) {
        const worker = new Worker(entry, options), post = worker.postMessage.bind(worker);
        worker.postMessage = message => {
          if (['persist', 'clear'].includes(message.action)) workerMutations++;
          return post(message);
        };
        return worker;
      },
    });
    if (action === 'clear') fs.writeFileSync(authPath, '{"fixture":{"type":"api_key","key":"fixture-preserved-key"}}\n', { mode: 0o600 });
    const before = fs.existsSync(authPath) ? fs.readFileSync(authPath) : null;
    const state = await sdk.inspect(binding.providerId);
    const staged = action === 'persist' ? await stage(sdk, 'fixture-must-never-dispatch') :
      await sdk.stageClear(binding, { confirmed: true, expectedCredentialRevision: state.credentialRevision });
    assert.equal(staged.ok, true);
    const { createProviderConfigStore } = await import('../server/provider-config-store.js');
    const { createNativeCommit } = await import('../server/provider-management-commit.js');
    const modelsJson = path.join(path.dirname(authPath), 'models.json');
    const store = createProviderConfigStore({ modelsJson, metadataPath: path.join(path.dirname(authPath), 'provider-management.json') });
    const request = { requestId: `delayed-${action}-${preparation}`, draftId: binding.draftId,
      expectedRevision: store.read().revision };
    const commit = createNativeCommit({ store, mutationBlocked: () => false, credentials: {
      authorize: () => ({}),
      persist(_approval, options) {
        signal = options.signal;
        eventual = (action === 'persist' ? sdk.persistNative : sdk.clearNative)(binding, staged.stagedRevision, {
          ...options, onQuiesced() { recovery = options.onQuiesced(); return recovery; },
        });
        return eventual;
      },
      async qualifyAfter() {
        quiescenceChecks++;
        return (await sdk.readback(binding.providerId)).ok === true && await sdk.canPersist(binding, action === 'persist' ? 'set' : 'clear');
      },
    } });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = commit.commit({ request, fingerprint: 'a'.repeat(64),
      binding: () => ({ ...binding, action: action === 'persist' ? 'apply-staged' : 'clear-native' }),
      inspect: () => ({ present: action === 'clear', builtIn: false }),
      apply({ config, metadata }) {
        config.providers.fixture = { ...binding.connection, models: [] };
        metadata.services.fixture = { displayName: 'Fixture' };
        return { ok: true, serviceId: 'fixture', saved: true, credentialSaved: null, credentialState: 'none', operationId: null,
          sync: { state: 'pending', reason: 'runtime_sync_pending' } };
      },
    });
    await entered.promise;
    t.mock.timers.tick(30_000);
    assert.equal(signal.aborted, true);
    assert.equal((await pending).credentialState, 'credential-unconfirmed');
    assert.equal(workerMutations, 0);
    const change = () => store.transact({ apply({ config }) { config.providers.fixture.baseUrl = 'https://changed.invalid/v1'; } });
    await assert.rejects(change(), { code: 'config_busy' });
    if (preparation === 'rejected') storage.reject(Error('fixture preparation failed'));
    else storage.resolve(preparation === 'qualified');
    assert.equal((await eventual).credentialSaved, false);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(recovery, 'the SDK must provide stop evidence for an operation never sent to its worker');
    await recovery;
    assert.equal(quiescenceChecks, 1);
    const ledger = JSON.parse(fs.readFileSync(modelsJson + '.pi-gui-operations.json'));
    assert.equal(ledger.operations.find(item => item.requestId === request.requestId).outcome, 'credential-unconfirmed-stopped');
    await change();
    assert.equal(store.read().config.providers.fixture.baseUrl, 'https://changed.invalid/v1');
    assert.equal(workerMutations, 0, 'late storage preparation must never dispatch the cancelled native operation');
    assert.deepEqual(fs.existsSync(authPath) ? fs.readFileSync(authPath) : null, before);
  });
}

test('a cancelled native worker reports uncertainty before its matching stop proof', async t => {
  const { sdk, authPath } = await setup(t);
  const staged = await stage(sdk, 'fixture-cooperative-stop');
  const cancellation = new AbortController();
  let acknowledge;
  const quiesced = new Promise(resolve => { acknowledge = resolve; });
  const result = sdk.persistNative(binding, staged.stagedRevision, { signal: cancellation.signal, onQuiesced: acknowledge });
  const deadline = Date.now() + 3000;
  while (!fs.existsSync(authPath + '.entered') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(fs.existsSync(authPath + '.entered'), true);
  cancellation.abort();
  assert.equal((await result).credentialSaved, null);
  let timer;
  try {
    await Promise.race([quiesced, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('missing stop proof')), 3000); })]);
  } finally { clearTimeout(timer); }
  assert.equal(fs.existsSync(authPath), false);
});

for (const variant of [{ label: 'fixture Pi 1.5.0', version: '1.5.0' }, ...pi110Variants])
test(`OpenAI template saves selected model and key to its dedicated native slot (${variant.label})`, async t => {
  const { sdk, authPath } = await setup(t, variant);
  const id = 'openai-api', modelId = 'gpt-fixture-model';
  const connection = { baseUrl: 'https://api.openai.com/v1', api: 'openai-responses' };
  const beforeBuiltIn = await sdk.inspect(variant.realPackage ? 'openai' : 'builtin-fixture');
  assert.equal(beforeBuiltIn.builtIn, true);
  assert.equal((await sdk.inspect(id)).builtIn, false);
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  const { createProviderManagement } = await import('../server/provider-management.js');
  const { createProviderConfigStore } = await import('../server/provider-config-store.js');
  const folder = path.dirname(authPath);
  const modelsJson = path.join(folder, 'models.json');
  const metadataPath = path.join(folder, 'provider-management.json');
  const store = createProviderConfigStore({ modelsJson, metadataPath });
  const management = createProviderManagement({ store, enabled: true, inspectCredential: sdk.inspect,
    nativeCredentials: { authorize: (...args) => bridge.authorizeNative(...args), persist: (...args) => bridge.persistApproved(...args) } });
  const bridge = createProviderCredentialBridge({ sdk, draftLookup: management.draftSnapshot, draftFrozen: management.draftFrozen,
    nativePersistence: () => true, enabled: true });
  const frame = { type: 'provider-credential', backendEpoch: bridge.epoch, requestId: 'fixture' };
  const post = (route, value) => managementPost(management, route, value);
  const createDraft = (requestId, serviceId) => post('drafts', { requestId, expectedRevision: store.read().revision, serviceId,
    draft: { providerId: id, catalogId: 'openai', authMode: 'pi-credential', displayName: 'OpenAI', connection,
      modelPatches: serviceId ? [] : [{ modelId, operation: 'upsert', set: {} }],
      selectedModelIds: [modelId], modelOrder: [modelId], enabled: true } });
  await bridge.handle({ ...frame, action: 'capability' });
  const submit = (draft, payload) => bridge.stageInline({ draftId: draft.draftId, draftRevision: draft.draftRevision, ...payload });
  const commit = (draft, action, type, serviceId) => post('commit', { requestId: `commit-${type}`, action, serviceId,
    expectedRevision: store.read().revision, draftId: draft.draftId, draftRevision: draft.draftRevision, credentialAction: { type } });

  const created = await createDraft('create-draft');
  const secret = 'only-the-fake-sdk-stores-this-fixture';
  const staged = await submit(created, { mode: 'set', input: secret });
  assert.equal(staged.credentialState, 'staged');
  assert.equal(fs.existsSync(authPath), false);
  const saved = await commit(created, 'create', 'apply-staged');
  assert.equal(saved.credentialSaved, true);
  assert.equal(saved.sync.state, 'pending');
  assert.equal(JSON.parse(fs.readFileSync(authPath))[id].key, secret);
  assert.equal(JSON.parse(fs.readFileSync(modelsJson)).providers[id].models[0].id, modelId);
  assert.equal((await sdk.inspect(variant.realPackage ? 'openai' : 'builtin-fixture')).present, false);
  assert.ok(!JSON.stringify(saved).includes(secret));
  for (const file of [modelsJson, metadataPath, modelsJson + '.pi-gui-operations.json']) assert.ok(!fs.readFileSync(file, 'utf8').includes(secret));

  const clearDraft = await createDraft('clear-draft', id);
  assert.equal((await submit(clearDraft, { mode: 'clear' })).credentialState, 'clear-staged');
  assert.equal(JSON.parse(fs.readFileSync(authPath))[id].key, secret);
  const cleared = await commit(clearDraft, 'update', 'clear-native', id);
  assert.equal(cleared.credentialState, 'cleared');
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(authPath)), id), false);
});

test('a cancelled replacement cannot take over the last accepted private stage', async t => {
  const { sdk, authPath } = await setup(t);
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  let release, arrived;
  const atBoundary = new Promise(resolve => { arrived = resolve; });
  const pendingReply = new Promise(resolve => { release = resolve; });
  const staging = { ...sdk, async stageNativeLogin(...args) {
    const result = await sdk.stageNativeLogin(...args);
    if (args[1] === 'cancelled-replacement') { arrived(); await pendingReply; }
    return result;
  } };
  const draft = { ...binding, authMode: 'pi-credential', draftRevision: 1, expires: Infinity };
  const bridge = createProviderCredentialBridge({ sdk: staging, draftLookup: () => draft, nativePersistence: () => true, enabled: true });
  const base = { type: 'provider-credential', backendEpoch: bridge.epoch, requestId: 'fixture' };
  await bridge.handle({ ...base, action: 'capability' });
  const submit = (input, options) => bridge.stageInline({ draftId: draft.draftId, draftRevision: draft.draftRevision, mode: 'set', input }, options);
  assert.equal((await submit('last-accepted')).ok, true);
  const cancellation = new AbortController();
  const late = submit('cancelled-replacement', { signal: cancellation.signal });
  await atBoundary;
  cancellation.abort();
  release();
  assert.equal((await late).ok, false);
  assert.equal((await bridge.stageInline({ draftId: draft.draftId, draftRevision: 0, mode: 'set', input: 'old-form-fixture' })).ok, false);
  const approval = await bridge.authorizeNative({ ...binding, action: 'apply-staged' });
  assert.ok(approval);
  assert.equal((await bridge.persistApproved(approval)).credentialSaved, true);
  assert.match(fs.readFileSync(authPath, 'utf8'), /last-accepted/);
  assert.equal((await bridge.persistApproved(approval)).credentialSaved, false);
});

test('FIX-08: replacing a staged key revokes the old grant even when native revision stays the same', async t => {
  const { sdk, authPath } = await setup(t);
  const { createProviderCredentialBridge } = await import('../server/provider-credential-bridge.js');
  const { createDiscoveryConsentStore } = await import('../server/provider-discovery-consent.js');
  const { createDiscoveryTransport } = await import('../server/provider-network.js');
  const store = createDiscoveryConsentStore();
  const draft = { ...binding, authMode: 'pi-credential', draftRevision: 1, expires: Infinity };
  const bridge = createProviderCredentialBridge({ sdk, consentStore: store, draftLookup: () => draft, nativePersistence: () => true, enabled: true });
  t.after(() => bridge.dispose());
  const frame = { type: 'provider-credential', backendEpoch: bridge.epoch, requestId: 'fixture' };
  await bridge.handle({ ...frame, action: 'capability' });
  const stageThroughBridge = async (input, allowDiscovery) => {
    const result = await bridge.stageInline({ draftId: draft.draftId, draftRevision: 1, mode: 'set', input });
    assert.equal(result.ok, true);
    const authorization = allowDiscovery ? await bridge.authorizeDiscovery(draft) : null;
    return { ...result, consent: authorization?.consent ?? null };
  };

  const native = await sdk.inspect(binding.providerId);
  const first = await stageThroughBridge('fixture-first', true);
  const grant = store.get(first.consent.consentId);
  assert.ok(grant);
  const replacement = await stageThroughBridge('fixture-replacement', false);
  assert.equal(replacement.consent, null);
  assert.equal((await sdk.inspect(binding.providerId)).credentialRevision, native.credentialRevision);
  const requester = t.mock.fn(() => { throw new Error('unexpected socket'); });
  const transport = createDiscoveryTransport({ consentStore: store, lookup: async () => [{ address: '93.184.216.34' }],
    io: { requester } });
  const rejected = await transport({ consentId: grant.consentId, url: grant.candidatePaths[0], key: 'fixture-replacement',
    credentialRevision: grant.credentialRevision });
  assert.equal(rejected.code, 'invalid_target');
  assert.equal(requester.mock.callCount(), 0);
  const next = await stageThroughBridge('fixture-third', true);
  const nextGrant = store.get(next.consent.consentId);
  assert.notEqual(grant.credentialRevision, native.credentialRevision);
  assert.notEqual(nextGrant.credentialRevision, grant.credentialRevision);
  assert.equal(next.stagedRevision, undefined, 'the private generation stays inside backend');
  assert.equal(fs.existsSync(authPath), false);
});

test('private stage never writes; target binding, cancellation and literal persistence round trip', async t => {
  const { sdk, authPath } = await setup(t);
  const key = '!must-not-run-$ENV-${VALUE}-$$-$!';
  assert.equal((await stage(sdk, key)).credentialState, 'staged');
  assert.equal(fs.existsSync(authPath), false);
  assert.equal((await sdk.persistNative({ ...binding, connectionRevision: 2 })).code, 'credential_conflict');
  await sdk.disposeDraft(binding.draftId);
  assert.equal((await sdk.persistNative(binding)).code, 'credential_conflict');
  assert.equal(fs.existsSync(authPath), false);
  await stage(sdk, key);
  const saved = await sdk.persistNative(binding);
  assert.equal(saved.credentialSaved, true);
  assert.equal(saved.credentialState, 'saved');
  assert.ok(!JSON.stringify(saved).includes('must-not-run'));
  const raw = JSON.parse(fs.readFileSync(authPath)).fixture;
  assert.equal(raw.type, 'api_key');
  assert.equal(raw.key, '$!must-not-run-$$ENV-$${VALUE}-$$$$-$$!');
  assert.equal((await sdk.persistNative(binding)).code, 'credential_conflict');
});

test('same-slot OAuth requires confirmation, changes invalidate staged writes, clear touches only the target', async t => {
  const { sdk, authPath } = await setup(t);
  const oauth = { type: 'oauth', access: 'fixture-access', refresh: 'fixture-refresh', expires: 1700000000000 };
  const save = data => fs.writeFileSync(authPath, JSON.stringify(data), { mode: 0o600 });
  save({ fixture: oauth, other: { type: 'api_key', key: 'other-fixture' } });
  assert.equal((await stage(sdk, 'new-fixture')).code, 'oauth_conflict');
  assert.equal((await stage(sdk, 'new-fixture', binding, true)).credentialState, 'staged');
  save({ fixture: { ...oauth, access: 'external-update' }, other: { type: 'api_key', key: 'other-fixture' } });
  assert.equal((await sdk.persistNative(binding)).code, 'credential_conflict');
  assert.equal(JSON.parse(fs.readFileSync(authPath)).fixture.access, 'external-update');
  await stage(sdk, 'new-fixture', binding, true);
  assert.equal((await sdk.persistNative(binding)).credentialSaved, true);
  const observed = await sdk.inspect(binding.providerId);
  assert.equal((await sdk.stageClear(binding, { confirmed: true, expectedCredentialRevision: observed.credentialRevision })).credentialState, 'clear-staged');
  assert.equal((await sdk.clearNative(binding)).credentialState, 'cleared');
  assert.deepEqual(JSON.parse(fs.readFileSync(authPath)), { other: { type: 'api_key', key: 'other-fixture' } });
});

test('SDK synchronization exceptions and failed writes return separate sanitized phases', async t => {
  const { sdk, authPath } = await setup(t);
  await stage(sdk, 'fixture-saved-sync-error');
  const saved = await sdk.persistNative(binding);
  assert.equal(saved.credentialSaved, true);
  assert.equal(saved.sync.state, 'pending');
  assert.ok(!JSON.stringify(saved).includes('fixture-saved-sync-error'));
  await stage(sdk, 'fixture-write-fails');
  const failed = await sdk.persistNative(binding);
  assert.equal(failed.credentialSaved, false);
  assert.equal(failed.credentialState, 'saved-credential-error');
  assert.equal(JSON.parse(fs.readFileSync(authPath)).fixture.key, 'fixture-saved-sync-error');
  assert.ok(!JSON.stringify(failed).includes('fixture-write-fails'));
});

test('unqualified storage and disabled input fail closed', async t => {
  const { sdk, authPath } = await setup(t, { authorizeStorage: () => false });
  await stage(sdk, 'expiry-key');
  assert.equal((await sdk.persistNative(binding)).code, 'storage_unqualified');
  assert.equal(fs.existsSync(authPath), false);
  fs.writeFileSync(authPath, '{bad');
  assert.equal((await sdk.inspect(binding.providerId)).present, null);
  const disabled = await setup(t, { enabled: false });
  assert.equal((await stage(disabled.sdk, 'must-not-stage')).code, 'unsupported');
  assert.equal(fs.existsSync(disabled.authPath), false);
});

test('expired drafts cannot be consumed', async t => {
  const { sdk, authPath } = await setup(t, { ttlMs: 25 });
  assert.equal((await stage(sdk, 'expiry-key')).credentialState, 'staged');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal((await sdk.persistNative(binding)).code, 'expired');
  assert.equal(fs.existsSync(authPath), false);
});
