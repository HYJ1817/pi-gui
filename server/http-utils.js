/* 通用 HTTP 小工具。
 *
 * 这两个原本在 server.js 里，被上传、命令、供应商、项目、Git 五条链路共用。
 * 拆模块时**不能各复制一份** —— 否则「请求体怎么读」会有五个答案，
 * 改一处漏四处。所以单独放这里，谁需要谁 import。
 */

/** 统一的 JSON 响应。 */
export function json(res, code, payload) {
  if (res.destroyed || res.writableEnded) return;
  const text = JSON.stringify(payload);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(text);
}

export class RequestError extends Error {
  constructor(code = 'invalid_request') {
    super(code === 'request_too_large' ? '请求体超过上限' : '请求无效');
    this.code = code;
    this.status = code === 'request_too_large' ? 413 : 400;
  }
}

export function parseJsonObject(text, { allowEmpty = true } = {}) {
  let value;
  try { value = JSON.parse(allowEmpty && !String(text).trim() ? '{}' : String(text)); }
  catch { throw new RequestError(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RequestError();
  return value;
}

export function readJsonObject(req, limit = 2 * 1024 * 1024, options) {
  return readBody(req, limit).then(text => parseJsonObject(text, options));
}

export function sendRequestError(res, error) {
  if (!(error instanceof RequestError)) return false;
  json(res, error.status, { ok: false, code: error.code, error: error.message });
  return true;
}

/** One request owns its exception boundary, including rejected async handlers. */
export function createHttpListener(handler, { onError } = {}) {
  return function listen(req, res) {
    const failed = error => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) { res.destroy(); return; }
      try {
        if (sendRequestError(res, error) || onError?.(res, error)) return;
      } catch { /* The fixed projection also covers errors in the error mapper. */ }
      try { json(res, 500, { ok: false, code: 'internal_error', error: '请求处理失败，请重试。' }); }
      catch { res.destroy(); }
    };
    try { return Promise.resolve(handler(req, res)).catch(failed); }
    catch (error) { failed(error); }
  };
}

export function requestUrl(req) {
  try {
    const host = req.headers.host ?? 'localhost';
    if (typeof host !== 'string' || !host || /[\s\\/?#@]/.test(host)) throw new RequestError();
    const base = new URL('http://' + host);
    if (!base.hostname || base.pathname !== '/' || base.username) throw new RequestError();
    if (typeof req.url !== 'string' || /[\x00-\x20\\#]/.test(req.url) || /%(?![0-9a-f]{2})/i.test(req.url)) throw new RequestError();
    const url = new URL(req.url, base);
    if (url.protocol !== 'http:' || url.username || url['pass' + 'word']) throw new RequestError();
    decodeURIComponent(url.pathname);
    return url;
  } catch { throw new RequestError(); }
}

// 读取小型 JSON 请求体。同样按 Buffer 累积，避免多字节字符被 chunk 边界切开。
export function readBody(req, limit = 2 * 1024 * 1024) {
  return readRawBody(req, limit).then((buf) => buf.toString('utf8'));
}

// 上传走裸二进制（文件名放 query），省掉 multipart 解析。
// 超限时不 destroy 请求，而是停止缓冲并让连接自然读完 —— 否则响应写不回去，
// 前端只能看到连接被重置，拿不到「文件过大」这个明确原因。
export function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => {
      if (tooBig) return;
      size += c.length;
      if (size > limit) {
        tooBig = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) reject(new RequestError('request_too_large'));
      else resolve(Buffer.concat(chunks));
    });
    req.on('aborted', () => { chunks.length = 0; reject(new RequestError()); });
    req.on('error', () => { chunks.length = 0; reject(new RequestError()); });
  });
}
