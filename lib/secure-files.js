import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { hasBundledAssets, readAsset } from './assets.js';
import { createNativeTransport } from './secure-files-transport.js';

const HELPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server/secure-files-native.ps1');
export const LIMITS = Object.freeze({ rawBytes: 8 * 1024 * 1024, batchRawBytes: 8 * 1024 * 1024,
  metadataBytes: 4 * 1024 * 1024, frameBytes: 16 * 1024 * 1024, concurrency: 2, queuedRequests: 32 });
const MAX_INPUT = LIMITS.frameBytes;
const MAX_TRANSPORT_INPUT = 16 * 1024 * 1024;
const MAX_TRANSPORT_OUTPUT = 16 * 1024 * 1024;
const VERIFICATION_MS = 5_000;
let nativeTransport = null;

function helperBytes() {
  try {
    return hasBundledAssets()
      ? Buffer.from(readAsset('secure-files/native.ps1'))
      : fs.readFileSync(HELPER);
  } catch (error) {
    fail('secure_files_native_unavailable', error?.code || 'helper');
  }
}


function fail(code, detail) {
  const error = new Error(code);
  error.code = code;
  if (detail) error.detail = detail;
  throw error;
}

function relative(value, { allowRoot = false } = {}) {
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\0') || value.includes(':')) fail('secure_files_path_invalid');
  if (allowRoot && (value === '.' || value === '')) return '.';
  const normalized = value.replace(/\\/g, '/');
  const parts = normalized.split('/');
  if (!normalized || normalized.startsWith('/') || parts.some(p => !p || p === '.' || p === '..' || p.endsWith('.') || p.endsWith(' ') || /[\x00-\x1f\x7f:*?"<>|]/.test(p) || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(p))) fail('secure_files_path_invalid');
  return parts.join('/');
}

function rootPath(value) {
  if (process.platform !== 'win32') fail('secure_files_unsupported');
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.startsWith('\\\\') || value.includes('\0')) fail('secure_files_root_invalid');
  return path.resolve(value);
}

function authorizations(options) {
  if (options.authorizations === undefined) return null;
  if (!Array.isArray(options.authorizations) || options.authorizations.length > 128) fail('secure_files_authorization_invalid');
  return options.authorizations.map(item => {
    if (!item?.witness) fail('secure_files_authorization_invalid');
    return { root: rootPath(item.root), witness: item.witness };
  });
}

function invoke(request, { deadline = null } = {}) {
  rootPath(request.root);
  const writer = ['write', 'move', 'remove', 'mutate', 'ensureDir', 'backup'].includes(request.op);
  if (writer) request = structuredClone(request);
  const remaining = deadline === null ? 30_000 : Math.ceil(deadline - performance.now());
  if (remaining <= 0) fail('secure_files_verification_timeout');
  // Compatibility callers can execute while compiled leases are idle. Node
  // cannot dispatch another async request during spawnSync, so counting active
  // requests still bounds concurrent native execution to LIMITS.concurrency.
  if (nativeTransport?.stats().active >= LIMITS.concurrency) fail('secure_files_busy');
  const payload = JSON.stringify({ version: 1, ...request });
  if (Buffer.byteLength(payload) > MAX_INPUT) fail('secure_files_input_too_large');
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = helperBytes();
  const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', bootstrap(script)], {
    input: script.toString('base64') + '\n' + payload + '\n', encoding: 'utf8', windowsHide: true, cwd: path.dirname(shell), timeout: Math.min(30_000, remaining), maxBuffer: 16 * 1024 * 1024,
  });
  const unknown = reason => {
    const error = Object.assign(new Error('secure_files_commit_unknown'), { code: 'secure_files_commit_unknown', commitState: 'unknown', reason });
    error.verification = verifyUncertainRequestSync(request);
    throw error;
  };
  if (result.error) {
    if (writer) unknown(result.error.code);
    fail('secure_files_native_unavailable', result.error.code);
  }
  if (result.status !== 0 && writer) unknown('secure_files_communication_lost');
  if (result.status !== 0) fail('secure_files_native_refused', (result.stderr || '').trim().slice(0, 512));
  let response;
  try { response = JSON.parse(result.stdout.trim()); } catch { if (writer) unknown('secure_files_native_invalid_response'); fail('secure_files_native_invalid_response'); }
  if (response?.code === 'secure_files_commit_unknown') unknown(response.reason || response.stage);
  if (!response || response.ok !== true) fail(response?.code || 'secure_files_native_refused', response?.stage ? { stage: response.stage, status: response.status } : undefined);
  return response.value;
}

function bootstrap(script) {
  const digest = createHash('sha256').update(script).digest('hex');
  // Execute the bytes supplied by this module, never a shared temporary helper.
  const command = `$ErrorActionPreference='Stop';[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$l=[Console]::In.ReadLine();if($null -eq $l){exit 2};$b=[Convert]::FromBase64String($l);$h=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-','').ToLowerInvariant();if($h -cne '${digest}'){exit 2};& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($b)))`;
  return Buffer.from(command, 'utf16le').toString('base64');
}

function transport() {
  if (nativeTransport) return nativeTransport;
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = helperBytes();
  const encoded = bootstrap(script);
  nativeTransport = createNativeTransport({
    launch: () => {
      const child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        windowsHide: true, shell: false, cwd: path.dirname(shell), stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdin.write(Buffer.from(script).toString('base64') + '\n');
      return child;
    },
    maxRequestBytes: MAX_TRANSPORT_INPUT, maxResponseBytes: MAX_TRANSPORT_OUTPUT,
    maxConcurrent: 2, maxQueue: 32, timeoutMs: 30_000, queueTimeoutMs: 30_000,
  });
  return nativeTransport;
}

function invokeAsync(request, options = {}) {
  rootPath(request.root);
  const writer = ['write', 'move', 'remove', 'mutate', 'ensureDir'].includes(request.op);
  // Keep read-only recovery bound to the same authorization sent to the
  // helper, even if a caller subsequently mutates a nested witness object.
  if (writer) request = structuredClone(request);
  return transport().request({ version: 1, ...request }, { ...options,
    writer }).catch(async error => {
    if (error.code === 'secure_files_commit_unknown') error.verification = await verifyUncertainRequest(request);
    throw error;
  });
}

async function verifyUncertainRequest(request) {
  const targets = request.op === 'mutate' ? request.items : [request];
  const controller = new AbortController(), result = [];
  // One deadline covers the entire observation, including queue time. It is
  // independent of the cancelled writer signal and never authorizes a retry.
  const timer = setTimeout(() => controller.abort(), VERIFICATION_MS);
  try {
    for (const item of targets) {
      const plan = verificationPlan(item, request), values = [];
      for (const probe of plan.probes) {
        if (controller.signal.aborted) { values.push(verificationUnavailable(true)); continue; }
        try { values.push(await invokeAsync(probe, { signal: controller.signal })); }
        catch { values.push(verificationUnavailable(controller.signal.aborted)); }
      }
      result.push(plan.result(values));
    }
  } finally { clearTimeout(timer); }
  return result;
}

function verifyUncertainRequestSync(request) {
  const targets = request.op === 'mutate' ? request.items : [request];
  const deadline = performance.now() + VERIFICATION_MS, result = [];
  for (const item of targets) {
    const plan = verificationPlan(item, request), values = [];
    for (const probe of plan.probes) {
      if (performance.now() >= deadline) { values.push(verificationUnavailable(true)); continue; }
      try { values.push(invoke(probe, { deadline })); }
      catch { values.push(verificationUnavailable(performance.now() >= deadline)); }
    }
    result.push(plan.result(values));
  }
  return result;
}

function verificationUnavailable(timedOut = false) {
  return { state: 'unavailable', ...(timedOut ? { reason: 'secure_files_verification_timeout' } : {}) };
}

const directoryChain = witness => witness?.path === '.' ? [] : [...(witness?.parents || []), witness?.target];
const sameDirectory = (left, right) => left?.type === 'dir' && right?.type === 'dir'
  && left.name === right.name && left.identity === right.identity;
const sameDirectories = (left, right) => Array.isArray(left) && Array.isArray(right)
  && left.length === right.length && left.every((part, index) => sameDirectory(part, right[index]));
const sameScope = (current, expected) => sameDirectory(current?.root, expected?.root)
  && sameDirectories(current?.rootChain, expected?.rootChain);
const unchangedLeaf = (leaf, before) => before?.type === leaf?.type && before?.identity === leaf?.identity
  && before?.size === leaf?.size && before?.lastWrite === leaf?.lastWrite && before?.contentHash === leaf?.contentHash;

function verificationPlan(item, request) {
  const expected = item.expected || item.witness || item.sourceWitness || item.parentAuthorization?.witness;
  const scope = root => request.authorizations?.find(authorization => authorization.root === root)?.witness;
  const rootWitness = item.rootWitness || scope(item.root) || request.rootWitness || expected;
  const probe = (root, name, witness) => ({ op: 'capture', root, path: name,
    rootWitness: witness, allowMissingParents: true });
  const unknown = { probes: [], result: () => ({ state: 'unknown' }) };
  if (!rootWitness) return unknown; // A new root capture cannot repair a lost authorization.
  if (['write', 'remove'].includes(item.op)) return {
    probes: [probe(item.root, item.path, rootWitness)],
    result: ([current]) => current?.state ? current : verificationState(item, current),
  };
  if (item.op === 'move') {
    const destinationScope = item.destRootWitness || scope(item.destRoot) || item.destParentWitness;
    if (!item.sourceWitness || !item.destParentWitness || !destinationScope) return unknown;
    return {
      probes: [probe(item.root, item.path, rootWitness), probe(item.destRoot, item.destPath, destinationScope)],
      result: ([source, destination]) => {
        const sourceState = source?.state ? source : !sameScope(source, item.sourceWitness)
          || !sameDirectories(source.parents, item.sourceWitness.parents) ? { state: 'changed' }
          : { state: source.target.type === 'missing' ? 'matches_intended_state'
            : unchangedLeaf(source.target, item.sourceWitness.target) ? 'unchanged' : 'changed' };
        let destinationState = destination?.state;
        let bytes;
        if (!destinationState) {
          if (!sameScope(destination, item.destParentWitness)
            || !sameDirectories(destination.parents, directoryChain(item.destParentWitness))) destinationState = 'changed';
          else if (destination.target.type === 'missing') destinationState = 'unchanged';
          else if (destination.target.type !== 'file' || destination.target.size !== item.sourceWitness.target.size) destinationState = 'changed';
          else if (!item.sourceWitness.target.contentHash) { destinationState = 'unknown'; bytes = 'unverified'; }
          else destinationState = destination.target.contentHash === item.sourceWitness.target.contentHash ? 'matches_intended_state' : 'changed';
        }
        // Move is a transactionally copied destination, so its file ID is not
        // the original source ID. A hash-less large source cannot prove bytes.
        return { state: 'unknown', source: sourceState, destination: destination?.state ? destination
          : { state: destinationState, ...(bytes ? { bytes } : {}) } };
      },
    };
  }
  if (item.op === 'ensureDir') return {
    probes: [probe(item.root, item.path, rootWitness)],
    result: ([current]) => {
      if (current?.state) return current;
      const prefix = item.parentAuthorization?.witness || item.witness || rootWitness;
      const original = directoryChain(prefix), observed = current.target.type === 'dir' ? directoryChain(current) : current.parents;
      if (!sameScope(current, prefix) || !sameDirectories(observed.slice(0, original.length), original)) return { state: 'changed' };
      if (item.witness && sameDirectories(current.parents, item.witness.parents)
        && current.target.type === 'dir' && current.target.identity === item.witness.target?.identity) return { state: 'unchanged' };
      if (current.target.type === 'dir') return { state: 'matches_intended_state' };
      if (current.target.type !== 'missing') return { state: 'changed' };
      return { state: observed.length > original.length ? 'partially_created' : 'unchanged' };
    },
  };
  return unknown;
}

function verificationState(item, current) {
  const expected = item.expected || item.witness;
  const sameParents = sameScope(current, expected) && sameDirectories(current.parents, expected?.parents);
  const leaf = current.target, before = expected?.target;
  let state = 'changed';
  if (sameParents && item.op === 'remove' && leaf.type === 'missing') state = 'matches_intended_state';
  if (sameParents && item.op === 'write' && leaf.type === 'file'
    && (item.staged === true || before?.type === 'missing' || leaf.identity === before?.identity)
    && leaf.contentHash === createHash('sha256').update(Buffer.from(item.bytes, 'base64')).digest('hex')) state = 'matches_intended_state';
  if (sameParents && unchangedLeaf(leaf, before)) state = 'unchanged';
  return { state };
}

export async function closeNativeFiles() {
  if (nativeTransport) await nativeTransport.close();
}

function readHeaderBudget(options) {
  const value = options.includeHeaderBytes ?? 0;
  if (!Number.isSafeInteger(value) || value < 0 || value > 65536 || (value && options.readOnly !== true)) fail('secure_files_budget');
  return value;
}

// Validate once at the native boundary, for both synchronous JSON and async
// raw frames. Consumers can reuse this proof without hashing the body again.
function decodedReads(value, options, many = false) {
  const rows = many ? value : [value];
  if (!Array.isArray(rows)) fail('secure_files_protocol_invalid');
  let total = 0;
  const decoded = rows.map(row => {
    if (row?.failed === true && many) return row;
    if (!row || typeof row !== 'object') fail('secure_files_protocol_invalid');
    const bytes = Buffer.isBuffer(row.bytes) ? row.bytes : Buffer.from(row.bytes, 'base64');
    if (bytes.length !== row.bytesRead || bytes.length > LIMITS.rawBytes) fail('secure_files_protocol_invalid');
    const result = { ...row, bytes };
    if (options.readOnly === true) {
      const version = row.readVersion, headerMax = readHeaderBudget(options);
      if (row.readState !== 'complete' || version?.kind !== 'ntfs-oplock-v1'
        || row.witness?.authorization !== 'read' || row.witness?.target?.type !== 'file'
        || version.identity !== row.witness.target.identity || version.size !== row.witness.target.size
        || !Number.isSafeInteger(version.size) || version.size < 0
        || !Number.isSafeInteger(version.offset) || version.offset < 0 || version.offset > version.size
        || version.offset !== row.offset || version.bytes !== bytes.length
        || bytes.length > version.size - version.offset
        || version.sha256 !== createHash('sha256').update(bytes).digest('hex')) fail('secure_files_protocol_invalid');
      const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
      const offset = options.offset === 'tail' ? -1 : options.offset ?? 0;
      const start = offset < 0 ? Math.max(0, version.size - maxBytes) : Math.min(version.size, offset);
      if (version.offset !== start || bytes.length !== Math.min(maxBytes, version.size - start)
        || row.truncated !== (version.size > maxBytes)) fail('secure_files_protocol_invalid');
      if (headerMax) {
        if (typeof row.header !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(row.header)) fail('secure_files_protocol_invalid');
        const header = Buffer.from(row.header, 'base64'), proof = version.header;
        if (header.length !== Math.min(headerMax, version.size) || proof?.offset !== 0 || proof.bytes !== header.length
          || proof.sha256 !== createHash('sha256').update(header).digest('hex')) fail('secure_files_protocol_invalid');
        result.header = header; total += header.length;
      } else if (row.header !== undefined || version.header !== undefined) fail('secure_files_protocol_invalid');
    }
    total += bytes.length;
    if (total > LIMITS.batchRawBytes) fail('secure_files_output_budget');
    return result;
  });
  return many ? decoded : decoded[0];
}

function cap(root, name = '.', options = {}) { return invoke({ op: 'capture', root: rootPath(root), path: relative(name, { allowRoot: true }), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, allowMissingParents: options.allowMissingParents === true, readOnly: options.readOnly === true }); }
function readFile(root, name, options = {}) {
  const value = invoke({ op: 'read', root: rootPath(root), path: relative(name), witness: options.witness ?? null,
    rootWitness: options.rootWitness ?? null, maxBytes: options.maxBytes ?? 2 * 1024 * 1024, offset: options.offset === 'tail' ? -1 : options.offset ?? 0, readOnly: options.readOnly === true, includeHeaderBytes: readHeaderBudget(options) });
  return decodedReads(value, options);
}
function readManyFile(root, names, options = {}) {
  if (!Array.isArray(names) || names.length > 1024) fail('secure_files_batch_invalid');
  const items = names.map(item => typeof item === 'string' ? { path: relative(item), witness: null } : { path: relative(item?.path), witness: item?.witness ?? null });
  const value = invoke({ op: 'readMany', root: rootPath(root), items, rootWitness: options.rootWitness ?? null, maxBytes: options.maxBytes ?? 2 * 1024 * 1024, offset: options.offset === 'tail' ? -1 : options.offset ?? 0, readOnly: options.readOnly === true, includeHeaderBytes: readHeaderBudget(options) });
  return decodedReads(value, options, true);
}
function listDir(root, name = '.', options = {}) { return invoke({ op: 'list', root: rootPath(root), path: relative(name, { allowRoot: true }), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, maxEntries: options.maxEntries ?? 10000 }); }
function writeFile(root, name, bytes, options = {}) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) fail('secure_files_bytes_required');
  if (bytes.byteLength > LIMITS.rawBytes) fail('secure_files_budget');
  return invoke({ op: 'write', root: rootPath(root), path: relative(name), bytes: Buffer.from(bytes).toString('base64'), expected: options.expected ?? null, rootWitness: options.rootWitness ?? null, authorizations: authorizations(options), ...(options.staged === true ? { staged: true } : {}) });
}
function moveFile(root, source, destination, options = {}) {
  return invoke({ op: 'move', root: rootPath(root), path: relative(source), destRoot: rootPath(options.destRoot || root), destPath: relative(destination),
    sourceWitness: options.sourceWitness ?? null, destParentWitness: options.destParentWitness ?? null, rootWitness: options.rootWitness ?? null, destRootWitness: options.destRootWitness ?? null, authorizations: authorizations(options) });
}
function removeFile(root, name, options = {}) { return invoke({ op: 'remove', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null }); }
function ensureDirectory(root, name, options = {}) { return invoke({ op: 'ensureDir', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, parentAuthorization: options.parentAuthorization ?? null }); }

export const captureSync = cap;
export const readSync = readFile;
export const readManySync = readManyFile;
export const listSync = listDir;
export const writeSync = writeFile;
export const backupSync = (root, name, backupName, { witness, contentHash }) =>
  invoke({ op: 'backup', root: rootPath(root), path: relative(name), backupName: relative(backupName), witness, rootWitness: witness, contentHash });
export const moveSync = moveFile;
export const removeSync = removeFile;
export const ensureDirSync = ensureDirectory;
export const capture = async (root, name = '.', options = {}) => invokeAsync({ op: 'capture', root: rootPath(root), path: relative(name, { allowRoot: true }), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, allowMissingParents: options.allowMissingParents === true, readOnly: options.readOnly === true }, options);
export const read = async (root, name, options = {}) => { const value = await invokeAsync({ op: 'read', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, maxBytes: options.maxBytes ?? 2 * 1024 * 1024, offset: options.offset === 'tail' ? -1 : options.offset ?? 0, readOnly: options.readOnly === true, includeHeaderBytes: readHeaderBudget(options) }, options); return decodedReads(value, options); };
export const readMany = async (root, names, options = {}) => { if (!Array.isArray(names) || names.length > 1024) fail('secure_files_batch_invalid'); const items = names.map(item => typeof item === 'string' ? { path: relative(item), witness: null } : { path: relative(item?.path), witness: item?.witness ?? null }); const value = await invokeAsync({ op: 'readMany', root: rootPath(root), items, rootWitness: options.rootWitness ?? null, maxBytes: options.maxBytes ?? 2 * 1024 * 1024, offset: options.offset === 'tail' ? -1 : options.offset ?? 0, readOnly: options.readOnly === true, includeHeaderBytes: readHeaderBudget(options) }, options); return decodedReads(value, options, true); };
export const list = async (root, name = '.', options = {}) => invokeAsync({ op: 'list', root: rootPath(root), path: relative(name, { allowRoot: true }), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, maxEntries: options.maxEntries ?? 10000 }, options);
export const write = async (root, name, bytes, options = {}) => { if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) fail('secure_files_bytes_required'); if (bytes.byteLength > LIMITS.rawBytes) fail('secure_files_budget'); return invokeAsync({ op: 'write', root: rootPath(root), path: relative(name), bytes: Buffer.from(bytes).toString('base64'), expected: options.expected ?? null, rootWitness: options.rootWitness ?? null, authorizations: authorizations(options) }, options); };
export const move = async (root, source, destination, options = {}) => invokeAsync({ op: 'move', root: rootPath(root), path: relative(source), destRoot: rootPath(options.destRoot || root), destPath: relative(destination), sourceWitness: options.sourceWitness ?? null, destParentWitness: options.destParentWitness ?? null, rootWitness: options.rootWitness ?? null, destRootWitness: options.destRootWitness ?? null, authorizations: authorizations(options) }, options);
export const remove = async (root, name, options = {}) => invokeAsync({ op: 'remove', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null }, options);
export const ensureDir = async (root, name, options = {}) => invokeAsync({ op: 'ensureDir', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, parentAuthorization: options.parentAuthorization ?? null }, options);

function mutationRequest(items, options) {
  if (!Array.isArray(items) || !items.length || items.length > 32) fail('secure_files_batch_invalid');
  let totalBytes = 0;
  const rows = items.map(item => {
    if (!item?.expected || !['write', 'remove'].includes(item.op)) fail('secure_files_witness_required');
    if (item.op === 'write' && !Buffer.isBuffer(item.bytes) && !(item.bytes instanceof Uint8Array)) fail('secure_files_bytes_required');
    if (item.op === 'write') { totalBytes += item.bytes.byteLength; if (totalBytes > LIMITS.batchRawBytes) fail('secure_files_batch_budget'); }
    return { op: item.op, root: rootPath(item.root), path: relative(item.path), expected: item.expected,
      rootWitness: item.rootWitness ?? null, ...(item.op === 'write' ? { bytes: Buffer.from(item.bytes).toString('base64') } : {}) };
  });
  const scopes = authorizations(options);
  if (!scopes?.length) fail('secure_files_authorization_required');
  let lock = null;
  if (options.lock) {
    const lockPath = relative(options.lock.path);
    // A lock is currently an authorized-root object. Keeping it at the root
    // boundary avoids assigning security meaning to an unwitnessed nested
    // parent chain; nested locks must add independent parent witnesses first.
    if (lockPath.includes('/')) fail('secure_files_lock_invalid');
    lock = { root: rootPath(options.lock.root), path: lockPath, rootWitness: options.lock.rootWitness ?? null };
  }
  const checks = options.checks ?? [];
  if (!Array.isArray(checks) || checks.length > 128) fail('secure_files_batch_invalid');
  const inputs = checks.map(item => {
    if (!item?.witness) fail('secure_files_witness_required');
    return { root: rootPath(item.root), path: relative(item.path), witness: item.witness, rootWitness: item.rootWitness ?? null };
  });
  return { op: 'mutate', root: rows[0].root, items: rows, authorizations: scopes, lock, checks: inputs };
}

export const mutateSync = (items, options = {}) => invoke(mutationRequest(items, options));
export const mutate = async (items, options = {}) => invokeAsync(mutationRequest(items, options), options);
