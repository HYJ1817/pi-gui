import { rememberRevision } from '../../lib/agent-revisions.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { sameStatIdentity } from '../../lib/file-identity.js';
import { canonicalPath, isInside } from '../../lib/safe-path.js';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const check = (ok, code = 'invalid_request') => {
  if (!ok) throw Object.assign(Error(code), { code });
};
export const uniqueId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(id);
const limit = 8 * 1024 * 1024;
const stat = name => fs.lstatSync(name, { bigint: true, throwIfNoEntry: false });
const overlaps = (a, b) => isInside(a, b) || isInside(b, a);
const codes = new Set(['invalid_request', 'stale_workspace', 'storage', 'profile_changed', 'capacity', 'conflict']);

// Use the same private ACL, lock, pinned directories and atomic writer as
// subagent storage, under a disjoint root. Reads never create the store.
function guarded(work) {
  try { return work(); }
  catch (error) {
    if (codes.has(error?.code)) throw error;
    if (error?.code === 'subagent_storage_private_unavailable') check(false, 'privacy_unavailable');
    if (error?.code === 'subagent_storage_limit') check(false, 'capacity');
    if (['subagent_storage_busy', 'subagent_conflict'].includes(error?.code)) check(false, 'conflict');
    check(false, 'storage');
  }
}

export function privateJournal({ dataDir, protectedRoots = () => [], current, createStoreDisk }) {
  let witness, store, disk;
  const revisions = new Map();
  function verify(scope, profileRoot) {
    return guarded(() => {
      check(current(scope) === true && path.isAbsolute(scope.cwd), 'stale_workspace');
      check(path.isAbsolute(dataDir), 'storage');
      const root = stat(dataDir);
      check(root?.isDirectory() && (!witness || sameStatIdentity(root, witness)), 'storage');
      witness ??= root;
      const resolved = canonicalPath(dataDir);
      const projects = protectedRoots();
      check(Array.isArray(projects), 'storage');
      for (const name of [...projects, scope.cwd]) {
        check(typeof name === 'string' && path.isAbsolute(name), 'storage');
        const project = canonicalPath(name);
        check(!overlaps(project, resolved), 'storage');
        if (profileRoot) check(!overlaps(project, profileRoot), 'profile_changed');
      }
      if (profileRoot) check(!overlaps(profileRoot, path.join(resolved, 'agent-conversations')) &&
        !isInside(profileRoot, resolved), 'profile_changed');
      return resolved;
    });
  }

  function access(scope, update) {
    const root = verify(scope);
    const parts = [scope.projectId, scope.workspaceId, scope.workspaceEpoch];
    check(parts.every(v => typeof v === 'string' && v.length > 0 || Number.isSafeInteger(v)), 'stale_workspace');
    const key = digest(parts);
    // Never shadow an existing development snapshot with an empty journal.
    check(!stat(path.join(root, 'external-chat-' + key + '.json')) &&
      !stat(path.join(root, 'external-chat-' + key + '.json.lock')), 'storage');
    const id = [key.slice(0, 8), key.slice(8, 12), '8' + key.slice(13, 16),
      'a' + key.slice(17, 20), key.slice(20, 32)].join('-');
    const base = path.join(root, 'agent-conversations');
    const empty = () => ({ version: 1, key, revision: 0, chats: [], commands: [] });
    check(typeof createStoreDisk === 'function', 'storage');
    if (!stat(base) && !store) {
      if (!update) return empty();
      fs.mkdirSync(base, { mode: 0o700 });
    }
    const pin = () => {
      const dir = stat(base);
      check(dir?.isDirectory() && (!store || sameStatIdentity(dir, store)), 'storage');
      store ??= dir;
    };
    pin();
    disk ??= createStoreDisk({ dataDir: base, protectedRoots, maxBytes: limit,
      directoryName: 'subagent-conversations', recheckPrivacy: true });
    function decode(snapshot) {
      if (!snapshot) {
        check(!revisions.has(id), 'storage');
        return empty();
      }
      const { state, checksum } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshot.bytes));
      check([1, 2].includes(state?.version) && state.key === key && digest(state) === checksum &&
        Number.isSafeInteger(state.revision) && state.revision > 0 &&
        Array.isArray(state.chats) && state.chats.length <= 128 &&
        Array.isArray(state.commands) && state.commands.length <= 2048, 'storage');
      check(rememberRevision(revisions, id, state.revision, checksum), 'storage');
      return state;
    }
    if (!update) return decode(disk.read(id));
    let failure;
    const result = disk.withLock(id, verifyLock => {
      const snapshot = disk.read(id);
      let bytes, value, revision, checksum;
      try {
        const state = decode(snapshot);
        value = update(state);
        check(!value?.then && state.chats.length <= 128 && state.commands.length <= 2048 &&
          Number.isSafeInteger(++state.revision), 'capacity');
        revision = state.revision;
        checksum = digest(state);
        bytes = Buffer.from(JSON.stringify({ state, checksum }));
        verify(scope);
        pin();
      } catch (err) { failure = err; return; }
      disk.write(id, bytes, snapshot, verifyLock);
      check(rememberRevision(revisions, id, revision, checksum), 'storage');
      return value;
    }, true);
    if (failure) throw failure;
    return result;
  }

  return { verify, read: scope => guarded(() => access(scope)),
    change: (scope, update) => guarded(() => access(scope, update)) };
}
