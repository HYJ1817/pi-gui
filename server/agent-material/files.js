import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { passesMaterialScreen } from '../../lib/agent-material-screen.js';
import { assertPreviewPath, assertPreviewRelative, openPreviewReader, PREVIEW_CHUNK_BYTES } from '../../lib/file-preview-reader.js';
import { isInside, normalizeForCompare, realPathOrNull } from '../../lib/safe-path.js';

export const FILE_LIMIT = 256 * 1024;
export const hash = input => createHash('sha256').update(input).digest('hex');
export const stamp = data => hash(JSON.stringify(data));
export class MaterialError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function requireFact(condition, code = 'invalid_selection') {
  if (!condition) throw new MaterialError(code);
}

const privateName = /^(?:\.env(?:[._-].*)?|\.ssh|\.aws|\.azure|\.gnupg|\.docker|\.kube|\.config|\.pi(?:-gui)?|\.codex|\.claude|\.npmrc|\.yarnrc(?:\.yml)?|\.pypirc|\.netrc|_netrc|\.git(?:config|-credentials|modules|attributes)?|\.husky|node_modules|\.?credentials?(?:[._-].*)?|\.?secrets?(?:[._-].*)?|\.?tokens?(?:[._-].*)?|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|known_hosts|authorized_keys|\.bash_history|\.zsh_history|\.gitcookies|\.htpasswd|kubeconfig|\.pgpass)$/iu;
const privateSuffix = /(?:\.(?:pem|key|pfx|p12|jks|kdbx?|keystore|ppk|der|crt|cer|db|sqlite3?|log|env|tfstate|ovpn)|(?:^|[._-])(?:secrets?|credentials?|private[_-]?key|service[_-]?account)(?:[._-].*)?)$/iu;
const binarySuffix = /\.(?:exe|dll|so|dylib|wasm|bin|zip|7z|rar|tar|gz|pdf|png|jpe?g|gif|webp|ico|woff2?|ttf|mp[34]|mov|avi|docx?|xlsx?|pptx?)$/iu;

export function screen(text) {
  requireFact(passesMaterialScreen(text), 'secret');
}

export function safeName(name) {
  try { assertPreviewRelative(name); } catch { throw new MaterialError('unsafe_path'); }
  requireFact(name.length <= 320 && !name.includes('\\') && name === name.normalize('NFC')
    && !/[\u0080-\u009f\u202a-\u202e\u2066-\u2069\ufffd\ud800-\udfff]/u.test(name), 'unsafe_path');
  const parts = name.split('/');
  requireFact(parts.length <= 32, 'unsafe_path');
  for (const part of parts) {
    requireFact(part.trim() === part && !/~[0-9]+(?:\.|$)/.test(part)
      && !/^(?:conin\$|conout\$|(?:com|lpt)[¹²³])(?:\.|$)/iu.test(part), 'unsafe_path');
    requireFact(!privateName.test(part) && !privateSuffix.test(part)
      && !/^\.(?:env|npmrc|netrc|git-credentials|htpasswd)(?:\b|_)/i.test(part)
      && !/^(?:passwords?|\.?(?:bash|zsh|fish)_history|\.?(?:gcloud|kubernetes)|\.vault|\.saaspass)(?:[._-]|$)/i.test(part), 'sensitive_path');
  }
  requireFact(!binarySuffix.test(name), 'binary');
  screen(name);
  return name;
}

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
