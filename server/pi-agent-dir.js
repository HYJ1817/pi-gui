import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Pi expands ~, file URLs and Windows shell paths before reading its files.
// A relative override belongs to the child process's cwd, which can differ
// between simultaneous project sessions in the same GUI process.
export function resolvePiAgentDir(override, home, cwd) {
  let location = override || path.join(home, '.pi', 'agent');
  if (location === '~' || location.startsWith('~/') || (process.platform === 'win32' && location.startsWith('~\\'))) {
    location = path.join(home, location.slice(2));
  } else if (location.startsWith('file://')) {
    try { location = fileURLToPath(location); } catch { return null; }
  } else if (process.platform === 'win32' && !location.includes('\\')) {
    const drive = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(location);
    if (drive) location = `${drive[1]}:/${drive[2] || ''}`;
  }
  return path.resolve(cwd || process.cwd(), location);
}
