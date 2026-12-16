// Linux Web: the NTFS scanner is deliberately unavailable. This narrow read
// path is only for an ordinary Runtime's own Pi-generated UUID, never search,
// mutation, Classic, provider authorization, or a renderer-supplied pathname.
import { constants as C, promises as fs, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

function unconfirmed() {
  return Object.assign(Error('session_lookup_unconfirmed'), { code: 'session_lookup_unconfirmed' });
}

const matches = (a, b) => a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;
const fdPath = handle => '/proc/self/fd/' + handle.fd;
const directory = C.O_RDONLY | C.O_NOFOLLOW | C.O_DIRECTORY;

// Preserve the original evidence across await boundaries. A changed
// realpath must never become a newly authorized locator.
export function currentLinuxHistory(file, identity) {
  try {
    const stat = lstatSync(file);
    return stat.isFile() && stat.nlink === 1 && matches(stat, identity) && realpathSync.native(file) === file;
  } catch { return false; }
}

export async function resolveLinuxRuntimeHistory({ root, sessionId, cwd, file, sessionIdentity }) {
  if (process.platform !== 'linux' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(sessionId)
    || !path.isAbsolute(root) || !path.isAbsolute(cwd) || (file && !path.isAbsolute(file))
    || (sessionIdentity && !file)) return null;
  const suffix = '_' + sessionId + '.jsonl';
  const absolute = path.resolve(root);
  if (absolute === '/' || file && (!file.endsWith(suffix) || !file.startsWith(absolute + '/'))) return null;
  let found = null;
  async function visit(handle, dir, first) {
    try {
      // Pin both directory levels; never follow a link into a different tree.
      if (await fs.realpath(fdPath(handle)) !== dir) return;
      // A known locator needs two exact lookups, not a directory scan for
      // every row in a large recovered project.
      let entries;
      if (file) {
        const name = path.relative(dir, file).split(path.sep)[0];
        if (!name || name === '..') return;
        try { entries = [[name, await fs.lstat(path.join(fdPath(handle), name))]]; }
        catch (error) { if (error.code === 'ENOENT') return; throw error; }
      } else entries = (await fs.readdir(fdPath(handle), { withFileTypes: true })).map(e => [e.name, e]);
      for (const [part, entry] of entries) {
        const name = path.join(dir, part), relative = path.join(fdPath(handle), part);
        if (first && entry.isDirectory() && (!file || path.dirname(file) === name)) {
          await visit(await fs.open(relative, directory), name, false);
          continue;
        }
        if (!entry.isFile() || !part.endsWith(suffix) || file && name !== file) continue;
        const leaf = await fs.open(relative, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
        try {
          const stat = await leaf.stat();
          if (!stat.isFile() || stat.nlink !== 1 || sessionIdentity && !matches(stat, sessionIdentity)) continue;
          const bytes = Buffer.alloc(Math.min(stat.size, 64 * 1024));
          const { bytesRead } = await leaf.read(bytes, 0, bytes.length, 0);
          const end = bytes.subarray(0, bytesRead).indexOf(10);
          if (end < 0) throw unconfirmed();
          const header = JSON.parse(bytes.subarray(0, end).toString('utf8'));
          if (header?.type !== 'session' || header.id !== sessionId || header.cwd !== cwd) continue;
          if (found || await fs.realpath(fdPath(leaf)) !== name || await fs.realpath(name) !== name
            || !matches(stat, await fs.lstat(name))) throw unconfirmed();
          found = { file: name, sessionIdentity: { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs } };
        } finally { await leaf.close(); }
      }
    } finally { await handle.close(); }
  }
  let handle;
  try { handle = await fs.open(absolute, directory); }
  catch (error) { if (error.code === 'ENOENT') return null; throw unconfirmed(); }
  try { await visit(handle, absolute, true); }
  catch { throw unconfirmed(); }
  return found;
}
