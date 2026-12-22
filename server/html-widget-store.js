import path from 'node:path';
import { createHash } from 'node:crypto';
import * as secureFiles from '../lib/secure-files.js';

export const HTML_WIDGET_STORE_LIMITS = Object.freeze({
  stateBytes: 64 * 1024, depth: 32, sessionCount: 64, totalCount: 1024,
  sessionBytes: 1024 * 1024, totalBytes: 4 * 1024 * 1024, queued: 32,
});
const HASH = /^[a-f0-9]{64}$/;
const DANGEROUS = new Set(['__proto__', 'prototype', 'constructor']);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const DIRECTORY = hash(['pi-gui:html-widget-state:directory:v1']);
const FILE = `${DIRECTORY}/${hash(['pi-gui:html-widget-state:ledger:v1'])}.json`;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const encode = entries => Buffer.from(JSON.stringify({ version: 1, entries }) + '\n');

// Canonical JSON is also a detached input snapshot. Never invoke a caller's
// getter/toJSON, accept lossy JSON coercions, or recurse without byte/depth bounds.
function stateJson(state) {
  if (!object(state)) fail('widget_state_invalid');
  let bytes = 0;
  const ancestors = new Set();
  const add = text => {
    bytes += Buffer.byteLength(text);
    if (bytes > HTML_WIDGET_STORE_LIMITS.stateBytes) fail('widget_state_quota');
    return text;
  };
  function string(value) {
    if (value.length > HTML_WIDGET_STORE_LIMITS.stateBytes) fail('widget_state_quota');
    return add(JSON.stringify(value));
  }
  function visit(value, depth) {
    if (depth > HTML_WIDGET_STORE_LIMITS.depth) fail('widget_state_invalid');
    if (value === null || typeof value === 'boolean') return add(JSON.stringify(value));
    if (typeof value === 'string') return string(value);
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) fail('widget_state_invalid');
      return add(JSON.stringify(value));
    }
    const array = Array.isArray(value);
    if ((!array && !object(value)) || ancestors.has(value)) fail('widget_state_invalid');
    if (array && value.length > HTML_WIDGET_STORE_LIMITS.stateBytes) fail('widget_state_quota');
    const keys = Reflect.ownKeys(value);
    if (keys.some(key => typeof key !== 'string' || DANGEROUS.has(key))) fail('widget_state_invalid');
    if (array && keys.length !== value.length + 1) fail('widget_state_invalid');
    ancestors.add(value);
    const parts = [];
    add(array ? '[' : '{');
    const names = array ? Array.from({ length: value.length }, (_, index) => String(index)) : keys.sort();
    for (const key of names) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) fail('widget_state_invalid');
      if (parts.length) add(',');
      const prefix = array ? '' : string(key) + add(':');
      parts.push(prefix + visit(descriptor.value, depth + 1));
    }
    ancestors.delete(value);
    return (array ? '[' : '{') + parts.join(',') + add(array ? ']' : '}');
  }
  return visit(state, 0);
}

function identity(sessionId, widgetId, stateSchema) {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 512
    || Buffer.byteLength(sessionId) > 1024 || /[\x00-\x1f\x7f-\x9f]/.test(sessionId)
    || typeof widgetId !== 'string' || !HASH.test(widgetId)
    || typeof stateSchema !== 'string' || !/^[\x20-\x7e]{1,64}$/.test(stateSchema)) fail('widget_state_invalid');
  return { session: hash(['pi-gui:html-widget-session:v1', sessionId]),
    key: hash(['pi-gui:html-widget-state:v1', sessionId, widgetId, stateSchema]) };
}

function updateInput(update) {
  if (!object(update)) fail('widget_state_invalid');
  const keys = Reflect.ownKeys(update);
  if (keys.some(key => !['expectedRevision', 'patch', 'value'].includes(key))) fail('widget_state_invalid');
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(update, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) fail('widget_state_invalid');
  }
  const revision = update.expectedRevision;
  if (!Object.hasOwn(update, 'expectedRevision') || !Number.isSafeInteger(revision) || revision < 0
    || Object.hasOwn(update, 'patch') === Object.hasOwn(update, 'value')) fail('widget_state_invalid');
  const patch = Object.hasOwn(update, 'patch');
  return { revision, patch, state: JSON.parse(stateJson(patch ? update.patch : update.value)) };
}

function checkQuotas(entries) {
  if (entries.length > HTML_WIDGET_STORE_LIMITS.totalCount) fail('widget_state_quota');
  const sessions = new Map();
  for (const entry of entries) {
    const usage = sessions.get(entry.session) || { count: 0, bytes: 0 };
    usage.count++;
    // Charge the complete entry and its separating comma, including hashes and revision.
    usage.bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (usage.count > HTML_WIDGET_STORE_LIMITS.sessionCount
      || usage.bytes > HTML_WIDGET_STORE_LIMITS.sessionBytes) fail('widget_state_quota');
    sessions.set(entry.session, usage);
  }
  const bytes = encode(entries);
  if (bytes.length > HTML_WIDGET_STORE_LIMITS.totalBytes) fail('widget_state_quota');
  return bytes;
}

function decode(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > HTML_WIDGET_STORE_LIMITS.totalBytes) fail('widget_state_storage_corrupt');
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) fail('widget_state_storage_corrupt');
  let ledger;
  try { ledger = JSON.parse(text); } catch { fail('widget_state_storage_corrupt'); }
  if (!object(ledger) || ledger.version !== 1 || !Array.isArray(ledger.entries)
    || Object.keys(ledger).sort().join(',') !== 'entries,version'
    || ledger.entries.length > HTML_WIDGET_STORE_LIMITS.totalCount) fail('widget_state_storage_corrupt');
  const seen = new Set();
  const entries = ledger.entries.map(entry => {
    if (!object(entry) || Object.keys(entry).sort().join(',') !== 'key,revision,session,state'
      || typeof entry.session !== 'string' || !HASH.test(entry.session)
      || typeof entry.key !== 'string' || !HASH.test(entry.key) || seen.has(entry.key)
      || !Number.isSafeInteger(entry.revision) || entry.revision < 1) fail('widget_state_storage_corrupt');
    seen.add(entry.key);
    return { session: entry.session, key: entry.key, revision: entry.revision,
      state: JSON.parse(stateJson(entry.state)) };
  });
  // Reject duplicate JSON keys, extra fields and torn/noncanonical bytes too.
  if (!checkQuotas(entries).equals(bytes)) fail('widget_state_storage_corrupt');
  return entries;
}

/** Backend-private business state. The caller proves session/widget ownership.
 * One bounded ledger atomically publishes state AND quota admission, so two
 * processes cannot both consume the same remaining capacity. Schema versions
 * count as separate records. Unrelated simultaneous writes can conflict too.
 * There is no eviction, filesystem fallback, automatic retry or authoritative
 * memory cache. Unknown native commits propagate for explicit caller recovery.
 * Native writer qualification remains Windows x64 on fixed local NTFS. */
export function createHtmlWidgetStore({ dataDir, files = secureFiles } = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || dataDir.length > 4096
    || dataDir.includes('\0') || !files
    || ['capture', 'read', 'write', 'ensureDir'].some(name => typeof files[name] !== 'function')) fail('widget_state_invalid');
  const root = path.resolve(dataDir);
  let rootPromise, tail = Promise.resolve(), pending = 0;
  function serial(action) {
    if (pending >= HTML_WIDGET_STORE_LIMITS.queued) return Promise.reject(Object.assign(
      new Error('widget_state_busy'), { code: 'widget_state_busy' }));
    pending++;
    const result = tail.then(action).catch(error => {
      // The native boundary can reject an overlapping writer before it gets
      // far enough to compare a witness (sharing or transactional conflict).
      const sharing = error?.code === 'secure_files_refused'
        && error.detail?.stage === 'relative_open' && error.detail?.status === 'c0000043';
      if (error?.code === 'secure_files_stale' || sharing
        || (error?.code !== 'secure_files_commit_unknown' && error?.detail?.status === 'c0190001')) {
        throw Object.assign(new Error('widget_state_conflict', { cause: error }), { code: 'widget_state_conflict' });
      }
      throw error;
    }).finally(() => { pending--; });
    // A rejected operation must not poison subsequent reads or writes.
    tail = result.then(() => {}, () => {});
    return result;
  }
  async function load() {
    rootPromise ||= files.capture(root, '.');
    const rootWitness = await rootPromise;
    const witness = await files.capture(root, FILE, { rootWitness, allowMissingParents: true });
    if (witness.target.type === 'missing') return { entries: [], witness, rootWitness };
    if (witness.target.type !== 'file' || !Number.isSafeInteger(witness.target.size)
      || witness.target.size > HTML_WIDGET_STORE_LIMITS.totalBytes) fail('widget_state_storage_corrupt');
    const result = await files.read(root, FILE, { rootWitness, witness, maxBytes: HTML_WIDGET_STORE_LIMITS.totalBytes });
    if (!result.witness || result.witness.target?.type !== 'file' || result.truncated
      || result.bytes?.length !== result.witness.target.size) fail('widget_state_storage_corrupt');
    return { entries: decode(result.bytes), witness: result.witness, rootWitness };
  }
  return {
    async read(sessionId, widgetId, stateSchema = '1') {
      const id = identity(sessionId, widgetId, stateSchema);
      return serial(async () => {
        const { entries } = await load();
        const entry = entries.find(row => row.key === id.key && row.session === id.session);
        return entry ? { state: entry.state, revision: entry.revision } : { state: {}, revision: 0 };
      });
    },
    async change(sessionId, widgetId, stateSchema, update, { check = () => {} } = {}) {
      const id = identity(sessionId, widgetId, stateSchema);
      const input = updateInput(update);
      return serial(async () => {
        const loaded = await load();
        const { entries, rootWitness } = loaded;
        let { witness } = loaded;
        const index = entries.findIndex(row => row.key === id.key && row.session === id.session);
        const current = index < 0 ? { state: {}, revision: 0 } : entries[index];
        if (current.revision !== input.revision) fail('widget_state_conflict');
        const nextJson = stateJson(input.patch ? { ...current.state, ...input.state } : input.state);
        if (nextJson === stateJson(current.state)) { await check(); return { state: current.state, revision: current.revision }; }
        if (current.revision === Number.MAX_SAFE_INTEGER) fail('widget_state_revision_exhausted');
        const state = JSON.parse(nextJson), revision = current.revision + 1;
        const next = { ...id, revision, state };
        if (index < 0) entries.push(next); else entries[index] = next;
        const bytes = checkQuotas(entries);
        if (witness.parents.length === 0) {
          const prepared = await files.ensureDir(root, DIRECTORY, { rootWitness });
          // Retain the original create-only leaf authorization; never recapture
          // a racing writer's new file as if it had been read by this operation.
          witness = { ...prepared.witness, path: FILE,
            parents: [...prepared.witness.parents, prepared.witness.target], target: witness.target };
        }
        // Revalidate the caller's live scope after queued I/O and immediately
        // before handing the captured filesystem transaction to its writer.
        await check();
        await files.write(root, FILE, bytes, { rootWitness, expected: witness });
        return { state, revision };
      });
    },
  };
}
