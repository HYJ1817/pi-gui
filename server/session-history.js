/* 只读地读出一条 Pi 原生会话文件里的对话正文 —— **不起 Pi、不占 Runtime slot**。
 *
 * ---------- 它解决什么 ----------
 *
 * P32.4 要求：列出 dormant 会话不算错，但「用户只是想看旧对话」不该消耗一个
 * Runtime（默认只有 2 个名额）。经典路径做不到这件事 —— 它是 `switch_session`
 * 之后由 Pi 把历史推回来，那要占那唯一的经典执行线。
 *
 * ---------- 为什么不吃 sessions.forSearch ----------
 *
 * `sessions.js` 的归属判定是「这个会话的 header.cwd 在**当前经典项目**里」。
 * 而并行会话的会话文件落在**各自 worktree 的 cwd** 下 —— 它压根不在经典项目的
 * 归属范围内，用那条路只会得到 null。这里读的是 registry 记录里**后端持有、
 * 绑定时已证明过**的 sessionLocator，不需要、也不接受 Renderer 传路径。
 *
 * ---------- 形状判定只有一处 ----------
 *
 * 「消息体嵌在 `message` 下还是顶层」这件事只在 pi-compat 里判一次
 * （`sessionMessageBody`），本模块不重判 —— 两处各判一遍迟早会漂。
 *
 * ---------- 有意不做的 ----------
 *
 * 只取 user / assistant 的 text 片段作为 `messages` 正文。toolResult 的大块输出、
 * 图片 base64、附件、toolCall 参数一概不进 `messages` —— 与 `session-search.js`
 * 同一条取舍：这些要么噪声大、要么根本不是「面向用户显示的正文」。
 *
 * Z5-3 的 toolSummary 仅从同一有界窗口投影安全工具名/记录结果；不暴露原参数/输出。
 * 新增的 execution.timeline 只投影用户可见的计划字段、thinking 文本、工具名/状态/
 * 时长与真实顺序；工具 args/result 正文、环境变量、凭据一律不进入返回值。
 */
import fs from 'node:fs';
import path from 'node:path';
import { sessionMessageBody } from './pi-compat.js';
import { projectHistoryTools } from './history-tool-summary.js';
import { historyToolFacts } from './execution-timeline.js';
import { timelineFromMessages } from '../public/runtime-timeline.js';
import { projectRuntimeMessageImages } from './message-image-references.js';
import { projectHtmlArtifacts } from './html-artifact-projection.js';
import { frameSessionJsonl } from '../lib/session-jsonl.js';
export { frameSessionJsonl } from '../lib/session-jsonl.js';

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
// Classic history keeps its established bounded default. Runtime history opts
// into the larger window at its own call site because the Runtime UI already
// paginates the returned messages.
const DEFAULT_MAX_MESSAGES = 800;
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;

/** Same-fd bounded read. Expected fields are backend proof, never renderer paths. */
export function readSessionText(file, { expected = null, maxBytes = DEFAULT_MAX_BYTES, tail = false,
  stable = false } = {}) {
  if (typeof file !== 'string' || !file) return { ok: false, code: 'invalid_target' };
  // A sessions-root reader can supply bytes already read through its authorized
  // native handle. Consume that proof rather than reopening a pathname.
  if (expected?.secureRead) {
    const read = expected.secureRead;
    try {
      if (read.ok !== true || typeof read.text !== 'string' || !Number.isSafeInteger(read.size)
        || read.size < 0 || Buffer.byteLength(read.text) > maxBytes + 3 || typeof read.truncated !== 'boolean') throw Error();
      const header = read.header || (!read.truncated ? JSON.parse(read.text.split('\n')[0]) : null);
      if (!header || header.type !== 'session' || !expected.sessionId || header.id !== expected.sessionId
        || typeof header.cwd !== 'string' || typeof expected.cwd !== 'string' || key(header.cwd) !== key(expected.cwd)) throw Error();
      if (read.readState !== undefined && read.readState !== 'complete') throw Error();
      return { ok: true, text: read.text, size: read.size, truncated: read.truncated,
        offset: read.offset ?? (tail && read.truncated ? Math.max(0, read.size - (read.bytesRead ?? Buffer.byteLength(read.text))) : 0),
        bytesRead: read.bytesRead ?? Buffer.byteLength(read.text), readState: read.readState, readVersion: read.readVersion };
    } catch { return { ok: false, code: 'history_unavailable' }; }
  }
  let fd;
  try {
    const real = fs.realpathSync(file);
    if (expected && key(real) !== key(file)) throw Error();
    fd = fs.openSync(real, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (expected?.sessionIdentity && !sameFile(stat, expected.sessionIdentity))) throw Error();
    const validateHeader = () => {
      if (!expected) return;
      const headerBytes = Buffer.alloc(Math.min(fs.fstatSync(fd).size, 64 * 1024));
      const n = fs.readSync(fd, headerBytes, 0, headerBytes.length, 0);
      const first = headerBytes.subarray(0, n).toString('utf8').split('\n')[0];
      const header = JSON.parse(first);
      if (header.type !== 'session' || !expected.sessionId || header.id !== expected.sessionId
        || typeof header.cwd !== 'string' || typeof expected.cwd !== 'string' || key(header.cwd) !== key(expected.cwd)) throw Error();
    };
    validateHeader();
    const size = Math.min(stat.size, maxBytes), offset = tail ? Math.max(0, stat.size - size) : 0;
    const buffer = Buffer.alloc(size), n = fs.readSync(fd, buffer, 0, size, offset);
    // An in-place rewrite keeps the inode. Prove native header ownership again
    // after the body read; ordinary Pi appends preserve this header.
    validateHeader();
    const after = fs.fstatSync(fd), named = fs.statSync(real);
    if (!sameFile(stat, after) || !sameFile(stat, named) || key(fs.realpathSync(file)) !== key(real)) throw Error();
    // A P5 cut needs one stable tip. Legacy tail reads may return a prefix of an append.
    if (stable && (n !== size || ['size', 'mtimeMs', 'ctimeMs'].some(field =>
      stat[field] !== after[field] || stat[field] !== named[field]))) throw Error();
    return { ok: true, text: buffer.subarray(0, n).toString('utf8'), size: stat.size, truncated: stat.size > maxBytes,
      offset, bytesRead: n };
  } catch { return { ok: false, code: 'history_unavailable' }; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

/** Async counterpart for Runtime startup and resume. The same open object,
 * header ownership and final physical-name checks remain authoritative. */
export async function readSessionTextAsync(file, { expected = null, maxBytes = DEFAULT_MAX_BYTES, tail = false,
  stable = false } = {}) {
  if (typeof file !== 'string' || !file) return { ok: false, code: 'invalid_target' };
  // This branch validates bytes supplied by the secure native reader and does
  // no filesystem work. Keep one implementation of that proof format.
  if (expected?.secureRead) return readSessionText(file, { expected, maxBytes, tail, stable });
  let handle;
  try {
    const real = await fs.promises.realpath(file);
    if (expected && key(real) !== key(file)) throw Error();
    handle = await fs.promises.open(real, 'r');
    const stat = await handle.stat();
    if (!stat.isFile() || (expected?.sessionIdentity && !sameFile(stat, expected.sessionIdentity))) throw Error();
    const validateHeader = async () => {
      if (!expected) return;
      const headerBytes = Buffer.alloc(Math.min((await handle.stat()).size, 64 * 1024));
      const { bytesRead } = await handle.read(headerBytes, 0, headerBytes.length, 0);
      const header = JSON.parse(headerBytes.subarray(0, bytesRead).toString('utf8').split('\n')[0]);
      if (header.type !== 'session' || !expected.sessionId || header.id !== expected.sessionId
        || typeof header.cwd !== 'string' || typeof expected.cwd !== 'string' || key(header.cwd) !== key(expected.cwd)) throw Error();
    };
    await validateHeader();
    const size = Math.min(stat.size, maxBytes), offset = tail ? Math.max(0, stat.size - size) : 0;
    const buffer = Buffer.alloc(size), { bytesRead } = await handle.read(buffer, 0, size, offset);
    await validateHeader();
    const after = await handle.stat(), named = await fs.promises.stat(real);
    if (!sameFile(stat, after) || !sameFile(stat, named) || key(await fs.promises.realpath(file)) !== key(real)) throw Error();
    if (stable && (bytesRead !== size || ['size', 'mtimeMs', 'ctimeMs'].some(field =>
      stat[field] !== after[field] || stat[field] !== named[field]))) throw Error();
    return { ok: true, text: buffer.subarray(0, bytesRead).toString('utf8'), size: stat.size, truncated: stat.size > maxBytes,
      offset, bytesRead };
  } catch { return { ok: false, code: 'history_unavailable' }; }
  finally { if (handle) try { await handle.close(); } catch {} }
}

export function historyMessageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const out = [];
  for (const c of content) if (c && c.type === 'text' && typeof c.text === 'string' && c.text) out.push(c.text);
  return out.join('\n');
}

/** Pick the persisted leaf, not the union of every branch ever appended. A
 * bounded read can prove a contiguous suffix only; missing ancestors never
 * authorize a user ordinal or a sibling's messages. */
export function nativeHistoryWindow(text, truncated, framed = null) {
  try {
    const window = framed || frameSessionJsonl(text, { offset: truncated ? 1 : 0 });
    if (!window.ok) return null;
    const { lines, values } = window;
    let header = null;
    if (!truncated) {
      header = values[0];
      if (header.type !== 'session') return null;
    }
    // A half-written last entry may choose another parent. Complete earlier
    // entries alone cannot prove the current v2/v3 branch leaf.
    if (window.incompleteTail && header?.version !== 1) return null;
    const entries = new Map();
    let leaf = null;
    for (let index = 1; index < lines.length; index++) {
      const line = lines[index];
      if (!line.trim()) continue;
      const entry = values[index];
      // Pi v1 history was linear. Never fall back to append order for v2/v3.
      if (header?.version === 1) continue;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || typeof entry.type !== 'string' || !entry.type || entry.type === 'session') return null;
      if (typeof entry.id !== 'string' || !entry.id || entries.has(entry.id)
        || entry.parentId !== null && (typeof entry.parentId !== 'string'
          || entry.parentId === entry.id || !truncated && !entries.has(entry.parentId))) return null;
      leaf = { entry, line, order: entries.size };
      entries.set(entry.id, leaf);
    }
    if (header?.version === 1) return window;
    const active = [];
    while (leaf) {
      active.push(leaf);
      const preceding = entries.get(leaf.entry.parentId);
      if (preceding && preceding.order >= leaf.order) return null;
      leaf = preceding;
    }
    active.reverse();
    return { ok: true, lines: [lines[0], ...active.map(item => item.line)],
      values: [values[0], ...active.map(item => item.entry)], incompleteTail: window.incompleteTail };
  } catch { return null; }
}

/** Compatibility surface for consumers needing serialized branch entries. */
export function nativeHistoryLines(text, truncated, framed = null) {
  return nativeHistoryWindow(text, truncated, framed)?.lines || null;
}

/** 读取一条会话文件的对话正文。失败一律返回 { ok:false, code }，不抛。 */
export function readSessionMessages(file, { maxBytes = DEFAULT_MAX_BYTES, maxMessages = DEFAULT_MAX_MESSAGES, expected = null, nativeBranch = false } = {}) {
  const read = readSessionText(file, { maxBytes, expected, tail: true, stable: nativeBranch });
  if (!read.ok) return read;
  const text = read.text, truncatedBySize = read.truncated;
  const framed = frameSessionJsonl(text, { offset: read.offset ?? (truncatedBySize ? 1 : 0) });
  const window = !framed.ok ? null : nativeBranch ? nativeHistoryWindow(text, truncatedBySize, framed) : framed;
  if (!window) return { ok: false, code: 'history_unavailable' };
  return projectMessages(window, { maxMessages, nativeBranch, truncatedBySize });
}

/** Runtime 已按活动末节点核验的父链。与文件窗口共用投影，不再从磁盘选一次分支。 */
export function projectBranchMessages(entries, maxMessages) {
  return projectMessages({ values: [null, ...entries] }, { maxMessages, nativeBranch: true, truncatedBySize: false });
}

// A recap consumes message bodies. Require the second full Classic read
// to agree on content as well as ancestry before projecting either one.
export async function readClassicTaskRecap(owner, readBranch, current) {
  let history;
  const branch = await readBranch(owner, (entries, witness) => {
    const { messages, execution, truncated } = projectBranchMessages(entries, 800);
    history = { ok: true, messages, execution, truncated, sessionId: owner.sessionId, leafId: witness.leafId };
  }, {
    pathOnly: true,
    verifyHistoryState: state => current() && state.isStreaming === false && state.isCompacting === false
      && state.pendingMessageCount === 0,
  });
  return branch && current() ? history : null;
}

function projectMessages({ lines, values, incompleteTail = false }, { maxMessages, nativeBranch, truncatedBySize }) {
  /* 第 0 行是 header（`{type:'session'}`），一律跳过；按字节预算从尾部截断时，
   * 被切掉的那一行本来就是半行，同样被这一跳丢掉 —— 两种情况下 start 都是 1。 */
  const start = 1;
  const messages = [];
  const messageLines = [];
  const nativeMessages = [];
  const nativeMeta = [];
  let userCount = 0;
  for (let i = start; i < values.length; i++) {
    if (lines && !lines[i].includes('"message"')) continue;
    const entry = values[i];
    if (!entry || entry.type !== 'message') continue;
    const body = sessionMessageBody(entry);
    if (!body) continue;
    if (!['user', 'assistant'].includes(body.role) && body.role !== 'toolResult') continue;
    const userIndex = body.role === 'user' ? userCount++ : Math.max(0, userCount - 1);
    const imageRefs = nativeBranch && body.role === 'user' ? projectRuntimeMessageImages(body.content) : [];
    const projected = projectHtmlArtifacts(body);
    nativeMessages.push(imageRefs.length ? { ...projected, imageRefs } : projected);
    nativeMeta.push({
      messageId: typeof entry.id === 'string' ? entry.id : null,
      userIndex: truncatedBySize ? null : userIndex,
    });
    if (!['user', 'assistant'].includes(body.role)) continue;
    const value = historyMessageText(body.content);
    if (!value && !imageRefs.length) continue;
    messages.push({ role: body.role, text: value, timestamp: entry.timestamp || null,
      messageId: typeof entry.id === 'string' ? entry.id : null, userIndex: truncatedBySize ? null : userIndex,
      ...(imageRefs.length ? { imageRefs } : {}) });
    messageLines.push(i);
  }
  const truncated = truncatedBySize || messages.length > maxMessages;
  const retainedMessages = messages.slice(-maxMessages);
  const discardedMessages = messages.length - retainedMessages.length;
  const execution = timelineFromMessages(nativeMessages, { messageMeta: nativeMeta,
    ...(nativeBranch ? { nativePath: true, toolSummary: historyToolFacts } : {}) });
  return { ok: true, messages: retainedMessages, truncated, incompleteTail,
    execution: { timeline: execution.blocks, truncated: truncated || execution.truncated,
      planBoundary: execution.planBoundary },
    toolSummary: projectHistoryTools(lines ?? values, { historyTruncated: truncated,
      messageLines: messageLines.slice(discardedMessages), discardedMessages }) };
}
