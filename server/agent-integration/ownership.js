import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalPath, isInside } from '../../lib/safe-path.js';
import { samePath } from '../../lib/git-worktree.js';
import { syncGitCommonKey } from '../../lib/git-common.js';
import { check, hash, directory, read, sides, idPattern } from './material.js';


const present = file => !!fs.lstatSync(file, { throwIfNoEntry: false });
const label = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);

// Set the protected inheritable DACL on a newly created empty root only.
// Never change the caller's data directory or take ownership of old copies.
export function privateDirectory(scope, root, initialize = false) {
  const token = directory(root);
  try {
    // Scope is per operation. A later request must inspect the ACL again.
    scope.permissions ??= scope.createStorePermissions();
    if (initialize) scope.permissions.check(root, true, true);
  }
  catch { check(false, 'privacy_unavailable'); }
  scope.guard();
  verifyPrivateTree(scope, root);
  check(directory(root) === token, 'directory_changed');
  return token;
}

export function verifyPrivateTree(scope, root) {
  try { scope.permissions.checkTree(root); }
  catch { check(false, 'privacy_unavailable'); }
}

export function store(file, value) {
  const data = JSON.stringify({ version: 1, value, checksum: hash(value) });
  check(Buffer.byteLength(data) <= 512 * 1024, 'material_limit');
  fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
}

export function load(file) {
  check(present(file), 'recovery_required');
  const record = JSON.parse(read(file).toString('utf8'));
  check(record.version === 1 && record.checksum === hash(record.value), 'invalid_evidence');
  return record.value;
}

export function gitIdentity(cwd, common) {
  const marker = path.join(cwd, '.git');
  if (fs.lstatSync(marker).isDirectory()) {
    check(samePath(common, marker), 'wrong_repository');
    return { admin: marker, identity: directory(marker) };
  }
  const bytes = read(marker, 65536), match = /^gitdir: (.+)$/.exec(bytes.toString('utf8').trim());
  check(match, 'wrong_repository');
  const admin = path.resolve(cwd, match[1]);
  check(samePath(path.dirname(admin), path.join(common, 'worktrees')), 'wrong_repository');
  const identity = directory(admin);
  const resolvePointer = file => path.resolve(admin, read(path.join(admin, file), 65536).toString('utf8').trim());
  check(samePath(resolvePointer('gitdir'), marker) && samePath(resolvePointer('commondir'), common), 'wrong_repository');
  return { admin, identity, marker: hash(bytes) };
}

function approved(fn, event) {
  if (typeof fn !== 'function') return false;
  const decision = fn(Object.freeze(event));
  if (decision instanceof Promise) void decision.catch(() => {});
  return decision === true;
}

// This adapter has no production enable flag. The cooperating fixture owns one
// storage root for all its repositories, outside every source checkout.
export function bind(options) {
  const { cwd: project, storageRoot: storage, ownerId, fixtureRoot, authorize, confirmIdle } = options;
  const authors = Object.freeze({ left: options.authors?.left, right: options.authors?.right });
  check([ownerId, ...Object.values(authors)].every(label) && authors.left !== authors.right, 'invalid_owner');
  check([fixtureRoot, project, storage].every(p => typeof p === 'string' && path.isAbsolute(p)), 'invalid_root');
  const temp = canonicalPath(os.tmpdir()), root = canonicalPath(fixtureRoot);
  const cwd = canonicalPath(project), storageRoot = canonicalPath(storage);
  check(samePath(path.dirname(root), temp) && /^pi-agent-integration-[a-zA-Z0-9]{6}$/.test(path.basename(root)) &&
    samePath(path.join(root, 'integration'), storageRoot) && isInside(root, cwd) && !isInside(storageRoot, cwd) &&
    !isInside(cwd, storageRoot) && !syncGitCommonKey(storageRoot), 'invalid_root');
  const common = syncGitCommonKey(cwd);
  check(common && isInside(root, common) && !isInside(storageRoot, common) && !isInside(common, storageRoot), 'wrong_repository');
  const identify = () => {
    const roots = [root, storageRoot, cwd, common].map(dir => [dir, directory(dir)]);
    const link = gitIdentity(cwd, common);
    check(samePath(common, syncGitCommonKey(cwd)), 'wrong_repository');
    return hash([roots, link, ownerId, authors]);
  };
  const identity = identify();
  const { admin } = gitIdentity(cwd, common);
  const active = path.join(storageRoot, hash(common).slice(0, 32));
  function scope(action, request) {
    const event = { ownerId, action, request };
    const guard = (phase = 'check') => {
      check(approved(authorize, { ...event, phase }), 'permission_denied');
      check(identity === identify(), 'directory_changed');
    };
    const idle = side => check(approved(confirmIdle, { ...event, side }), 'cleanup_pending');
    guard();
    return { cwd, common, admin, active, identity, ownerId, authors, guard, idle,
      createStorePermissions: options.createStorePermissions };
  }
  return scope;
}

// mkdir is the inter-process admission point. A crashed writer leaves its
// witness in place. Never reclaim by age or PID. Lock files carry no paths.
export async function withLease(scope, side, fn) {
  const { active, guard, ownerId } = scope;
  guard();
  const key = side || 'common';
  const lock = active + '.' + key + '.busy';
  const blockers = (side ? ['common', side] : ['common', ...sides]).map(k => active + '.' + k + '.busy');
  check(!blockers.some(present), 'resource_busy');
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) { check(error.code !== 'EEXIST', 'resource_busy'); throw error; }
  const token = directory(lock);
  let retained = false;
  try {
    privateDirectory(scope, lock, true);
    check(!blockers.some(file => file !== lock && present(file)), 'resource_busy');
    const retain = () => {
      retained = true;
      guard();
      check(directory(lock) === token, 'cleanup_pending');
      store(path.join(lock, 'pending.json'), { ownerId, key, identity: scope.identity });
    };
    return await fn(retain);
  } finally {
    if (!retained) {
      check(directory(lock) === token, 'cleanup_pending');
      fs.rmdirSync(lock);
    }
  }
}

export function claim(scope, value) {
  const { active, identity, ownerId, authors } = scope;
  check(!present(active), 'resource_reserved');
  fs.mkdirSync(active, { mode: 0o700 });
  const run = { ...value, ownerId, authors, identity, directory: privateDirectory(scope, active, true) };
  store(path.join(active, 'claim.json'), run);
  return run;
}

export function assertRun(scope, run) {
  scope.guard();
  check(directory(scope.active) === run.directory, 'directory_changed');
  check(run.identity === scope.identity && run.ownerId === scope.ownerId && hash(run.authors) === hash(scope.authors), 'owner_mismatch');
}

export function openRun(scope, id) {
  const { active } = scope;
  check(present(active), 'run_missing');
  privateDirectory(scope, active);
  const run = load(path.join(active, 'claim.json'));
  assertRun(scope, run);
  check(typeof run.id === 'string' && idPattern.test(run.id) && (!id || run.id === id), 'stale_run');
  const ready = load(path.join(active, 'ready.json'));
  check(ready.claim === hash(run), 'invalid_evidence');
  return { ...run, trees: ready.trees };
}

export function archiveRun(scope, run, comparisonId) {
  const target = scope.active + '.archived-' + run.id;
  assertRun(scope, run);
  check(!present(target), 'resource_reserved');
  scope.idle('all');
  assertRun(scope, run);
  store(path.join(scope.active, 'archive.json'), { id: run.id, comparisonId });
  fs.renameSync(scope.active, target);
  check(directory(target) === run.directory, 'cleanup_pending');
}
