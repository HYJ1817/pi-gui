/* Attachment files keep their original paths for Pi history. Scoped draft
 * operations additionally require a durable, server-issued ownership receipt. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { extract, clampInline, maxBytes } from '../lib/extract.js';
import { canonicalPath, normalizeForCompare, realPathOrNull } from '../lib/safe-path.js';
import { nativeImageMime, sniffImageBytes } from '../lib/attachment-types.js';
import { json, readRawBody, parseJsonObject, sendRequestError } from './http-utils.js';

export function safeName(name) {
  const base = path.basename(String(name || 'file'));
  const cleaned = base.toWellFormed().replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').replace(/[ .]+$/, '');
  if (cleaned.length <= 120 && Buffer.byteLength(cleaned) <= 230) return cleaned || 'file';
  const extension = path.extname(cleaned);
  const suffix = Buffer.byteLength(extension) <= 32 ? extension : '';
  const stem = suffix ? cleaned.slice(0, -suffix.length) : cleaned;
  // The flat layout reserves 25 bytes for the random prefix and separator.
  let stored = '';
  let bytes = Buffer.byteLength(suffix);
  for (const character of stem) {
    const next = bytes + Buffer.byteLength(character);
    if (stored.length + character.length + suffix.length > 120 || next > 230) break;
    stored += character;
    bytes = next;
  }
  return (stored.replace(/[ .]+$/, '') || 'file') + suffix;
}

// Draft uploads need an existing workspace but no live Pi owner. Resolve only
// registry-held identities; client paths and Classic focus confer no authority.
export function createUploadConversationGuard({ registry, withWorkspace }) {
  return async raw => {
    try {
      if (typeof raw !== 'string') return false;
      const scope = JSON.parse(raw);
      if (typeof scope?.conversationId !== 'string' || !scope.conversationId
        || typeof scope.workspaceId !== 'string' || !scope.workspaceId
        || typeof scope.workspaceEpoch !== 'string' || !scope.workspaceEpoch
        || Object.keys(scope).length !== 3) return false;
      const matches = identity => identity?.id === scope.workspaceId && identity.epoch === scope.workspaceEpoch;
      const identity = registry.workspaceIdentityOf(scope.conversationId);
      if (!matches(identity)) return false;
      return await withWorkspace(identity, () => {
        const resolved = registry.workspaceIdentityOf(scope.conversationId);
        return matches(resolved) ? { conversationId: scope.conversationId, workspaceId: resolved.id, workspaceEpoch: resolved.epoch } : false;
      });
    } catch { return false; }
  };
}

const SERVER_ID = /^[a-f0-9]{24}_[^\x00-\x1f<>:"/\\|?*]{1,120}$/u;
const validId = id => typeof id === 'string' && SERVER_ID.test(id) && !/[. ]$/.test(id);
const samePath = (a, b) => Boolean(a && b && normalizeForCompare(a) === normalizeForCompare(b));
const receiptLimit = 16 * 1024;
// The composer requests bounded batches. Reject oversized direct requests
// explicitly before buffering a large aggregate of extracted text.
const rehydrateSuccessBudget = 12 * 1024 * 1024;
const stale = res => json(res, 409, { ok: false, code: 'stale_workspace', error: '附件所属工作区已变化，请刷新后重试。' });
const unavailable = res => json(res, 404, { ok: false, code: 'upload_unavailable', error: '此会话无法访问该附件，请重新添加。' });
const invalidId = res => json(res, 400, { ok: false, error: '附件标识不正确。' });

function sameOwner(a, b) {
  return Boolean(a && b && a.conversationId === b.conversationId
    && a.workspaceId === b.workspaceId && a.workspaceEpoch === b.workspaceEpoch);
}

async function authority(current) {
  try { return await current?.() || null; } catch { return null; }
}

function openRegular(filePath, limit) {
  const before = fs.lstatSync(filePath);
  if (!before.isFile() || before.size > limit || !samePath(realPathOrNull(filePath), filePath)) throw Error('upload_unavailable');
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > limit
      || !samePath(realPathOrNull(filePath), filePath)) throw Error('upload_unavailable');
    return { fd, stat };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

function imageMime(fd) {
  const head = Buffer.alloc(36);
  const read = fs.readSync(fd, head, 0, head.length, 0);
  return sniffImageBytes(head.subarray(0, read));
}

function inlineText(payload, result) {
  const { text, truncated } = clampInline(result.text);
  Object.assign(payload, { chars: result.text.length, truncated, text, preview: result.text.slice(0, 160).replace(/\s+/g, ' ') });
}

export function createUploads({ dataDir }) {
  const uploadDir = path.join(canonicalPath(dataDir), '.uploads');
  const activeReads = new Map();

  function checkDirectory() {
    if (!fs.lstatSync(uploadDir).isDirectory() || !samePath(realPathOrNull(uploadDir), uploadDir)) throw Error('upload_unavailable');
  }

  const receiptFile = id => path.join(uploadDir, '.owner-' + createHash('sha256').update(id).digest('hex') + '.json');

  function loadReceipt(id, scope) {
    checkDirectory();
    const { fd } = openRegular(receiptFile(id), receiptLimit);
    try {
      const r = JSON.parse(fs.readFileSync(fd, 'utf8'));
      if (!scope || r.version !== 1 || r.id !== id || !sameOwner(r.owner, scope)
        || typeof r.name !== 'string' || !r.name || !Number.isSafeInteger(r.size) || r.size <= 0 || r.size > maxBytes()
        || !['image', 'text', 'binary'].includes(r.kind)) throw Error('upload_unavailable');
      return r;
    } finally { fs.closeSync(fd); }
  }

  function openContent(id, receipt) {
    const filePath = path.join(uploadDir, id);
    const { fd, stat } = openRegular(filePath, maxBytes());
    try {
      if (stat.size !== receipt.size || (receipt.kind === 'image' && imageMime(fd) !== receipt.mimeType)) throw Error('upload_unavailable');
      return { fd, filePath };
    } catch (error) {
      fs.closeSync(fd);
      throw error;
    }
  }

  function writeReceipt(scope, payload) {
    const { id, name, size, kind, mimeType, error } = payload;
    const target = receiptFile(id);
    const tmp = path.join(uploadDir, '.owner-' + randomBytes(12).toString('hex') + '.tmp');
    checkDirectory();
    if (fs.existsSync(target)) throw Error('upload_unavailable');
    try {
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, id, owner: scope, name, size, kind, mimeType, error }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, target);
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* already committed or absent */ }
    }
  }

  function writeBytes(name, bytes) {
    fs.mkdirSync(uploadDir, { recursive: true });
    checkDirectory();
    for (let attempt = 0; attempt < 5; attempt++) {
      const id = randomBytes(12).toString('hex') + '_' + name;
      const filePath = path.join(uploadDir, id);
      try {
        fs.writeFileSync(filePath, bytes, { flag: 'wx', mode: 0o600 });
        return { id, filePath };
      } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    throw Error('upload_unavailable');
  }

  async function handle(req, res, url, { current = null } = {}) {
    const rawName = url.searchParams.get('name') || 'file';
    // Keep the displayed name independently of the byte-bounded disk component.
    const name = (path.win32.basename(rawName).replace(/[\x00-\x1f]/g, '_').slice(0, 1024).toWellFormed() || 'file');
    const scope = await authority(current);
    if (current && !scope) return stale(res);

    let stored = null;
    let committed = false;
    try {
      let bytes;
      try { bytes = await readRawBody(req, maxBytes()); }
      catch (error) {
        if (sendRequestError(res, error)) return;
        return json(res, 400, { ok: false, error: '请求体读取失败。' });
      }
      if (!bytes.length) return json(res, 400, { ok: false, error: '文件内容为空。' });
      if (current && !sameOwner(await authority(current), scope)) return stale(res);
      if (res.destroyed) return;

      const mimeType = sniffImageBytes(bytes.subarray(0, 36));
      stored = writeBytes(safeName(name), bytes);
      const payload = { ok: true, id: stored.id, name, size: bytes.length, path: stored.filePath, kind: 'binary', pages: null, note: '' };
      bytes = null;
      if (mimeType) {
        payload.kind = 'image';
        payload.mimeType = mimeType;
      } else if (nativeImageMime(name)) {
        payload.error = '文件内容与图片格式不符，将作为文件引用附加。';
      } else {
        try {
          const result = await extract(stored.filePath, name);
          Object.assign(payload, { kind: result.kind, pages: result.pages ?? null, note: result.note || '' });
          if (result.kind === 'text') inlineText(payload, result);
        } catch {
          payload.error = '无法提取文本，将作为文件引用附加。';
        }
      }

      if (current) {
        if (!sameOwner(await authority(current), scope)) return stale(res);
        if (res.destroyed) return;
        writeReceipt(scope, payload);
      }
      committed = true;
      return json(res, 200, payload);
    } catch {
      if (!res.destroyed) return json(res, 500, { ok: false, code: 'upload_failed', error: '无法保存附件，请重试。' });
    } finally {
      if (stored && !committed) {
        try { fs.unlinkSync(stored.filePath); } catch { /* no receipt was issued */ }
      }
    }
  }

  async function rehydrate(req, res, _url, { current } = {}) {
    let body;
    try { body = parseJsonObject(await readRawBody(req, 1024 * 1024), { allowEmpty: false }); }
    catch (error) {
      if (sendRequestError(res, error)) return;
      return json(res, 400, { ok: false, error: '请求格式不正确。' });
    }
    const items = body?.items;
    if (!Array.isArray(items) || !items.length || items.some(item => !validId(item?.serverId))) return invalidId(res);
    const ids = new Set(items.map(item => item.serverId));
    if (ids.size !== items.length) return json(res, 400, { ok: false, code: 'duplicate_upload', error: '附件标识不能重复。' });
    const scope = await authority(current);
    if (!scope) return stale(res);

    const results = [];
    let successBytes = 0;
    for (const serverId of ids) {
      if (res.destroyed) return;
      let receipt, opened;
      try {
        receipt = loadReceipt(serverId, scope);
        opened = openContent(serverId, receipt);
      } catch {
        results.push({ serverId, ok: false, code: 'upload_unavailable' });
        continue;
      }
      try {
        const { name, size, kind, mimeType, error } = receipt;
        const payload = { serverId, id: serverId, ok: true, name, size, kind, path: opened.filePath, pages: null, note: '' };
        if (mimeType) payload.mimeType = mimeType;
        if (error) payload.error = error;
        if (kind === 'text') {
          const result = await extract(opened.filePath, name, { fd: opened.fd });
          if (result.kind !== kind) throw Error('rehydrate_failed');
          Object.assign(payload, { pages: result.pages ?? null, note: result.note || '' });
          inlineText(payload, result);
        }
        successBytes += Buffer.byteLength(JSON.stringify(payload));
        if (successBytes > rehydrateSuccessBudget) {
          return json(res, 413, { ok: false, code: 'upload_batch_too_large', error: '单次恢复的数据过大，请分批重试。' });
        }
        results.push(payload);
      } catch {
        results.push({ serverId, ok: false, code: 'rehydrate_failed' });
      } finally { fs.closeSync(opened.fd); }
    }

    if (!sameOwner(await authority(current), scope)) return stale(res);
    if (res.destroyed) return;
    // An explicit removal during extraction also revokes this in-flight reply.
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      if (!result.ok) continue;
      try { loadReceipt(result.serverId, scope); }
      catch { results[i] = { serverId: result.serverId, ok: false, code: 'upload_unavailable' }; }
    }
    return json(res, 200, { ok: true, results });
  }

  async function content(_req, res, url, { current } = {}) {
    const id = url.searchParams.get('serverId');
    if (!validId(id)) return invalidId(res);
    const scope = await authority(current);
    if (!scope) return stale(res);
    if (res.destroyed) return;

    let receipt, opened;
    try {
      receipt = loadReceipt(id, scope);
      opened = openContent(id, receipt);
    } catch { return unavailable(res); }

    const stream = fs.createReadStream(opened.filePath, { fd: opened.fd, start: 0, end: receipt.size - 1 });
    let reads = activeReads.get(id);
    if (!reads) activeReads.set(id, reads = new Set());
    reads.add(stream);
    stream.once('close', () => {
      reads.delete(stream);
      if (!reads.size) activeReads.delete(id);
    });
    stream.once('error', () => res.destroy());
    res.once('close', () => stream.destroy());
    res.writeHead(200, {
      'Content-Type': receipt.kind === 'image' ? receipt.mimeType : 'application/octet-stream',
      'Content-Length': receipt.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    stream.pipe(res);
  }

  async function remove(_req, res, url, { current } = {}) {
    const id = url.searchParams.get('serverId');
    if (!validId(id)) return invalidId(res);
    const scope = await authority(current);
    if (!scope) return stale(res);
    if (res.destroyed) return;
    try { loadReceipt(id, scope); } catch { return unavailable(res); }
    try {
      // Only revoke the draft capability. Pi history (including copied and
      // forked entries) can already contain the original local file path.
      fs.unlinkSync(receiptFile(id));
      for (const stream of activeReads.get(id) || []) stream.destroy(Error('upload_unavailable'));
    } catch { return json(res, 500, { ok: false, code: 'upload_remove_failed', error: '无法移除附件，请重试。' }); }
    return json(res, 200, { ok: true });
  }

  return { handle, rehydrate, content, remove, uploadDir, safeName };
}
