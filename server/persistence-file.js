import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const stat = { bigint: true };
export const sameObject = (a, b) => a.dev === b.dev && a.ino === b.ino;
export const nativeIdentity = stat => stat.dev.toString(16).padStart(8, '0') + ':' + stat.ino.toString(16).padStart(16, '0');
const sameVersion = (a, b) => sameObject(a, b) && a.nlink === b.nlink
  && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const stale = () => Object.assign(new Error('persistence_stale'), { code: 'persistence_stale' });
const missing = error => error?.code === 'ENOENT';

export function readPersistenceFile(file, maxBytes) {
  const parent = path.dirname(file);
  const root = fs.lstatSync(parent, stat);
  if (!root.isDirectory()) throw stale();
  let prior;
  try { prior = fs.lstatSync(file, stat); }
  catch (error) {
    if (!missing(error) || !sameObject(root, fs.lstatSync(parent, stat))) throw error;
    return { root, target: null, bytes: null };
  }
  if (!prior.isFile() || prior.nlink !== 1n || prior.size > maxBytes) throw stale();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const target = fs.fstatSync(fd, stat);
    if (!sameVersion(prior, target)) throw stale();
    const bytes = Buffer.alloc(Number(target.size));
    for (let offset = 0; offset < bytes.length;) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw stale();
      offset += count;
    }
    if (!sameVersion(target, fs.fstatSync(fd, stat)) || !sameVersion(target, fs.lstatSync(file, stat))
      || !sameObject(root, fs.lstatSync(parent, stat))) throw stale();
    return { root, target, bytes };
  } finally { fs.closeSync(fd); }
}

export function matchesPersistenceFile(a, b) {
  return sameObject(a.root, b.root) && (a.target === null
    ? b.target === null
    : b.target !== null && sameVersion(a.target, b.target) && a.bytes.equals(b.bytes));
}

// The application-owned directory is the trust boundary for this portable writer.
// Project manifest publication on Windows additionally pins the path in secure-files.
export function replacePersistenceFile(file, bytes, { previous, maxBytes, mode = 0o600 } = {}) {
  const temp = file + '.tmp-' + randomUUID();
  let fd, owned, published = false;
  try {
    fd = fs.openSync(temp, 'wx', mode);
    owned = fs.fstatSync(fd, stat);
    if (process.platform !== 'win32' && previous?.target) fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (previous && !matchesPersistenceFile(previous, readPersistenceFile(file, maxBytes))) throw stale();
    if (!sameObject(owned, fs.lstatSync(temp, stat))) throw stale();
    fs.renameSync(temp, file);
    published = true;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* preserve the original error */ }
    if (owned && !published) try {
      if (sameObject(owned, fs.lstatSync(temp, stat))) fs.unlinkSync(temp);
    } catch { /* an abandoned staging file is never authoritative */ }
  }
}
