import fs from 'node:fs';
import { createHash } from 'node:crypto';

export const version = '1.12.0';
export const hash = text => createHash('sha256').update(text).digest('hex');
export const fault = (code, acceptance = 'not_sent') => Object.assign(Error(code), { code, acceptance });
export function check(value, code) { if (!value) throw fault(code); }

export function stamp(file, directory = true) {
  const s = fs.lstatSync(file, { bigint: true });
  check(fs.realpathSync.native(file) === file && s.ino !== 0n && (directory
    ? s.isDirectory() : s.isFile() && s.nlink === 1n), 'scope_changed');
  return [s.dev, s.ino, s.birthtimeNs, ...directory ? [] : [s.size, s.mtimeNs, s.ctimeNs]].join(':');
}
