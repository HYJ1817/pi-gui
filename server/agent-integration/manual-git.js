import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import { decodeRestoreIndex, encodeRestoreIndex } from '../../lib/git-index.js';
import { check, directory, hash, read } from './material.js';

// Only generated slot names enter the worktree and index. No hooks, remotes,
// filters, checkout, source Git writers or repository-supplied configuration.
export const slot = i => String(i) + '.txt';
const blob = bytes => Buffer.concat([Buffer.from('blob ' + bytes.length + '\0'), bytes]);
const oid = (object, algorithm = 'sha1') => createHash(algorithm).update(object).digest('hex');
export const blobId = (bytes, algorithm) => oid(blob(bytes), algorithm);

// An unborn, independent repository per immutable revision. Its index always
// contains the selected baseline, or the first side for a trial application.
// The working files contain the edits, or the result of adding the other side.
function metadata(base) {
  const files = new Map([
    ['HEAD', Buffer.from('ref: refs/heads/preview\n')],
    ['config', Buffer.from('[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tautocrlf = false\n')],
    ['refs', null], ['objects', null],
  ]);
  let index = { version: 2, hashName: 'sha1', hashBytes: 20, entries: [] };
  let n = 0, encoded;
  for (const bytes of base.values()) {
    const object = blob(bytes), id = oid(object);
    const folder = 'objects/' + id.slice(0, 2);
    files.set(folder, null);
    files.set(folder + '/' + id.slice(2), object);
    encoded = encodeRestoreIndex(index, slot(n++), { oid: id, mode: 0o100644 }, { stat: {} });
    index = decodeRestoreIndex(encoded, 'sha1');
  }
  files.set('index', encoded);
  return files;
}

export function privateIndex(root, base, create = false) {
  const admin = path.join(root, '.git');
  const expected = metadata(base);
  const dirs = new Map(), identities = [];
  if (create) fs.mkdirSync(admin, { mode: 0o700 });
  const pin = (name, file) => {
    const token = directory(file);
    dirs.set(name, { file, token, count: 0 });
    identities.push([name, token]);
  };
  pin('.', admin);
  for (const [name, data] of expected) {
    const parent = dirs.get(path.posix.dirname(name));
    check(directory(parent.file) === parent.token, 'tree_changed');
    parent.count++;
    const target = path.join(admin, name);
    if (!data) {
      if (create) fs.mkdirSync(target, { mode: 0o700 });
      pin(name, target);
      continue;
    }
    const compressed = name.startsWith('objects/');
    if (create) fs.writeFileSync(target, compressed ? deflateSync(data) : data, { flag: 'wx', mode: 0o600 });
    const stored = read(target, data.length + 1024);
    const actual = compressed ? inflateSync(stored, { maxOutputLength: data.length }) : stored;
    check(actual.equals(data), 'tree_changed');
    identities.push([name, hash(stored)]);
  }
  for (const { file, token, count } of dirs.values()) {
    check(directory(file) === token && fs.readdirSync(file).length === count, 'tree_changed');
  }
  return hash(identities);
}
