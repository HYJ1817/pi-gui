/* 会话列表与切换。
 *
 * ---------- 为什么需要这个模块 ----------
 *
 * Pi GUI 一直有「新对话」（RPC `new_session`），却**没有任何入口切回旧会话**。
 * 用户点一下「新对话」，旧对话就从界面上消失了 —— 它其实还完整躺在磁盘上，
 * 但界面上再也够不着。这是一个真实的、会让人以为「对话丢了」的缺口。
 *
 * pi 的 RPC 里有 `switch_session`（收一个会话文件路径），**但没有「列出会话」的命令** ——
 * 它的 TUI 有自己的 picker（`pi -r`），那个没有对外的 RPC。所以列表只能我们自己扫目录。
 *
 * ---------- 会话文件在哪 ----------
 *
 * `<agentDir>/sessions/<cwd 编码后的目录名>/<时间戳>_<id>.jsonl`
 * （见 pi 的 docs/sessions.md：「organized by working directory」）。
 * 目录名的规则实测是 `'--' + cwd.replace(/[\\/:]/g, '-') + '--'`，
 * 但**我们不只信目录名** —— 每个会话文件的第一行是
 * `{"type":"session","version":3,"id":"…","timestamp":"…","cwd":"…"}`，
 * 用它核对 cwd 才算数（目录名规则是 pi 的实现细节，变了我们也不会串项目）。
 *
 * ---------- 安全边界（与 skills.js 同一条思路）----------
 *
 * 前端**只拿得到稳定 ID**（路径的 sha1 前 16 位），拿不到也传不了绝对路径。
 * 切换时后端在自己的索引里查真实路径，并且要求那条会话的 header.cwd
 * 与当前项目一致 —— 于是**不可能切到别的项目的会话上去**。
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { resolveLinuxRuntimeHistory } from './runtime-history-source.js';
import os from 'node:os';
import path from 'node:path';
import { isSafeSessionId } from '../lib/session-id.js';
import * as secureFiles from '../lib/secure-files.js';
import { json, readBody, parseJsonObject, sendRequestError } from './http-utils.js';
import { piState, sessionMessageBody } from './pi-compat.js';
import { extractSessionTitleText, parseLatestNativeName } from './session-title-context.js';
import { frameSessionJsonl } from '../lib/session-jsonl.js';
import { createSessionDerivedCache, sessionReadCacheVersion } from '../lib/session-derived-cache.js';

const MAX_READ_BYTES = 4 * 1024 * 1024;
/* 头部读满 4MB 仍被截断时，从文件尾部再读一段确认「最后一次改名」。
 * 只读尾部而不是全文：列表扫描对每个大文件都要跑，全文重读会把侧栏刷新
 * 变成磁盘风暴。尾部没有 session_info 时按「未知」处理（nativeConfirmed
 * = false），由标题存储保守保留已有 manual 覆盖 —— 宁可显示旧标题，
 * 也不能把用户没改过的标题误判成过期。 */
const NATIVE_TAIL_BYTES = 512 * 1024;
const MAX_TITLE = 80;
const FLAGS_FILE = 'session-flags.json';
const TRASH_DIR = 'trash-sessions';

/** 稳定 ID：路径的 sha1 前 16 位（与 skills.js 同一个做法）。 */
function sessionId(file) {
  const resolved = path.resolve(file);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
}

function normCwd(p) {
  if (!p) return '';
  const r = path.resolve(String(p)).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

const nativeFiles = process.platform === 'win32' ? secureFiles : null;

function secureWitness(root, relativePath = '.') {
  if (!nativeFiles) return null;
  try { return nativeFiles.captureSync(root, relativePath); } catch { return null; }
}

function secureWitnessWithOptions(root, relativePath = '.', options = {}) {
  if (!nativeFiles) return null;
  try { return nativeFiles.captureSync(root, relativePath, options); } catch { return null; }
}

async function secureWitnessAsync(root, relativePath = '.', options = {}) {
  if (!nativeFiles) return null;
  try { return await nativeFiles.capture(root, relativePath, options); } catch { return null; }
}

function lookupUnconfirmed() {
  return Object.assign(new Error('session_lookup_unconfirmed'), { code: 'session_lookup_unconfirmed' });
}

function sharingViolation(error) {
  return error?.code === 'secure_files_refused' && error.detail?.stage === 'relative_open'
    && error.detail?.status === 'c0000043';
}

function transientRead(error) {
  return ['secure_files_read_changed', 'secure_files_read_unknown'].includes(error?.code) || sharingViolation(error);
}

function relativeUnder(root, file) {
  const rel = path.relative(root, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

function secureRead(root, file, witness, maxBytes, offset = 0, rootWitness = null) {
  if (!nativeFiles || !witness) return null;
  const rel = relativeUnder(root, file);
  if (!rel) return null;
  for (let attempt = 0; attempt <= STALE_READ_RETRIES; attempt++) {
    try {
      return nativeFiles.readSync(root, rel, { witness, rootWitness, maxBytes, offset, readOnly: true,
        ...(offset === 'tail' ? { includeHeaderBytes: 64 * 1024 } : {}) });
    } catch (error) {
      // Content changes retry only against the original root, parent chain
      // and leaf identity. A fresh capture must never expand this authority.
      if (!transientRead(error) || attempt >= STALE_READ_RETRIES) return null;
    }
  }
  return null;
}

async function secureReadAsync(root, file, witness, maxBytes, offset = 0, rootWitness = null, requireComplete = false) {
  if (!nativeFiles || !witness) return null;
  const rel = relativeUnder(root, file);
  if (!rel) return null;
  for (let attempt = 0; attempt <= STALE_READ_RETRIES; attempt++) {
    try {
      return await nativeFiles.read(root, rel, { witness, rootWitness, maxBytes, offset, readOnly: true,
        ...(offset === 'tail' ? { includeHeaderBytes: 64 * 1024 } : {}) });
    } catch (error) {
      if (transientRead(error) && attempt < STALE_READ_RETRIES) continue;
      if (requireComplete) throw lookupUnconfirmed();
      return null;
    }
  }
  return null;
}

/* A read window can overlap append, truncate or rewrite. Bounded retries use
 * the original identity authorization; they never recapture a new scope. */
const STALE_READ_RETRIES = 2;

async function rereadStaleAsync(root, file, rootWitness, maxBytes, offset = 0, originalWitness = null, requireComplete = false) {
  const rel = relativeUnder(root, file);
  if (!rel) return null;
  if (!originalWitness || originalWitness.target?.type !== 'file') {
    if (requireComplete) throw lookupUnconfirmed();
    return null;
  }
  return secureReadAsync(root, file, originalWitness, maxBytes, offset, rootWitness, requireComplete);
}

function cappedRead(value) {
  if (!value?.bytes || !value.witness || value.readState && value.readState !== 'complete') return null;
  return { text: value.bytes.toString('utf8'), truncated: value.truncated === true,
    size: value.witness.target.size, witness: value.witness, readState: value.readState,
    readVersion: value.readVersion, offset: value.offset, bytesRead: value.bytesRead,
    headerText: value.header?.toString('utf8') };
}

/** 读文件开头若干字节（会话文件可能很大，标题和统计不需要全读）。 */
function readCapped(file, maxBytes = MAX_READ_BYTES, witness = null, root = null, rootWitness = null) {
  if (nativeFiles) {
    const value = secureRead(root, file, witness, maxBytes, 0, rootWitness);
    if (!value) return null;
    return cappedRead(value);
  }
  return null;
}

async function readCappedAsync(file, maxBytes = MAX_READ_BYTES, witness = null, root = null, rootWitness = null) {
  if (!nativeFiles) return null;
  const value = await secureReadAsync(root, file, witness, maxBytes, 0, rootWitness);
  if (!value) return null;
  return cappedRead(value);
}

async function readCappedBatchAsync(candidates, maxBytes = MAX_READ_BYTES) {
  if (!nativeFiles || !Array.isArray(candidates) || !candidates.length || candidates.length > 128) return [];
  const first = candidates[0];
  try {
    if (!first.root || !first.rootWitness || candidates.some(candidate => !candidate.witness
      || candidate.root !== first.root || !sameRootWitness(candidate.rootWitness, first.rootWitness))) throw Error();
    const values = await nativeFiles.readMany(first.root, candidates.map(candidate => ({
      path: relativeUnder(candidate.root, candidate.file), witness: candidate.witness,
    })), { rootWitness: first.rootWitness, maxBytes, readOnly: true });
    if (!Array.isArray(values) || values.length !== candidates.length) throw Error();
    return await Promise.all(values.map(async (value, index) => {
      /* Per-item read-window failures are timing facts. Re-read only those
       * items with the original witness and pinned root chain; transport
       * failures, refusals and root changes never retry into authorization. */
      if (value?.failed && transientRead({ code: value.code, detail: value })) {
        const candidate = candidates[index];
        const retry = await rereadStaleAsync(candidate.root, candidate.file, candidate.rootWitness, maxBytes, 0, candidate.witness);
        if (retry) return cappedRead(retry);
      }
      return value?.failed ? null : cappedRead(value);
    }));
  } catch {
    // A transport/root failure authorizes no candidate. Re-reading the entire
    // batch could repeat successful native reads and exceed the byte budget.
    return candidates.map(() => null);
  }
}

function sameRootWitness(a, b) {
  return Boolean(a && b) && JSON.stringify(a) === JSON.stringify(b);
}

/** 读文件结尾若干字节。开头可能从一行中间切入，交给解析器跳过。 */
function readTail(file, maxBytes = NATIVE_TAIL_BYTES, witness = null, root = null, rootWitness = null) {
  if (nativeFiles) {
    const value = secureRead(root, file, witness, maxBytes, 'tail', rootWitness);
    return cappedRead(value);
  }
  return null;
}

async function readTailAsync(file, maxBytes = NATIVE_TAIL_BYTES, witness = null, root = null, rootWitness = null, requireComplete = false) {
  if (!nativeFiles) return null;
  const value = await secureReadAsync(root, file, witness, maxBytes, 'tail', rootWitness, requireComplete);
  return cappedRead(value);
}

/** 创建时间只认创建时的证据；mtime 与消息/改名条目都不是创建时间。 */
function creationTime(file, header = null) {
  const validTime = (value) => {
    if (typeof value !== 'string' || !value.trim()) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  };
  const fromHeader = validTime(header?.createdAt) || validTime(header?.timestamp);
  if (fromHeader) return fromHeader;
  /* Pi newSession() 用同一个 header.timestamp 生成文件名，只把冒号与点换成 -。
   * 空会话尚未落盘也有这个文件名，所以补位与落盘使用完全相同的创建时间。
   * 严格匹配并往返核对，不能把任意文件名或 2 月 30 日当成时间证据。 */
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_[^/\\]+\.jsonl$/.exec(path.basename(file));
  if (!match) return null;
  const iso = `${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`;
  return validTime(iso) === iso ? iso : null;
}

/** 同时刻/未知时间按稳定身份打破平局，不依赖扫描顺序、当前项或文件更新时间。 */
function compareCreation(a, b) {
  const at = a.createdAt ? Date.parse(a.createdAt) : -Infinity;
  const bt = b.createdAt ? Date.parse(b.createdAt) : -Infinity;
  if (at !== bt) return at > bt ? -1 : 1;
  const ak = `${a.sessionId || ''}\0${a.id}`;
  const bk = `${b.sessionId || ''}\0${b.id}`;
  return ak < bk ? -1 : ak > bk ? 1 : 0;
}

export function createSessions({
  runtime, rpc = null, env = process.env, homeDir = null, dataDir = null, compat = null,
  extraSessionRoots = [], getProjects = () => [], readHistory = null, runtimeHistoryTargets = null, subagentSessionIds = null,
  switchBlocked = () => false, mutationBlocked = () => false, runtimeMutationBlocked = () => false, titles = null,
} = {}) {
  const HOME = homeDir || env.HOME || os.homedir();
  const configuredAgentDir = env.PI_CODING_AGENT_DIR;
  const AGENT_DIR = configuredAgentDir === '~' ? HOME : configuredAgentDir?.startsWith('~/') || configuredAgentDir?.startsWith('~\\')
    ? path.join(HOME, configuredAgentDir.slice(2)) : configuredAgentDir || path.join(HOME, '.pi', 'agent');
  const ROOT = path.join(AGENT_DIR, 'sessions');

  /* ---------- P7：额外的会话根目录 ----------
   *
   * Planner 用 pi 跑任务时会话落在 `<PI_GUI_DATA>/planner-sessions`（见 server.js
   * 的说明）—— 那是**刻意**跟主聊天的会话目录分开的，否则主聊天的 `--continue`
   * 会接上某个任务的上下文。
   *
   * 代价是：那些会话不在本模块的扫描范围里，于是「从任务打开会话」够不着它们。
   * 这里给它们留一个入口 —— 注入的根目录列表，**只用于「按会话 id 精确定位」**，
   * 不进 `ownedSessions()`（那是「当前项目的会话列表」，把任务会话混进去会让
   * 侧栏被几十条任务会话淹没）。
   *
   * 注意这不是「第二套会话加载」：解析出来之后走的还是同一个 switchToTarget /
   * switch_session，归属判定也复用同一个 cwd 规则。 */
  const EXTRA_ROOTS = (Array.isArray(extraSessionRoots) ? extraSessionRoots : [])
    .filter((d) => typeof d === 'string' && d.trim())
    .map((d) => path.resolve(d));

  /* 兼容层（P4，可选注入）。它只**观察**，不参与任何判断 ——
   * 会话逻辑一行都不因它改变。 */
  function notifyCompat(fn) {
    if (!compat) return;
    try {
      fn(compat);
    } catch {
      /* 观察失败就当没看见 */
    }
  }

  /* 归档与回收站是 **Pi GUI 自己的**状态，pi 根本没有这两个概念 ——
   * 所以不往 pi 的目录里塞任何东西，只记在我们自己的数据目录里
   * （`<PI_GUI_DATA>/session-flags.json` + `trash-sessions/`）。
   *
   * 记的是 pi 的 sessionId（header 里的 UUID）而不是我们自己那个
   * 「路径 sha1」ID：前者跟着会话走，文件挪了位置也不会失配。 */
  const DATA = dataDir || path.join(AGENT_DIR, '.pi-gui');
  const TRASH = path.join(DATA, TRASH_DIR);
  // Pure summary facts, after each fresh authorized read. Titles and flags are
  // reconciled on every request; no raw session bodies are retained here.
  // 2,000 native v3 summaries with full NTFS witnesses cost ~7.4 MiB in the
  // scale fixture. A 4 MiB LRU evicted every next hit during sequential scans.
  const summaryCache = createSessionDerivedCache({ maxBytes: 8 * 1024 * 1024 });

  function ensureSecureDir(location) {
    if (!nativeFiles) throw new Error('secure_files_unsupported');
    let ancestor = location, witness;
    for (;;) {
      try { witness = nativeFiles.captureSync(ancestor); break; }
      catch (error) {
        if (error.code !== 'secure_files_not_found' || path.dirname(ancestor) === ancestor) throw error;
        ancestor = path.dirname(ancestor);
      }
    }
    if (witness.target?.type !== 'dir') throw new Error('secure_files_parent_unavailable');
    if (ancestor === location) return witness;
    nativeFiles.ensureDirSync(ancestor, relativeUnder(ancestor, location), { rootWitness: witness });
    return nativeFiles.captureSync(location);
  }

  async function secureTrashStateAsync(rootWitness) {
    if (!nativeFiles || rootWitness?.target?.type !== 'dir') throw new Error('secure_files_witness_required');
    // The flags transaction already authorized DATA. Keep that exact root
    // throughout destination discovery/creation; never authorize a replacement
    // root just because it happens to occupy the same pathname.
    let trashWitness = await nativeFiles.capture(DATA, TRASH_DIR, { rootWitness });
    if (trashWitness.target?.type === 'missing') {
      await nativeFiles.ensureDir(DATA, TRASH_DIR, { rootWitness });
      trashWitness = await nativeFiles.capture(DATA, TRASH_DIR, { rootWitness });
    }
    if (trashWitness.target?.type !== 'dir') throw new Error('secure_files_trash_unavailable');
    return { rootWitness, trashWitness };
  }

  /** pi 把 cwd 编码成目录名。只用来**缩小扫描范围**，不用来判定归属。 */
  function dirNameFor(cwd) {
    return '--' + String(cwd).replace(/[\\/:]/g, '-') + '--';
  }

  /** 解析一个会话文件 → 摘要。读不出来就回 null（坏文件不能拖垮整个列表）。 */
  function summarizeFromRead(file, r, root = ROOT, tailReader = readTail, tailValue = undefined) {
    if (!r) { summaryCache.delete(file); return null; }
    // The fresh window SHA binds header.id/cwd as well as body facts, and its
    // witness includes root/parent/leaf identities. ownedSessions still checks
    // this header's cwd against the requested workspace on every request.
    const version = sessionReadCacheVersion(r, MAX_READ_BYTES);
    const hit = version && summaryCache.get(file);
    let facts = hit?.version === version ? hit : null;
    if (!facts) {
      summaryCache.delete(file);
      const framed = frameSessionJsonl(r.text, { offset: r.offset || 0 });
      if (!framed.ok) return null;
      const lines = framed.lines, header = framed.values[0];
      if (!header || header.type !== 'session' || !header.id) return null;

      let firstUserText = '';
      let named = '';
      let sawNestedBody = false;
      let messageCount = 0;
      let lastTs = header.timestamp || null;
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        /* 快筛：只关心 message 与 session_info 两类行，其余（模型切换、用量、
         * 标签、压缩…）不做 JSON.parse。 */
        if (!line || (line.indexOf('"message"') === -1 && line.indexOf('"session_info"') === -1)) continue;
        const e = framed.values[i];
        if (e.type === 'session_info') {
          /* pi 的 `set_session_name` 把名字写在这里。**用户明确起的名字优先于
           * 第一条用户消息** —— 不读它的话，改名一刷新就退回原样（列表上看着
           * 像「改名没生效」），而 P3 的搜索又要按标题搜。
           * 多条时后者胜（后一次改名覆盖前一次）。 */
          if (typeof e.name === 'string' && e.name.trim()) named = e.name.trim().replace(/\s+/g, ' ').slice(0, MAX_TITLE);
          continue;
        }
        if (e.type !== 'message') continue;
        messageCount++;
        if (e.timestamp) lastTs = e.timestamp;
        /* 消息体是**嵌在 `message` 字段下**的：
         *   {"type":"message","id":…,"timestamp":…,"message":{"role":"user","content":…}}
         * 不是顶层的 role/content（第一版按顶层读，结果 14 条消息一条标题都抽不出来）。
         * 两种形状都认（`sessionMessageBody` 是服务端**唯一**一处判形状的地方，
         * session-search.js 与它共用），免得 pi 换格式时又静默失效。 */
        if (e.message && typeof e.message === 'object' && !Array.isArray(e.message)) sawNestedBody = true;
        const body = sessionMessageBody(e);
        // 标题退路取**第一条用户消息** —— 那是人一眼能认出「这是哪次对话」的东西
        if (!firstUserText && body && body.role === 'user') {
          firstUserText = extractSessionTitleText(body.content).replace(/\s+/g, ' ').slice(0, MAX_TITLE);
        }
      }
      facts = { version, header: { type: header.type, id: header.id, cwd: header.cwd,
        timestamp: header.timestamp, createdAt: header.createdAt }, firstUserText, named,
        sawNestedBody, messageCount, lastTs, incompleteTail: framed.incompleteTail };
      if (version && !facts.incompleteTail) summaryCache.set(file, facts);
    }
    let { header, firstUserText, named, sawNestedBody, messageCount, lastTs, incompleteTail } = facts;

    let mtime = 0;
    try {
      if (r.witness?.target?.lastWrite) {
        // Native FILETIME is 100ns ticks since 1601-01-01; product timestamps are epoch ms.
        mtime = (Number(r.witness.target.lastWrite) / 10000) - 11644473600000;
      }
    } catch {
      /* 读不到时间就按 0 排最后 */
    }

    /* 头部被截断时，真正的最后一次 `session_info` 可能在文件后部。
     * 尾部确认到就采用；确认不到就标记「未知」，绝不把截断当成「没有改名」。
     * （`readCapped` 返回 truncated 只在文件超过 4MB 时发生。） */
    let nativeConfirmed = !r.truncated && !incompleteTail;
    if (r.truncated) {
      const tail = tailValue === undefined ? tailReader(file, NATIVE_TAIL_BYTES, r.witness, root) : tailValue;
      const framedTail = tail && frameSessionJsonl(tail.text, { offset: tail.offset || 0 });
      let tailHeader;
      try { tailHeader = JSON.parse(tail?.headerText?.split('\n')[0]); } catch { /* Unconfirmed tail title. */ }
      if (framedTail?.ok && !framedTail.incompleteTail && tailHeader?.type === 'session'
        && tailHeader.id === header.id && normCwd(tailHeader.cwd) === normCwd(header.cwd)) {
        const latest = parseLatestNativeName(framedTail.lines.join('\n'));
        if (latest && latest.name) {
          named = latest.name.slice(0, MAX_TITLE);
          nativeConfirmed = true;
        }
      }
    }

    /* 标题归属在**读取列表时**合并，不往回写会话文件。自动标题与显式采纳的
     * 覆盖存在 Pi GUI 自己的存储里；原生 session_info.name 仍然由本循环读，
     * 优先级由 store 统一裁决。 */
    const resolved = resolveTitle({
      scope: 'classic', sessionId: String(header.id), nativeName: named,
      fallback: firstUserText, nativeConfirmed,
    });

    return {
      id: sessionId(file),
      file,
      sessionId: String(header.id),
      cwd: String(header.cwd || ''),
      createdAt: creationTime(file, header),
      lastMessageAt: lastTs,
      updatedAt: mtime,
      messageCount,
      title: resolved.title,
      titleSource: resolved.source,
      titleRevision: Number.isSafeInteger(resolved.revision) ? resolved.revision : 0,
      truncated: r.truncated,
      bytes: r.size,
      /* 下面两个是**给兼容层看的内部标记**，不进任何接口响应
       * （list() 的映射是显式列字段的，多出来的不会漏出去）。 */
      sawNestedBody,
      sawName: Boolean(named),
      witness: r.witness || null,
      readState: r.readState,
      readVersion: r.readVersion,
      offset: r.offset,
      bytesRead: r.bytesRead,
      incompleteTail,
      root,
    };
  }

  function summarize(file, witness = null, root = ROOT, rootWitness = null) {
    if (nativeFiles && !witness) witness = secureWitnessWithOptions(root, relativeUnder(root, file) || '.', { readOnly: true, rootWitness });
    const result = summarizeFromRead(file, readCapped(file, MAX_READ_BYTES, witness, root, rootWitness), root);
    if (result) result.rootWitness = rootWitness;
    return result;
  }

  async function summarizeAsync(file, witness = null, root = ROOT, rootWitness = null) {
    if (!nativeFiles) return null;
    if (!witness) witness = await secureWitnessAsync(root, relativeUnder(root, file) || '.', { rootWitness, readOnly: true });
    const r = await readCappedAsync(file, MAX_READ_BYTES, witness, root, rootWitness);
    const tail = r?.truncated ? await readTailAsync(file, NATIVE_TAIL_BYTES, r.witness, root, rootWitness) : undefined;
    const result = summarizeFromRead(file, r, root, readTail, tail);
    if (result) result.rootWitness = rootWitness;
    return result;
  }

  async function summarizeCandidatesAsync(candidates, root = ROOT, { requireComplete = false, signal } = {}) {
    const summaries = [], pending = [];
    const prefetch = group => nativeFiles.readMany(root, group.map(candidate => ({
      path: relativeUnder(root, candidate.file), witness: candidate.witness,
    })), { rootWitness: group[0].rootWitness, maxBytes: MAX_READ_BYTES, readOnly: true })
      .then(reads => ({ reads }), error => ({ error }));
    const consumeFirst = async () => {
      const { group, prefetched } = pending.shift();
      const results = [];
      try {
        const { reads, error } = await prefetched;
        if (error) throw error;
        if (signal?.aborted) return;
        if (!Array.isArray(reads) || reads.length !== group.length) throw Error();
        for (let i = 0; i < group.length; i++) {
          if (signal?.aborted) return;
          const candidate = group[i], value = reads[i];
          let effective = value;
          if (value?.failed && transientRead({ code: value.code, detail: value })) {
            effective = await rereadStaleAsync(root, candidate.file, candidate.rootWitness, MAX_READ_BYTES, 0, candidate.witness, requireComplete);
          }
          if (!effective || effective.failed || !effective.bytes || !effective.witness) {
            summaryCache.delete(candidate.file);
            if (requireComplete) throw lookupUnconfirmed();
            summaries.unconfirmed = true;
            results.push(null); continue;
          }
          const read = cappedRead(effective);
          if (!read) { summaryCache.delete(candidate.file); if (requireComplete) throw lookupUnconfirmed(); summaries.unconfirmed = true; results.push(null); continue; }
          const tail = read.truncated ? await readTailAsync(candidate.file, NATIVE_TAIL_BYTES, read.witness, root, candidate.rootWitness, requireComplete) : undefined;
          const summary = summarizeFromRead(candidate.file, read, root, readTail, tail);
          if (!summary && requireComplete) throw lookupUnconfirmed();
          if (!summary) {
            try {
              const header = JSON.parse(read.text.split('\n')[0]);
              if (header?.type === 'session' && header.id) summaries.unconfirmed = true;
            } catch { /* A stable invalid header is a corrupt file, not a missing read. */ }
          }
          if (summary) summary.rootWitness = candidate.rootWitness;
          results.push(summary);
        }
      } catch {
        for (const candidate of group) summaryCache.delete(candidate.file);
        if (requireComplete) throw lookupUnconfirmed();
        summaries.unconfirmed = true;
        // Per-item failures are returned above. A failed transport/root must
        // never authorize candidates or repeat previously consumed read bytes.
        results.splice(0, results.length, ...group.map(() => null));
      }
      summaries.push(...results);
      await new Promise(resolve => setImmediate(resolve));
    };
    for (let start = 0; start < candidates.length;) {
      if (signal?.aborted) return summaries;
      const group = []; let bytes = 0;
      while (start < candidates.length && group.length < 128) {
        const candidate = candidates[start], cost = Math.min(candidate.witness.target.size, MAX_READ_BYTES);
        if (group.length && bytes + cost > secureFiles.LIMITS.batchRawBytes) break;
        group.push(candidate); bytes += cost; start++;
      }
      // At most two bounded read bodies may prefetch. Consume in original
      // order: title resolution can reconcile shared native IDs and revisions.
      // Every native read still receives the original per-object authorization.
      pending.push({ group, prefetched: prefetch(group) });
      if (pending.length === 2) await consumeFirst();
    }
    while (pending.length && !signal?.aborted) await consumeFirst();
    return summaries;
  }

  function resolveTitle(args) {
    /* 没有标题存储时退回会话文件自己的两个来源，优先级与存储一致：
     * 原生手动名 > 第一条用户消息 > 默认。顺序写反了会让「改名」在列表上
     * 看起来没生效（标题还停在旧的第一条消息上）。 */
    if (!titles || typeof titles.resolve !== 'function') {
      return { title: args.nativeName || args.fallback || '（还没有消息）', source: args.nativeName ? 'manual' : args.fallback ? 'fallback' : 'default' };
    }
    try {
      return titles.resolve(args);
    } catch {
      return { title: args.nativeName || args.fallback || '（还没有消息）', source: args.nativeName ? 'manual' : 'fallback' };
    }
  }

  /** 列出候选文件：先试按 cwd 编码出来的目录，不行再退回全量扫描。 */
  function candidateFiles(cwd) {
    const out = [];
    if (!nativeFiles) return out;
    if (nativeFiles) {
      const rootWitness = secureWitness(ROOT, '.');
      if (!rootWitness || rootWitness.target?.type !== 'dir') return out;
      const entries = (rel) => {
        try {
          const dirWitness = rel === '.' ? rootWitness : secureWitnessWithOptions(ROOT, rel, { rootWitness });
          if (!dirWitness || dirWitness.target?.type !== 'dir') return [];
          return secureFiles.listSync(ROOT, rel, { witness: dirWitness, rootWitness }).entries || [];
        } catch { return []; }
      };
      const guess = dirNameFor(cwd);
      const direct = entries(guess).filter(e => e.type === 'file' && e.name.endsWith('.jsonl'))
        .map(e => ({ file: path.join(ROOT, guess, e.name), witness: e.witness, rootWitness }));
      if (direct.length) return direct;
      for (const e of entries('.')) {
        if (e.type !== 'dir') continue;
        const rel = e.name;
        for (const child of entries(rel)) if (child.type === 'file' && child.name.endsWith('.jsonl')) {
          out.push({ file: path.join(ROOT, rel, child.name), witness: child.witness, rootWitness });
        }
      }
      return out;
    }
    return out;
  }

  async function candidateFilesAsync(cwd, { directOnly = false } = {}) {
    const out = [];
    if (!nativeFiles) return out;
    let rootWitness;
    try { rootWitness = await nativeFiles.capture(ROOT, '.'); }
    catch (error) { out.unconfirmed = error?.code !== 'secure_files_not_found'; return out; }
    if (!rootWitness || rootWitness.target?.type !== 'dir') return out;
    const entries = async (rel, knownWitness = null) => {
      try {
        const dirWitness = knownWitness || (rel === '.' ? rootWitness : await nativeFiles.capture(ROOT, rel, { rootWitness }));
        if (!dirWitness || dirWitness.target?.type !== 'dir') return [];
        const value = await nativeFiles.list(ROOT, rel, { witness: dirWitness, rootWitness });
        if (value.complete !== true) out.unconfirmed = true;
        return value.entries || [];
      } catch (error) {
        // The untrusted guessed bucket can be a statically forbidden link.
        // Exclude it and continue the independent root enumeration. A bucket
        // already enumerated with a witness changing type remains unknown.
        const untrustedGuess = rel !== '.' && !knownWitness;
        if (!(untrustedGuess && ['secure_files_not_found', 'secure_files_type_refused'].includes(error?.code))) out.unconfirmed = true;
        return [];
      }
    };
    const guess = dirNameFor(cwd);
    const direct = (await entries(guess)).filter(e => e.type === 'file' && e.name.endsWith('.jsonl'))
      .map(e => ({ file: path.join(ROOT, guess, e.name), witness: e.witness, rootWitness }));
    if (directOnly || direct.length) { direct.unconfirmed = out.unconfirmed; return direct; }
    const top = await entries('.');
    for (const e of top) {
      if (e.type !== 'dir') continue;
      const rel = e.name;
      for (const child of await entries(rel, e.witness)) if (child.type === 'file' && child.name.endsWith('.jsonl')) {
        out.push({ file: path.join(ROOT, rel, child.name), witness: child.witness, rootWitness });
      }
    }
    return out;
  }

  /**
   * 当前项目**归属正确**的会话（含归档标记），**排除软删除**。
   *
   * 列表与搜索**共用这一处归属判定** —— 安全上只允许有一个地方回答
   * 「这条会话属不属于当前项目」。搜索另写一份的话，两份迟早会漂，
   * 而漂掉的那一份就是一个跨项目读取的口子。
   *
   * @returns {{cwd:string|null, items:Array, skipped:number}}
   *   items 的每一项都带 `file`（**绝对路径，只给后端内部用，不许出现在响应里**）。
   */
  async function ownedSessions(cwd = runtime.getCurrentCwd(), { signal, forAgent = false } = {}) {
    signal?.throwIfAborted();
    if (!cwd) return { cwd: null, items: [], skipped: 0 };
    const want = normCwd(cwd);
    const flags = await readFlagsAsync();
    signal?.throwIfAborted();
    const deleted = new Set(flags.deleted.map((d) => d && d.sessionId).filter((x) => typeof x === 'string'));
    const archived = new Set(flags.archived);
    const items = [];
    let skipped = 0;
    /* 顺带记下「这一遍扫到了什么形状」—— 兼容层的证据来源之一。
     * **只统计，不参与本函数的任何判断。** */
    let attempted = 0;
    let headerOk = 0;
    let cwdOk = 0;
    let namingSeen = false;
    let sawNested = false;

    /* No fixed scan/window cap: every retained session of this project must
     * remain listable and resumable. Per-file reads stay size-bounded. */
    const candidates = await candidateFilesAsync(cwd, { directOnly: forAgent });
    signal?.throwIfAborted();
    if (candidates.unconfirmed) summaryCache.clear();
    // Agent lookups must not trigger UI title reconciliation or probe other
    // projects' buckets. Read only a bounded header window for ownership.
    const summaries = forAgent ? await historyHeaders(candidates, signal)
      : await summarizeCandidatesAsync(candidates, ROOT, { signal });
    signal?.throwIfAborted();
    // The child can flush while scanning. Consult the Registry after I/O.
    // Exact UUID lookups remain available to the child runtime itself.
    const children = subagentSessionIds?.(cwd);
    for (const s of summaries) {
      attempted++;
      if (!s) {
        skipped++;
        continue;
      }
      headerOk++;
      if (s.sawName) namingSeen = true;
      if (s.sawNestedBody) sawNested = true;
      // **归属判定只认 header.cwd**，不认目录名
      if (normCwd(s.cwd) !== want) continue;
      cwdOk++;
      if (children?.has(s.sessionId)) continue;
      const key = flagKey(s);
      /* 软删除是把文件**移出** sessions 目录，所以正常路径下它已经不在
       * candidateFiles 里了；这里再按 flags 挡一道，是为了「文件被手工挪回来」
       * 时不至于让它复活 —— 删除在用户看来必须是不可见的。 */
      if (deleted.has(key)) continue;
      s.archived = archived.has(key);
      items.push(s);
    }
    if (!forAgent) notifyCompat((c) => c.observeSessionScan({ attempted, headerOk, cwdOk, namingSeen, shapes: { nested: sawNested } }));
    return { cwd, items, skipped, flagsUnavailable: flags.unavailable === true,
      ...(forAgent ? { deleted, archived } : {}),
      ...(!nativeFiles ? { nativeHistoryIssue: 'secure_files_unsupported' } : {}),
      readUnavailable: candidates.unconfirmed === true || summaries.unconfirmed === true };
  }

  async function historyHeaders(candidates, signal) {
    const rows = [];
    for (let start = 0; start < candidates.length; start += 128) {
      signal?.throwIfAborted();
      const group = candidates.slice(start, start + 128).map(candidate => ({ ...candidate, root: ROOT }));
      const reads = await readCappedBatchAsync(group, 64 * 1024);
      for (let i = 0; i < group.length; i++) {
        const read = reads[i];
        if (!read?.witness) { rows.unconfirmed = true; rows.push(null); continue; }
        let header;
        try { header = JSON.parse(read.text.split('\n', 1)[0]); } catch { /* Corrupt or oversized header. */ }
        if (header?.type !== 'session' || typeof header.id !== 'string' || !header.id || typeof header.cwd !== 'string') {
          rows.push(null); continue;
        }
        rows.push({ ...group[i], sessionId: header.id, cwd: header.cwd, witness: read.witness,
          updatedAt: (Number(read.witness.target.lastWrite) / 10000) - 11644473600000 });
      }
    }
    return rows;
  }

  /**
   * 当前项目的会话列表。
   * @returns {{ok:boolean, hasProject:boolean, sessions:Array, currentId:string|null, diagnostics:Array}}
   *   **不回绝对路径**（见下面的说明）。
   */
  function registeredSessionProject(project) {
    if (typeof project !== 'string' || !project.trim()) return null;
    const key = normCwd(project);
    return getProjects().find(item => typeof item.path === 'string' && normCwd(item.path) === key)?.path || null;
  }
  // A missing NTFS scanner is not proof of an empty project. Only return
  // opaque row keys, never a synthetic native id/path or mutation capability.
  // An existing or unreadable archive/deletion ledger must remain authoritative.
  async function runtimeRows(cwd) {
    const clearLedger = async () => {
      if (await fs.realpath(DATA) !== path.resolve(DATA)) return false;
      try { await fs.lstat(path.join(DATA, FLAGS_FILE)); return false; }
      catch (error) { return error.code === 'ENOENT'; }
    };
    try {
      if (!await clearLedger()) return [];
      const rows = [];
      for (const target of await runtimeHistoryTargets(cwd)) {
        if (target.cwd !== cwd || !target.sessionIdentity || !target.sessionLocator) continue;
        try {
          if (await resolveLinuxRuntimeHistory({ root: ROOT, cwd, sessionId: target.sessionId,
            file: target.sessionLocator, sessionIdentity: target.sessionIdentity })) {
            rows.push({ conversationId: target.conversationId, nativeSessionId: target.sessionId });
          }
        } catch { /* An unconfirmed history never grants a row. */ }
      }
      return await clearLedger() ? rows : [];
    } catch { return []; }
  }
  async function list(project = null) {
    const registered = project === null ? null : registeredSessionProject(project);
    if (project !== null && !registered) {
      return { ok: false, error: '项目不在已添加的列表中', hasProject: false, sessions: [] };
    }
    const target = project === null ? runtime.getCurrentCwd() : registered;
    const { cwd, items, skipped, flagsUnavailable, readUnavailable, nativeHistoryIssue } = await ownedSessions(target);
    const diagnostics = [];
    if (!cwd) return { ok: true, hasProject: false, sessions: [], currentId: null, diagnostics };
    if (readUnavailable) return { ok: false, code: 'session_lookup_unconfirmed', hasProject: true,
      error: '会话正在变化，暂时无法确认列表，请稍后重试。', sessions: [], diagnostics };

    const sessions = items;
    if (skipped) diagnostics.push({ level: 'warn', message: `有 ${skipped} 个会话文件读不出来，已跳过` });
    if (flagsUnavailable) diagnostics.push({ level: 'warn', message: '归档与删除记录暂时不可用，以下归档状态可能不准确；修复 session-flags.json 后恢复' });

    /* 当前会话从 pi 那里问（get_state 给 sessionFile），而不是靠猜 ——
     * 「界面显示的是哪个会话」只有 pi 自己说了算。
     * 判据（sessionFile 在不在）收敛在 pi-compat 的 piState() 里，
     * 本文件另一处问 get_state 也用它 —— 同一条规则不写两遍。 */
    let curState = { ok: false };
    if (normCwd(target) === normCwd(runtime.getCurrentCwd()) && rpc && typeof rpc.request === 'function') {
      curState = piState(await rpc.request({ type: 'get_state' }));
    }
    const currentFile = curState.ok ? curState.sessionFile : null;
    const currentId = currentFile ? sessionId(currentFile) : null;

    /* ⚠️ pi 在会话还没有任何内容时**不落盘**。
     * 实测（`.probe/probe-sessions-new.cjs`）：`new_session` 之后 get_state 已经
     * 给出了新的 sessionFile，但那个文件在磁盘上还不存在，要等第一条消息才写。
     * 只按磁盘文件列的话，刚开的空会话不在列表里 ⇒ 界面上「当前项」仍然是旧会话，
     * 而当前项是不给点的（你已经在里面了）⇒ **用户再也回不到旧对话**，
     * 症状就是「开个新对话，旧对话就消失了」。
     * 所以把 pi 报的当前会话补进来，标成 pending（磁盘上还没有这个文件）。 */
    if (currentId && !sessions.some((s) => s.id === currentId)) {
      const pendingSessionId = curState.sessionId ? String(curState.sessionId) : '';
      const pendingNative = String(curState.sessionName || '').trim();
      const pendingTitle = resolveTitle({
        scope: 'classic', sessionId: pendingSessionId,
        nativeName: pendingNative, fallback: '', defaultTitle: '新会话（还没有消息）',
      });
      sessions.push({
        id: currentId,
        file: currentFile,
        sessionId: pendingSessionId,
        cwd,
        createdAt: creationTime(currentFile),
        lastMessageAt: null,
        updatedAt: null,
        messageCount: typeof curState.messageCount === 'number' ? curState.messageCount : 0,
        title: pendingTitle.title,
        titleSource: pendingTitle.source,
        titleRevision: Number.isSafeInteger(pendingTitle.revision) ? pendingTitle.revision : 0,
        truncated: false,
        bytes: 0,
        pending: true,
      });
    }

    sessions.sort(compareCreation);

    /* 只回 currentId，**不回 currentFile / cwd**。
     * 会话文件的绝对路径没有必要给前端 —— 切换只认我们自己发的 ID，
     * 前端拿不到路径就少一条「顺着路径去猜别的文件」的路子。
     * cwd 同理：界面上本来就知道当前项目，不需要接口再回一次。 */
    return {
      ok: true,
      hasProject: true,
      currentId,
      diagnostics,
      ...(nativeHistoryIssue ? { nativeHistoryIssue } : {}),
      ...(nativeHistoryIssue && runtimeHistoryTargets && process.platform === 'linux'
        ? { runtimeHistory: await runtimeRows(cwd) } : {}),
      sessions: sessions.map((s) => ({
        id: s.id,
        title: s.title,
        titleSource: s.titleSource,
        /* 标题修订号：前端用它拒绝迟到的列表 / SSE 标题，避免旧数据
         * 覆盖用户刚改的名字。 */
        titleRevision: s.titleRevision || 0,
        sessionId: s.sessionId,
        createdAt: s.createdAt,
        lastMessageAt: s.lastMessageAt,
        updatedAt: s.updatedAt,
        messageCount: s.messageCount,
        current: s.id === currentId,
        /* pending = 磁盘上还没有这个文件（刚开的新会话）。这种条目不能切、
         * 不能归档、不能删 —— 界面上也就不给它那些动作。 */
        pending: Boolean(s.pending),
        archived: !s.pending && Boolean(s.archived),
        truncated: s.truncated,
      })),
    };
  }

  /** 按 ID 找真实路径 —— 前端永远不传路径。 */
  function resolveId(id, cwd = runtime.getCurrentCwd()) {
    if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id) || !cwd) return null;
    const want = normCwd(cwd);
    for (const candidate of candidateFiles(cwd)) {
      const f = candidate.file;
      if (sessionId(f) !== id) continue;
      const s = summarize(f, candidate.witness, ROOT, candidate.rootWitness);
      if (!s) return null;
      // 双重确认：这条会话确实属于当前项目
      if (normCwd(s.cwd) !== want) return null;
      return s;
    }
    return null;
  }

  async function resolveIdAsync(id, cwd = runtime.getCurrentCwd()) {
    if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id) || !cwd) return null;
    const want = normCwd(cwd);
    for (const candidate of await candidateFilesAsync(cwd)) {
      if (sessionId(candidate.file) !== id) continue;
      const s = await summarizeAsync(candidate.file, candidate.witness, ROOT, candidate.rootWitness);
      if (!s || normCwd(s.cwd) !== want) return null;
      return s;
    }
    return null;
  }

  async function filesInRootAsync(root, { requireComplete = false } = {}) {
    const out = [];
    if (!nativeFiles) return out;
    let rootWitness;
    try { rootWitness = await nativeFiles.capture(root, '.'); }
    catch (error) {
      if (requireComplete && error?.code !== 'secure_files_not_found') throw lookupUnconfirmed();
      return out;
    }
    if (!rootWitness || rootWitness.target?.type !== 'dir') return out;
    const append = (relative, entries) => {
      for (const entry of entries) if (entry.type === 'file' && entry.name.endsWith('.jsonl')) {
        out.push({ file: path.join(root, relative === '.' ? '' : relative, entry.name), witness: entry.witness, rootWitness });
      }
    };
    try {
      const listed = await nativeFiles.list(root, '.', { witness: rootWitness, rootWitness });
      if (requireComplete && listed.complete !== true) throw lookupUnconfirmed();
      const top = listed.entries || [];
      append('.', top);
      for (const entry of top) if (entry.type === 'dir') {
        const rel = entry.name;
        const dirWitness = entry.witness;
        if (!dirWitness || dirWitness.target?.type !== 'dir') {
          if (requireComplete) throw lookupUnconfirmed();
          continue;
        }
        const listedChildren = await nativeFiles.list(root, rel, { witness: dirWitness, rootWitness });
        if (requireComplete && listedChildren.complete !== true) throw lookupUnconfirmed();
        const children = listedChildren.entries || [];
        append(rel, children);
      }
    } catch {
      if (requireComplete) throw lookupUnconfirmed();
      /* A missing/unavailable root has no resolvable sessions. */
    }
    return out;
  }

  async function resolveManyByUuidAsync(uuids, cwd = runtime.getCurrentCwd(), options = {}) {
    const want = new Set((Array.isArray(uuids) ? uuids : []).filter((u) => isSafeSessionId(u)));
    const out = new Map();
    if (!want.size || !cwd) return out;
    for (const root of [ROOT, ...EXTRA_ROOTS]) {
      const matching = [];
      for (const candidate of await filesInRootAsync(root, options)) {
        const m = /_([^_/\\]+)\.jsonl$/.exec(path.basename(candidate.file));
        if (!m) continue;
        let id = '';
        try { id = decodeURIComponent(m[1]); } catch { continue; }
        if (!want.has(id) || out.has(id)) continue;
        matching.push({ id, candidate });
      }
      const summaries = await summarizeCandidatesAsync(matching.map(item => item.candidate), root, options);
      for (let index = 0; index < matching.length; index++) {
        const { id } = matching[index], s = summaries[index];
        if (out.has(id) || !s || s.sessionId !== id || !isInsideProject(s.cwd, cwd)) continue;
        out.set(id, s);
      }
    }
    return out;
  }

  async function resolveByUuidAsync(uuid, cwd = runtime.getCurrentCwd(), options = {}) {
    if (!isSafeSessionId(uuid)) return null;
    return (await resolveManyByUuidAsync([uuid], cwd, options)).get(uuid) || null;
  }

  /* ---------- P7：按 pi 的会话 id 精确定位 ----------
   *
   * 用途只有一个：从「任务的某次执行」跳到那条会话（见 server/planner/index.js
   * 的 open-session 路由）。与上面的 resolveId 有三点不同，都是刻意的：
   *
   *   1. **输入是 pi 的会话 id（UUID 形态），不是我们那个路径 sha1。**
   *      任务元数据里存的就是这个 —— 它跟着会话走，文件改名/移动都不会失配。
   *   2. **扫描范围包含 EXTRA_ROOTS**（Planner 的会话目录）。
   *   3. **归属判定放宽成「在项目内」而不是「cwd 完全相等」。**
   *      原因是任务的工作目录可以是子目录（`workingDirectory: 'src'`），
   *      那种会话的 header.cwd 是 `<项目>/src`，严格相等会把它判成别的项目。
   *      「在项目内」仍然是「不可能切到别的项目上去」—— 只是把「本项目的子目录」
   *      也算进来。这条放宽**只作用于本函数**，`ownedSessions()` 的严格规则不动。
   */
  function isInsideProject(target, projectRoot) {
    const t = normCwd(target);
    const p = normCwd(projectRoot);
    if (!t || !p) return false;
    if (t === p) return true;
    return t.startsWith(p + path.sep);
  }

  /** 列出一个根目录下的 .jsonl：根目录本身 + 它的一层子目录。
   *  默认根是 `<agentDir>/sessions/<cwd 编码>/`（一层子目录），
   *  而 `--session-dir` 指定的目录是**平铺**的（pi 的 SessionManager 直接用这个
   *  目录，不再按 cwd 分子目录）—— 所以两种形状都要覆盖。 */
  function filesInRoot(root) {
    const out = [];
    if (!nativeFiles) return out;
    const rootWitness = secureWitness(root, '.');
    if (!rootWitness || rootWitness.target?.type !== 'dir') return out;
    const append = (relative, entries) => {
      for (const entry of entries) if (entry.type === 'file' && entry.name.endsWith('.jsonl')) {
        out.push({ file: path.join(root, relative === '.' ? '' : relative, entry.name), witness: entry.witness, rootWitness });
      }
    };
    try {
      const top = secureFiles.listSync(root, '.', { witness: rootWitness, rootWitness }).entries || [];
      append('.', top);
      for (const entry of top) if (entry.type === 'dir') {
        const rel = entry.name;
        const dirWitness = secureWitnessWithOptions(root, rel, { rootWitness });
        if (!dirWitness || dirWitness.target?.type !== 'dir') continue;
        const children = secureFiles.listSync(root, rel, { witness: dirWitness, rootWitness }).entries || [];
        append(rel, children);
      }
    } catch {
      /* 根目录不存在很正常（还没有任何会话） */
    }
    return out;
  }

  /**
   * 按 pi 的会话 id 找会话。
   *
   * 先用**文件名后缀**筛（pi 的命名是 `<ISO 时间戳>_<encodeURIComponent(id)>.jsonl`，
   * 见 `sessionFileName`），再读 header 核对 id 与 cwd —— 文件名只是线索，
   * 归属仍然只认 header（和 ownedSessions 同一条规矩）。
   *
   * @returns {object|null} 与 summarize() 同形状（含 `file`，**绝对路径，不外传**）
   */
  /**
   * 批量版：一次扫描解析多个会话 id。
   *
   * 存在的理由是**避免 N+1**（规格 §34）：一个 Plan 详情要显示每个 attempt 的会话，
   * 逐个调 resolveByUuid 会把会话目录扫 N 遍。这里把目录只走一遍，
   * 用文件名里那段 id 先筛（pi 的命名是 `<时间戳>_<encodeURIComponent(id)>.jsonl`），
   * 命中的再读 header 核对 —— 与单条版是同一条判据，只是不再重复扫目录。
   *
   * @returns {Map<string, object>} id → summarize() 结果（找不到的 id 不在 Map 里）
   */
  function resolveManyByUuid(uuids, cwd = runtime.getCurrentCwd()) {
    const want = new Set((Array.isArray(uuids) ? uuids : []).filter((u) => isSafeSessionId(u)));
    const out = new Map();
    if (!want.size) return out;
    if (!cwd) return out;
    for (const root of [ROOT, ...EXTRA_ROOTS]) {
      for (const candidate of filesInRoot(root)) {
        const f = candidate.file;
        const m = /_([^_/\\]+)\.jsonl$/.exec(path.basename(f));
        if (!m) continue;
        let id = '';
        try {
          id = decodeURIComponent(m[1]);
        } catch {
          continue; // 文件名里的转义坏了，跳过这个文件
        }
        if (!want.has(id) || out.has(id)) continue;
        const s = summarize(f, candidate.witness, root, candidate.rootWitness);
        if (!s || s.sessionId !== id) continue;
        if (!isInsideProject(s.cwd, cwd)) continue;
        out.set(id, s);
      }
    }
    return out;
  }

  /** 按 pi 的会话 id 找会话（单条 = 批量版的封装，保证两者判据永远一致）。 */
  function resolveByUuid(uuid, cwd = runtime.getCurrentCwd()) {
    if (!isSafeSessionId(uuid)) return null; // 前端传进来的，先挡住路径类输入
    return resolveManyByUuid([uuid], cwd).get(uuid) || null;
  }

  /* ---------- 归档 / 删除（Pi GUI 自己的状态，不碰 pi） ---------- */

  /** 读 flags。文件缺失是合法的「空」；文件存在但损坏、不可读或 DATA 根
   *  无法证明时返回 null —— 那是「不可用」，不能伪装成用户从未归档/删除。 */
  function readFlags() {
    if (nativeFiles) {
      try {
        const rootWitness = secureWitness(DATA, '.');
        if (!rootWitness || rootWitness.target?.type !== 'dir') return null;
        const fileWitness = secureWitnessWithOptions(DATA, FLAGS_FILE, { rootWitness });
        if (!fileWitness) return null;
        if (fileWitness.target?.type === 'missing') return { archived: [], deleted: [] };
        if (fileWitness.target?.type !== 'file') return null;
        const value = nativeFiles.readSync(DATA, FLAGS_FILE, { witness: fileWitness, rootWitness, maxBytes: 8 * 1024 * 1024 });
        const j = JSON.parse(value.bytes.toString('utf8'));
        if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
        return {
          archived: Array.isArray(j.archived) ? j.archived.filter((x) => typeof x === 'string') : [],
          deleted: Array.isArray(j.deleted) ? j.deleted.filter((x) => x && typeof x === 'object') : [],
        };
      } catch { return null; }
    }
    return null;
  }

  async function readFlagsStateAsync() {
    if (!nativeFiles) throw new Error('secure_files_unsupported');
    let rootWitness;
    try { rootWitness = await nativeFiles.capture(DATA, '.'); }
    catch (error) {
      if (error?.code === 'secure_files_not_found') return { flags: { archived: [], deleted: [] }, rootWitness: null };
      throw error;
    }
    if (rootWitness.target?.type !== 'dir') throw new Error('secure_flags_root_invalid');
    const fileWitness = await nativeFiles.capture(DATA, FLAGS_FILE, { rootWitness });
    if (fileWitness.target?.type === 'missing') return { flags: { archived: [], deleted: [] }, rootWitness, fileWitness };
    if (fileWitness.target?.type !== 'file') throw new Error('secure_flags_file_invalid');
    const value = await nativeFiles.read(DATA, FLAGS_FILE, { witness: fileWitness, rootWitness, maxBytes: 8 * 1024 * 1024 });
    let j;
    try { j = JSON.parse(value.bytes.toString('utf8')); }
    catch { throw new Error('secure_flags_invalid'); }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('secure_flags_invalid');
    return {
      flags: {
        archived: Array.isArray(j.archived) ? j.archived.filter((x) => typeof x === 'string') : [],
        deleted: Array.isArray(j.deleted) ? j.deleted.filter((x) => x && typeof x === 'object') : [],
      },
      rootWitness,
      fileWitness,
    };
  }

  async function readFlagsAsync() {
    try { return { ...(await readFlagsStateAsync()).flags, unavailable: false }; }
    catch { return { archived: [], deleted: [], unavailable: true }; }
  }

  /** 通过受控 writer 保存 flags；保留现有版本和记录格式。 */
  function writeFlags(flags) {
    const body = JSON.stringify(
      {
        version: 1,
        /* Archive/delete flags are per-session state, not an admission window.
         * Trimming them would silently resurrect old sessions once the user has
         * more records than the trim threshold. */
        archived: [...new Set(flags.archived)],
        deleted: flags.deleted,
      },
      null,
      2
    );
    if (nativeFiles) {
      const rootWitness = ensureSecureDir(DATA);
      const existing = nativeFiles.captureSync(DATA, FLAGS_FILE, { rootWitness });
      nativeFiles.writeSync(DATA, FLAGS_FILE, Buffer.from(body, 'utf8'), { expected: existing, rootWitness });
      return;
    }
    throw new Error('secure_files_unsupported');
  }

  async function ensureSecureDirAsync(location) {
    if (!nativeFiles) throw new Error('secure_files_unsupported');
    let ancestor = location, witness;
    for (;;) {
      try { witness = await nativeFiles.capture(ancestor); break; }
      catch (error) {
        if (error.code !== 'secure_files_not_found' || path.dirname(ancestor) === ancestor) throw error;
        ancestor = path.dirname(ancestor);
      }
    }
    if (witness.target?.type !== 'dir') throw new Error('secure_files_parent_unavailable');
    if (ancestor === location) return witness;
    await nativeFiles.ensureDir(ancestor, relativeUnder(ancestor, location), { rootWitness: witness });
    return nativeFiles.capture(location);
  }

  /** flags 里用的键：pi 的 sessionId 优先（稳定），退到我们自己的路径 ID。 */
  const flagKey = (s) => s.sessionId || s.id;

  /** 问 pi 当前会话是哪个（只回我们的稳定 ID，不回路径）。 */
  async function currentSessionId() {
    if (!rpc || typeof rpc.request !== 'function') return null;
    const st = piState(await rpc.request({ type: 'get_state' }));
    return st.ok ? sessionId(st.sessionFile) : null;
  }

  function runtimeMutationFailure(target) {
    return target.sessionId && runtimeMutationBlocked(target.sessionId)
      ? { ok: false, code: 'session_running', error: '此会话仍在运行或正在启动，请先关闭会话。' } : null;
  }

  /* Project mutations do not inherit Classic's cwd/owner. The registered
   * project authorizes lookup, never a renderer-supplied native file path.
   * Keep the witness local to this operation, including in-place file changes. */
  const mutationUnavailable = (code = 'session_unavailable') => ({ ok: false, code, error: '项目或会话已变化，请刷新后重试。' });
  function sameWitness(a, b) {
    const info = value => value && [value.name, value.type, value.identity,
      ...(value.type === 'file' ? [value.size, value.lastWrite, value.links, value.contentHash ?? null] : [])];
    const key = value => value && [value.version, value.path, info(value.root),
      value.rootChain?.map(info), value.parents?.map(info), info(value.target)];
    return Boolean(a && b) && JSON.stringify(key(a)) === JSON.stringify(key(b));
  }
  async function authorizeMutationTarget(target) {
    try {
      const relative = relativeUnder(target.root, target.file);
      if (!relative || !target.witness || !target.rootWitness) return null;
      // A list/read witness never authorizes a mutation. Re-read under the
      // strict writer-sharing policy, retaining the original directory chain,
      // leaf and version; validate ownership inside that same pinned read.
      const value = await nativeFiles.read(target.root, relative, {
        witness: target.witness, rootWitness: target.rootWitness, maxBytes: MAX_READ_BYTES,
      });
      if (!value?.bytes || !value.witness || value.witness.authorization === 'read') return null;
      const header = JSON.parse(value.bytes.toString('utf8').split('\n')[0]);
      if (header?.type !== 'session' || header.id !== target.sessionId
        || normCwd(header.cwd) !== normCwd(target.cwd)) return null;
      return { ...target, witness: value.witness };
    } catch { return null; }
  }
  async function projectMutationTarget(id, project, expectedSessionId) {
    if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id) || !isSafeSessionId(expectedSessionId)) return mutationUnavailable('invalid_request');
    const registered = registeredSessionProject(project);
    if (!registered) return mutationUnavailable('unknown_project');
    const workspace = await secureWitnessAsync(registered, '.');
    if (!workspace || workspace.target?.type !== 'dir') return mutationUnavailable('stale_workspace');
    let target = await resolveIdAsync(id, registered);
    if (!target || !isSafeSessionId(target.sessionId) || target.sessionId !== expectedSessionId) return mutationUnavailable();
    const blocked = projectMutationFailure(target);
    if (blocked) return blocked;
    target = await authorizeMutationTarget(target);
    if (!target) return mutationUnavailable();
    let flagState;
    try { await ensureSecureDirAsync(DATA); flagState = await readFlagsStateAsync(); } catch { return mutationUnavailable(); }
    if (flagState.flags.deleted.some(item => item.sessionId === flagKey(target))) return mutationUnavailable();
    return { ok: true, target, project: registered, workspace, flagsRootWitness: flagState.rootWitness };
  }
  function projectMutationFailure(target) {
    if (mutationBlocked(target.sessionId)) return { ok: false, code: 'edit_in_progress', error: '该会话有编辑事务进行中，请稍候。' };
    return runtimeMutationFailure(target);
  }
  function classicMutationWitness() {
    return [runtime.getCurrentCwd(), runtime.getWorkspaceGeneration?.(),
      rpc?.providerSessionEpoch?.(), rpc?.getState?.().bridgeRun];
  }
  function captureSwitchScope() {
    const classic = JSON.stringify(classicMutationWitness());
    return () => JSON.stringify(classicMutationWitness()) === classic && !rpc?.providerSessionChanging?.();
  }
  async function mutateProject(id, project, expectedSessionId, action) {
    const captured = await projectMutationTarget(id, project, expectedSessionId);
    if (!captured.ok) return captured;
    if (!rpc || typeof rpc.request !== 'function') return mutationUnavailable('rpc_unavailable');
    const blocked = projectMutationFailure(captured.target);
    if (blocked) return blocked;
    const classic = classicMutationWitness();
    if (rpc?.providerSessionChanging?.()) return mutationUnavailable('session_in_use');
    let current;
    try { current = await currentSessionId(); }
    catch { return mutationUnavailable(); }
    if (registeredSessionProject(captured.project) !== captured.project) return mutationUnavailable('unknown_project');
    const workspace = await secureWitnessAsync(captured.project, '.', { witness: captured.workspace });
    const target = await authorizeMutationTarget(captured.target);
    let flagState;
    try { flagState = await readFlagsStateAsync(); } catch { return mutationUnavailable(); }
    if (!workspace || !target || flagState.flags.deleted.some(item => item.sessionId === flagKey(target))) return mutationUnavailable();
    const fresh = { ...captured, workspace, target, flagsRootWitness: flagState.rootWitness };
    if (!sameWitness(fresh.workspace, captured.workspace)) return mutationUnavailable('stale_workspace');
    if (fresh.target.sessionId !== captured.target.sessionId
      || !sameWitness(fresh.target.witness, captured.target.witness)
      || !sameWitness(fresh.target.rootWitness, captured.target.rootWitness)
      || captured.flagsRootWitness && !sameWitness(fresh.flagsRootWitness, captured.flagsRootWitness)) return mutationUnavailable();
    if (JSON.stringify(classicMutationWitness()) !== JSON.stringify(classic)
      || rpc?.providerSessionChanging?.() || !current && rpc?.getState?.().piRunning) return mutationUnavailable('session_in_use');
    const live = projectMutationFailure(fresh.target);
    if (live) return live;
    if (current === id) return { ok: false, code: 'session_in_use', error: '当前会话正在使用，请先切换到其它会话再归档或删除。' };
    return action(fresh.target, {
      flagsRootWitness: fresh.flagsRootWitness,
      authorizations: [{ root: fresh.project, witness: captured.workspace }],
      finalCheck: () => {
        if (registeredSessionProject(fresh.project) !== fresh.project) return mutationUnavailable('unknown_project');
        if (JSON.stringify(classicMutationWitness()) !== JSON.stringify(classic)
          || rpc?.providerSessionChanging?.()) return mutationUnavailable('session_in_use');
        return projectMutationFailure(fresh.target);
      },
    });
  }

  async function mutateClassic(id, action, { protectActive = true } = {}) {
    const classic = classicMutationWitness(), cwd = runtime.getCurrentCwd();
    const workspace = cwd && await secureWitnessAsync(cwd);
    if (!workspace || workspace.target?.type !== 'dir') return mutationUnavailable('stale_workspace');
    let target = await resolveIdAsync(id, cwd);
    if (!target) return { ok: false, code: 'session_unavailable', error: '找不到这个会话（可能已被删除，或不属于当前项目）' };
    const checkBlocked = value => mutationBlocked(value.sessionId)
      ? { ok: false, code: 'edit_in_progress', error: '该会话有编辑事务进行中，请稍候。' }
      : protectActive ? runtimeMutationFailure(value) : null;
    const blocked = checkBlocked(target);
    if (blocked) return blocked;
    target = await authorizeMutationTarget(target);
    if (!target) return mutationUnavailable();
    let state;
    try { await ensureSecureDirAsync(DATA); state = await readFlagsStateAsync(); } catch { return mutationUnavailable(); }
    let current;
    try { if (protectActive) current = await currentSessionId(); } catch { return mutationUnavailable(); }
    if (protectActive && current === id) return { ok: false, code: 'session_in_use', error: '不能操作正在进行的会话，请先切换到其它会话。' };
    const fresh = await authorizeMutationTarget(target);
    if (!fresh || !sameWitness(target.witness, fresh.witness) || !sameWitness(target.rootWitness, fresh.rootWitness)) return mutationUnavailable();
    return action(fresh, {
      flagsRootWitness: state.rootWitness,
      authorizations: [{ root: cwd, witness: workspace }],
      finalCheck: () => {
        if (JSON.stringify(classicMutationWitness()) !== JSON.stringify(classic)
          || rpc?.providerSessionChanging?.() || protectActive && !current && rpc?.getState?.().piRunning) return mutationUnavailable('stale_workspace');
        return checkBlocked(fresh);
      },
    });
  }

  async function mutationFlags(context) {
    await ensureSecureDirAsync(DATA);
    const state = await readFlagsStateAsync();
    if (context.flagsRootWitness && !sameWitness(context.flagsRootWitness, state.rootWitness)) throw new Error('secure_flags_root_changed');
    return state;
  }

  function uncertainMutation(error, extra = {}) {
    if (error?.code !== 'secure_files_commit_unknown') return null;
    return { ok: false, code: error.code, commitState: 'unknown',
      verification: error.verification || [{ state: 'unavailable' }], ...extra };
  }

  async function publishFlags(flags, state, authorizations = [], beforeDispatch = null) {
    const bytes = Buffer.from(JSON.stringify({ version: 1, archived: [...new Set(flags.archived)], deleted: flags.deleted }, null, 2));
    await nativeFiles.write(DATA, FLAGS_FILE, bytes, { expected: state.fileWitness, rootWitness: state.rootWitness,
      authorizations, ...(beforeDispatch ? { beforeDispatch } : {}) });
  }

  /**
   * 归档 / 取消归档。
   * 归档只影响**我们的列表**：文件原地不动，pi 也照旧看得见它。
   * 这样「归档」是可逆的纯组织动作，不会让 pi 的 --continue 行为变得不可预测。
   */
  async function setArchived(id, archived, project = null, expectedSessionId = null) {
    const action = (target, context) => archiveTarget(id, archived, target, context);
    return project !== null ? mutateProject(id, project, expectedSessionId, action) : mutateClassic(id, action, { protectActive: Boolean(archived) });
  }
  async function archiveTarget(id, archived, target, context) {
    const key = flagKey(target);
    let dispatchFailure = null;
    try {
      const state = await mutationFlags(context), flags = state.flags;
      const set = new Set(flags.archived);
      if (archived) set.add(key); else set.delete(key);
      flags.archived = [...set];
      const blocked = context.finalCheck();
      if (blocked) return blocked;
      await publishFlags(flags, state, context.authorizations, () => {
        dispatchFailure = context.finalCheck();
        if (dispatchFailure) throw Object.assign(new Error(dispatchFailure.code), dispatchFailure);
      });
    } catch (error) {
      return dispatchFailure || uncertainMutation(error) || { ok: false, code: 'archive_write_failed', error: '写不进归档记录，请稍后重试。' };
    }
    return { ok: true, id, archived: Boolean(archived), title: target.title };
  }

  /**
   * 删除（软删除）。
   *
   * **不是 unlink** —— 会话文件是用户真实的对话记录，一次误点不该是不可逆的。
   * 把文件移进 `<PI_GUI_DATA>/trash-sessions/`，并把「原来是谁」记进 flags，
   * 所以事后还能人工找回（README 里写了位置）。
   *
   * 当前会话拒绝删除：pi 正开着那个文件往里追加，删掉它等于把正在写的会话弄坏。
   */
  async function remove(id, project = null, expectedSessionId = null) {
    const action = (target, context) => removeTarget(id, target, context);
    return project !== null ? mutateProject(id, project, expectedSessionId, action) : mutateClassic(id, action);
  }
  async function removeTarget(id, target, context) {
    const key = flagKey(target);
    // Header IDs are data. Only Pi's safe-ID grammar can become a trash
    // basename; Windows device names require an independent rejection.
    if (!isSafeSessionId(key) || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(key)) return mutationUnavailable('invalid_session_id');
    const name = `${key}.jsonl`;
    let state, dispatchFailure = null;
    try {
      state = await mutationFlags(context);
      const trash = await secureTrashStateAsync(state.rootWitness);
      if (!sameWitness(state.rootWitness, trash.rootWitness)) throw new Error('secure_flags_root_changed');
      const relative = relativeUnder(target.root, target.file);
      if (!relative || !target.witness || !target.rootWitness) throw new Error('secure_files_witness_required');
      const blocked = context.finalCheck();
      if (blocked) return blocked;
      // Recheck the JS owner/generation immediately before queued dispatch.
      // The native operation independently pins the source, both root/parent
      // chains and the non-replacing destination throughout the move.
      await nativeFiles.move(target.root, relative, `${TRASH_DIR}/${name}`, {
        destRoot: DATA, sourceWitness: target.witness, rootWitness: target.rootWitness,
        destRootWitness: state.rootWitness, destParentWitness: trash.trashWitness,
        authorizations: context.authorizations,
        beforeDispatch: () => {
          dispatchFailure = context.finalCheck();
          if (dispatchFailure) throw Object.assign(new Error(dispatchFailure.code), dispatchFailure);
        },
      });
    } catch (error) {
      if (dispatchFailure) return dispatchFailure;
      const unknown = uncertainMutation(error);
      if (unknown) return unknown;
      return { ok: false, code: 'delete_failed', error: '删除失败，请稍后重试。' };
    }

    /* 会话文件已经进了回收站，Pi GUI 自己的标题元数据也一并清掉，
     * 免得同一 UUID 的残留元数据在以后意外复活。 */
    try { titles?.forgetClassic?.(target.sessionId); } catch { /* 元数据清理失败不影响删除结果 */ }

    try {
      const flags = state.flags;
      flags.archived = flags.archived.filter((x) => x !== key);
      flags.deleted.push({
        sessionId: key,
        title: target.title,
        cwd: target.cwd,
        messageCount: target.messageCount,
        bytes: target.bytes,
        deletedAt: Date.now(),
        trashedAs: name,
      });
      await publishFlags(flags, state);
    } catch (error) {
      const unknown = uncertainMutation(error, { moved: true, id });
      if (unknown) return unknown;
      return { ok: false, code: 'delete_metadata_failed', moved: true, id,
        error: '会话已移入回收站，但删除记录未能保存，请刷新后检查回收站。' };
    }
    return { ok: true, id, title: target.title };
  }

  /**
   * 真的去切一个**已经解析好的**目标。
   *
   * 与 switchTo 分开，是因为调用方有两种：侧栏点一条会话（先按我们自己的 ID 解析），
   * 以及 Planner 从任务跳到会话（先按 pi 的会话 id 解析）。两者解析方式不同，
   * **切换这一步必须完全相同** —— 否则「从侧栏切」和「从任务切」会走上两条
   * 逐渐分叉的代码路径，而分叉出来的那条迟早会漏掉某个收尾动作。
   */
  async function switchToTarget(target, scopeCurrent = captureSwitchScope()) {
    const blocked = switchBlocked(target);
    if (blocked) {
      const code = typeof blocked === 'string' ? blocked : 'session_running';
      return { ok: false, code, error: code === 'edit_in_progress'
        ? '消息编辑事务进行中，请稍候。'
        : '该执行交接会影响正在运行的会话，请从所属会话入口继续。' };
    }
    if (!rpc || typeof rpc.request !== 'function') return { ok: false, code: 'no-rpc', error: 'pi 未连接，无法切换会话' };
    // 调用方在异步定位前捕获；在最后一次同步回调后、实际 RPC 前核验同一 Classic owner。
    if (!scopeCurrent()) return mutationUnavailable('stale_workspace');
    const res = await rpc.request({ type: 'switch_session', sessionPath: target.file });
    if (!res) return { ok: false, code: 'no-answer', error: 'pi 没有应答（可能正在忙，或子进程未运行）' };
    if (res.__error) return { ok: false, code: 'failed', error: 'Pi 未能切换会话，请刷新会话列表后重试。' };
    if (res.cancelled) return { ok: false, code: 'cancelled', error: '切换被扩展取消了' };
    return {
      ok: true, id: target.id, title: target.title,
      titleSource: target.titleSource || null,
      titleRevision: Number.isSafeInteger(target.titleRevision) ? target.titleRevision : 0,
      sessionId: target.sessionId,
    };
  }

  async function switchTo(id) {
    const scopeCurrent = captureSwitchScope(), cwd = runtime.getCurrentCwd();
    const target = await resolveIdAsync(id, cwd);
    if (!scopeCurrent()) {
      return mutationUnavailable('stale_workspace');
    }
    if (!target) return { ok: false, code: 'not-found', error: '找不到这个会话（可能已被删除，或不属于当前项目）' };
    return switchToTarget(target, scopeCurrent);
  }

  async function history(id, project = null) {
    const cwd = project === null ? runtime.getCurrentCwd() : project;
    if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id) || !cwd || !readHistory) return { ok: false, code: 'history_unavailable' };
    if (project !== null && !getProjects().some(p => typeof p.path === 'string' && normCwd(p.path) === normCwd(project))) return { ok: false, code: 'unknown_project' };
    const target = await resolveIdAsync(id, cwd);
    if (!target) return { ok: false, code: 'history_unavailable',
      ...(!nativeFiles ? { nativeHistoryIssue: 'secure_files_unsupported' } : {}) };
    return historyTarget(target);
  }
  async function historyTarget(target) {
    if (!readHistory) return { ok: false, code: 'history_unavailable' };
    try {
      const nativeRead = await secureReadAsync(target.root, target.file, target.witness, MAX_READ_BYTES, 'tail', target.rootWitness);
      if (!nativeRead) return { ok: false, code: 'history_unavailable' };
      const truncated = nativeRead.witness.target.size > MAX_READ_BYTES;
      // The header and bounded tail are from one verified native window.
      // Separate reads cannot prove ownership across an in-place rewrite.
      const header = JSON.parse((nativeRead.header || nativeRead.bytes).toString('utf8').split('\n')[0]);
      const result = await readHistory(target.file, { cwd: target.cwd, sessionId: target.sessionId,
        secureRead: { ok: true, text: nativeRead.bytes.toString('utf8'), size: nativeRead.witness.target.size,
          truncated, header, readState: nativeRead.readState, readVersion: nativeRead.readVersion,
          offset: nativeRead.offset, bytesRead: nativeRead.bytesRead } });
      if (!result?.ok) return { ok: false, code: 'history_unavailable' };
      return {
        ok: true, id: target.id, sessionId: target.sessionId, title: target.title,
        titleRevision: Number.isSafeInteger(target.titleRevision) ? target.titleRevision : 0,
        messages: result.messages, truncated: result.truncated === true,
        ...(result.incompleteTail ? { incompleteTail: true } : {}),
        ...(result.execution ? { execution: result.execution } : {}),
      };
    } catch { return { ok: false, code: 'history_unavailable' }; }
  }

  async function rename(name) {
    const clean = String(name || '').trim().slice(0, 120);
    if (!clean) return { ok: false, error: '名字不能为空' };
    if (!rpc || typeof rpc.request !== 'function') return { ok: false, error: 'pi 未连接' };
    const cur = await currentSessionId();
    if (cur && mutationBlocked(cur)) return { ok: false, code: 'edit_in_progress', error: '该会话有编辑事务进行中，请稍候。' };
    const res = await rpc.request({ type: 'set_session_name', name: clean });
    if (!res) return { ok: false, code: 'no-answer', error: 'Pi 没有应答。' };
    if (res.__error) return { ok: false, code: 'failed', error: 'Pi 未能重命名会话，请稍后重试。' };
    return { ok: true, name: clean };
  }

  /** 解析 POST body 并取出会话 ID。三条路由（switch / archive / delete）共用，
   * 免得同一个校验复制三遍、各自漏一条。 */
  async function readId(req) {
    const raw = await readBody(req).catch((err) => ({ __tooBig: String(err.message || err) }));
    if (raw && raw.__tooBig) return { err: { status: 413, body: { ok: false, error: raw.__tooBig } } };
    let body;
    try {
      body = parseJsonObject(raw);
    } catch {
      return { err: { status: 400, body: { ok: false, error: '请求体不是合法 JSON' } } };
    }
    if (typeof body.id !== 'string' || !body.id || body.id.length > 64
      || Object.keys(body).some(key => !['id', 'archived'].includes(key))
      || body.archived !== undefined && typeof body.archived !== 'boolean') {
      return { err: { status: 400, body: { ok: false, error: '缺少合法的会话 ID' } } };
    }
    return { id: body.id, body };
  }

  async function handle(req, res, url) {
    const p = url.pathname;
    if (p === '/api/sessions/project-archive' || p === '/api/sessions/project-delete') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, code: 'invalid_request' });
      let body;
      try { body = parseJsonObject(await readBody(req), { allowEmpty: false }); }
      catch (error) { if (sendRequestError(res, error)) return; throw error; }
      const archive = p === '/api/sessions/project-archive';
      const keys = archive ? ['id', 'project', 'sessionId', 'archived'] : ['id', 'project', 'sessionId'];
      if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some(key => !keys.includes(key))
        || typeof body.project !== 'string' || !body.project.trim()
        || typeof body.id !== 'string' || !/^[a-f0-9]{16}$/.test(body.id)
        || !isSafeSessionId(body.sessionId) || archive && typeof body.archived !== 'boolean') return json(res, 400, mutationUnavailable('invalid_request'));
      return json(res, 200, archive ? await setArchived(body.id, body.archived, body.project, body.sessionId)
        : await remove(body.id, body.project, body.sessionId));
    }
    if (p === '/api/sessions/history') {
      if (req.method !== 'GET') return json(res, 405, { ok: false, code: 'invalid_request' });
      const result = await history(url.searchParams.get('id'), url.searchParams.get('project'));
      return json(res, result.ok ? 200 : 409, result);
    }
    if (p === '/api/sessions') {
      if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'Method not allowed' });
      try {
        return json(res, 200, await list(url.searchParams.has('project') ? url.searchParams.get('project') : null));
      } catch (err) {
        // 列表打不开是最糟的结果 —— 兜底成 200 + 空列表 + 诊断
        return json(res, 200, { ok: false, error: String(err.message || err), hasProject: false, sessions: [], diagnostics: [{ level: 'error', message: `扫描会话时出错：${err.message}` }] });
      }
    }
    if (p === '/api/sessions/switch') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'Method not allowed' });
      const { id, err } = await readId(req);
      if (err) return json(res, err.status, err.body);
      // 业务失败一律回 200 + ok:false —— 前端只看 ok 字段，不必分辨状态码
      return json(res, 200, await switchTo(id));
    }
    if (p === '/api/sessions/name') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'Method not allowed' });
      let body;
      try {
        body = parseJsonObject(await readBody(req));
      } catch (error) {
        if (sendRequestError(res, error)) return;
        throw error;
      }
      if (typeof body.name !== 'string' || Object.keys(body).some(key => key !== 'name')) return json(res, 400, { ok: false, code: 'invalid_request' });
      return json(res, 200, await rename(body.name));
    }
    if (p === '/api/sessions/archive') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'Method not allowed' });
      const { id, body, err } = await readId(req);
      if (err) return json(res, err.status, err.body);
      return json(res, 200, await setArchived(id, body.archived !== false));
    }
    if (p === '/api/sessions/delete') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'Method not allowed' });
      const { id, err } = await readId(req);
      if (err) return json(res, err.status, err.body);
      return json(res, 200, await remove(id));
    }
    return json(res, 404, { ok: false, error: 'Not found' });
  }

  return {
    handle,
    list,
    // Backend-only retention inventory, including recoverable soft-deleted trees.
    artifactSessionRoots: () => [ROOT, ...EXTRA_ROOTS, TRASH],
    switchTo,
    history,
    historyTarget,
    resolveProjectSession(id, project) {
      if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id) || typeof project !== 'string'
        || !getProjects().some(p => typeof p.path === 'string' && normCwd(p.path) === normCwd(project))) return null;
      return resolveId(id, project);
    },
    async resolveProjectSessionAsync(id, project) {
      if (typeof id !== 'string' || !/^[a-f0-9]{16}$/.test(id) || typeof project !== 'string'
        || !getProjects().some(p => typeof p.path === 'string' && normCwd(p.path) === normCwd(project))) return null;
      return resolveIdAsync(id, project);
    },
    rename,
    setArchived,
    remove,
    /* P7：给 Planner 用的两个原语。**必须是注入而不是 import** ——
     * 模块之间不许互相 import（`server.js → 模块` 是唯一的依赖方向）。
     * 由 server.js 把 sessions 实例注入 planner，planner 只调这两个方法。 */
    resolveByUuid,
    resolveManyByUuid,
    resolveByUuidAsync,
    resolveManyByUuidAsync,
    captureSwitchScope,
    switchToTarget,
    _internals: { sessionId, dirNameFor, summarize, normCwd, readFlags, writeFlags, isInsideProject, filesInRoot,
      summaryCacheStats: summaryCache.stats },
    /* 会话搜索（server/session-search.js）用的只读原语。
     *
     * 走**依赖注入**而不是 import —— 模块之间不许互相 import（`server.js → 模块`
     * 是唯一的依赖方向，`tests/modules.cjs` 有 DFS 找环守卫）。
     * 归属判定只有 ownedSessions 一处，搜索不许自己再实现一遍：
     * 两份判定迟早会漂，漂掉的那份就是跨项目读取的口子。 */
    forSearch: { ownedSessions, registeredSessionProject, runtimeRows, readFlags: readFlagsAsync,
      readCapped: readCappedAsync, readCappedBatch: readCappedBatchAsync,
      validateCandidate: async candidate => Boolean(candidate?.witness && candidate?.rootWitness
        && await secureReadAsync(candidate.root, candidate.file, candidate.witness, 0, 0, candidate.rootWitness)),
      normCwd, maxReadBytes: MAX_READ_BYTES },
    root: ROOT,
    extraRoots: EXTRA_ROOTS.slice(),
    agentDir: AGENT_DIR,
    dataDir: DATA,
  };
}
