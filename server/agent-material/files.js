import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MaterialError, requireFact, screen, safeName } from '../../lib/agent-material-path.js';
import { assertPreviewPath, openPreviewReader, PREVIEW_CHUNK_BYTES } from '../../lib/file-preview-reader.js';
import { isInside, normalizeForCompare, realPathOrNull } from '../../lib/safe-path.js';

export { MaterialError, requireFact, screen, safeName };
export const FILE_LIMIT = 256 * 1024;
export const hash = input => createHash('sha256').update(input).digest('hex');
export const stamp = data => hash(JSON.stringify(data));
export function decode(bytes) {
  requireFact(bytes.length <= FILE_LIMIT, 'limit');
  const text = bytes.toString('utf8');
  requireFact(Buffer.from(text).equals(bytes) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(text), 'binary');
  requireFact(!/^(?:MZ[\x00-\x1f]|%PDF-|GIF8[79]a|SQLite format 3|RIFF[\s\S]{4}(?:WEBP|WAVE|AVI ))/.test(text), 'binary');
  requireFact(!/^\ufeff?version https:\/\/git-lfs\.github\.com\/spec\//.test(text), 'lfs');
  screen(text);
  return text;
}

const stat = target => fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
const id = s => [String(s.dev), String(s.ino), String(s.birthtimeNs)];

export function directory(root) {
  requireFact(typeof root === 'string' && path.isAbsolute(root) && !/^[\\/]{2}/.test(root), 'workspace_unavailable');
  let current = path.parse(root).root;
  for (const part of path.relative(current, root).split(path.sep)) {
    current = path.join(current, part);
    requireFact(stat(current)?.isDirectory(), 'workspace_unavailable');
  }
  const real = realPathOrNull(root);
  requireFact(real && normalizeForCompare(real) === normalizeForCompare(root), 'workspace_unavailable');
  return stamp([normalizeForCompare(real), id(stat(root))]);
}

// All parents, not just the leaf, belong to the captured identity. A missing
// leaf can represent a deletion, never a permission error or a broken link.
export function inspect(root, name) {
  const parts = name.split('/');
  let abs = root;
  const chain = [];
  for (const [i, part] of parts.entries()) {
    abs = path.join(abs, part);
    requireFact(isInside(root, abs), 'unsafe_path');
    const s = stat(abs);
    if (!s) return { witness: stamp([chain, null]), exists: false };
    requireFact(!s.isSymbolicLink(), 'link');
    chain.push(id(s));
    if (i < parts.length - 1) {
      requireFact(s.isDirectory() && !stat(path.join(abs, '.git')), 'unsafe_path');
    } else {
      requireFact(s.isFile() && s.nlink === 1n, 'link');
      assertPreviewPath(root, abs);
      const witness = stamp([chain, String(s.size), String(s.ctimeNs), String(s.mtimeNs), String(s.mode)]);
      return { abs, exists: true, witness, mode: s.mode & 0o111n ? '100755' : '100644' };
    }
  }
  throw new MaterialError('unsafe_path');
}

export async function readLocal(root, name, before) {
  const { abs, witness, mode } = before;
  const check = () => requireFact(inspect(root, name).witness === witness, 'material_changed');
  const current = fs.lstatSync(abs);
  requireFact(current.size <= FILE_LIMIT, 'limit');
  const reader = await openPreviewReader({ abs, stat: current, assertAccess: check,
    assertPath: () => assertPreviewPath(root, abs) });
  try {
    const chunks = [];
    for (let start = 0; start < current.size; start += PREVIEW_CHUNK_BYTES) {
      chunks.push(await reader.read(start, Math.min(PREVIEW_CHUNK_BYTES, current.size - start)));
    }
    await reader.verify();
    const bytes = Buffer.concat(chunks);
    return { text: decode(bytes), mode, digest: hash(bytes) };
  } finally { await reader.close(); }
}
