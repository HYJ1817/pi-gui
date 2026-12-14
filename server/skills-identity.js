import crypto from 'node:crypto';
import path from 'node:path';

// Skills and registered project selectors use the same normalized path key.
export function pathKey(file) {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function skillId(absPath) {
  return crypto.createHash('sha1').update(pathKey(absPath)).digest('hex').slice(0, 16);
}
