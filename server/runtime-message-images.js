/* Only native user ImageContent on this conversation's current branch may
 * authorize bytes. The renderer never submits a pathname or a file offset. */
import fs from 'node:fs';
import path from 'node:path';
import { sniffImageBytes } from '../lib/attachment-types.js';
import {
  MESSAGE_IMAGE_LIMIT, MESSAGE_IMAGE_EXTENSIONS, MESSAGE_IMAGE_PART_LIMIT,
  validImagePartIndex, validMessageImageDigest,
} from '../lib/message-image-model.js';
import { runtimeImageDigest, MESSAGE_IMAGE_BASE64_LIMIT } from './message-image-references.js';

const MAX_NATIVE_SESSION_BYTES = 256 * 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024 * 1024;
const MAX_NATIVE_ENTRIES = 100_000;
const MAX_LIVE_DELTA_ENTRIES = 256;
export const MAX_LIVE_DELTA_BYTES = 16 * 1024 * 1024;
const SAFE_SMALL_SESSION_BYTES = 4 * 1024 * 1024;
const READ_CHUNK_BYTES = 256 * 1024;
const HEADER_PROBE_BYTES = 64 * 1024;
const INDEX_CACHE_LIMIT = 8;
const INDEX_CACHE_MAX_ENTRIES = 50_000;
const LIVE_LEDGER_LIMIT = 16;
const OPEN_READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);

const pathKey = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const isObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const same = (left, right) => Boolean(left && right && Object.keys(left).length === Object.keys(right).length
  && Object.keys(left).every(key => Object.hasOwn(right, key) && left[key] === right[key]));
const sameFile = (left, right) => Boolean(left && right
  && left.dev === right.dev && left.ino === right.ino && left.birthtimeMs === right.birthtimeMs);
const fileIdentityOf = stat => ({ dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs });
const stampOf = stat => [stat.dev, stat.ino, stat.birthtimeMs, stat.size, stat.mtimeMs, stat.ctimeMs];
const sameStamp = (left, right) => Boolean(left && right && left.length === right.length
  && left.every((value, index) => value === right[index]));
const targetIdentity = target => target && JSON.stringify([target.sessionId, target.sessionLocator,
  target.sessionIdentity, target.cwd, target.locator]);
const targetBaseIdentity = target => target && JSON.stringify([target.sessionId, target.cwd, target.locator]);
const identityPart = value => typeof value === 'string' && /^[\w.:-]{1,160}$/.test(value);
const validEntryId = value => typeof value === 'string' && value.length > 0 && value.length <= 160;

function decodeImage(part) {
  if (!isObject(part) || part.type !== 'image') return null;
  const data = part.data;
  if (typeof data !== 'string' || !data.length || data.length > MESSAGE_IMAGE_BASE64_LIMIT || data.length % 4
    || !Object.hasOwn(MESSAGE_IMAGE_EXTENSIONS, part.mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MESSAGE_IMAGE_LIMIT || sniffImageBytes(bytes) !== part.mimeType) return null;
  return { bytes, mimeType: part.mimeType };
}

function extractImageMeta(content) {
  if (!Array.isArray(content)) return null;
  const images = [];
  const limit = Math.min(content.length, MESSAGE_IMAGE_PART_LIMIT);
  for (let index = 0; index < limit; index++) {
    const digest = runtimeImageDigest(content[index]);
    if (digest) images.push({ index, digest });
  }
  return images.length ? images : null;
}

function summarizeEntry(entry, lineOffset = null, lineLength = null, retainRaw = false) {
  if (!isObject(entry) || !validEntryId(entry.id)
    || !(entry.parentId === null || validEntryId(entry.parentId))) return null;
  const meta = { id: entry.id, parentId: entry.parentId, type: entry.type };
  if (entry.type === 'context_edit') {
    if (typeof entry.targetId !== 'string' || !entry.targetId) return null;
    if (entry.replacement !== null && (!isObject(entry.replacement) || !Object.hasOwn(entry.replacement, 'content'))) return null;
    meta.targetId = entry.targetId;
    meta.deleted = entry.replacement === null;
    if (!meta.deleted) {
      const images = extractImageMeta(entry.replacement.content);
      if (images) {
        meta.images = images;
        if (retainRaw) meta.rawEntry = entry;
        else { meta.lineOffset = lineOffset; meta.lineLength = lineLength; }
      }
    }
    return meta;
  }
  if (entry.type === 'message' && entry.message?.role === 'user') {
    meta.role = 'user';
    const images = extractImageMeta(entry.message.content);
    if (images) {
      meta.images = images;
      if (retainRaw) meta.rawEntry = entry;
      else { meta.lineOffset = lineOffset; meta.lineLength = lineLength; }
    }
  }
  return meta;
}

function validateSessionHeader(header, expected) {
  return Boolean(isObject(header) && header.type === 'session' && header.version === 3
    && typeof header.id === 'string' && header.id === expected.sessionId
    && typeof header.cwd === 'string' && typeof expected.cwd === 'string'
    && pathKey(header.cwd) === pathKey(expected.cwd));
}

async function verifyHandleHeader(handle, expected) {
  const stat = await handle.stat();
  if (!stat.isFile() || stat.size <= 0) return false;
  const probeLen = Math.min(stat.size, HEADER_PROBE_BYTES);
  const buf = Buffer.allocUnsafe(probeLen);
  const { bytesRead } = await handle.read(buf, 0, probeLen, 0);
  if (bytesRead <= 0) return false;
  const newline = buf.indexOf(0x0a);
  const lineEnd = newline >= 0 && newline < bytesRead ? newline : bytesRead;
  const trimmedEnd = lineEnd > 0 && buf[lineEnd - 1] === 0x0d ? lineEnd - 1 : lineEnd;
  try {
    return validateSessionHeader(JSON.parse(buf.subarray(0, trimmedEnd).toString('utf8')), expected);
  } catch { return false; }
}

async function readExact(handle, length, offset) {
  const out = Buffer.allocUnsafe(length);
  let readTotal = 0;
  while (readTotal < length) {
    const { bytesRead } = await handle.read(out, readTotal, length - readTotal, offset + readTotal);
    if (bytesRead <= 0) return null;
    readTotal += bytesRead;
  }
  return out;
}

function activeBranchFrom(lookup, leafId) {
  if (leafId === null || leafId === undefined) return [];
  if (!validEntryId(leafId)) return null;
  const pathNodes = [];
  const seen = new Set();
  let current = lookup(leafId);
  if (!current) return null;
  while (current) {
    if (seen.has(current.id)) return null;
    seen.add(current.id);
    pathNodes.push(current);
    if (current.parentId === null || current.parentId === undefined) break;
    current = lookup(current.parentId);
    if (!current) return null;
  }
  return pathNodes.reverse();
}

function findTargetOnBranch(branchNodes, selector) {
  const edits = new Map();
  for (const node of branchNodes) {
    if (node.type === 'context_edit') edits.set(node.targetId, node);
  }
  for (let offset = branchNodes.length - 1; offset >= 0; offset--) {
    const node = branchNodes[offset];
    if (node.type !== 'message' || node.role !== 'user') continue;
    if (selector.messageId && node.id !== selector.messageId) continue;
    const edit = edits.get(node.id);
    if (edit?.deleted) continue;
    const source = edit ?? node;
    if (!source.images) continue;
    const partMeta = source.images.find(item => item.index === selector.index);
    if (!partMeta) continue;
    if (selector.digest && partMeta.digest !== selector.digest) continue;
    return { messageId: node.id, partDigest: partMeta.digest, source };
  }
  return null;
}

function decodeFromRawEntry(entry, messageId, selector, expectedDigest = null) {
  if (!isObject(entry)) return null;
  let content;
  if (entry.type === 'context_edit') {
    if (entry.targetId !== messageId || !isObject(entry.replacement)) return null;
    content = entry.replacement.content;
  } else if (entry.type === 'message' && entry.message?.role === 'user') {
    if (entry.id !== messageId) return null;
    content = entry.message.content;
  } else return null;
  if (!Array.isArray(content)) return null;
  const part = content[selector.index];
  if (!isObject(part) || part.type !== 'image') return null;
  const digest = runtimeImageDigest(part);
  if (!digest) return null;
  if (selector.digest && digest !== selector.digest) return null;
  if (expectedDigest && digest !== expectedDigest) return null;
  return decodeImage(part);
}

export function verifyFrozenFileStampSync(real, file, expectedFile, expectedIdentity, expectedStamp) {
  try {
    if (pathKey(fs.realpathSync(file)) !== pathKey(real)) return false;
    const st = fs.lstatSync(real);
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) return false;
    if (expectedIdentity && !sameFile(st, expectedIdentity)) return false;
    if (expectedFile?.sessionIdentity && !sameFile(st, expectedFile.sessionIdentity)) return false;
    return sameStamp(stampOf(st), expectedStamp);
  } catch { return false; }
}

async function streamSessionFile(real, file, expected, { requireFrozen }) {
  let handle;
  try {
    const beforeLstat = await fs.promises.lstat(real);
    if (!beforeLstat.isFile() || beforeLstat.isSymbolicLink() || beforeLstat.nlink !== 1) return null;
    handle = await fs.promises.open(real, OPEN_READ_FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !sameFile(stat, beforeLstat)
      || (expected.sessionIdentity && !sameFile(stat, expected.sessionIdentity))
      || stat.size <= 0 || stat.size > MAX_NATIVE_SESSION_BYTES) return null;
    const beforeStamp = stampOf(stat);
    const entries = [];
    const byId = new Map();
    const offsetsById = new Map();
    let headerValidated = false;
    let offset = 0;
    let lineStart = 0;
    let pendingParts = [];
    let pendingBytes = 0;
    const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);

    const consumeLine = (lineBuf, startOffset) => {
      let end = lineBuf.length;
      if (end > 0 && lineBuf[end - 1] === 0x0d) end--;
      if (!headerValidated) {
        const header = JSON.parse(lineBuf.subarray(0, end).toString('utf8'));
        if (!validateSessionHeader(header, expected)) return false;
        headerValidated = true;
        return true;
      }
      if (end === 0) return true;
      const text = lineBuf.subarray(0, end).toString('utf8');
      if (!text.trim()) return true;
      if (entries.length >= MAX_NATIVE_ENTRIES) return false;
      const parsed = JSON.parse(text);
      const meta = summarizeEntry(parsed, startOffset, end, false);
      if (!meta || byId.has(meta.id)) return false;
      entries.push(meta);
      byId.set(meta.id, meta);
      if (meta.images) offsetsById.set(meta.id, { lineOffset: startOffset, lineLength: end });
      return true;
    };

    while (offset < stat.size) {
      const toRead = Math.min(READ_CHUNK_BYTES, stat.size - offset);
      const { bytesRead } = await handle.read(chunk, 0, toRead, offset);
      if (bytesRead <= 0) return null;
      let cursor = 0;
      while (cursor < bytesRead) {
        const nl = chunk.indexOf(0x0a, cursor);
        if (nl >= 0 && nl < bytesRead) {
          const segLen = nl - cursor;
          if (pendingBytes + segLen > MAX_LINE_BYTES) return null;
          const lineBuf = pendingParts.length
            ? Buffer.concat([...pendingParts, chunk.subarray(cursor, nl)], pendingBytes + segLen)
            : chunk.subarray(cursor, nl);
          if (!consumeLine(lineBuf, lineStart)) return null;
          pendingParts = [];
          pendingBytes = 0;
          lineStart = offset + nl + 1;
          cursor = nl + 1;
        } else {
          const tail = Buffer.from(chunk.subarray(cursor, bytesRead));
          if (pendingBytes + tail.length > MAX_LINE_BYTES) return null;
          pendingParts.push(tail);
          pendingBytes += tail.length;
          cursor = bytesRead;
        }
      }
      offset += bytesRead;
    }
    if (pendingBytes > 0) {
      const lineBuf = pendingParts.length === 1 ? pendingParts[0] : Buffer.concat(pendingParts, pendingBytes);
      if (!consumeLine(lineBuf, lineStart)) return null;
    }
    if (!headerValidated || !await verifyHandleHeader(handle, expected)) return null;
    const afterStat = await handle.stat();
    const namedLstat = await fs.promises.lstat(real);
    const stillReal = await fs.promises.realpath(file);
    if (!sameFile(stat, afterStat) || !sameFile(stat, namedLstat) || afterStat.nlink !== 1
      || namedLstat.isSymbolicLink() || pathKey(stillReal) !== pathKey(real)) return null;
    const frozen = sameStamp(beforeStamp, stampOf(afterStat)) && sameStamp(beforeStamp, stampOf(namedLstat));
    if (requireFrozen && !frozen) return null;
    if (!requireFrozen && afterStat.size < stat.size) return null;
    return {
      real,
      fileIdentity: fileIdentityOf(stat),
      stamp: beforeStamp,
      size: stat.size,
      frozen,
      entries,
      byId,
      offsetsById,
      lastEntryId: entries.at(-1)?.id ?? null,
    };
  } catch { return null; }
  finally { if (handle) await handle.close().catch(() => {}); }
}

/** Capture a frozen startup baseline for a resumed native session BEFORE Pi opens it.
 * Retains only tree topology, image SHA-256 digests and line offsets — zero image bytes. */
export async function captureNativeSessionBaseline(file, expected) {
  if (typeof file !== 'string' || !file || !expected?.sessionId || !expected?.cwd) return null;
  try {
    const real = await fs.promises.realpath(file);
    if (pathKey(real) !== pathKey(file)) return null;
    return await streamSessionFile(real, file, expected, { requireFrozen: true });
  } catch { return null; }
}

/** Map byte offsets ONLY for newly appended tail lines; never modifies ledger topology. */
async function indexAppendedLineOffsets(real, file, expected, fileIdentity, startOffset, ledgerById) {
  let handle;
  try {
    const beforeLstat = await fs.promises.lstat(real);
    if (!beforeLstat.isFile() || beforeLstat.isSymbolicLink() || beforeLstat.nlink !== 1) return null;
    handle = await fs.promises.open(real, OPEN_READ_FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !sameFile(stat, beforeLstat) || !sameFile(stat, fileIdentity)
      || (expected.sessionIdentity && !sameFile(stat, expected.sessionIdentity))
      || stat.size < startOffset || stat.size > MAX_NATIVE_SESSION_BYTES) return null;
    if (stat.size - startOffset > MAX_LIVE_DELTA_BYTES * 2) return null;
    if (!await verifyHandleHeader(handle, expected)) return null;
    let offset = startOffset;
    let lineStart = startOffset;
    let safeNextOffset = startOffset;
    let sawUnknown = false;
    let scannedLines = 0;
    let pendingParts = [];
    let pendingBytes = 0;
    const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    const found = new Map();
    const recordLine = (lineBuf, lineOffset, lineEndOffset) => {
      let end = lineBuf.length;
      if (end > 0 && lineBuf[end - 1] === 0x0d) end--;
      if (end === 0) { if (!sawUnknown) safeNextOffset = lineEndOffset; return true; }
      const text = lineBuf.subarray(0, end).toString('utf8');
      if (!text.trim()) { if (!sawUnknown) safeNextOffset = lineEndOffset; return true; }
      if (scannedLines >= MAX_NATIVE_ENTRIES) return false;
      scannedLines++;
      const parsed = JSON.parse(text);
      if (lineOffset === 0 && parsed?.type === 'session') {
        if (!validateSessionHeader(parsed, expected)) return false;
        if (!sawUnknown) safeNextOffset = lineEndOffset;
        return true;
      }
      if (!isObject(parsed) || !validEntryId(parsed.id)) return false;
      const known = ledgerById.get(parsed.id);
      if (known) {
        if (known.images && !found.has(parsed.id)) found.set(parsed.id, { lineOffset, lineLength: end });
        if (!sawUnknown) safeNextOffset = lineEndOffset;
      } else {
        sawUnknown = true;
      }
      return true;
    };
    while (offset < stat.size) {
      const toRead = Math.min(READ_CHUNK_BYTES, stat.size - offset);
      const { bytesRead } = await handle.read(chunk, 0, toRead, offset);
      if (bytesRead <= 0) return null;
      let cursor = 0;
      while (cursor < bytesRead) {
        const nl = chunk.indexOf(0x0a, cursor);
        if (nl >= 0 && nl < bytesRead) {
          const segLen = nl - cursor;
          if (pendingBytes + segLen > MAX_LINE_BYTES) return null;
          const lineBuf = pendingParts.length
            ? Buffer.concat([...pendingParts, chunk.subarray(cursor, nl)], pendingBytes + segLen)
            : chunk.subarray(cursor, nl);
          if (!recordLine(lineBuf, lineStart, offset + nl + 1)) return null;
          pendingParts = [];
          pendingBytes = 0;
          lineStart = offset + nl + 1;
          cursor = nl + 1;
        } else {
          const tail = Buffer.from(chunk.subarray(cursor, bytesRead));
          if (pendingBytes + tail.length > MAX_LINE_BYTES) return null;
          pendingParts.push(tail);
          pendingBytes += tail.length;
          cursor = bytesRead;
        }
      }
      offset += bytesRead;
    }
    if (pendingBytes > 0) {
      const lineBuf = pendingParts.length === 1 ? pendingParts[0] : Buffer.concat(pendingParts, pendingBytes);
      if (!recordLine(lineBuf, lineStart, stat.size)) return null;
    }
    if (!await verifyHandleHeader(handle, expected)) return null;
    const afterStat = await handle.stat();
    const namedLstat = await fs.promises.lstat(real);
    const stillReal = await fs.promises.realpath(file);
    if (!sameFile(stat, afterStat) || !sameFile(stat, namedLstat) || afterStat.nlink !== 1
      || afterStat.size < stat.size
      || namedLstat.isSymbolicLink() || pathKey(stillReal) !== pathKey(real)) return null;
    return { nextOffset: safeNextOffset, found };
  } catch { return null; }
  finally { if (handle) await handle.close().catch(() => {}); }
}

function parseDeltaEntries(rawEntries, existingIds, maxCount = MAX_LIVE_DELTA_ENTRIES) {
  if (!Array.isArray(rawEntries) || rawEntries.length > maxCount) return null;
  const list = [];
  const byId = new Map();
  for (const raw of rawEntries) {
    const meta = summarizeEntry(raw, null, null, true);
    if (!meta || existingIds.has(meta.id) || byId.has(meta.id)) return null;
    list.push(meta);
    byId.set(meta.id, meta);
  }
  return { list, byId };
}

function isForwardAppendConsistent(currentLeafId, previousLeafId, matchedMessageId, byId) {
  if (currentLeafId === previousLeafId) return byId.has(previousLeafId);
  if (!validEntryId(currentLeafId)) return false;
  const seen = new Set();
  let cursor = byId.get(currentLeafId);
  while (cursor) {
    if (seen.has(cursor.id)) return false;
    seen.add(cursor.id);
    if (cursor.type === 'context_edit' && cursor.targetId === matchedMessageId) return false;
    if (cursor.parentId === previousLeafId) return true;
    cursor = byId.get(cursor.parentId);
  }
  return false;
}

export function createRuntimeMessageImageReader({ registry, validateWorkspace, getClassicOwner }) {
  let reading = 0;
  // Strictly bounded metadata-only cache (tree topology + image digests/offsets).
  // Never retains raw image bytes or base64 strings.
  const indexCache = new Map();
  const inflightScans = new Map();
  const liveLedgers = new Map();
  const inflightInits = new Map();
  let cachedTotalEntries = 0;

  function getLiveLedger(key) {
    const hit = liveLedgers.get(key);
    if (!hit) return null;
    liveLedgers.delete(key);
    liveLedgers.set(key, hit);
    return hit;
  }
  function putLiveLedger(key, ledger) {
    if (liveLedgers.has(key)) liveLedgers.delete(key);
    while (liveLedgers.size >= LIVE_LEDGER_LIMIT) {
      const oldest = liveLedgers.keys().next().value;
      if (oldest === undefined) break;
      liveLedgers.delete(oldest);
    }
    liveLedgers.set(key, ledger);
  }

  function putCachedIndex(key, index) {
    if (index.entries.length > INDEX_CACHE_MAX_ENTRIES) return;
    const existing = indexCache.get(key);
    if (existing) {
      cachedTotalEntries -= existing.entries.length;
      indexCache.delete(key);
    }
    while (indexCache.size >= INDEX_CACHE_LIMIT || cachedTotalEntries + index.entries.length > INDEX_CACHE_MAX_ENTRIES) {
      const oldestKey = indexCache.keys().next().value;
      if (oldestKey === undefined) break;
      cachedTotalEntries -= indexCache.get(oldestKey).entries.length;
      indexCache.delete(oldestKey);
    }
    indexCache.set(key, index);
    cachedTotalEntries += index.entries.length;
  }

  function getCachedIndex(key) {
    const hit = indexCache.get(key);
    if (!hit) return null;
    indexCache.delete(key);
    indexCache.set(key, hit);
    return hit;
  }

  async function scanNativeIndex(real, file, expected, { requireFrozen }) {
    let handle;
    try {
      const beforeLstat = await fs.promises.lstat(real);
      if (!beforeLstat.isFile() || beforeLstat.isSymbolicLink() || beforeLstat.nlink !== 1) return null;
      handle = await fs.promises.open(real, OPEN_READ_FLAGS);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || !sameFile(stat, beforeLstat)
        || (expected.sessionIdentity && !sameFile(stat, expected.sessionIdentity))
        || stat.size <= 0 || stat.size > MAX_NATIVE_SESSION_BYTES) return null;
      const beforeStamp = stampOf(stat);
      const cacheKey = JSON.stringify([pathKey(real), ...beforeStamp, expected.sessionId, pathKey(expected.cwd)]);
      const inflightKey = `${requireFrozen ? 'F' : 'L'}:${cacheKey}`;
      const cached = getCachedIndex(cacheKey);
      if (cached) {
        if (!await verifyHandleHeader(handle, expected)) return null;
        const afterStat = await handle.stat();
        const namedLstat = await fs.promises.lstat(real);
        const stillReal = await fs.promises.realpath(file);
        if (!sameFile(stat, afterStat) || !sameFile(stat, namedLstat) || afterStat.nlink !== 1
          || namedLstat.isSymbolicLink() || pathKey(stillReal) !== pathKey(real)) return null;
        if (requireFrozen && (!sameStamp(beforeStamp, stampOf(afterStat)) || !sameStamp(beforeStamp, stampOf(namedLstat)))) return null;
        if (!requireFrozen && afterStat.size < stat.size) return null;
        return cached;
      }
      await handle.close().catch(() => {});
      handle = null;
      if (inflightScans.has(inflightKey)) {
        return await inflightScans.get(inflightKey);
      }

      const scanPromise = (async () => {
        const result = await streamSessionFile(real, file, expected, { requireFrozen });
        if (result?.frozen) {
          const key = JSON.stringify([pathKey(real), ...result.stamp, expected.sessionId, pathKey(expected.cwd)]);
          putCachedIndex(key, result);
        }
        return result;
      })();

      inflightScans.set(inflightKey, scanPromise);
      try { return await scanPromise; }
      finally { inflightScans.delete(inflightKey); }
    } catch { return null; }
    finally { if (handle) await handle.close().catch(() => {}); }
  }

  async function readSingleEntryImage(real, file, expected, fileIdentity, matched, location, selector, { requireFrozen, expectedStamp }) {
    const source = matched.source;
    if (!Number.isSafeInteger(location?.lineOffset) || location.lineOffset < 0
      || !Number.isSafeInteger(location?.lineLength) || location.lineLength <= 0
      || location.lineLength > MAX_LINE_BYTES) return null;
    let handle;
    try {
      const beforeLstat = await fs.promises.lstat(real);
      if (!beforeLstat.isFile() || beforeLstat.isSymbolicLink() || beforeLstat.nlink !== 1) return null;
      handle = await fs.promises.open(real, OPEN_READ_FLAGS);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || !sameFile(stat, beforeLstat) || !sameFile(stat, fileIdentity)
        || (expected.sessionIdentity && !sameFile(stat, expected.sessionIdentity))
        || location.lineOffset + location.lineLength > stat.size) return null;
      if (requireFrozen && !sameStamp(expectedStamp, stampOf(stat))) return null;
      if (!await verifyHandleHeader(handle, expected)) return null;
      const rawLine = await readExact(handle, location.lineLength, location.lineOffset);
      if (!rawLine || !await verifyHandleHeader(handle, expected)) return null;
      const afterStat = await handle.stat();
      const namedLstat = await fs.promises.lstat(real);
      const stillReal = await fs.promises.realpath(file);
      if (!sameFile(stat, afterStat) || !sameFile(stat, namedLstat) || afterStat.nlink !== 1
        || namedLstat.isSymbolicLink() || pathKey(stillReal) !== pathKey(real)) return null;
      if (requireFrozen && (!sameStamp(expectedStamp, stampOf(afterStat)) || !sameStamp(expectedStamp, stampOf(namedLstat)))) return null;
      const parsed = JSON.parse(rawLine.toString('utf8'));
      if (parsed?.id !== source.id || parsed?.type !== source.type || (parsed?.parentId ?? null) !== (source.parentId ?? null)) return null;
      return decodeFromRawEntry(parsed, matched.messageId, selector, matched.partDigest);
    } catch { return null; }
    finally { if (handle) await handle.close().catch(() => {}); }
  }

  function appendLedgerEntries(ledger, list) {
    if (ledger.entries.length + list.length > MAX_NATIVE_ENTRIES) return false;
    for (const meta of list) {
      const stripped = { ...meta };
      delete stripped.rawEntry;
      ledger.entries.push(stripped);
      ledger.byId.set(stripped.id, stripped);
    }
    if (list.length) {
      ledger.lastEntryId = list.at(-1).id;
      ledger.appendsObserved = true;
    }
    return true;
  }

  return async (scope, selector) => {
    if (!scope || !identityPart(scope.conversationId) || !identityPart(scope.sessionId)
      || !validImagePartIndex(selector?.index) || selector.messageId !== undefined && !identityPart(selector.messageId)
      || selector.digest !== undefined && !validMessageImageDigest(selector.digest)
      || !selector.messageId && !selector.digest) return null;
    if (reading >= 2) return { busy: true };
    reading++;
    try {
      const { conversationId, sessionId } = scope;
      const owner = registry.getOwner(conversationId), target = registry.historyTarget(conversationId);
      if (!target?.locator || target.restricted === true || target.sessionId !== sessionId) return null;
      const boundLocator = target.sessionLocator || null;
      const boundIdentity = target.sessionIdentity || null;
      const initialIdentity = targetIdentity(target);
      const initialBase = targetBaseIdentity(target);
      let resolvedReal = null;
      let resolvedFileIdentity = null;
      const current = () => {
        const latest = registry.historyTarget(conversationId);
        if (!latest || latest.restricted === true) return false;
        if (boundLocator) {
          if (targetIdentity(latest) !== initialIdentity) return false;
        } else {
          if (targetBaseIdentity(latest) !== initialBase) return false;
          if (latest.sessionLocator && resolvedReal && pathKey(latest.sessionLocator) !== pathKey(resolvedReal)) return false;
          if (latest.sessionIdentity && resolvedFileIdentity && !sameFile(latest.sessionIdentity, resolvedFileIdentity)) return false;
        }
        return owner
          ? registry.isExecutionBranchCurrent(owner, scope.branchEpoch)
          : !registry.getOwner(conversationId) && !registry.ownsNativeSession(sessionId) && getClassicOwner()?.sessionId !== sessionId;
      };
      if (owner ? !same(owner, scope.owner) || owner.sessionId !== sessionId
        || !Number.isSafeInteger(scope.branchEpoch) || scope.branchEpoch < 0
        : scope.owner !== undefined || scope.branchEpoch !== undefined || !boundIdentity || !boundLocator) return null;
      await validateWorkspace(target.locator);
      if (!current()) return null;

      let image = null;
      if (owner) {
        const witness = registry.liveBranchWitness?.(owner, scope.branchEpoch);
        if (!witness) return null;
        const beforeState = await witness.readState();
        if (!beforeState || beforeState.sessionId !== sessionId || typeof beforeState.sessionFile !== 'string'
          || !beforeState.sessionFile || !current()) return null;
        const locator = boundLocator || await witness.resolveLocator(beforeState);
        if (!locator || !current()) return null;
        const real = await fs.promises.realpath(locator);
        const stateReal = await fs.promises.realpath(beforeState.sessionFile);
        if (pathKey(real) !== pathKey(locator) || pathKey(stateReal) !== pathKey(real)) return null;
        resolvedReal = real;
        const fileStat = await fs.promises.lstat(real);
        if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.nlink !== 1
          || fileStat.size <= 0 || fileStat.size > MAX_NATIVE_SESSION_BYTES
          || (boundIdentity && !sameFile(fileStat, boundIdentity))) return null;
        resolvedFileIdentity = fileIdentityOf(fileStat);
        if (!current()) return null;
        const expectedFile = { sessionId, cwd: target.cwd, sessionIdentity: boundIdentity };
        const ledgerKey = JSON.stringify([owner.backendInstance, owner.runtimeId, owner.runtimeGeneration, sessionId]);
        while (inflightInits.has(ledgerKey)) {
          await inflightInits.get(ledgerKey).catch(() => {});
          if (!current()) return null;
        }
        let ledger = getLiveLedger(ledgerKey);
        if (ledger && (pathKey(ledger.real) !== pathKey(real) || !sameFile(ledger.fileIdentity, resolvedFileIdentity))) {
          liveLedgers.delete(ledgerKey);
          ledger = null;
        }
        const freshRawById = new Map();
        let liveLeafId = null;

        if (!ledger) {
          const baseline = witness.getBranchBaseline?.() || null;
          if (baseline && !baseline.empty && baseline.lastEntryId && baseline.real
            && pathKey(baseline.real) === pathKey(real) && sameFile(baseline.fileIdentity, resolvedFileIdentity)) {
            ledger = {
              real,
              fileIdentity: baseline.fileIdentity,
              baselineStamp: baseline.stamp,
              baselineLastEntryId: baseline.lastEntryId,
              diskOffset: baseline.size,
              lastIndexedOffset: baseline.size,
              entries: [...baseline.entries],
              byId: new Map(baseline.byId),
              offsetsById: new Map(baseline.offsetsById),
              lastEntryId: baseline.lastEntryId,
              appendsObserved: false,
              syncing: null,
              indexing: null,
            };
            putLiveLedger(ledgerKey, ledger);
          } else {
            // Without a pre-spawn frozen baseline, only a bounded small/fresh
            // session may initialize directly from Pi's live in-memory entries.
            const baselineEmpty = baseline?.empty === true
              || Boolean(baseline && !baseline.lastEntryId && baseline.real
                && pathKey(baseline.real) === pathKey(real)
                && sameFile(baseline.fileIdentity, resolvedFileIdentity));
            const initCap = baselineEmpty ? MAX_LIVE_DELTA_BYTES : SAFE_SMALL_SESSION_BYTES;
            if (typeof witness.readInitialEntries !== 'function') return null;
            const initPromise = (async () => {
              // Re-stat AFTER awaiting any prior inflight init so a concurrent
              // writer growing the file past initCap can never reuse a stale stat.
              const preStat = await fs.promises.lstat(real);
              if (!preStat.isFile() || preStat.isSymbolicLink() || preStat.nlink !== 1
                || !sameFile(preStat, resolvedFileIdentity)
                || preStat.size <= 0 || preStat.size > initCap) return null;
              const initial = await witness.readInitialEntries({ maxResponseBytes: MAX_LIVE_DELTA_BYTES });
              if (!initial || !Object.hasOwn(initial, 'leafId')
                || (initial.leafId !== null && !validEntryId(initial.leafId))) return null;
              const parsedInit = parseDeltaEntries(initial.entries, new Set(), MAX_NATIVE_ENTRIES);
              if (!parsedInit) return null;
              const created = {
                real,
                fileIdentity: resolvedFileIdentity,
                baselineStamp: null,
                baselineLastEntryId: null,
                diskOffset: preStat.size,
                lastIndexedOffset: 0,
                entries: [],
                byId: new Map(),
                offsetsById: new Map(),
                lastEntryId: null,
                appendsObserved: parsedInit.list.length > 0,
                syncing: null,
                indexing: null,
              };
              if (!appendLedgerEntries(created, parsedInit.list)) return null;
              if (created.lastEntryId) putLiveLedger(ledgerKey, created);
              return { ledger: created, parsedInit, leafId: initial.leafId };
            })();
            inflightInits.set(ledgerKey, initPromise);
            let initialized;
            try { initialized = await initPromise; }
            finally { inflightInits.delete(ledgerKey); }
            if (!initialized || !current()) return null;
            ledger = initialized.ledger;
            for (const meta of initialized.parsedInit.list) if (meta.rawEntry) freshRawById.set(meta.id, meta.rawEntry);
            liveLeafId = initialized.leafId;
          }
        }

        const syncLedger = async () => {
          if (!ledger.lastEntryId) return null;
          // Pre-request capability & delta byte budget gates: never risk sending
          // get_entries(since) to an upstream whose cursor support is unproven or
          // whose appended tail already exceeds the live delta budget.
          if (typeof witness.probeEntriesSince === 'function' && await witness.probeEntriesSince() !== true) return null;
          if (!current()) return null;
          while (ledger.syncing) {
            await ledger.syncing.catch(() => {});
            if (!current()) return null;
          }
          const syncPromise = (async () => {
            const preStat = await fs.promises.lstat(real);
            if (!preStat.isFile() || preStat.isSymbolicLink() || preStat.nlink !== 1
              || !sameFile(preStat, ledger.fileIdentity) || preStat.size < ledger.diskOffset
              || preStat.size - ledger.diskOffset > MAX_LIVE_DELTA_BYTES) return null;
            const rawDelta = await witness.readEntriesSince(ledger.lastEntryId, { maxResponseBytes: MAX_LIVE_DELTA_BYTES });
            if (!rawDelta || !Object.hasOwn(rawDelta, 'leafId')
              || (rawDelta.leafId !== null && !validEntryId(rawDelta.leafId))) return null;
            const delta = parseDeltaEntries(rawDelta.entries, ledger.byId);
            if (!delta) return null;
            if (delta.list.length === 0 && !ledger.appendsObserved && ledger.baselineStamp
              && !sameStamp(stampOf(preStat), ledger.baselineStamp)) return null;
            if (!appendLedgerEntries(ledger, delta.list)) return null;
            // Advance diskOffset only to pre-RPC preStat.size (true lower bound of synced bytes).
            if (preStat.size > ledger.diskOffset) ledger.diskOffset = preStat.size;
            return { delta, leafId: rawDelta.leafId };
          })();
          ledger.syncing = syncPromise;
          try { return await syncPromise; }
          finally { if (ledger.syncing === syncPromise) ledger.syncing = null; }
        };

        if (liveLeafId === null) {
          const syncResult = await syncLedger();
          if (!syncResult || !current()) return null;
          for (const meta of syncResult.delta.list) if (meta.rawEntry) freshRawById.set(meta.id, meta.rawEntry);
          liveLeafId = syncResult.leafId;
        }

        if (liveLeafId === null) return null;
        const branchNodes = activeBranchFrom(id => ledger.byId.get(id) || null, liveLeafId);
        if (!branchNodes) return null;
        const matched = findTargetOnBranch(branchNodes, selector);
        if (!matched) return null;

        if (freshRawById.has(matched.source.id)) {
          image = decodeFromRawEntry(freshRawById.get(matched.source.id), matched.messageId, selector, matched.partDigest);
        } else {
          let loc = ledger.offsetsById.get(matched.source.id) || null;
          if (!loc) {
            while (ledger.indexing) {
              await ledger.indexing.catch(() => {});
              if (!current()) return null;
            }
            loc = ledger.offsetsById.get(matched.source.id) || null;
            if (!loc) {
              const indexPromise = indexAppendedLineOffsets(real, locator, expectedFile, ledger.fileIdentity,
                ledger.lastIndexedOffset, ledger.byId);
              ledger.indexing = indexPromise;
              let indexed = null;
              try { indexed = await indexPromise; }
              finally { if (ledger.indexing === indexPromise) ledger.indexing = null; }
              if (!indexed || !current()) return null;
              for (const [entryId, entryLoc] of indexed.found) {
                if (!ledger.offsetsById.has(entryId)) ledger.offsetsById.set(entryId, entryLoc);
              }
              if (indexed.nextOffset > ledger.lastIndexedOffset) ledger.lastIndexedOffset = indexed.nextOffset;
              loc = ledger.offsetsById.get(matched.source.id) || null;
            }
          }
          if (!loc) return null;
          image = await readSingleEntryImage(real, locator, expectedFile, ledger.fileIdentity, matched, loc, selector, {
            requireFrozen: false, expectedStamp: null,
          });
        }
        if (!image || !current()) return null;

        await validateWorkspace(target.locator);
        if (!current()) return null;
        if (ledger.lastEntryId) {
          const confirm = await syncLedger();
          if (!confirm || !current()
            || !isForwardAppendConsistent(confirm.leafId, liveLeafId, matched.messageId, ledger.byId)) {
            return null;
          }
        }
        const afterState = await witness.readState();
        if (!afterState || afterState.sessionId !== sessionId || typeof afterState.sessionFile !== 'string'
          || !afterState.sessionFile) return null;
        const afterReal = await fs.promises.realpath(afterState.sessionFile);
        if (pathKey(afterReal) !== pathKey(real)) return null;
      } else {
        const real = await fs.promises.realpath(boundLocator);
        if (pathKey(real) !== pathKey(boundLocator)) return null;
        const expectedFile = { sessionId, cwd: target.cwd, sessionIdentity: boundIdentity };
        const index = await scanNativeIndex(real, boundLocator, expectedFile, { requireFrozen: true });
        if (!index || !index.lastEntryId || !current()) return null;
        const branchNodes = activeBranchFrom(id => index.byId.get(id) || null, index.lastEntryId);
        if (!branchNodes) return null;
        const matched = findTargetOnBranch(branchNodes, selector);
        if (!matched) return null;
        const loc = index.offsetsById.get(matched.source.id) || matched.source;
        image = await readSingleEntryImage(real, boundLocator, expectedFile, index.fileIdentity, matched, loc, selector, {
          requireFrozen: true, expectedStamp: index.stamp,
        });
        if (!image) return null;
        await validateWorkspace(target.locator);
        if (!verifyFrozenFileStampSync(real, boundLocator, expectedFile, index.fileIdentity, index.stamp)) return null;
      }
      // No additional await may intervene between the final identity check and the response.
      return current() ? image ?? null : null;
    } catch { return null; }
    finally { reading--; }
  };
}
