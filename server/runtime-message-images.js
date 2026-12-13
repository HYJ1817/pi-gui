/* Only native user ImageContent on this conversation's current branch may
 * authorize bytes. The renderer never submits a pathname or a file offset. */
import fs from 'node:fs';
import path from 'node:path';
import { sniffImageBytes } from '../lib/attachment-types.js';
import {
  MESSAGE_IMAGE_LIMIT, MESSAGE_IMAGE_EXTENSIONS, MESSAGE_IMAGE_PART_LIMIT,
  validImagePartIndex, validMessageImageDigest,
} from '../public/message-image-model.js';
import { runtimeImageDigest, MESSAGE_IMAGE_BASE64_LIMIT } from './message-image-references.js';

const MAX_NATIVE_SESSION_BYTES = 256 * 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024 * 1024;
const MAX_NATIVE_ENTRIES = 100_000;
const MAX_LIVE_DELTA_ENTRIES = 256;
const READ_CHUNK_BYTES = 256 * 1024;
const HEADER_PROBE_BYTES = 64 * 1024;
const INDEX_CACHE_LIMIT = 8;
const INDEX_CACHE_MAX_ENTRIES = 50_000;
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

function parseDeltaEntries(rawEntries, existingIds) {
  if (!Array.isArray(rawEntries) || rawEntries.length > MAX_LIVE_DELTA_ENTRIES) return null;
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

function isForwardAppendConsistent(delta2, previousLeafId, matchedMessageId) {
  if (delta2.leafId === previousLeafId) return delta2.list.length === 0;
  if (!validEntryId(delta2.leafId) || !delta2.list.length) return false;
  for (const entry of delta2.list) {
    if (entry.type === 'context_edit' && entry.targetId === matchedMessageId) return false;
  }
  const seen = new Set();
  let cursor = delta2.byId.get(delta2.leafId);
  if (!cursor) return false;
  while (cursor) {
    if (seen.has(cursor.id)) return false;
    seen.add(cursor.id);
    if (cursor.parentId === previousLeafId) return true;
    cursor = delta2.byId.get(cursor.parentId);
  }
  return false;
}

export function createRuntimeMessageImageReader({ registry, validateWorkspace, getClassicOwner }) {
  let reading = 0;
  // Strictly bounded metadata-only cache (tree topology + image digests/offsets).
  // Never retains raw image bytes or base64 strings.
  const indexCache = new Map();
  const inflightScans = new Map();
  let cachedTotalEntries = 0;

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
      if (inflightScans.has(inflightKey)) {
        await handle.close().catch(() => {});
        handle = null;
        return await inflightScans.get(inflightKey);
      }

      const scanPromise = (async () => {
        const entries = [];
        const byId = new Map();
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
        const result = {
          real,
          fileIdentity: fileIdentityOf(stat),
          stamp: beforeStamp,
          entries,
          byId,
          lastEntryId: entries.at(-1)?.id ?? null,
        };
        if (frozen) putCachedIndex(cacheKey, result);
        return result;
      })();

      inflightScans.set(inflightKey, scanPromise);
      try { return await scanPromise; }
      finally { inflightScans.delete(inflightKey); }
    } catch { return null; }
    finally { if (handle) await handle.close().catch(() => {}); }
  }

  async function readSingleEntryImage(real, file, expected, fileIdentity, matched, selector, { requireFrozen, expectedStamp }) {
    const source = matched.source;
    if (source.rawEntry) return decodeFromRawEntry(source.rawEntry, matched.messageId, selector, matched.partDigest);
    if (!Number.isSafeInteger(source.lineOffset) || source.lineOffset < 0
      || !Number.isSafeInteger(source.lineLength) || source.lineLength <= 0
      || source.lineLength > MAX_LINE_BYTES) return null;
    let handle;
    try {
      const beforeLstat = await fs.promises.lstat(real);
      if (!beforeLstat.isFile() || beforeLstat.isSymbolicLink() || beforeLstat.nlink !== 1) return null;
      handle = await fs.promises.open(real, OPEN_READ_FLAGS);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || !sameFile(stat, beforeLstat) || !sameFile(stat, fileIdentity)
        || (expected.sessionIdentity && !sameFile(stat, expected.sessionIdentity))
        || source.lineOffset + source.lineLength > stat.size) return null;
      if (requireFrozen && !sameStamp(expectedStamp, stampOf(stat))) return null;
      if (!await verifyHandleHeader(handle, expected)) return null;
      const rawLine = await readExact(handle, source.lineLength, source.lineOffset);
      if (!rawLine || !await verifyHandleHeader(handle, expected)) return null;
      const afterStat = await handle.stat();
      const namedLstat = await fs.promises.lstat(real);
      const stillReal = await fs.promises.realpath(file);
      if (!sameFile(stat, afterStat) || !sameFile(stat, namedLstat) || afterStat.nlink !== 1
        || namedLstat.isSymbolicLink() || pathKey(stillReal) !== pathKey(real)) return null;
      if (requireFrozen && (!sameStamp(expectedStamp, stampOf(afterStat)) || !sameStamp(expectedStamp, stampOf(namedLstat)))) return null;
      const parsed = JSON.parse(rawLine.toString('utf8'));
      if (parsed?.id !== source.id || parsed?.type !== source.type) return null;
      return decodeFromRawEntry(parsed, matched.messageId, selector, matched.partDigest);
    } catch { return null; }
    finally { if (handle) await handle.close().catch(() => {}); }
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
        const expectedFile = { sessionId, cwd: target.cwd, sessionIdentity: boundIdentity };
        const index = await scanNativeIndex(real, locator, expectedFile, { requireFrozen: false });
        if (!index || !index.lastEntryId) return null;
        resolvedFileIdentity = index.fileIdentity;
        if (!current()) return null;

        const rawDelta1 = await witness.readEntriesSince(index.lastEntryId);
        if (!rawDelta1 || !Object.hasOwn(rawDelta1, 'leafId')
          || (rawDelta1.leafId !== null && !validEntryId(rawDelta1.leafId)) || !current()) return null;
        const delta1 = parseDeltaEntries(rawDelta1.entries, index.byId);
        if (!delta1 || rawDelta1.leafId === null) return null;
        const lookup = id => delta1.byId.get(id) || index.byId.get(id) || null;
        const branchNodes = activeBranchFrom(lookup, rawDelta1.leafId);
        if (!branchNodes) return null;
        const matched = findTargetOnBranch(branchNodes, selector);
        if (!matched) return null;

        image = await readSingleEntryImage(real, locator, expectedFile, index.fileIdentity, matched, selector, {
          requireFrozen: false, expectedStamp: index.stamp,
        });
        if (!image || !current()) return null;

        const confirmSince = delta1.list.at(-1)?.id ?? index.lastEntryId;
        const rawDelta2 = await witness.readEntriesSince(confirmSince);
        if (!rawDelta2 || !Object.hasOwn(rawDelta2, 'leafId')
          || (rawDelta2.leafId !== null && !validEntryId(rawDelta2.leafId)) || !current()) return null;
        const existingAfterDelta1 = { has: id => index.byId.has(id) || delta1.byId.has(id) };
        const delta2 = parseDeltaEntries(rawDelta2.entries, existingAfterDelta1);
        if (!delta2 || !isForwardAppendConsistent({ ...delta2, leafId: rawDelta2.leafId }, rawDelta1.leafId, matched.messageId)) {
          return null;
        }
        const afterState = await witness.readState();
        if (!afterState || afterState.sessionId !== sessionId || typeof afterState.sessionFile !== 'string'
          || !afterState.sessionFile) return null;
        const afterReal = await fs.promises.realpath(afterState.sessionFile);
        if (pathKey(afterReal) !== pathKey(real)) return null;
        await validateWorkspace(target.locator);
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
        image = await readSingleEntryImage(real, boundLocator, expectedFile, index.fileIdentity, matched, selector, {
          requireFrozen: true, expectedStamp: index.stamp,
        });
        if (!image) return null;
        await validateWorkspace(target.locator);
      }
      // No additional await may intervene between the final identity check and the response.
      return current() ? image ?? null : null;
    } catch { return null; }
    finally { reading--; }
  };
}
