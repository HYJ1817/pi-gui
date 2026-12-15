/* A link is a leaf, never an authorization to visit its target. Only the
 * already-bound Files metadata request may inspect the link record itself. */
import fs from 'node:fs';
import path from 'node:path';
import { sameFileIdentity, sameStatIdentity } from './file-identity.js';
import { assertPreviewPath, assertPreviewRelative } from './file-preview-reader.js';
import { isInside } from './safe-path.js';

const fail = code => Object.assign(new Error(code), { code });

// Lexical display only: no realpath/stat/read on the target and no absolute,
// protected or out-of-project path in the response. The target may not exist.
function displayTarget(root, abs, excluded, limit) {
  try {
    const raw = fs.readlinkSync(abs);
    if (!raw || raw.length > limit || /[\u0000-\u001f\u007f]/.test(raw)
        || (path.sep === '/' && raw.includes('\\')) || /^[a-z]:(?![\\/])/i.test(raw)) return null;
    const target = path.resolve(path.dirname(abs), raw);
    if (!isInside(root, target) || excluded(target)) return null;
    const relative = path.relative(root, target);
    if (!relative) return '.';
    if (relative.length > limit) return null;
    assertPreviewRelative(relative);
    return relative.split(path.sep).join('/');
  } catch {
    // A valid link may have an unavailable or non-displayable payload.
    return null;
  }
}

export function describePreviewLink(root, requested, excluded, limit) {
  if (!requested || requested.length > limit) throw fail('invalid_request');
  assertPreviewRelative(requested);
  if (path.sep === '/' && requested.includes('\\')) throw fail('unsafe_path');
  const abs = path.resolve(root, requested);
  if (!isInside(root, abs) || excluded(abs)) throw fail('unsafe_path');
  const parent = path.dirname(abs);
  assertPreviewPath(root, parent);
  const directory = fs.lstatSync(parent);
  const stat = fs.lstatSync(abs);
  if (!stat.isSymbolicLink()) return null;
  const target = displayTarget(root, abs, excluded, limit);
  assertPreviewPath(root, parent);
  const current = fs.lstatSync(abs);
  if (!sameStatIdentity(directory, fs.lstatSync(parent)) || !current.isSymbolicLink()
      || !sameFileIdentity(stat, current)) throw fail('file_changed');
  return { abs, stat, target };
}
