/* Backend-only durable evidence, not a renderer/extension file-reading API.
 *
 * Pi session-manager v3 writes one JSON object + LF per append. _buildIndex()
 * restores the leaf from the last non-header entry, NOT from a caller's live
 * leaf. A memory-only branch switch has no durable witness until another
 * entry is appended; Authority must compare this snapshot with the live path.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isSafeSessionId } from '../../lib/session-id.js';
import { readSessionText } from '../session-history.js';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const identityFields = ['dev', 'ino', 'birthtimeMs'];
const stableFields = [...identityFields, 'size', 'mtimeMs', 'ctimeMs'];
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const unavailable = () => Object.assign(Error('Native subagent history unavailable.'), { code: 'native_history_unavailable' });

function parseNativeText(text) {
  // A complete JSON value without its native append delimiter may still be an
  // interrupted write. Never skip bad/empty lines or silently take a prefix.
  if (!text.endsWith('\n')) throw unavailable();
  const lines = text.slice(0, -1).split('\n');
  const header = JSON.parse(lines[0]);
  if (!object(header) || header.type !== 'session' || header.version !== 3
    || !isSafeSessionId(header.id) || !timestamp(header.timestamp)
    || typeof header.cwd !== 'string' || !path.isAbsolute(header.cwd)) throw unavailable();
  if (lines.length > 100_001) throw unavailable();
  const entries = [], ids = new Set();
  for (let i = 1; i < lines.length; i++) {
    const entry = JSON.parse(lines[i]);
    if (!object(entry) || typeof entry.type !== 'string' || !entry.type || entry.type === 'session'
      || !isSafeSessionId(entry.id) || ids.has(entry.id) || !timestamp(entry.timestamp)
      || !Object.hasOwn(entry, 'parentId')
      || entry.parentId !== null && (!isSafeSessionId(entry.parentId) || !ids.has(entry.parentId))
      || entry.type === 'message' && (!object(entry.message) || typeof entry.message.role !== 'string'
        || !entry.message.role)) throw unavailable();
    // Parents must already exist in append order. This validates every branch,
    // including abandoned siblings, and rules out cycles/self/forward edges.
    ids.add(entry.id);
    entries.push(entry);
  }
  return { entries, leafId: entries.at(-1)?.id ?? null, headerLine: lines[0] };
}

/**
 * locator: private absolute file path resolved by the backend session scanner
 * or Registry.historyTarget(). target: its sessionId/cwd and optional pinned
 * sessionIdentity. Neither argument may be populated from an HTTP/Extension
 * path. Caller scope/epoch checks and live reconciliation belong to Authority.
 *
 * Returns raw native entries (no header), persisted leafId and an opaque file
 * identity. Native content stays private to Authority; do not log/project it.
 * Throws only native_history_unavailable, without filesystem/payload details.
 */
export function readSubagentNativeHistory(locator, target) {
  try {
    if (typeof locator !== 'string' || !path.isAbsolute(locator) || !object(target)
      || !isSafeSessionId(target.sessionId) || typeof target.cwd !== 'string' || !path.isAbsolute(target.cwd)) throw unavailable();
    for (const field of ['file', 'sessionLocator']) {
      if (target[field] != null && (typeof target[field] !== 'string' || key(target[field]) !== key(locator))) throw unavailable();
    }
    if (target.sessionIdentity != null && (!object(target.sessionIdentity)
      || identityFields.some(field => !Number.isFinite(target.sessionIdentity[field])))) throw unavailable();

    const before = fs.lstatSync(locator);
    if (!before.isFile() || before.isSymbolicLink()
      || identityFields.some(field => !Number.isFinite(before[field]))) throw unavailable();
    // A scanner may not have pinned an inode yet. Bind THIS independent stat
    // into the existing same-fd validator rather than reading under a weaker
    // expected target. A Registry proof, when present, must still match.
    const proof = Object.fromEntries(identityFields.map(field => [field, before[field]]));
    const expected = { sessionId: target.sessionId, cwd: target.cwd,
      sessionIdentity: target.sessionIdentity ?? proof };
    const read = readSessionText(locator, { expected, stable: true });
    const after = fs.lstatSync(locator);
    if (!read.ok || read.truncated || !after.isFile() || after.isSymbolicLink()
      || stableFields.some(field => before[field] !== after[field])
      || read.size !== before.size || Buffer.byteLength(read.text, 'utf8') !== read.size) throw unavailable();

    const { entries, leafId, headerLine } = parseNativeText(read.text);
    // Appends leave this identity unchanged; replacement files or header
    // rewrites do not. No path, raw header, content or caller-provided identity
    // string is exposed as the durable sourceIdentity.
    const identity = createHash('sha256').update(JSON.stringify([
      ...identityFields.map(field => before[field]), headerLine,
    ]), 'utf8').digest('hex');
    return { entries, leafId, identity };
  } catch {
    // In particular, do not attach the filesystem/JSON exception as cause.
    throw unavailable();
  }
}
