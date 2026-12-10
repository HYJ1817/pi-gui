import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { hasBundledAssets, readAsset } from './assets.js';

const HELPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server/secure-files-native.ps1');
const MAX_INPUT = 8 * 1024 * 1024;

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

function invoke(request) {
  rootPath(request.root);
  const payload = JSON.stringify({ version: 1, ...request });
  if (Buffer.byteLength(payload) > MAX_INPUT) fail('secure_files_input_too_large');
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = helperBytes();
  const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', bootstrap(script)], {
    input: script.toString('base64') + '\n' + payload + '\n', encoding: 'utf8', windowsHide: true, cwd: path.dirname(shell), timeout: 30000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) fail('secure_files_native_unavailable', result.error.code);
  if (result.status !== 0) fail('secure_files_native_refused', (result.stderr || '').trim().slice(0, 512));
  let response;
  try { response = JSON.parse(result.stdout.trim()); } catch { fail('secure_files_native_invalid_response'); }
  if (!response || response.ok !== true) fail(response?.code || 'secure_files_native_refused', response?.stage ? { stage: response.stage, status: response.status } : undefined);
  return response.value;
}

function bootstrap(script) {
  const digest = createHash('sha256').update(script).digest('hex');
  // Execute the bytes supplied by this module, never a shared temporary helper.
  const command = `$ErrorActionPreference='Stop';[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$l=[Console]::In.ReadLine();if($null -eq $l){exit 2};$b=[Convert]::FromBase64String($l);$h=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-','').ToLowerInvariant();if($h -cne '${digest}'){exit 2};& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($b)))`;
  return Buffer.from(command, 'utf16le').toString('base64');
}

function invokeAsync(request) {
  rootPath(request.root);
  const payload = JSON.stringify({ version: 1, ...request });
  if (Buffer.byteLength(payload) > MAX_INPUT) return Promise.reject(Object.assign(new Error('secure_files_input_too_large'), { code: 'secure_files_input_too_large' }));
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let script;
  try { script = helperBytes(); } catch (error) { return Promise.reject(error); }
  const encoded = bootstrap(script);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        windowsHide: true, shell: false, cwd: path.dirname(shell), stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) { reject(Object.assign(new Error('secure_files_native_unavailable'), { code: 'secure_files_native_unavailable', cause: error })); return; }
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; if (stdout.length > 16 * 1024 * 1024) child.kill(); });
    child.stderr.on('data', chunk => { if (stderr.length < 64 * 1024) stderr += chunk; });
    child.on('error', error => reject(Object.assign(new Error('secure_files_native_unavailable'), { code: 'secure_files_native_unavailable', cause: error })));
    child.on('close', status => {
      if (status !== 0) { reject(Object.assign(new Error('secure_files_native_refused'), { code: 'secure_files_native_refused', detail: stderr.trim().slice(0, 512) })); return; }
      let response;
      try { response = JSON.parse(stdout.trim()); } catch { reject(Object.assign(new Error('secure_files_native_invalid_response'), { code: 'secure_files_native_invalid_response' })); return; }
      if (!response || response.ok !== true) { reject(Object.assign(new Error(response?.code || 'secure_files_native_refused'), { code: response?.code || 'secure_files_native_refused', detail: response?.stage ? { stage: response.stage, status: response.status } : undefined })); return; }
      resolve(response.value);
    });
    child.stdin.end(Buffer.from(script).toString('base64') + '\n' + payload + '\n');
  });
}

function cap(root, name = '.', options = {}) { return invoke({ op: 'capture', root: rootPath(root), path: relative(name, { allowRoot: true }), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null }); }
function readFile(root, name, options = {}) {
  const value = invoke({ op: 'read', root: rootPath(root), path: relative(name), witness: options.witness ?? null,
    rootWitness: options.rootWitness ?? null, maxBytes: options.maxBytes ?? 2 * 1024 * 1024, offset: options.offset === 'tail' ? -1 : options.offset ?? 0 });
  return { ...value, bytes: Buffer.from(value.bytes, 'base64') };
}
function readManyFile(root, names, options = {}) {
  if (!Array.isArray(names) || names.length > 1024) fail('secure_files_batch_invalid');
  const items = names.map(item => typeof item === 'string' ? { path: relative(item), witness: null } : { path: relative(item?.path), witness: item?.witness ?? null });
  const value = invoke({ op: 'readMany', root: rootPath(root), items, rootWitness: options.rootWitness ?? null, maxBytes: options.maxBytes ?? 2 * 1024 * 1024, offset: options.offset === 'tail' ? -1 : options.offset ?? 0 });
  return value.map(item => item.failed ? item : ({ ...item, bytes: Buffer.from(item.bytes, 'base64') }));
}
function listDir(root, name = '.', options = {}) { return invoke({ op: 'list', root: rootPath(root), path: relative(name, { allowRoot: true }), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, maxEntries: options.maxEntries ?? 10000 }); }
function writeFile(root, name, bytes, options = {}) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) fail('secure_files_bytes_required');
  return invoke({ op: 'write', root: rootPath(root), path: relative(name), bytes: Buffer.from(bytes).toString('base64'), expected: options.expected ?? null, rootWitness: options.rootWitness ?? null, authorizations: authorizations(options) });
}
function moveFile(root, source, destination, options = {}) {
  return invoke({ op: 'move', root: rootPath(root), path: relative(source), destRoot: rootPath(options.destRoot || root), destPath: relative(destination),
    sourceWitness: options.sourceWitness ?? null, destParentWitness: options.destParentWitness ?? null, rootWitness: options.rootWitness ?? null, destRootWitness: options.destRootWitness ?? null, authorizations: authorizations(options) });
}
function removeFile(root, name, options = {}) { return invoke({ op: 'remove', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null }); }
function ensureDirectory(root, name, options = {}) { return invoke({ op: 'ensureDir', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null }); }

export const captureSync = cap;
export const readSync = readFile;
export const readManySync = readManyFile;
export const listSync = listDir;
export const writeSync = writeFile;
export const moveSync = moveFile;
export const removeSync = removeFile;
export const ensureDirSync = ensureDirectory;
export const capture = async (root, name = '.', options = {}) => invokeAsync({ op: 'capture', root: rootPath(root), path: relative(name, { allowRoot: true }), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null });
export const read = async (root, name, options = {}) => { const value = await invokeAsync({ op: 'read', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, maxBytes: options.maxBytes ?? 2 * 1024 * 1024, offset: options.offset === 'tail' ? -1 : options.offset ?? 0 }); return { ...value, bytes: Buffer.from(value.bytes, 'base64') }; };
export const readMany = async (root, names, options = {}) => { if (!Array.isArray(names) || names.length > 1024) fail('secure_files_batch_invalid'); const items = names.map(item => typeof item === 'string' ? { path: relative(item), witness: null } : { path: relative(item?.path), witness: item?.witness ?? null }); const value = await invokeAsync({ op: 'readMany', root: rootPath(root), items, rootWitness: options.rootWitness ?? null, maxBytes: options.maxBytes ?? 2 * 1024 * 1024, offset: options.offset === 'tail' ? -1 : options.offset ?? 0 }); return value.map(item => item.failed ? item : ({ ...item, bytes: Buffer.from(item.bytes, 'base64') })); };
export const list = async (root, name = '.', options = {}) => invokeAsync({ op: 'list', root: rootPath(root), path: relative(name, { allowRoot: true }), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null, maxEntries: options.maxEntries ?? 10000 });
export const write = async (root, name, bytes, options = {}) => { if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) fail('secure_files_bytes_required'); return invokeAsync({ op: 'write', root: rootPath(root), path: relative(name), bytes: Buffer.from(bytes).toString('base64'), expected: options.expected ?? null, rootWitness: options.rootWitness ?? null, authorizations: authorizations(options) }); };
export const move = async (root, source, destination, options = {}) => invokeAsync({ op: 'move', root: rootPath(root), path: relative(source), destRoot: rootPath(options.destRoot || root), destPath: relative(destination), sourceWitness: options.sourceWitness ?? null, destParentWitness: options.destParentWitness ?? null, rootWitness: options.rootWitness ?? null, destRootWitness: options.destRootWitness ?? null, authorizations: authorizations(options) });
export const remove = async (root, name, options = {}) => invokeAsync({ op: 'remove', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null });
export const ensureDir = async (root, name, options = {}) => invokeAsync({ op: 'ensureDir', root: rootPath(root), path: relative(name), witness: options.witness ?? null, rootWitness: options.rootWitness ?? null });

function mutationRequest(items, options) {
  if (!Array.isArray(items) || !items.length || items.length > 32) fail('secure_files_batch_invalid');
  const rows = items.map(item => {
    if (!item?.expected || !['write', 'remove'].includes(item.op)) fail('secure_files_witness_required');
    if (item.op === 'write' && !Buffer.isBuffer(item.bytes) && !(item.bytes instanceof Uint8Array)) fail('secure_files_bytes_required');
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
export const mutate = async (items, options = {}) => invokeAsync(mutationRequest(items, options));
