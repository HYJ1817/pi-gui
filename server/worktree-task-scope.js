import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalPath, isInside } from '../lib/safe-path.js';
import { samePath, failure, fileIdentity, repository, sourceCommit, adminDirectory, inventory, branchName } from '../lib/git-worktree.js';

const closed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => keys.includes(k));

// A failed creation can leave a retained journal/directory while its Git writer
// is known quiescent. This backend-only witness cannot be copied from JSON or
// inferred from an error code/timeout; it grants no authority to delete artifacts.
const settledCreations = new WeakSet();
export function markTaskCreationSettled(error) { settledCreations.add(error); return error; }
export function taskCreationSettled(error) { return settledCreations.has(error); }

// Only the composition root can issue this operation-scoped capability. It must
// hold its existing common-dir lease BEFORE entering the manager queue and await
// run() before releasing it. verify is synchronous: a Promise/undefined is NOT a
// grant. In particular, a busy parent does not authorize Stop/maintenance/cleanup
// or another writer. This module neither classifies busy state nor owns a lock pool.
export async function withTaskGrant(authorize, taskId, run) {
  if (typeof authorize !== 'function') throw failure('task_creation_unavailable');
  let active = true, entered = false, pending, authorityError;
  try {
    await authorize(Object.freeze({ taskId }), grant => {
      if (!active || entered) { active = false; throw failure('task_creation_denied'); }
      entered = true;
      if (!closed(grant, ['project', 'parent', 'verify']) || typeof grant.project !== 'string' || typeof grant.verify !== 'function'
        || !closed(grant.parent, ['root', 'cwd', 'common', 'workspaceId', 'workspaceEpoch'])
        || !['root', 'cwd', 'common'].every(k => typeof grant.parent[k] === 'string')) throw failure('task_creation_denied');
      // Copy before queueing: the accepted parent cannot be retargeted by mutating
      // the grant while an unrelated worktree operation is still in flight.
      const fixed = Object.freeze({ project: grant.project, parent: Object.freeze({ ...grant.parent }) });
      const verify = grant.verify;
      const scope = (phase, sourceHash = null) => {
        if (!active) throw failure('task_creation_denied');
        const result = verify(Object.freeze({ phase, sourceHash }));
        if (result !== true) {
          // A mistaken async validator must fail closed without an unhandled rejection.
          if (result instanceof Promise) void result.catch(() => {});
          throw failure('task_creation_denied');
        }
      };
      pending = Promise.resolve().then(() => { scope('authorized'); return run(fixed, scope); });
      void pending.catch(() => {});
      return pending;
    });
  } catch (error) { authorityError = error || failure('task_creation_denied'); }
  // A root which returned without awaiting run() cannot leave a live grant behind.
  active = false;
  if (!pending) throw authorityError || failure('task_creation_denied');
  let result;
  try { result = await pending; } catch (error) { throw authorityError || error; }
  if (authorityError) throw authorityError;
  return result;
}

function directoryIdentity(dir) {
  try {
    if (!path.isAbsolute(dir) || fs.lstatSync(dir).isSymbolicLink() || !samePath(canonicalPath(dir), dir)) throw Error();
    return fileIdentity(dir);
  } catch { throw failure('unsafe_path'); }
}
function markerIdentity(root) {
  try {
    const marker = path.join(root, '.git'), stat = fs.lstatSync(marker, { bigint: true });
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()) || (stat.isFile() && stat.size > 65536n)) throw Error();
    // Linked-worktree .git files can be rewritten in place. Inode alone would
    // miss a redirect to a different administrative directory.
    const digest = stat.isFile() ? createHash('sha256').update(fs.readFileSync(marker)).digest('hex') : 'directory';
    return `${stat.dev}:${stat.ino}:${digest}`;
  } catch { throw failure('unsafe_path'); }
}

// Disk proof supplements (never replaces) the composition root's parent-owner
// proof. HEAD is taken from the ACTUAL parent, not from the registered main root.
// Dirty contents/index are intentionally irrelevant: git add uses this commit.
export async function proveTaskSource(parent, project, scope) {
  scope('parent-path');
  const identities = new Map(['root', 'cwd', 'common'].map(k => [parent[k], directoryIdentity(parent[k])]));
  const marker = markerIdentity(parent.root);
  let sourceHash = null, admin = null, adminIdentity = null;
  const guard = phase => {
    scope(phase, sourceHash);
    for (const [dir, identity] of identities) if (directoryIdentity(dir) !== identity) throw failure('unsafe_path');
    if (markerIdentity(parent.root) !== marker || (admin && directoryIdentity(admin) !== adminIdentity)) throw failure('unsafe_path');
    if (admin && fs.existsSync(path.join(admin, 'locked'))) throw failure('worktree_locked');
  };
  if (!isInside(parent.root, parent.cwd) || !samePath(parent.cwd, path.join(parent.root, project.prefix))
    || !samePath(parent.common, project.common)) throw failure('invalid_project');
  const matches = actual => samePath(actual.root, parent.root) && samePath(actual.common, parent.common) && actual.prefix === project.prefix;
  const actual = await repository(parent.cwd);
  guard('parent-repository');
  if (!matches(actual)) throw failure('invalid_project');
  sourceHash = await sourceCommit(parent.root);
  guard('source');
  const checkpoint = async phase => {
    guard(phase);
    const current = await sourceCommit(parent.root);
    guard(phase);
    if (current !== sourceHash) throw failure('task_source_changed');
  };
  const checked = async (operation, phase) => {
    guard(phase);
    const result = await operation();
    guard(phase);
    await checkpoint(phase);
    return result;
  };
  admin = await checked(() => adminDirectory(parent.root), 'parent-admin');
  adminIdentity = directoryIdentity(admin);
  const found = (await checked(() => inventory(project.root), 'parent-inventory')).find(w => samePath(w.path, parent.root));
  if (!found || found.prunable || found.head !== sourceHash) throw failure('stale_workspace');
  if (found.locked) throw failure('worktree_locked');
  const integration = await checked(() => branchName(parent.root), 'parent-branch');
  if ((found.branch || null) !== integration) throw failure('task_source_changed');
  return {
    sourceHash, integration, guard, checkpoint, checked,
    async beforeWrite() {
      const fresh = await checked(() => repository(parent.cwd), 'before-write');
      if (!matches(fresh)) throw failure('invalid_project');
      const current = (await checked(() => inventory(project.root), 'before-write-inventory')).find(w => samePath(w.path, parent.root));
      if (!current || current.prunable || current.head !== sourceHash) throw failure('stale_workspace');
      if (current.locked) throw failure('worktree_locked');
      if (await checked(() => branchName(parent.root), 'before-write-branch') !== integration) throw failure('task_source_changed');
      await checkpoint('before-journal');
    }
  };
}
