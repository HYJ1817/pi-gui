import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalPath, isInside } from '../../lib/safe-path.js';
import { fileIdentity, samePath } from '../../lib/git-worktree.js';
import { passesMaterialScreen } from '../../lib/agent-material-screen.js';
import { safeName } from '../../lib/agent-material-path.js';

export class IntegrationError extends Error {}
export function check(ok, code = 'invalid_request') {
  if (!ok) throw new IntegrationError(code);
}
export const hash = value => createHash('sha256').update(Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
export const maxFile = 512 * 1024;
export const maxFiles = 64;
export const sides = ['left', 'right'];
export const idPattern = /^[0-9a-f]{64}$/;
export const closed = (obj, keys) => obj && Object.getPrototypeOf(obj) === Object.prototype &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));

export function directory(dir) {
  const st = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false });
  check(st?.isDirectory() && samePath(canonicalPath(dir), dir), 'directory_changed');
  return fileIdentity(dir) + ':' + st.birthtimeNs;
}

export function relative(name) {
  check(typeof name === 'string' && name.length > 0 && name.length <= 180 && name === name.normalize('NFC') &&
    !/[\\:*?"<>|\x00-\x1f\x7f\ufffd]/u.test(name), 'unsafe_path');
  for (const part of name.split('/')) {
    check(part && part === part.trim() && !part.endsWith('.') &&
      !/^(?:\.git|git~\d+|\.git~\d+|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part), 'unsafe_path');
    check(!/^(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|\.ssh$|id_(?:rsa|ed25519)|credentials(?:\.|$)|secrets?(?:\.|$))|\.(?:key|pem|pfx|p12)$/i.test(part), 'sensitive_material');
  }
  try { safeName(name); }
  catch (error) {
    // The offline Git fixture also compares opaque files by digest.
    check(error.code === 'binary' && passesMaterialScreen(name),
      ['secret', 'sensitive_path', 'binary'].includes(error.code) ? 'sensitive_material' : 'unsafe_path');
  }
  return name;
}

export function materialPath(root, name, create = false) {
  const parts = relative(name).split('/');
  let parent = root;
  directory(parent);
  for (const part of parts.slice(0, -1)) {
    parent = path.join(parent, part);
    if (create && !fs.lstatSync(parent, { throwIfNoEntry: false })) fs.mkdirSync(parent, { mode: 0o700 });
    directory(parent);
  }
  const file = path.join(parent, parts.at(-1));
  check(isInside(root, file), 'unsafe_path');
  return file;
}

export function read(file, limit = maxFile) {
  const before = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  check(before?.isFile() && before.nlink === 1n && samePath(canonicalPath(file), file), 'unsafe_file');
  check(before.size <= BigInt(limit), 'material_limit');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const verify = () => {
      const st = fs.fstatSync(fd, { bigint: true });
      check(st.dev === before.dev && st.ino === before.ino && st.size === before.size &&
        st.ctimeNs === before.ctimeNs && st.nlink === 1n, 'material_changed');
    };
    verify();
    const data = Buffer.alloc(Number(before.size));
    check(fs.readSync(fd, data, 0, data.length, 0) === data.length, 'material_changed');
    verify();
    return data;
  } finally { fs.closeSync(fd); }
}

export function validateBytes(bytes) {
  check(bytes.length <= maxFile, 'material_limit');
  const text = bytes.toString('utf8');
  check(passesMaterialScreen(text), 'sensitive_material');
  check(!/^version https:\/\/git-lfs\.github\.com\/spec\//.test(text), 'unsupported_lfs');
  check(!/-----BEGIN [\w ]*PRIVATE KEY-----|(?:api[_-]?key|password|access[_-]?token)\s*[:=]\s*\S+/i.test(text), 'sensitive_material');
  return bytes;
}

export function describe(bytes) {
  if (!bytes) return null;
  const binary = bytes.includes(0) || !Buffer.from(bytes.toString('utf8')).equals(bytes);
  return { digest: hash(bytes), size: bytes.length, binary };
}

export function manifest(files) {
  check(files.size <= maxFiles, 'material_limit');
  let size = 0;
  return [...files.keys()].sort().map(name => {
    const bytes = files.get(name);
    size += bytes.length;
    check(size <= 4 * 1024 * 1024, 'material_limit');
    return { path: name, ...describe(bytes) };
  });
}

export function writeFiles(root, files) {
  manifest(files);
  for (const [name, bytes] of files) {
    fs.writeFileSync(materialPath(root, name, true), bytes, { flag: 'wx', mode: 0o600 });
  }
}

// Read only declared material. Unexpected files never silently join a candidate.
export function snapshot(root, names) {
  const files = new Map();
  let entries = 0;
  function visit(dir, prefix) {
    directory(dir);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!prefix && entry.name === '.git') continue;
      check(++entries <= 512, 'material_limit');
      const name = relative(prefix + entry.name);
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(target, name + '/');
      else {
        check(names.has(name), 'undeclared_output');
        check(entry.isFile() && !(fs.statSync(target).mode & 0o111), 'unsupported_file');
        files.set(name, validateBytes(read(target)));
      }
    }
  }
  visit(root, '');
  manifest(files);
  return files;
}
