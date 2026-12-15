import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createDiscoveryTransport } from './provider-network.js';
import { createPinnedSystemAgent } from './system-network-agent.js';
import { isLiteralKeyInput, isProviderId, isRecord } from '../public/provider-management/contract.js';
const { authPath, entry, ttlMs, systemProxy } = workerData;
delete workerData.systemProxy;
const stages = new Map();
const active = new Map();
const nativeActive = new Map();
const discovering = new Map();
const queued = new Map();
const expired = new Set();
const revisionKey = randomBytes(32);
let loaded, catalogue;
let tail = Promise.resolve();
const failure = (code, credentialState = 'none', credentialSaved = false) => ({ ok: false, code, credentialState, credentialSaved });
const sync = { state: 'pending', reason: 'runtime_sync_pending' };
const fingerprint = value => createHmac('sha256', revisionKey).update(JSON.stringify(value)).digest('hex');
const unchanged = (a, b) => a && b && fingerprint(a) === fingerprint(b);
const cancelled = signal => signal?.throwIfAborted();

function memoryStore() {
  const values = new Map();
  return {
    async read(id, opts) { cancelled(opts?.signal); return structuredClone(values.get(id)); },
    async list(opts) { cancelled(opts?.signal); return [...values].map(([providerId, value]) => ({ providerId, type: value.type })); },
    async modify(id, fn, opts) {
      cancelled(opts?.signal);
      const value = await fn(structuredClone(values.get(id)));
      cancelled(opts?.signal);
      if (value !== undefined) values.set(id, structuredClone(value));
      return structuredClone(values.get(id));
    },
    async delete(id, opts) { cancelled(opts?.signal); values.delete(id); },
  };
}

function pathState() {
  const parents = [];
  for (let p = path.dirname(authPath); ; p = path.dirname(p)) { parents.unshift(p); if (p === path.dirname(p)) break; }
  const identity = [];
  for (const parent of parents) {
    let stat;
    try { stat = fs.lstatSync(parent, { bigint: true }); }
    catch (error) { if (error.code === 'ENOENT') return { stamp: null, file: null, parents: identity }; throw error; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('unsafe');
    identity.push([String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]);
  }
  try {
    const stat = fs.lstatSync(authPath, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size > 8n * 1024n * 1024n) throw new Error('unsafe');
    // `file` 只含身份（卷/文件号/创建时间），用于写入前后确认仍是同一个文件；
    // 内容大小与时间戳属于 stamp，不参与身份比较。
    const file = [stat.dev, stat.ino, stat.birthtimeNs].map(String).join(':');
    return { stamp: [stat.dev,stat.ino,stat.birthtimeNs,stat.size,stat.mtimeNs,stat.ctimeNs,stat.mode].map(String).join(':'), file, parents: identity };
  } catch (error) { if (error.code === 'ENOENT') return { stamp: null, file: null, parents: identity }; throw error; }
}

const requiredMethods = ['getProviders', 'registerProvider', 'listCredentials', 'login', 'logout'];
function providersOf(rt) {
  if (!rt || requiredMethods.some(name => typeof rt[name] !== 'function')) throw new Error('unsupported');
  const providers = rt.getProviders();
  if (!Array.isArray(providers) || providers.some(item => !isRecord(item) || !isProviderId(item.id)) ||
      new Set(providers.map(item => item.id)).size !== providers.length) throw new Error('unsupported');
  return providers;
}
function credentialList(value) {
  if (!Array.isArray(value) || value.some(item => !isRecord(item) || !isProviderId(item.providerId) || !['api_key', 'oauth'].includes(item.type)) ||
      new Set(value.map(item => item.providerId)).size !== value.length) throw new Error('unknown');
  return value;
}
function storedShape(value) {
  return isRecord(value) && (value.type === 'api_key'
    ? (!Object.hasOwn(value, 'key') || typeof value.key === 'string') && (!Object.hasOwn(value, 'env') || isRecord(value.env))
    : value.type === 'oauth' && typeof value.access === 'string' && typeof value.refresh === 'string' && Number.isFinite(value.expires));
}
async function sdk() {
  loaded ??= import(entry).then(value => {
    if (typeof value.ModelRuntime?.create !== 'function' || typeof value.readStoredCredential !== 'function' ||
        requiredMethods.some(name => typeof value.ModelRuntime.prototype?.[name] !== 'function')) throw new Error('unsupported');
    return value;
  });
  return loaded;
}
async function runtime({ credentials, signal, modelsPath = null } = {}) {
  const { ModelRuntime } = await sdk();
  const models = new Map();
  const rt = await ModelRuntime.create({ authPath, ...(credentials ? { credentials } : {}), modelsPath,
    ...(modelsPath ? { modelsStore: {
      async read(id) { return models.get(id); }, async write(id, item) { models.set(id, item); }, async delete(id) { models.delete(id); },
    } } : {}),
    allowModelNetwork: false, refreshOnCreate: false, signal });
  providersOf(rt);
  return rt;
}
async function builtIn(id) {
  catalogue ??= runtime({ credentials: memoryStore() }).then(rt => new Set(rt.getProviders().map(provider => provider.id)));
  return (await catalogue).has(id);
}

async function inspect(id, signal = new AbortController().signal) {
  let known = null;
  try { known = await builtIn(id); } catch { /* Method proof is independent of file absence. */ }
  try {
    await sdk();
    const before = pathState();
    if (before.stamp === null) return { present: false, type: null, builtIn: known, revision: fingerprint([id,before,null]), raw: null,
      content: fingerprint({}), identity: null, parents: before.parents };
    const { readStoredCredential } = await sdk();
    const rt = await runtime({ signal });
    const listed = credentialList(await rt.listCredentials({ signal }));
    const matches = listed.filter(item => item.providerId === id);
    const raw = readStoredCredential(id, authPath);
    // Pi accepts a UTF-8 BOM. An invalid top-level value can otherwise look
    // like an empty credential list, even though the file exists.
    const stored = JSON.parse(fs.readFileSync(authPath, 'utf8').replace(/^\uFEFF/, ''));
    if (!isRecord(stored) || Object.hasOwn(stored, id) !== (raw !== undefined)) throw new Error('unknown');
    const content = fingerprint(stored);
    if (!unchanged(before, pathState()) || matches.length > 1 || (matches.length === 0) !== (raw === undefined)) throw new Error('unknown');
    if (raw !== undefined && (!storedShape(raw) || raw.type !== matches[0]?.type)) throw new Error('unknown');
    return { present: Boolean(raw), type: raw?.type ?? null, builtIn: known, revision: fingerprint([id,before,raw ?? null]), raw: raw ?? null,
      content, identity: before.file, parents: before.parents };
  } catch { return { present: null, type: null, builtIn: known, revision: null, raw: null }; }
}
const publicInspection = data => ({ ok: data.present !== null, present: data.present, type: data.type, builtIn: data.builtIn, credentialRevision: data.revision });

function literalEncode(value) {
  const escaped = value.replace(/\$/g, () => '$$');
  return escaped.startsWith('!') ? '$!' + escaped.slice(1) : escaped;
}
function literalDecode(value) {
  if (typeof value !== 'string' || value.startsWith('!')) return null;
  let result = '';
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== '$') { result += value[i]; continue; }
    const escape = value[++i];
    if (escape !== '$' && escape !== '!') return null;
    result += escape;
  }
  return result;
}
function disposeStage(id, revision) {
  const items = stages.get(id);
  if (!items) return;
  for (const [key, stage] of items) {
    if (revision !== undefined && key !== revision) continue;
    clearTimeout(stage.timer);
    items.delete(key);
  }
  if (items.size === 0) stages.delete(id);
}
function stageFor(binding, value, retain) {
  for (const revision of stages.get(binding.draftId)?.keys() ?? []) {
    if (revision !== retain) disposeStage(binding.draftId, revision);
  }
  expired.delete(binding.draftId);
  const stagedRevision = randomUUID();
  const expires = Date.now() + ttlMs;
  const timer = setTimeout(() => {
    disposeStage(binding.draftId, stagedRevision);
    if (!stages.has(binding.draftId)) expired.add(binding.draftId);
    if (expired.size > 32) expired.delete(expired.values().next().value);
  }, ttlMs);
  timer.unref();
  if (!stages.has(binding.draftId)) stages.set(binding.draftId, new Map());
  stages.get(binding.draftId).set(stagedRevision, { ...value, binding, expires, timer });
  return { stagedRevision, expires };
}

async function login(rt, binding, value, signal, memory = false) {
  const { providerId, connection } = binding;
  let provider = rt.getProviders().find(item => item.id === providerId);
  if (!provider && memory) {
    rt.registerProvider(providerId, { ...connection, models: [] });
    provider = rt.getProviders().find(item => item.id === providerId);
  }
  if (typeof provider?.auth?.apiKey?.login !== 'function') throw new Error('unsupported');
  let used = false;
  await rt.login(providerId, 'api_key', {
    signal,
    prompt: async prompt => {
      cancelled(signal);
      cancelled(prompt?.signal);
      if (prompt?.type !== 'secret' || used) throw new Error('unsupported prompt');
      used = true;
      return value;
    },
    notify: () => {},
  });
  if (!used) throw new Error('unsupported login');
}

async function stage(message) {
  const { binding, input, expectedCredentialRevision, confirmOAuthReplacement, retain } = message;
  if (message.cancelled) return failure('cancelled');
  if (!stages.has(binding.draftId) && stages.size >= 16) return failure('busy');
  const controller = new AbortController();
  active.set(binding.draftId, controller);
  const signal = controller.signal;
  try {
    const before = await inspect(binding.providerId, signal);
    cancelled(signal);
    if (!before.revision || before.revision !== expectedCredentialRevision) return failure('credential_conflict');
    if (before.type === 'oauth' && !confirmOAuthReplacement) return failure('oauth_conflict');
    if (message.action === 'stage-clear') {
      if (!before.present) return failure('credential_conflict');
      return { ok: true, credentialState: 'clear-staged', credentialSaved: null,
        ...stageFor(binding, { kind: 'clear', expectedCredentialRevision, content: before.content, parents: before.parents }, retain) };
    }
    const memory = memoryStore();
    await login(await runtime({ credentials: memory, signal }), binding, input, signal, true);
    const raw = await memory.read(binding.providerId, { signal });
    if (raw?.type !== 'api_key' || raw.key !== input) return failure('unsupported');
    cancelled(signal);
    return { ok: true, credentialState: 'staged', credentialSaved: null,
      ...stageFor(binding, { kind: 'set', memory, expectedCredentialRevision, content: before.content, parents: before.parents }, retain) };
  } catch { return failure(signal.aborted ? 'cancelled' : 'unsupported'); }
  finally { active.delete(binding.draftId); }
}

async function withNativeRuntime(binding, signal, run) {
  if (await builtIn(binding.providerId)) return run(await runtime({ signal }));
  // registerProvider() starts an unscoped availability refresh. The native
  // storage runtime instead receives a temporary, non-secret registration for
  // just this custom provider and starts with refreshOnCreate:false.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-provider-native-'));
  const modelsPath = path.join(directory, 'models.json');
  try {
    fs.writeFileSync(modelsPath, JSON.stringify({ providers: { [binding.providerId]: {
      baseUrl: binding.connection.baseUrl, api: binding.connection.api, models: [] } } }), { flag: 'wx', mode: 0o600 });
    return await run(await runtime({ modelsPath, signal }));
  } finally {
    try { fs.unlinkSync(modelsPath); } finally { fs.rmdirSync(directory); }
  }
}

function matchingStage(binding, stagedRevision, kind) {
  const items = stages.get(binding.draftId);
  const revision = stagedRevision ?? (items?.size === 1 ? items.keys().next().value : null);
  const pending = items?.get(revision);
  if (pending?.kind !== kind || !unchanged(pending.binding, binding)) return null;
  return pending;
}

async function inspectDiscovery(providerId, signal) {
  const evidence = await inspect(providerId, signal);
  const literal = evidence.type === 'api_key' && literalDecode(evidence.raw?.key);
  return { ...publicInspection(evidence), literal: isLiteralKeyInput(literal) && evidence.builtIn === false };
}

async function discoverWithCredential(message, signal) {
  const { binding, grant, permit, deadline, kind = 'discover', modelId } = message;
  const refused = () => ({ ok: false, code: 'invalid_target' });
  if (!(permit instanceof Int32Array) || !(permit.buffer instanceof SharedArrayBuffer) || permit.length !== 1 ||
      !Number.isFinite(deadline) || binding.draftId !== grant.draftId || binding.providerId !== grant.providerId ||
      binding.connectionRevision !== grant.connectionRevision || !['staged', 'stored'].includes(grant.credentialSource)) return refused();
  let key, witness;
  if (grant.credentialSource === 'staged') {
    const stage = matchingStage(binding, grant.credentialRevision, 'set');
    if (!stage) return refused();
    key = (await stage.memory.read(binding.providerId, { signal }))?.key;
    witness = () => matchingStage(binding, grant.credentialRevision, 'set') === stage && stage.expires > Date.now();
  } else {
    const before = pathState();
    const evidence = await inspect(binding.providerId, signal);
    if (evidence.revision !== grant.credentialRevision || evidence.type !== 'api_key' || evidence.builtIn !== false ||
        !unchanged(before, pathState())) return refused();
    key = literalDecode(evidence.raw?.key);
    witness = () => unchanged(before, pathState());
  }
  if (!isLiteralKeyInput(key)) return refused();
  const current = () => {
    if (signal.aborted || Atomics.load(permit, 0) === 2 || Date.now() >= grant.expires) return false;
    try { return witness(); } catch { return false; }
  };
  const view = { get: id => id === grant.consentId && current() ? grant : null, signalFor: () => signal };
  const admit = () => {
    if (performance.now() >= deadline || !current() || Atomics.compareExchange(permit, 0, 0, 1) !== 0) return null;
    return () => Atomics.compareExchange(permit, 0, 1, 0);
  };
  const result = await createDiscoveryTransport({ consentStore: view,
    io: { createSystemAgent: options => createPinnedSystemAgent({ ...options, proxy: systemProxy }) } })({ consentId: grant.consentId,
    url: grant.candidatePaths[0], key, credentialRevision: grant.credentialRevision, signal, deadline, admit, kind, modelId });
  return !current() ? refused() : performance.now() >= deadline ? { ok: false, code: 'timeout' } : result;
}

async function persist(message, signal) {
  const { binding, stagedRevision } = message;
  if (message.cancelled || signal.aborted) return failure('cancelled');
  const pending = matchingStage(binding, stagedRevision, message.action === 'clear' ? 'clear' : 'set');
  if (!pending) return expired.has(binding.draftId) ? failure('expired', 'expired') : failure('credential_conflict');
  disposeStage(binding.draftId);
  if (pending.expires <= Date.now()) return failure('expired', 'expired');
  const before = await inspect(binding.providerId, signal);
  if (signal.aborted) return failure('cancelled');
  // Fresh storage preparation may create an empty auth file or atomically copy
  // an existing file to a private inode. Only unchanged complete native content
  // and the same existing ancestors can survive that transition. No key or
  // OAuth entry (including another provider's) may change under a staged write.
  const sameAncestors = Array.isArray(pending.parents) &&
    unchanged(pending.parents, before.parents?.slice(0, pending.parents.length));
  if (!before.revision || (before.revision !== pending.expectedCredentialRevision &&
      (!sameAncestors || before.content !== pending.content))) return failure('credential_conflict');
  const key = (await pending.memory?.read(binding.providerId, { signal }))?.key;
  if (pending.kind === 'set' && typeof key !== 'string') return failure('credential_conflict');
  let threw = false, sdkSyncFailed = false;
  try {
    const api = await sdk();
    try {
      await withNativeRuntime(binding, signal, rt => {
        cancelled(signal);
        return pending.kind === 'clear' ? rt.logout(binding.providerId, { signal }) : login(rt, binding, literalEncode(key), signal);
      });
    } catch (error) {
      threw = true;
      sdkSyncFailed = typeof api.CredentialSynchronizationError === 'function' && error instanceof api.CredentialSynchronizationError;
    }
  } catch { threw = true; }
  const after = await inspect(binding.providerId, signal);
  // 写入前后必须是同一个文件、同一组祖先目录。父目录若在写入期间被替换，
  // 读到的“成功”可能来自另一个文件；此时不得把结果报告为已保存。
  // 文件原本不存在时允许它被首次创建（Linux 下由 Pi 以 0600 建立）；已有
  // 文件则必须还是同一个身份。
  const sameFile = after.identity === before.identity ||
    (before.identity === null && after.identity !== null);
  const sameParents = JSON.stringify(after.parents) === JSON.stringify(before.parents);
  const confirmed = sameFile && sameParents &&
    (pending.kind === 'clear' ? after.present === false : after.type === 'api_key' && literalDecode(after.raw?.key) === key);
  if (confirmed) return { ok: true, credentialSaved: true, credentialState: pending.kind === 'clear' ? 'cleared' : 'saved', sync,
    ...(sdkSyncFailed ? { code: 'sdk_sync_pending' } : {}) };
  if (threw && !sdkSyncFailed && after.present !== null && fingerprint(before.raw) === fingerprint(after.raw)) return failure('native_write_failed', 'saved-credential-error');
  return failure('credential_unconfirmed', 'credential-unconfirmed', null);
}

async function handle(message, signal) {
  if (message.action === 'probe') {
    // Prove the reviewed offline, memory-backed public shape, not just the
    // presence of names. No credential resolution, login or disk write here.
    const rt = await runtime({ credentials: memoryStore() });
    if (credentialList(await rt.listCredentials()).length !== 0) throw new Error('unsupported');
    return { ok: true, sdk: true };
  }
  if (message.action === 'inspect') return publicInspection(await inspect(message.providerId));
  if (message.action === 'inspect-discovery') return inspectDiscovery(message.providerId);
  if (message.action === 'stage' || message.action === 'stage-clear') return stage(message);
  if (message.action === 'inspect-stage') {
    const pending = matchingStage(message.binding, message.stagedRevision, message.kind);
    if (!pending || pending.expires <= Date.now()) return failure('credential_conflict');
    const before = await inspect(message.binding.providerId);
    return before.revision && before.revision === pending.expectedCredentialRevision && pending.expires > Date.now() ?
      { ok: true, expires: pending.expires } : failure('credential_conflict');
  }
  if (message.action === 'persist' || message.action === 'clear') return persist(message, signal);
  return failure('unsupported');
}
parentPort.on('message', message => {
  if (message.action === 'cancel-discovery') {
    discovering.get(message.id)?.abort();
    return;
  }
  if (message.action === 'discover') {
    const controller = new AbortController();
    discovering.set(message.id, controller);
    void discoverWithCredential(message, controller.signal).catch(() => ({ ok: false, code: 'unavailable' })).then(result => {
      discovering.delete(message.id);
      parentPort.postMessage({ id: message.id, result, discoveryStopped: true });
    });
    return;
  }
  if (message.action === 'cancel-native') {
    const queuedAttempt = queued.get(message.id);
    if (queuedAttempt) queuedAttempt.cancelled = true;
    nativeActive.get(message.id)?.abort();
    return;
  }
  if (message.action === 'discard-stage') {
    disposeStage(message.draftId, message.stagedRevision);
    parentPort.postMessage({ id: message.id, result: { ok: true } });
    return;
  }
  if (message.action === 'dispose-draft') {
    active.get(message.draftId)?.abort();
    disposeStage(message.draftId);
    expired.delete(message.draftId);
    for (const request of queued.values()) if (request.binding.draftId === message.draftId) request.cancelled = true;
    // Also clear work that was queued before this cancellation.
    tail = tail.then(() => { disposeStage(message.draftId); parentPort.postMessage({ id: message.id, result: { ok: true } }); });
    return;
  }
  const mutation = message.action === 'persist' || message.action === 'clear';
  if (mutation || ['stage','stage-clear'].includes(message.action)) queued.set(message.id, message);
  tail = tail.then(async () => {
    queued.delete(message.id);
    const controller = mutation ? new AbortController() : null;
    if (controller) nativeActive.set(message.id, controller);
    let result;
    try { result = await handle(message, controller?.signal); } catch { result = failure('credential_unconfirmed', 'credential-unconfirmed', null); }
    finally { if (controller) nativeActive.delete(message.id); }
    parentPort.postMessage({ id: message.id, result, nativeQuiesced: mutation });
  });
});
