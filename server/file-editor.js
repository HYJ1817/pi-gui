import path from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isInside } from '../lib/safe-path.js';
import { previewPolicy, assertPreviewHeader } from '../lib/file-preview-policy.js';
import { EXECUTABLE_MAGIC } from './open-policy.js';

export const FILE_EDIT_MAX_BYTES = 256 * 1024;

const hiddenComponents = new Set(['.git', '.pi', '.ssh', 'node_modules']);
const sensitiveNames = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|auth\.json|credentials(?:\..*)?|secrets?(?:\..*)?|id_(?:rsa|ed25519))$/i;
const fail = (code, status = 409) => { throw Object.assign(new Error(code), { code, status }); };

function assertEditablePath(root, requested, absolute, stat, protectedRoots, maxBytes) {
  const relative = String(requested).replace(/\\/g, '/');
  const components = relative.split('/');
  if (components.some(name => hiddenComponents.has(name.toLowerCase()) || sensitiveNames.test(name))) fail('edit_forbidden', 403);
  if (protectedRoots.some(protectedRoot => isInside(protectedRoot, absolute))) fail('edit_forbidden', 403);
  const policy = previewPolicy(absolute);
  if (!['text', 'markdown'].includes(policy.type)) fail('edit_unsupported', 415);
  if (stat.size > maxBytes) fail('edit_too_large', 413);
}

function decodeEditable(bytes) {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  let text;
  /* Strip exactly the encoding marker we own. `ignoreBOM` keeps a second BOM
   * as user content instead of silently deleting it during decode. */
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes); }
  catch { fail('edit_binary', 415); }
  if (text.includes('\0') || /\r(?!\n)/.test(text)
    || text.includes('\r\n') && /(?<!\r)\n/.test(text)) fail('edit_binary', 415);
  const lineEnding = text.includes('\r\n') ? '\r\n' : '\n';
  return { content: text.replace(/\r\n/g, '\n'), bom, lineEnding };
}

function encodeEditable(content, { bom, lineEnding }, maxBytes) {
  if (typeof content !== 'string' || content.includes('\0') || /\r/.test(content)
    || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(content)) fail('invalid_request', 400);
  const text = (bom ? '\ufeff' : '') + content.replace(/\n/g, lineEnding);
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > maxBytes) fail('edit_too_large', 413);
  return bytes;
}

function signedRevision(secret, workspace, file, witness) {
  const target = witness?.target;
  if (!target || target.type !== 'file' || target.links !== 1 || !target.contentHash) fail('edit_unsupported', 415);
  const version = JSON.stringify({
    workspace: workspace.id,
    generation: workspace.generation,
    conversationId: workspace.conversationId,
    path: file.path,
    fileId: file.fileId,
    target: { identity: target.identity, size: target.size, contentHash: target.contentHash, links: target.links },
  });
  return createHmac('sha256', secret).update(version).digest('base64url');
}

function errorProjection(error) {
  const code = error?.code || 'edit_unavailable';
  if (code === 'secure_files_commit_unknown') return { status: 503, code: 'edit_commit_unknown', error: '保存结果暂时无法确认。文件内容仍保留在编辑框中，请检查文件后再继续。' };
  if (['secure_files_stale', 'secure_files_changed', 'secure_files_read_changed', 'edit_conflict', 'file_changed', 'stale_workspace', 'workspace_changed'].includes(code))
    return { status: 409, code: 'edit_conflict', error: '文件或工作区已在外部变化。草稿仍保留，请重新载入后再编辑。' };
  if (code === 'invalid_request' || code === 'secure_files_path_invalid') return { status: 400, code: 'invalid_request', error: '编辑请求无效。' };
  if (code === 'edit_forbidden') return { status: 403, code, error: '这个文件不能在应用内编辑。' };
  if (code === 'edit_unsupported' || code === 'secure_files_unsupported') return { status: 415, code: 'edit_unsupported', error: '仅支持当前平台上的 UTF-8 普通文本文件。' };
  if (code === 'edit_binary') return { status: 415, code, error: '文件不是受支持的普通 UTF-8 文本。' };
  if (code === 'edit_too_large') return { status: 413, code, error: `文件和草稿均限制为 ${FILE_EDIT_MAX_BYTES / 1024} KiB。` };
  if (code === 'workspace_revert_busy' || code === 'tool_coordination_active') return { status: 409, code, error: '工作区正在进行其他写入操作，请稍后重试。' };
  return { status: 503, code: 'edit_unavailable', error: '暂时无法安全编辑此文件。' };
}

/** The native writer is intentionally the only write path for ordinary files. */
export function createFileEditor({ withScope, protectedRoots = [], maxBytes = FILE_EDIT_MAX_BYTES } = {}) {
  const supported = process.platform === 'win32' && process.arch === 'x64' && typeof withScope === 'function';
  const secret = randomBytes(32);
  const roots = protectedRoots.filter(root => typeof root === 'string' && path.isAbsolute(root)).map(root => path.resolve(root));

  function isEditable(workspace, file) {
    if (!supported || !workspace || !file?.stat || !file.path || file.stat.nlink !== 1) return false;
    try {
      assertEditablePath(workspace.root, file.path, file.abs, file.stat, roots, maxBytes);
      return true;
    } catch { return false; }
  }

  async function captureFile(root, file, workspace) {
    const secure = await import('../lib/secure-files.js');
    const rootWitness = await secure.capture(root, '.');
    const witness = await secure.capture(root, file.path, { rootWitness });
    if (witness?.target?.links !== 1 || witness?.target?.type !== 'file' || witness?.target?.size > maxBytes) fail('edit_unsupported', 415);
    const read = await secure.read(root, file.path, { witness, rootWitness, maxBytes });
    if (read.truncated || read.bytes.length !== witness.target.size) fail('edit_too_large', 413);
    const current = decodeEditable(read.bytes);
    assertPreviewHeader(read.bytes.subarray(0, Math.min(read.bytes.length, 512)), previewPolicy(file.abs), EXECUTABLE_MAGIC);
    return { secure, rootWitness, witness, current, revision: signedRevision(secret, workspace, file, witness) };
  }

  return Object.freeze({
    supported,
    maxBytes,
    isEditable,
    async open(workspace, file, assertCurrent) {
      assertEditablePath(workspace.root, file.path, file.abs, file.stat, roots, maxBytes);
      const captured = await captureFile(workspace.root, file, workspace);
      await assertCurrent();
      return { content: captured.current.content, revision: captured.revision, maxBytes };
    },
    async save(workspace, file, { revision, content }, assertCurrent) {
      assertEditablePath(workspace.root, file.path, file.abs, file.stat, roots, maxBytes);
      const captured = await captureFile(workspace.root, file, workspace);
      const supplied = Buffer.from(String(revision || ''));
      const expected = Buffer.from(captured.revision);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) fail('edit_conflict', 409);
      const bytes = encodeEditable(content, captured.current, maxBytes);
      await assertCurrent();
      await captured.secure.write(workspace.root, file.path, bytes, {
        expected: captured.witness,
        rootWitness: captured.rootWitness,
      });
      await assertCurrent();
      return { bytes: bytes.length };
    },
    withScope: (req, workspace, action) => withScope(req, workspace, action),
    error: errorProjection,
  });
}
