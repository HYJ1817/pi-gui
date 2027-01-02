import fs from 'node:fs';
import path from 'node:path';

const sameFile = (a, b) => ['dev', 'ino', 'mode', 'nlink', 'size', 'mtimeMs', 'ctimeMs']
  .every(key => a[key] === b[key]);
const ordinary = stat => stat.isFile() && stat.nlink === 1;

// Application-level diagnostics only. Project lists cannot attribute a corrupt
// record to an owner and must continue to return their generic partial marker.
export function createPlanStorageInspection({ dataDir, validate, io = fs.promises }) {
  const dir = path.join(dataDir, 'plans');
  const snapshot = (status, scanned, broken, code) => ({
    scope: 'local-all-plans', status, scanned,
    brokenCount: status === 'ready' ? broken.length : null, broken,
    ...(code ? { code } : {}),
  });
  const names = async () => (await io.readdir(dir)).filter(name => name.endsWith('.json')).sort();

  return async function inspectStorage() {
    let directory, files;
    try {
      directory = await io.lstat(dir);
    } catch (error) {
      if (error.code === 'ENOENT') {
        try {
          if ((await io.stat(dataDir)).isDirectory()) return snapshot('ready', 0, []);
        } catch { /* A missing or unreadable data root is not an empty store. */ }
      }
      return snapshot('unavailable', 0, [], 'directory-unavailable');
    }
    if (!directory.isDirectory() || directory.isSymbolicLink()) {
      return snapshot('unavailable', 0, [], 'unsafe-directory');
    }
    try { files = await names(); }
    catch { return snapshot('unavailable', 0, [], 'directory-unavailable'); }
    const currentDirectory = async () => {
      const current = await io.lstat(dir);
      return current.isDirectory() && !current.isSymbolicLink()
        && current.dev === directory.dev && current.ino === directory.ino;
    };

    const broken = [];
    let partial = false, changed = false, scanned = 0;
    for (const file of files) {
      let handle;
      try {
        if (!await currentDirectory()) { changed = true; break; }
        scanned++;
        const location = path.join(dir, file);
        const before = await io.lstat(location);
        if (!ordinary(before)) {
          broken.push({ file, reason: 'unsafe-file' });
          continue;
        }
        // Check the opened object before reading bytes, including on platforms
        // without O_NOFOLLOW. O_NONBLOCK also avoids a replaced FIFO blocking.
        handle = await io.open(location, fs.constants.O_RDONLY
          | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        const opened = await handle.stat();
        if (!ordinary(opened) || !sameFile(before, opened)) { changed = true; continue; }
        if (!await currentDirectory()) { changed = true; break; }
        const text = await handle.readFile('utf8');
        if (!sameFile(opened, await handle.stat()) || !sameFile(opened, await io.lstat(location))) {
          changed = true;
          continue;
        }
        try { validate(text, file); }
        catch (error) {
          broken.push({ file, reason: error instanceof SyntaxError ? 'invalid-json' : 'invalid-plan' });
        }
      } catch {
        partial = true;
        broken.push({ file, reason: 'unreadable' });
      } finally {
        if (handle) {
          try { await handle.close(); }
          catch { partial = true; }
        }
      }
    }
    try {
      const after = await io.lstat(dir), latest = await names();
      changed ||= !after.isDirectory() || after.isSymbolicLink() || !sameFile(directory, after)
        || latest.length !== files.length || latest.some((name, index) => name !== files[index]);
    } catch { changed = true; }
    return snapshot(partial || changed ? 'partial' : 'ready', scanned, broken, changed ? 'scan-changed' : null);
  };
}
