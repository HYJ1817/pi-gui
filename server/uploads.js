/* 附件上传。
 *
 * 上传走裸二进制（文件名放 query），省掉 multipart 解析 —— 见 http-utils.js
 * 的 readRawBody。
 *
 * 落盘位置由调用方传入（DATA_DIR 的唯一权威在 server.js），这里不自己算 ——
 * 否则打包形态一变（源码 / SEA / Electron），就有第二处需要跟着改。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { extract, clampInline, maxBytes } from '../lib/extract.js';
import { json, readRawBody } from './http-utils.js';

// 去掉路径分隔符和控制字符，避免文件名穿越目录
export function safeName(name) {
  const base = path.basename(String(name || 'file'));
  const cleaned = base.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^\.+/, '');
  return cleaned.slice(0, 120) || 'file';
}

// Draft uploads need an existing workspace, not a live Pi owner. Resolve only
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
      return await withWorkspace(identity, () => matches(registry.workspaceIdentityOf(scope.conversationId))) === true;
    } catch { return false; }
  };
}

/**
 * @param dataDir 数据目录（projects.json 与 .uploads 都在这里）
 */
export function createUploads({ dataDir }) {
  const UPLOAD_DIR = path.join(dataDir, '.uploads');

  async function handle(req, res, url, { current = null } = {}) {
    const rawName = url.searchParams.get('name') || 'file';
    // URLSearchParams has already decoded the query value, including literal %.
    const name = safeName(rawName);
    const stale = () => json(res, 409, { ok: false, code: 'stale_workspace', error: '附件所属会话已变化，请重新添加。' });
    const authorized = async () => {
      if (!current) return true;
      try { return await current() === true; } catch { return false; }
    };
    if (!await authorized()) return stale();

    return readRawBody(req, maxBytes())
      .then(async (buf) => {
        if (!buf.length) return json(res, 400, { ok: false, error: '文件内容为空' });
        if (!await authorized()) return stale();

        fs.mkdirSync(UPLOAD_DIR, { recursive: true });
        let stored, filePath;
        for (let attempt = 0; attempt < 5; attempt++) {
          // Match the former timestamp's 24-byte prefix: adding another UUID
          // would make previously valid multibyte filenames exceed NAME_MAX.
          stored = `${randomBytes(12).toString('hex')}_${name}`;
          filePath = path.join(UPLOAD_DIR, stored);
          try { fs.writeFileSync(filePath, buf, { flag: 'wx' }); break; }
          catch (err) {
            if (err.code !== 'EEXIST') throw err;
            filePath = null;
          }
        }
        if (!filePath) throw new Error('无法分配上传文件，请重试');

        let result;
        try {
          result = await extract(filePath, name);
        } catch (err) {
          return json(res, 200, {
            ok: true,
            id: stored,
            name,
            size: buf.length,
            path: filePath,
            kind: 'binary',
            error: err.message,
          });
        }

        const payload = {
          ok: true,
          id: stored,
          name,
          size: buf.length,
          path: filePath,
          kind: result.kind,
          pages: result.pages ?? null,
          note: result.note || '',
        };

        if (result.kind === 'text') {
          const { text, truncated } = clampInline(result.text);
          payload.chars = result.text.length;
          payload.truncated = truncated;
          payload.text = text;
          payload.preview = result.text.slice(0, 160).replace(/\s+/g, ' ');
        }

        return json(res, 200, payload);
      })
      .catch((err) => json(res, 400, { ok: false, error: String(err.message) }));
  }

  /* P2 附件草稿恢复：已上传附件的**服务端重取**。上传时文件已落盘并经过同一
   * 会话守卫；重启后前端只持有元数据（serverId），正文/图片字节从这里按同一
   * 授权重取 —— 不把附件字节塞进 localStorage（它有配额，也不是凭据级存储）。
   *
   * 安全边界与上传一致：scope 由 createUploadConversationGuard 证明；
   * serverId 只能选 .uploads 内部本进程写出的文件名（safeName + 无分隔符），
   * 不能穿越到任意路径。展示名从文件名后缀取回，客户端给的 name 仅用于显示。 */
  const IMAGE_INLINE_BYTES = 8 * 1024 * 1024;

  async function rehydrate(req, res, url, { current = null } = {}) {
    let body;
    try { body = JSON.parse(await readRawBody(req, 1024 * 1024)); } catch { return json(res, 400, { ok: false, error: '请求格式不正确' }); }
    const items = Array.isArray(body?.items) ? body.items.slice(0, 8) : null;
    if (!items || !items.length || items.some(item => typeof item?.serverId !== 'string'
      || !/^[0-9a-f]{24}_[^\\/]{1,140}$/.test(item.serverId))) {
      return json(res, 400, { ok: false, error: '附件标识不正确' });
    }
    const authorized = async () => {
      if (!current) return true;
      try { return await current() === true; } catch { return false; }
    };
    if (!await authorized()) return json(res, 409, { ok: false, code: 'stale_workspace', error: '附件所属会话已变化，请重新添加。' });
    const results = [];
    for (const item of items) {
      const filePath = path.join(UPLOAD_DIR, item.serverId);
      const entry = { serverId: item.serverId, ok: false };
      try {
        if (path.dirname(filePath) !== UPLOAD_DIR || !fs.existsSync(filePath)) { entry.code = 'upload_unavailable'; results.push(entry); continue; }
        const name = safeName(item.serverId.slice(25));
        const result = await extract(filePath, name);
        const payload = {
          ok: true, id: item.serverId, name,
          size: fs.statSync(filePath).size,
          path: filePath, kind: result.kind,
          pages: result.pages ?? null, note: result.note || '',
        };
        if (result.kind === 'text') {
          const { text, truncated } = clampInline(result.text);
          payload.chars = result.text.length;
          payload.truncated = truncated;
          payload.text = text;
          payload.preview = result.text.slice(0, 160).replace(/\s+/g, ' ');
        } else if (result.kind === 'image' && payload.size <= IMAGE_INLINE_BYTES) {
          /* 图片需要恢复成原生 ImageContent 才能保持「已作为图像提供」的语义。
           * 字节本就由本进程在授权后写出，按扩展名白名单回 MIME。 */
          const mimeByExt = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
          const mime = mimeByExt[path.extname(name).toLowerCase()];
          if (mime) payload.dataUrl = `data:${mime};base64,` + fs.readFileSync(filePath).toString('base64');
        }
        Object.assign(entry, payload);
      } catch (err) {
        entry.code = 'rehydrate_failed';
        entry.error = String(err?.message || err);
      }
      results.push(entry);
    }
    return json(res, 200, { ok: true, results });
  }

  return { handle, rehydrate, uploadDir: UPLOAD_DIR, safeName };
}
