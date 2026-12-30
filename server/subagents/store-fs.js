import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalPath, isInside } from '../../lib/safe-path.js';
import { createStorePermissions } from './store-permissions.js';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const identity = stat => stat ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null;
const stamp = stat => stat ? `${identity(stat)}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.mode}` : null;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const ROOT_FILE = new RegExp(`^(${UUID})\\.json$`, 'i');
const AUXILIARY_FILE = new RegExp(`^(?:\\.writer-${UUID}\\.lock|\\.${UUID}\\.tmp)$`, 'i');

/** Filesystem-only layer; names are backend UUIDs, never request-supplied paths. */
export function createStoreDisk({ dataDir, protectedRoots = () => [], io = fs, checkpoint = () => {}, privacyCheck, maxBytes,
  directoryName = 'subagent-tasks', recheckPrivacy = false }) {
  if (typeof dataDir !== 'string' || !dataDir || !['subagent-tasks', 'subagent-conversations', 'subagent-thinking'].includes(directoryName)) fail('subagent_storage_unavailable');
  const data = path.resolve(dataDir), directory = path.join(data, directoryName);
  const permissions = createStorePermissions({ io, privacyCheck });
  const seenRoots = new Set();
  const pins = new Map();
  const lockFiles = new WeakMap();
  let directoryIdentity = null;
  const fileFor = id => path.join(directory, `${id}.json`);
  function statMaybe(file) {
    try { return io.lstatSync(file, { bigint: true }); } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
  }
  function noLinks(target) {
    const ancestors = [];
    for (let p = target; ; p = path.dirname(p)) { ancestors.unshift(p); if (path.dirname(p) === p) break; }
    for (const p of ancestors) {
      const stat = io.lstatSync(p, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || pins.has(p) && pins.get(p) !== identity(stat)) fail('subagent_storage_unsafe');
      pins.set(p, identity(stat));
    }
    // This permits Windows short/long path aliases while refusing raw junction
    // spellings above. Path policy stays in the shared canonicalPath primitive.
    if (identity(io.lstatSync(canonicalPath(target), { bigint: true })) !== identity(io.lstatSync(target, { bigint: true }))) fail('subagent_storage_unsafe');
  }
  function guard(create = false, freshPrivacy = false) {
    noLinks(data);
    let protectedList;
    try { protectedList = protectedRoots(); } catch { fail('subagent_storage_unsafe'); }
    if (!Array.isArray(protectedList)) fail('subagent_storage_unsafe');
    for (const protectedRoot of protectedList) {
      if (typeof protectedRoot !== 'string' || !protectedRoot) continue;
      if (isInside(canonicalPath(protectedRoot), canonicalPath(directory))) fail('subagent_storage_inside_project');
    }
    let stat = statMaybe(directory), fresh = false;
    if (!stat && directoryIdentity !== null) fail('subagent_storage_unsafe');
    if (!stat && create) {
      try { io.mkdirSync(directory, { mode: 0o700 }); fresh = true; }
      catch (error) { if (error?.code !== 'EEXIST') throw error; }
      stat = io.lstatSync(directory, { bigint: true });
    }
    if (!stat) return false;
    noLinks(directory);
    if (directoryIdentity !== null && directoryIdentity !== identity(stat)) fail('subagent_storage_unsafe');
    (freshPrivacy ? permissions.checkFresh : permissions.check)(directory, true, fresh);
    directoryIdentity = identity(stat);
    return true;
  }
  function plainFile(file, limit = maxBytes, freshPrivacy = false) {
    const stat = statMaybe(file);
    if (!stat) return null;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n
      || identity(io.lstatSync(canonicalPath(file), { bigint: true })) !== identity(stat)) fail('subagent_storage_unsafe');
    if (stat.size > limit) fail('subagent_storage_limit');
    (freshPrivacy ? permissions.checkFresh : permissions.check)(file, false);
    return stat;
  }
  function snapshotFile(file, limit = maxBytes, freshPrivacy = false) {
    if (!guard()) return null;
    const stat = statMaybe(file);
    if (freshPrivacy) permissions.checkTogether([[directory, true], ...(stat ? [[file, false]] : [])]);
    const before = plainFile(file, limit);
    if (freshPrivacy && stamp(before) !== stamp(stat)) fail('subagent_storage_unsafe');
    if (!before) return null;
    const fd = io.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let bytes;
    try {
      const opened = io.fstatSync(fd, { bigint: true });
      if (stamp(opened) !== stamp(before) || !opened.isFile() || opened.nlink !== 1n) fail('subagent_storage_unsafe');
      const buffer = Buffer.alloc(Number(before.size) + 1);
      let length = 0;
      while (length < buffer.length) {
        const read = io.readSync(fd, buffer, length, buffer.length - length, length);
        if (!read) break;
        length += read;
      }
      if (length !== Number(before.size) || stamp(io.fstatSync(fd, { bigint: true })) !== stamp(opened)) fail('subagent_storage_corrupt');
      bytes = buffer.subarray(0, length);
    } finally { io.closeSync(fd); }
    guard();
    if (stamp(plainFile(file, limit)) !== stamp(before)) fail('subagent_storage_unsafe');
    return { bytes, stamp: stamp(before), digest: hash(bytes), identity: identity(before) };
  }
  function read(id) {
    const snapshot = snapshotFile(fileFor(id), maxBytes, recheckPrivacy);
    if (!snapshot && seenRoots.has(id)) fail('subagent_storage_corrupt');
    if (snapshot) seenRoots.add(id);
    return snapshot;
  }
  function ids() {
    if (!guard(false, recheckPrivacy)) return [];
    const roots = [];
    for (const name of io.readdirSync(directory)) {
      const match = ROOT_FILE.exec(name);
      if (match) roots.push(match[1].toLowerCase());
      else if (!AUXILIARY_FILE.test(name)) fail('subagent_storage_unsafe');
    }
    return roots.sort();
  }
  function removeOwned(file, expectedIdentity) {
    try {
      guard();
      const stat = statMaybe(file);
      if (stat?.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n && identity(stat) === expectedIdentity) io.unlinkSync(file);
    } catch { /* Preserve replacements, abandoned files and uncertain directories. */ }
  }
  function withLock(id, callback, create = false) {
    let lockPath, lockIdentity, fd;
    try {
      if (!guard(create, recheckPrivacy)) fail('subagent_root_missing');
      lockPath = path.join(directory, `.writer-${id}.lock`);
      try { fd = io.openSync(lockPath, 'wx', 0o600); }
      catch (error) { if (error?.code === 'EEXIST') fail('subagent_storage_busy'); throw error; }
      lockIdentity = identity(io.fstatSync(fd, { bigint: true }));
      io.closeSync(fd); fd = undefined;
      permissions.ownedFile(lockPath);
      const verify = () => {
        guard();
        if (identity(plainFile(lockPath, 4096)) !== lockIdentity) fail('subagent_storage_unsafe');
      };
      lockFiles.set(verify, lockPath);
      verify();
      return callback(verify);
    } catch (error) {
      if (typeof error?.code === 'string' && error.code.startsWith('subagent_')) throw error;
      fail('subagent_storage_write_failed');
    } finally {
      if (fd !== undefined) { try { io.closeSync(fd); } catch { /* Closed with uncertain IO outcome. */ } }
      if (lockIdentity) {
        removeOwned(lockPath, lockIdentity);
        permissions.forgetFile(lockPath);
      }
    }
  }
  function write(id, bytes, previous, verify) {
    if (bytes.length > maxBytes) fail('subagent_storage_limit');
    guard(); verify();
    const temp = path.join(directory, `.${randomUUID()}.tmp`), target = fileFor(id);
    let fd, tempIdentity, complete = false;
    try {
      fd = io.openSync(temp, 'wx', 0o600);
      tempIdentity = identity(io.fstatSync(fd, { bigint: true }));
      // ACL changes can leave the directory's file identity unchanged. Read
      // the new file's actual ACL before giving it any private bytes.
      if (recheckPrivacy) {
        permissions.checkTogether([[directory, true], [temp, false]]);
        if (identity(plainFile(temp)) !== tempIdentity) fail('subagent_storage_unsafe');
      }
      io.writeFileSync(fd, bytes);
      io.fsyncSync(fd);
      const writer = fd;
      fd = undefined;
      io.closeSync(writer);
      if (!recheckPrivacy) permissions.ownedFile(temp);
      checkpoint('temp-flushed');
      guard(); verify();
      const tempSnapshot = snapshotFile(temp);
      if (!tempSnapshot || tempSnapshot.identity !== tempIdentity || !tempSnapshot.bytes.equals(bytes)) fail('subagent_storage_unsafe');
      const current = recheckPrivacy ? snapshotFile(target) : read(id);
      if (recheckPrivacy && !current && seenRoots.has(id)) fail('subagent_storage_corrupt');
      if (previous ? !current || current.stamp !== previous.stamp || current.digest !== previous.digest : current !== null) fail('subagent_conflict');
      if (recheckPrivacy) permissions.checkTogether([[directory, true], [temp, false], [lockFiles.get(verify), false],
        ...(current ? [[target, false]] : [])]);
      guard(); verify();
      if (recheckPrivacy && (stamp(plainFile(temp)) !== tempSnapshot.stamp ||
        stamp(plainFile(target)) !== (current?.stamp ?? null))) fail('subagent_storage_unsafe');
      // NTFS can restore the old target's creation time on rename. Keep the
      // verified file open so that even then the target must be that object.
      if (process.platform === 'win32') {
        fd = io.openSync(temp, fs.constants.O_RDONLY);
        if (stamp(io.fstatSync(fd, { bigint: true })) !== tempSnapshot.stamp) fail('subagent_storage_unsafe');
      }
      io.renameSync(temp, target);
      // A rename can succeed before a directory flush or an acknowledgement
      // fails. The caller must reload, never assume a failure means no commit.
      guard();
      const published = fd === undefined ? tempIdentity : identity(io.fstatSync(fd, { bigint: true }));
      if (identity(statMaybe(target)) !== published) fail('subagent_storage_unsafe');
      if (recheckPrivacy) permissions.checkTogether([[directory, true], [target, false]]);
      else permissions.ownedFile(target);
      if (identity(plainFile(target)) !== published) fail('subagent_storage_unsafe');
      seenRoots.add(id);
      if (process.platform !== 'win32') {
        const dirFd = io.openSync(directory, 'r');
        try { io.fsyncSync(dirFd); } finally { io.closeSync(dirFd); }
      }
      complete = true;
    } finally {
      // A close error must not mask the original failure or skip cleanup.
      // Never retry close on an fd whose ownership is already uncertain.
      let closeError;
      try { if (fd !== undefined) io.closeSync(fd); }
      catch (error) { closeError = error; }
      if (tempIdentity) {
        removeOwned(temp, tempIdentity);
        permissions.forgetFile(temp);
      }
      if (complete && closeError) throw closeError;
    }
  }
  return { read, ids, withLock, write };
}
