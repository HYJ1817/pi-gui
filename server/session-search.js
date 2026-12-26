/* 会话全文搜索。
 *
 * ---------- 它解决的问题 ----------
 *
 * 一个项目用久了会攒下几十上百个会话。侧栏能列出它们、能切、能归档，
 * 但**没有一条路能回答「我以前问过什么」** —— 只能一条条点进去翻。
 *
 * 这个模块在**当前项目**的会话里做确定性的文本搜索：标题、用户消息正文、
 * assistant 的文本正文。命中之后由前端切到那个会话并滚到对应的那次提问。
 *
 * ---------- 为什么是独立模块 ----------
 *
 * sessions.js 已经 500+ 行，搜索再塞进去会把两件事混在一起。但**模块之间不许
 * 互相 import**（`server.js → 模块` 是唯一依赖方向，`tests/modules.cjs` 有 DFS
 * 找环守卫），所以这里不 import sessions.js，而是由 server.js 把 sessions
 * 实例**注入**进来 —— 正是本项目一贯的「工厂函数 + 依赖注入」。
 *
 * ---------- 归属判定只有一处 ----------
 *
 * 扫哪些文件、哪些算「当前项目的」、哪些被软删除了，**全部**问
 * `sessions.forSearch.ownedSessions()`。这里一个字都不重新实现 ——
 * 两份归属判定迟早会漂，漂掉的那份就是一个跨项目读取的口子。
 *
 * ---------- 不索引什么（都是有意的） ----------
 *
 * 只取 `content` 里 `type === 'text'` 的片段。于是**天然不含**：
 * toolResult 的大块输出、图片 base64、附件二进制、thinking、toolCall 参数、
 * system prompt、项目指令、planner 执行日志。这些要么噪声大、要么根本不是
 * 「面向用户显示的正文」，索引它们只会让结果变脏、让搜索变慢。
 *
 * ---------- 安全 ----------
 *
 * - 前端只传关键词与范围，**不传路径**，也不传会话 ID；
 * - 所有会话都过 ownedSessions 的 header.cwd 归属校验（与列表同一处判定）；
 * - 软删除的会话文件**已被移出** sessions 目录，结构上就不可能被搜到；
 * - 读取一律走上限读取（`readCapped`），单会话与单次请求都有字节预算；
 * - 每次读取绑定 sessions root、父目录链和候选文件的 native witness，拒绝链接与替换；
 * - 响应里**只有稳定 ID**（路径 sha1 前 16 位）与 pi 的 sessionId，
 *   没有任何绝对路径。
 *
 * ---------- 为什么可以缓存 ----------
 *
 * 每次请求都读取本次有界正文窗口。缓存只省去相同字节的解析，不能省去读取授权；
 * 仅当 root/父链/leaf 身份、实际窗口 SHA、offset、size 与 cap 全部相同才复用。
 * metadata 或历史 witness 的 contentHash 都不是本次正文的证明；unknown 会淘汰缓存。
 */
import fs from 'node:fs';
import { LIMITS as secureFileLimits } from '../lib/secure-files.js';
import { json } from './http-utils.js';
import { sessionMessageBody } from './pi-compat.js';
import { nativeHistoryWindow } from './session-history.js';
import { frameSessionJsonl } from '../lib/session-jsonl.js';
import { createSessionDerivedCache, sessionReadCacheVersion } from '../lib/session-derived-cache.js';

/** Resolve both ordinary-project and managed-worktree Runtime targets.
 * The two workspace systems have distinct project IDs and may fail independently
 * (for example, listing worktrees for a non-Git project). Keep this composition
 * injectable so the server and integration tests exercise the same path. */
export function createRuntimeSearchCandidates({ worktrees, ordinarySessions, getOrdinarySessions = null, getRegistry = () => null, projectIdentity = null } = {}) {
  return async (cwd, { forAgent = false, includeOrdinary = true } = {}) => {
    let registry = null, ordinary = ordinarySessions;
    try { registry = getRegistry(); } catch { return forAgent ? null : []; }
    try { if (typeof getOrdinarySessions === 'function') ordinary = getOrdinarySessions(); } catch { ordinary = null; }
    if (typeof registry?.searchTargets !== 'function') return forAgent ? null : [];
    const targets = [], seen = new Set();
    const append = projectId => {
      if (typeof projectId !== 'string' || !projectId) return;
      try {
        for (const target of registry.searchTargets(projectId, { forAgent }) || []) {
          const id = target?.locator?.conversationId;
          if (typeof id !== 'string' || !id || seen.has(id)) continue;
          seen.add(id);
          targets.push(target);
        }
      } catch { if (forAgent) targets.incomplete = true; }
    };
    if (includeOrdinary) try { append((await ordinary?.workspaceFor(cwd))?.projectId); }
    catch { if (forAgent) targets.incomplete = true; }
    try {
      const project = worktrees?.projectFor(cwd) || cwd;
      append(forAgent && projectIdentity ? projectIdentity(project) : (await worktrees?.list({ project }))?.projectId);
    } catch { if (forAgent) targets.incomplete = true; }
    return targets;
  };
}

/* 上限。存在的意义是**兜底**，不是「防恶意」—— 服务只监听回环，
 * 真正要防的是「一个异常的大会话把一次搜索拖死」。
 *
 * ⚠️ 这里**没有**「最多扫几个会话」这一项，是有意的：加一个数量上限会让
 * 「第 N 个以后的会话永远搜不到」（按更新时间倒序截断的话，越老的越搜不到）。
 * 一次搜索实际上被两样东西夹住：
 *   1. **单个会话读多少** —— `maxSessionBytes`；
 *   2. **一共读多少** —— `maxTotalBytes`，到顶就停，并在 `scanned.truncated` 里报出来。
 * 候选集由 `sessions.ownedSessions()` 扫描目录，没有「最多几个会话」的数量上限 ——
 * 数量上限会让第 N 个以后的会话永远搜不到。
 * 结果侧另有 `maxResults` / `maxMatchesPerSession`。 */
export const LIMITS = Object.freeze({
  /** 单个会话最多读多少字节（超出部分不索引，并在结果里标 truncated）。 */
  maxSessionBytes: 8 * 1024 * 1024,
  /** 单次搜索的总读取预算 —— 到顶就停，而不是无限读下去。 */
  maxTotalBytes: 48 * 1024 * 1024,
  /** 每个会话最多回几条命中。 */
  maxMatchesPerSession: 5,
  /** 最多回几个会话。 */
  maxResults: 30,
  /** snippet 的总长度上限。 */
  maxSnippet: 160,
  /** snippet 命中位置前后各留多少字。 */
  snippetPad: 60,
  /** 单条消息里最多找几处命中（只用来判断「有没有更多」，不全部展开）。 */
  maxHitsPerMessage: 3,
  /** 关键词长度上限（超出截断，不报错）。 */
  maxQuery: 64,
  /** 关键词最短长度 —— 1 个字符的查询几乎必然命中一切。 */
  minQuery: 2,
  /** 缓存里最多留几个会话的解析结果。 */
  maxCacheEntries: 8192,
  // At most 48MiB of searched windows: UTF-16 strings plus container headroom.
  // This is conservative retained-data accounting, not measured V8 heap usage.
  maxCacheBytes: 128 * 1024 * 1024,
  cacheTtlMs: 5 * 60 * 1000,
  /** 每处理多少个会话就让出一次事件循环。
   *
   * 搜索是「扫一堆文件 + 同步解析」，如果一口气跑完，几百个大会话会把事件循环
   * 按住几百毫秒到几秒 —— 表现是界面输入卡顿（这正是规格里点名要避免的）。
   * 分片让出把**单次占用**压到「yieldEvery 个会话」的量级，总耗时几乎不变。 */
  yieldEvery: 20,
});

/** 正则元字符转义 —— 关键词是用户输入，必须当字面量而不是模式。 */
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 折掉连续空白与换行（snippet 用）。 */
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();

/**
 * 只取 `content` 里 **type === 'text'** 的片段。
 *
 * 这就是「不索引 tool output / 图片 / thinking」的落点：它们是别的 type，
 * 自然进不来。不要为了方便改成「有 text 字段就取」—— toolCall 的参数、
 * 扩展自定义类型都可能带 text 字段。
 */
function textParts(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const out = [];
  for (const c of content) {
    if (c && c.type === 'text' && typeof c.text === 'string' && c.text) out.push(c.text);
  }
  return out.join('\n');
}

export function createSessionSearch({ runtime, sessions, runtimeCandidates = async () => [], readRuntimeCandidate = null, limits = {}, env = process.env } = {}) {
  const L = { ...LIMITS, ...limits };
  const P = sessions.forSearch;

  /* 路径 → { version, size, entries, truncated }；每次均重新读取实际正文窗口。 */
  const cache = createSessionDerivedCache({ maxBytes: L.maxCacheBytes, maxEntries: L.maxCacheEntries, ttlMs: L.cacheTtlMs });
  /** 解析一个会话文件 → 可搜索的消息序列。读不出来回 null（坏文件不拖垮搜索）。 */
  function parse(file, maxBytes, verified, expected) {
    const r = verified;
    if (!r || typeof r.text !== 'string' || r.readState !== undefined && r.readState !== 'complete') return null;

    const framed = frameSessionJsonl(r.text, { offset: r.offset ?? 0 });
    let lines = framed.ok ? framed.lines : null, values = framed.values;
    const header = values?.[0];
    // Read authorization binds a physical object, not immutable ownership.
    // Recheck this version's logical owner before body or title qualification.
    if (lines && (header?.type !== 'session' || !expected
      || String(header.id) !== String(expected.sessionId)
      || P.normCwd(header.cwd) !== P.normCwd(expected.cwd))) lines = null;
    if (lines && r.truncated) {
      // A prefix cannot prove the persisted leaf: unread appends may select a
      // sibling of every message in it. Keep independently resolved titles only.
      lines = [];
    } else if (lines) {
      if (header.version === 2 || header.version === 3) {
        const branch = nativeHistoryWindow(r.text, false, framed);
        lines = branch?.lines || null; values = branch?.values || [];
      }
      // V1/legacy files remain linear; v2/v3 must never use append order.
    }
    // Preserve the read cost even when corrupt structure makes indexing unsafe.
    if (!lines) return { entries: [], unavailable: true, truncated: r.truncated, size: r.size,
      incompleteTail: framed.incompleteTail };
    const entries = [];
    let userCount = 0;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      /* Framing already parsed every complete row to establish integrity.
       * Reuse its values instead of parsing message bodies a second time. */
      if (!line || line.indexOf('"message"') === -1) continue;
      const e = values[i];
      if (!e || e.type !== 'message') continue;
      /* 消息体可能嵌在 `message` 下、也可能在顶层 —— 判形状的逻辑只在
       * pi-compat 里一处（sessions.js 与这里共用），免得两处各判一遍还判得不一样。 */
      const body = sessionMessageBody(e);
      if (!body) continue;

      if (body.role === 'user') {
        const text = textParts(body.content);
        const myIndex = userCount;
        userCount++;
        if (text) entries.push({ role: 'user', text, ts: e.timestamp || null, id: e.id || null, userIndex: myIndex });
        continue;
      }

      if (body.role === 'assistant') {
        const text = textParts(body.content);
        // assistant 归属**最近一次**用户提问；前面没有提问时归到 0
        if (text) entries.push({ role: 'assistant', text, ts: e.timestamp || null, id: e.id || null, userIndex: Math.max(0, userCount - 1) });
        continue;
      }
      /* toolResult / 其它 role：**不索引**（大块输出、噪声高）。 */
    }

    return { entries, truncated: r.truncated, size: r.size, incompleteTail: framed.incompleteTail };
  }

  /** A parsed cache saves parsing, never this request's authorized body read. */
  async function parsed(candidate, maxBytes, prepared) {
    const { file, witness, root, rootWitness } = candidate;
    if (!witness || !rootWitness) { cache.delete(file); return null; }
    let read;
    try {
      read = prepared !== undefined ? prepared : await P.readCapped(file, maxBytes, witness, root, rootWitness);
    } catch { cache.delete(file); return null; }
    if (!read?.witness || read.readState !== undefined && read.readState !== 'complete') {
      cache.delete(file); return null;
    }
    // Native transport validates this digest against the actual returned Buffer.
    // Do not hash the same window again here or treat it as a durable file version.
    // Legacy injectable readers remain usable, but provide no cache proof.
    const version = sessionReadCacheVersion(read, maxBytes, { rootWitness,
      owner: [candidate.sessionId, P.normCwd(candidate.cwd)] });
    if ((read.readState !== undefined || read.readVersion !== undefined) && !version) {
      cache.delete(file); return null;
    }
    const hit = cache.get(file);
    if (version && hit?.version === version) return hit;
    cache.delete(file);
    const p = parse(file, maxBytes, read, candidate);
    if (!p) return null;
    const rec = { ...p, version, cappedAt: maxBytes };
    if (version && !p.unavailable && !p.incompleteTail) cache.set(file, rec);
    return rec;
  }

  function statOf(file) {
    try {
      const st = fs.statSync(file);
      return { mtimeMs: st.mtimeMs, size: st.size };
    } catch {
      return { mtimeMs: 0, size: -1 };
    }
  }

  function physicalFileKey(file) {
    try { return P.normCwd(fs.realpathSync(file)); } catch { return null; }
  }

  /** 在某段文本里找出关键词的全部位置（区分大小写？不 —— `i` 标志，且保留原串下标）。 */
  function hits(text, re) {
    const out = [];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      out.push(m.index);
      if (out.length >= L.maxHitsPerMessage) break;
      if (m.index === re.lastIndex) re.lastIndex++; // 零宽保护
    }
    return out;
  }

  /** 命中位置前后各截一段，折掉空白。 */
  function snippet(text, idx, qlen) {
    const start = Math.max(0, idx - L.snippetPad);
    const end = Math.min(text.length, idx + qlen + L.snippetPad);
    let s = oneLine(text.slice(start, end));
    if (s.length > L.maxSnippet) s = s.slice(0, L.maxSnippet) + '…';
    return s;
  }

  /**
   * 搜索当前项目的会话。
   * @param {string} q      关键词（会被 trim / 截断）
   * @param {string} scope  active | archived | all
   */
  async function search(q, scope = 'active', project = null, { signal } = {}) {
    const getCwd = () => project === null ? runtime.getCurrentCwd() : P.registeredSessionProject?.(project);
    const requested = getCwd();
    const raw = String(q == null ? '' : q).trim();
    const query = raw.slice(0, L.maxQuery);
    const sc = scope === 'archived' || scope === 'all' ? scope : 'active';

    const empty = {
      ok: true,
      query,
      scope: sc,
      hasProject: Boolean(requested),
      results: [],
      scanned: { sessions: 0, bytes: 0, skipped: 0, truncated: false },
    };
    const aborted = () => ({ ...empty, ok: false, code: 'search_aborted' });
    if (signal?.aborted) return aborted();
    // 空 / 过短关键词：**一次磁盘都不碰**
    if (query.length < L.minQuery) return { ...empty, tooShort: true };

    if (project !== null && !requested) return { ...empty, ok: false, code: 'unknown_project' };
    let inventory;
    try { inventory = await P.ownedSessions(requested, { signal }); }
    catch (error) { if (signal?.aborted) return aborted(); throw error; }
    if (signal?.aborted) return aborted();
    const { cwd, items, skipped: unreadable, flagsUnavailable, readUnavailable } = inventory;
    if (readUnavailable) {
      cache.clear();
      return { ...empty, ok: false, code: 'session_lookup_unconfirmed' };
    }
    if (!cwd) return { ...empty, hasProject: false };
    const flagsNote = flagsUnavailable ? { flagsUnavailable: true } : {};
    const candidates = readRuntimeCandidate ? await runtimeCandidates(cwd) : [];
    if (signal?.aborted) return aborted();
    const sameContext = () => P.normCwd(getCwd()) === P.normCwd(cwd);
    if (!sameContext()) return { ...empty, ok: false, code: 'stale_workspace' };
    const nativeByFile = new Map(items.map(item => [physicalFileKey(item.file), item]).filter(([key]) => key));
    const titleTargets = new Map(), parallel = [];
    for (const target of Array.isArray(candidates) ? candidates : []) {
      if (target?.restricted || !target?.sessionId || target.locator?.nativeSessionId !== target.sessionId) continue;
      const physicalFile = physicalFileKey(target.sessionLocator);
      const native = physicalFile ? nativeByFile.get(physicalFile) : null;
      if (native && native.sessionId === target.sessionId && P.normCwd(native.cwd) === P.normCwd(target.cwd)) {
        // Ordinary registration changes the title scope, not the scanner's
        // archive/project/file/navigation authority. UUID alone is not identity.
        // Multiple scopes for one file cannot establish one authoritative title.
        titleTargets.set(native.id, titleTargets.has(native.id) ? null : target);
        continue;
      }
      if (sc !== 'archived') parallel.push({
        id: 'runtime-' + target.locator.conversationId, sessionId: target.sessionId, title: target.title,
        file: target.sessionLocator, locator: target.locator, target,
        createdAt: target.createdAt, updatedAt: statOf(target.sessionLocator).mtimeMs, archived: false,
      });
    }
    const want = [...(sc === 'all' ? items : items.filter((s) => (sc === 'archived' ? s.archived : !s.archived))), ...parallel];
    /* 最近更新的先看 —— 这样命中上限先被「用户更可能想找的」占掉；
     * 最终排序用的也是这个顺序。 */
    want.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    const re = new RegExp(escRe(query), 'gi');
    const results = [];
    let bytes = 0;
    /* 从 ownedSessions 带来的 skipped 开始算：那是「会话文件根本读不出来」
     * （坏 JSON / 没有合法 header）的数量。搜索必须把它**如实报出去**，
     * 否则用户会以为「搜不到就是真没有」，而其实是有些文件压根没被读到。 */
    let skipped = unreadable;
    let truncated = false;
    let seen = 0;
    const prepared = new Map();
    let firstNativeBatch = true;

    for (let candidateIndex = 0; candidateIndex < want.length; candidateIndex++) {
      if (signal?.aborted) return aborted();
      const s = want[candidateIndex];
      if (results.length >= L.maxResults) break;
      if (bytes >= L.maxTotalBytes) {
        truncated = true;
        break;
      }
      /* 每 yieldEvery 个让出一次事件循环。放在循环**开头** —— 放末尾的话，
       * 上面那些 continue（坏文件 / symlink 越界）会把让出跳过去，
       * 「连续遇到一堆坏文件」就又变回一次长阻塞。 */
      seen++;
      if (seen % L.yieldEvery === 0) await new Promise((r) => setImmediate(r));
      if (signal?.aborted) return aborted();
      let rec;
      try {
        /* 每个会话都按**同一个**上限读。不用「剩余预算」去压这一次的上限 ——
         * 那会让同一个关键词的结果随扫描顺序变化（前一次搜得到、后一次搜不到）。
         * 预算的作用是**限制扫几个会话**，不是限制每个读多少。 */
        if (s.locator) {
          const verified = await readRuntimeCandidate(s.target, L.maxSessionBytes);
          rec = verified?.ok ? parse(s.file, L.maxSessionBytes, verified, s.target) : null;
        } else {
          if (P.readCappedBatch && !prepared.has(s)) {
            // Batch only the native transport. Keep each candidate's original
            // file/root witnesses, the existing cache key and parsing budget.
            // A bounded look-ahead never reads beyond the remaining byte budget.
            const group = []; let cost = 0;
            const batchLimit = firstNativeBatch ? Math.min(128, L.maxResults - results.length) : 128;
            firstNativeBatch = false;
            for (let i = candidateIndex; i < want.length && group.length < batchLimit; i++) {
              const candidate = want[i];
              if (candidate.locator) break;
              const nextCost = Math.min(candidate.witness?.target?.size ?? L.maxSessionBytes, L.maxSessionBytes);
              if (group.length && cost + nextCost > Math.min(secureFileLimits.batchRawBytes, L.maxTotalBytes - bytes)) break;
              group.push(candidate); cost += nextCost;
            }
            let reads;
            try { reads = await P.readCappedBatch(group, L.maxSessionBytes); } catch { reads = []; }
            if (signal?.aborted) return aborted();
            for (let i = 0; i < group.length; i++) prepared.set(group[i], reads?.[i] || null);
          }
          rec = await parsed(s, L.maxSessionBytes, prepared.get(s));
          prepared.delete(s);
        }
      } catch {
        if (!s.locator) cache.delete(s.file);
        rec = null; // 单个坏文件绝不能把整次搜索带塌
      }
      if (signal?.aborted) return aborted();
      if (!rec) {
        skipped++;
        continue;
      }
      bytes += Math.min(rec.size, L.maxSessionBytes);
      if (rec.truncated) truncated = true;
      if (rec.unavailable) {
        skipped++;
        continue;
      }

      let title = s.title;
      const titleTarget = titleTargets.get(s.id);
      if (titleTarget) {
        try {
          // Reuse the same-fd native identity/cwd proof, but request no body:
          // scanner parsing/cache and its one body-read budget stay unchanged.
          // Prove only processed candidates, after root/branch/budget checks.
          const proof = await readRuntimeCandidate(titleTarget, 0);
          if (proof?.ok && typeof titleTarget.title === 'string' && titleTarget.title) title = titleTarget.title;
        } catch { /* Rejected metadata cannot revoke the scanner's independent authority. */ }
      }
      if (signal?.aborted) return aborted();
      const matches = [];
      /* 标题命中优先。沿用 scanner 或受信 Registry 经标题服务裁决的显示标题，
       * 不在搜索里重算标题优先级，也不把 Registry locator 当作原生读取权限。 */
      if (title && hits(title, re).length) {
        matches.push({ type: 'title', index: 0, userIndex: rec.truncated ? null : 0, messageId: null, timestamp: s.lastMessageAt || null, snippet: title });
      }
      for (let ei = 0; ei < rec.entries.length; ei++) {
        if (matches.length >= L.maxMatchesPerSession) break;
        const e = rec.entries[ei];
        const first = hits(e.text, re)[0];
        if (first === undefined) continue;
        matches.push({
          type: e.role, // 'user' | 'assistant'
          index: ei,
          userIndex: e.userIndex,
          messageId: e.id,
          timestamp: e.ts,
          snippet: snippet(e.text, first, query.length),
        });
      }
      if (!matches.length) continue;

      results.push({
        /* id = 我们那个稳定 ID，前端**只用它**去切会话（不传路径）。 */
        id: s.id,
        sessionId: s.sessionId,
        title,
        archived: Boolean(s.archived),
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        messageCount: s.messageCount ?? rec.entries.length,
        ...(s.locator ? { locator: { ...s.locator } } : {}),
        matches: matches.slice(0, L.maxMatchesPerSession),
      });
    }

    /* 同一会话内：标题命中在前，其余按消息顺序。会话之间：更新时间倒序。
     * 不做相关性打分 —— 稳定、可解释比「聪明」更重要。 */
    for (const r of results) {
      r.matchCount = r.matches.length;
      r.matches.sort((a, b) => (a.type === 'title' ? -1 : b.type === 'title' ? 1 : a.index - b.index));
    }
    results.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    if (signal?.aborted) return aborted();
    if (!sameContext()) return { ...empty, ok: false, code: 'stale_workspace' };
    return {
      ok: true,
      query,
      scope: sc,
      hasProject: true,
      ...flagsNote,
      ...(inventory.nativeHistoryIssue === 'secure_files_unsupported' ? { nativeHistoryIssue: inventory.nativeHistoryIssue } : {}),
      results: results.slice(0, L.maxResults),
      /* sessions = 本次**考虑过**的会话数（scope 过滤之后）；
       * skipped = 读不出来被跳过的（坏文件 / symlink 越界）；
       * truncated = 有会话超出读取上限，只索引了前半部分。 */
      scanned: { sessions: want.length, bytes, skipped, truncated },
    };
  }

  function handle(req, res, url) {
    if (req.method !== 'GET') return json(res, 405, { ok: false, error: 'Method not allowed' });
    const q = url.searchParams.get('q') || '';
    const scope = url.searchParams.get('scope') || 'active';
    const controller = new AbortController();
    const onAborted = () => controller.abort();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    req.once?.('aborted', onAborted); res.once?.('close', onClose);
    if (req.aborted || res.destroyed) controller.abort();
    return search(q, scope, url.searchParams.get('project'), { signal: controller.signal })
      .then((r) => { if (!controller.signal.aborted) json(res, 200, r); })
      .catch(() =>
        // 搜索失败不回 500：前端只需要「失败了」，不需要分辨状态码
        { if (!controller.signal.aborted) json(res, 200, { ok: false, code: 'search_unavailable', error: '搜索未完成，请重试。', results: [] }); }
      ).finally(() => { req.off?.('aborted', onAborted); res.off?.('close', onClose); });
  }

  /* Private source for the Agent's read-only tools. Keep candidates, native
   * witnesses and file handles inside this closure. Never revive a deleted
   * native through its Registry locator. A partial window cannot prove a tree. */
  async function historyInventory(project, { signal, verify, permitted }) {
    const cwd = P.registeredSessionProject(project);
    if (!cwd || !permitted(cwd)) return null;
    const inventory = await P.ownedSessions(cwd, { signal, forAgent: true });
    verify();
    if (P.normCwd(inventory.cwd) !== P.normCwd(cwd) || inventory.readUnavailable) return null;
    const unsupported = inventory.nativeHistoryIssue === 'secure_files_unsupported';
    if (!unsupported && (inventory.flagsUnavailable || !inventory.deleted)) return null;
    const rows = unsupported ? await P.runtimeRows(cwd) : [];
    verify();
    const items = [], seen = new Set(), readOwners = new Map();
    let skipped = inventory.skipped || 0;
    const targetKey = t => JSON.stringify([t.locator, t.sessionLocator, t.sessionIdentity, t.cwd]);
    const sameRow = (rows, t) => rows.some(row => row.conversationId === t.locator.conversationId && row.nativeSessionId === t.sessionId);
    const loadTargets = () => runtimeCandidates(cwd, { forAgent: true, includeOrdinary: unsupported });
    // A long search can straddle deletion or a workspace change. Re-check
    // the owners of this page together before publishing any of its quotes.
    async function current() {
      verify();
      if (!readOwners.size) return true;
      const runtime = [...readOwners.keys()].filter(owner => owner.locator);
      if (runtime.length) {
        const targets = new Set((await loadTargets() || []).filter(t => !t.restricted).map(targetKey));
        if (runtime.some(owner => !targets.has(targetKey(owner)))) return false;
      }
      if (unsupported) {
        const live = await P.runtimeRows(cwd);
        if (runtime.some(owner => !sameRow(live, owner))) return false;
      } else {
        const flags = await P.readFlags();
        if (flags.unavailable) return false;
        const deleted = new Set(flags.deleted.map(row => row.sessionId));
        for (const owner of readOwners.keys()) if (deleted.has(owner.sessionId)) return false;
      }
      verify();
      return [...readOwners].every(([owner, witness]) => permitted(owner.cwd, owner.locator) === witness);
    }
    function append(candidate, target, identity, archived) {
      const file = target ? target.sessionLocator : candidate.file;
      const key = P.normCwd(file), owner = target || candidate;
      if (seen.has(key)) return;
      const witness = permitted(owner.cwd, owner.locator);
      if (!key || !identity || !owner.sessionId || !witness) { skipped++; return; }
      seen.add(key);
      const stat = target ? statOf(file) : null;
      const version = target ? [stat.mtimeMs, stat.size] : [candidate.witness.target.lastWrite, candidate.witness.target.size];
      items.push({ identity: [key, owner.sessionId, identity, target?.locator, witness], archived, version,
        updatedAt: candidate?.updatedAt ?? stat.mtimeMs,
        async read(allBranches, maxBytes) {
          verify();
          if (permitted(owner.cwd, owner.locator) !== witness) return null;
          const r = target ? await readRuntimeCandidate(target, maxBytes)
            : await P.readCapped(file, maxBytes, candidate.witness, candidate.root, candidate.rootWitness);
          verify();
          if (permitted(owner.cwd, owner.locator) !== witness || !r || typeof r.text !== 'string' || (target ? !r.ok : !r.witness)
            || r.readState !== undefined && r.readState !== 'complete') return null;
          if (r.truncated || r.size > maxBytes || r.offset > 0) return { truncated: true };
          const framed = frameSessionJsonl(r.text), header = framed.values[0];
          if (!framed.ok || framed.incompleteTail || ![2, 3].includes(header?.version) || header.type !== 'session'
            || header.id !== owner.sessionId || typeof header.cwd !== 'string' || P.normCwd(header.cwd) !== P.normCwd(owner.cwd)) return null;
          const branch = nativeHistoryWindow(r.text, false, framed);
          if (!branch) return null;
          readOwners.set(owner, witness);
          return { entries: (allBranches ? framed : branch).values.slice(1).filter(Boolean), bytes: Buffer.byteLength(r.text) };
        } });
    }
    if (!unsupported) for (const item of inventory.items) {
      if (!item.rootWitness || !item.witness || inventory.deleted.has(item.sessionId)) { skipped++; continue; }
      append(item, null, item.witness.target?.identity, Boolean(item.archived));
    }
    const targets = readRuntimeCandidate ? await loadTargets() : [];
    verify();
    for (const target of targets || []) {
      if (target?.restricted || !target?.sessionId || target.locator?.nativeSessionId !== target.sessionId
        || !target.sessionLocator || inventory.deleted?.has(target.sessionId)) continue;
      if (unsupported && !sameRow(rows, target)) continue;
      // Native inventory is authoritative for ordinary sessions on Windows.
      // Only independently bound Runtime worktrees can add different files.
      if (!unsupported && P.normCwd(target.cwd) === P.normCwd(cwd)) continue;
      append(null, target, target.sessionIdentity, Boolean(inventory.archived?.has(target.sessionId)));
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt || a.identity[0].localeCompare(b.identity[0]));
    return { items, current, skipped, incomplete: unsupported || !targets || targets.incomplete === true,
      maxSessionBytes: L.maxSessionBytes, maxTotalBytes: L.maxTotalBytes };
  }

  /** 供测试与调试：清空解析缓存。 */
  function clearCache() {
    cache.clear();
  }

  return { search, handle, historyInventory, clearCache, _limits: L, _cacheStats: cache.stats };
}
