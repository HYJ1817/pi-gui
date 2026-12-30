import fs from 'node:fs';
import path from 'node:path';
import { decodeRestoreIndex } from '../../lib/git-index.js';
import { canonicalPath, isInside } from '../../lib/safe-path.js';
import { samePath } from '../../lib/git-worktree.js';
import { syncGitCommonKey } from '../../lib/git-common.js';
import { blobId } from './manual-git.js';
import { gitIdentity } from './ownership.js';
import { check, hash, directory, relative, read, materialPath, validateBytes, manifest, IntegrationError } from './material.js';

export const limit = 32768;
export const exists = file => Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
const intersects = (a, b) => isInside(a, b) || isInside(b, a);

export function textOnly(bytes) {
  const value = validateBytes(bytes).toString('utf8');
  check(bytes.length <= limit, 'material_limit');
  check(Buffer.from(value).equals(bytes) && !/[\x00-\x08\x0b\x0c\x0e-\x1f]|\r(?!\n)/.test(value) &&
    !(value.includes('\r\n') && /(^|[^\r])\n/.test(value)), 'unsupported_text');
  return value;
}

export function pathsOf(files) {
  check(Array.isArray(files) && files.length > 0 && files.length <= 8, 'selection_required');
  const names = files.map(name => {
    relative(name);
    check(!name.split('/').some(part => part.startsWith('.') || /~\d/.test(part)) &&
      !/[\u202a-\u202e\u2066-\u2069]/u.test(name), 'unsafe_path');
    return name;
  });
  check(new Set(names.map(name => name.toUpperCase())).size === files.length, 'path_conflict');
  return names;
}

function indexEntries(bytes) {
  for (const algorithm of ['sha1', 'sha256']) {
    try { return decodeRestoreIndex(bytes, algorithm).entries; }
    catch (error) { if (error.code !== 'git_index_invalid') break; }
  }
  throw new IntegrationError('unsupported_index');
}

// Resolve common loose and packed local heads without executing Git. A
// symbolic ref alone would miss a new commit on the same branch.
function headWitness({ common, admin }) {
  const head = read(path.join(admin, 'HEAD'), 4096).toString('utf8').trim();
  const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  check(!exists(path.join(admin, 'HEAD.lock')) && !exists(path.join(common, 'packed-refs.lock')), 'git_busy');
  if (oid.test(head)) return head;
  check(head.startsWith('ref: refs/heads/'), 'unsupported_head');
  const ref = head.slice(5);
  const parts = ref.split('/');
  let dir = common;
  for (const part of parts) {
    check(part && !part.startsWith('.') && !part.endsWith('.') && !/[\\:\x00-\x20~^?*\[]/.test(part), 'unsupported_head');
  }
  for (const part of parts) {
    dir = path.join(dir, part);
    if (!exists(dir)) break;
    if (dir !== path.join(common, ref)) directory(dir);
  }
  const file = path.join(common, ref);
  check(!exists(file + '.lock'), 'git_busy');
  let commit;
  if (exists(file)) commit = read(file, 128).toString('utf8').trim();
  else {
    const packed = read(path.join(common, 'packed-refs'), 4 * 1024 * 1024).toString('utf8').split(/\r?\n/);
    const matches = packed.filter(line => line.endsWith(' ' + ref));
    check(matches.length === 1, 'unsupported_head');
    commit = matches[0].split(' ')[0];
  }
  check(oid.test(commit), 'unsupported_head');
  return hash([head, commit]);
}

// No child processes in the manual path. Only ordinary, tracked worktree
// bytes are eligible. No checkout, filter, scan of untracked files or glob.
export function inspectSource(scope, files) {
  const { cwd, guard, admin } = scope;
  const names = pathsOf(files);
  guard();
  const head = headWitness(scope);
  const indexFile = path.join(admin, 'index');
  check(!exists(indexFile + '.lock'), 'git_busy');
  const index = read(indexFile, 8 * 1024 * 1024);
  const entries = indexEntries(index);
  check(!entries.some(entry => entry.stage), 'index_conflict');
  const contents = new Map(), selected = [];
  for (const name of names) {
    const matches = entries.filter(entry => entry.path.toUpperCase() === name.toUpperCase());
    check(matches.length === 1 && matches[0].path === name && matches[0].mode === 0o100644, 'untracked_or_unsupported');
    const file = materialPath(cwd, name);
    check(!scope.protectedRoots.some(p => intersects(p, file)), 'protected_path');
    const bytes = read(file, limit);
    textOnly(bytes);
    contents.set(name, bytes);
    selected.push(matches[0].oid);
  }
  const baseline = manifest(contents);
  const baselineId = hash([scope.identity, names, head, selected, baseline]);
  guard();
  check(headWitness(scope) === head && hash(index) === hash(read(indexFile, 8 * 1024 * 1024)), 'baseline_changed');
  for (const [name, bytes] of contents) {
    check(read(materialPath(cwd, name), limit).equals(bytes), 'baseline_changed');
  }
  check(!exists(indexFile + '.lock'), 'git_busy');
  const coverage = {
    omittedTracked: entries.length - names.length,
    differentFromIndex: names.filter((name, i) => blobId(contents.get(name), selected[i].length === 40 ? 'sha1' : 'sha256') !== selected[i]),
  };
  return { baseline, baselineId, contents, coverage };
}

function rootPath(dir) {
  check(typeof dir === 'string' && path.isAbsolute(dir) && !dir.startsWith('\\\\'), 'invalid_root');
  const real = canonicalPath(dir);
  check(samePath(real, dir), 'invalid_root');
  directory(real);
  return real;
}

// The project and the app-private directory are fixed by the authenticated
// composition root. No request value is accepted as a storage location.
export function bindManual({ cwd: project, storageRoot, ownerId, authorize, createStorePermissions, protectedRoots = [] }) {
  check(typeof authorize === 'function' && typeof ownerId === 'string' && ownerId.trim() && ownerId.length <= 512,
    'permission_denied');
  const cwd = rootPath(project), storage = rootPath(storageRoot);
  const permission = action => {
    const decision = authorize(Object.freeze({ action, ownerId, cwd }));
    if (decision instanceof Promise) void decision.catch(() => {});
    check(decision === true, 'permission_denied');
  };
  permission('capabilities');
  const common = syncGitCommonKey(cwd);
  check(common && path.isAbsolute(common) && samePath(canonicalPath(common), common), 'wrong_repository');
  const { admin } = gitIdentity(cwd, common);
  const blocked = protectedRoots.map(p => canonicalPath(p));
  check(!intersects(storage, cwd) && !intersects(storage, common) && !syncGitCommonKey(storage) &&
    !blocked.some(p => intersects(storage, p)), 'invalid_root');
  const identify = () => hash([ownerId, cwd, storage, directory(storage), directory(cwd),
    common, directory(common), gitIdentity(cwd, common)]);
  const identity = identify();
  const active = path.join(storage, 'integration-' + hash([ownerId, cwd]).slice(0, 32));
  return action => {
    const guard = () => {
      permission(action);
      check(identify() === identity && samePath(syncGitCommonKey(cwd), common) && !syncGitCommonKey(storage), 'directory_changed');
    };
    guard();
    return { cwd, storage, active, admin, common, identity, guard, createStorePermissions, protectedRoots: blocked };
  };
}
