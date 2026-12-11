/* 会话全文搜索的测试（server/session-search.js）。
 *
 * 全部在 os.tmpdir() 里造 fixture —— **绝不碰真实的 ~/.pi/agent/sessions**
 * （同 tests/sessions.cjs 的硬要求）。
 *
 * 用法：node tests/session-search.cjs
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

let pass = 0;
let fail = 0;
let skipped = 0;
function check(name, cond, extra) {
  const ok = typeof cond === 'function' ? cond() : cond;
  if (ok === true) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (ok ? '  → ' + ok : extra ? '  → ' + extra : ''));
  }
}
function section(t) {
  console.log('\n--- ' + t + ' ---');
}
const skip = (why) => { skipped++; console.log('  --   跳过：' + why); };

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-session-search-'));
function cleanup() {
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    /* Windows 偶发占用 */
  }
}

/* ---------- fixture ---------- */

const T1 = '2026-09-26T10:00:00.000Z';
const T2 = '2026-09-26T11:00:00.000Z';
const T3 = '2026-09-26T12:00:00.000Z';

// SessionManager.appendMessage uses the current leaf; explicit parentId below
// is reserved for a deliberate branch, not the default for every message.
const user = (text, id, ts = T1, parentId) => ({
  type: 'message',
  id,
  ...(parentId !== undefined ? { parentId } : {}),
  timestamp: ts,
  message: { role: 'user', content: [{ type: 'text', text }] },
});
const assistantText = (text, id, ts = T1, parentId) => ({
  type: 'message',
  id,
  ...(parentId !== undefined ? { parentId } : {}),
  timestamp: ts,
  message: { role: 'assistant', content: [{ type: 'text', text }] },
});
/** assistant 消息：content 由调用方给（可以是 thinking / toolCall / image 混合）。 */
const assistantRaw = (content, id, ts = T1, parentId) => ({
  type: 'message',
  id,
  ...(parentId !== undefined ? { parentId } : {}),
  timestamp: ts,
  message: { role: 'assistant', content },
});
const toolResult = (text, id, ts = T1, parentId) => ({
  type: 'message',
  id,
  ...(parentId !== undefined ? { parentId } : {}),
  timestamp: ts,
  message: { role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [{ type: 'text', text }], isError: false },
});

function mkSession(dir, { id, cwd, ts = T1, entries = [], name = null, raw = null }) {
  fs.mkdirSync(dir, { recursive: true });
  const out = [JSON.stringify({ type: 'session', version: 3, id, timestamp: ts, cwd })];
  if (raw !== null) out.push(raw);
  let leaf = null;
  for (const e of entries) {
    out.push(JSON.stringify({ parentId: leaf, ...e }));
    leaf = e.id;
  }
  if (name) out.push(JSON.stringify({ type: 'session_info', id: 'si', parentId: leaf, timestamp: ts, name }));
  const file = path.join(dir, `${ts.replace(/[:.]/g, '-')}_${id}.jsonl`);
  fs.writeFileSync(file, out.join('\n') + '\n', 'utf8');
  return file;
}

(async () => {
  const { createSessions } = await import('../server/sessions.js');
  const { createSessionSearch, createRuntimeSearchCandidates, LIMITS } = await import('../server/session-search.js');

  const AGENT = path.join(TMP, 'agent');
  const PROJ_A = path.join(TMP, 'projA');
  const PROJ_B = path.join(TMP, 'projB');
  fs.mkdirSync(PROJ_A, { recursive: true });
  fs.mkdirSync(PROJ_B, { recursive: true });

  /* 可切换的当前项目 —— 跨项目用例靠它 */
  let current = PROJ_A;
  const runtime = { getCurrentCwd: () => current };
  const env = { HOME: TMP, PI_CODING_AGENT_DIR: AGENT };

  const sessions = createSessions({ runtime, rpc: null, env, dataDir: path.join(TMP, 'data') });
  const search = createSessionSearch({ runtime, sessions });
  const I = sessions._internals;
  const ROOT = sessions.root;
  const dirA = path.join(ROOT, I.dirNameFor(PROJ_A));
  const dirB = path.join(ROOT, I.dirNameFor(PROJ_B));

  /* ================= 1. 搜什么 ================= */
  section('1. 标题与正文');

  const files = {};
  files.a1 = mkSession(dirA, {
    id: 'a1',
    cwd: PROJ_A,
    ts: T1,
    entries: [
      user('帮我写个登录功能', 'm0', T1),
      assistantText('好的，我来实现登录。先看一下现有的路由结构。', 'm1', T1),
      user('另外注意 SSE 重连的问题', 'm2', T2),
      assistantText('SSE 重连我会用指数退避处理。', 'm3', T2),
    ],
  });
  files.a2 = mkSession(dirA, {
    id: 'a2',
    cwd: PROJ_A,
    ts: T3,
    entries: [user('数据库迁移怎么做', 'n0', T3), assistantText('用 migration 脚本，先备份。', 'n1', T3)],
  });

  {
    const r = await search.search('登录');
    check('1a. 标题命中能搜到', () => r.ok && r.results.length === 1 && r.results[0].id === I.sessionId(files.a1) || JSON.stringify(r.results.map((x) => x.title)));
    check('1b. 标题命中被标成 type=title', () => {
      const m = r.results[0] && r.results[0].matches.some((x) => x.type === 'title');
      return m === true || JSON.stringify(r.results[0] && r.results[0].matches);
    });
  }
  {
    const r = await search.search('路由');
    const hit = r.results.find((x) => x.id === I.sessionId(files.a1));
    check('1c. assistant 正文能搜到', () => Boolean(hit) || JSON.stringify(r.results));
    check('1d. 命中类型标成 assistant', () => hit && hit.matches.some((m) => m.type === 'assistant') || JSON.stringify(hit && hit.matches));
  }
  {
    const r = await search.search('指数退避');
    const hit = r.results.find((x) => x.id === I.sessionId(files.a1));
    check('1e. 用户正文（非首条）能搜到', () => Boolean(hit) || JSON.stringify(r.results));
  }
  {
    const r = await search.search('迁移');
    check('1f. 不同会话各自命中', () => r.results.length === 1 && r.results[0].id === I.sessionId(files.a2) || JSON.stringify(r.results));
  }
  {
    const r1 = await search.search('sse');
    const r2 = await search.search('SSE');
    const r3 = await search.search('Sse');
    check('1g. 英文大小写不敏感（三种写法的会话集合一致）', () =>
      r1.results.map((x) => x.id).join() === r2.results.map((x) => x.id).join() &&
      r2.results.map((x) => x.id).join() === r3.results.map((x) => x.id).join() || `${r1.results.length}/${r2.results.length}/${r3.results.length}`);
    check('1h. 大小写不敏感也确实命中了（不是都空）', () => r1.results.length === 1 || JSON.stringify(r1.results.map((x) => x.title)));
  }
  {
    const r = await search.search('绝对不存在的词xyzzy');
    check('1i. 没命中 → ok 且结果为空（不是报错）', () => r.ok === true && r.results.length === 0 || JSON.stringify(r));
  }

  /* ================= 2. 不索引什么 ================= */
  section('2. 工具输出 / 思考 / 图片 / 工具参数不索引');

  files.noise = mkSession(dirA, {
    id: 'noise',
    cwd: PROJ_A,
    ts: T2,
    entries: [
      user('跑一下构建', 'p0', T2),
      assistantRaw(
        [
          { type: 'thinking', thinking: 'THINKMARK 我在想构建要多久' },
          { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'npm run TOOLMARK' } },
          { type: 'text', text: '我来执行构建。' },
          { type: 'image', mimeType: 'image/png', data: 'BASE64MARK' },
        ],
        'p1',
        T2
      ),
      toolResult('OUTPUTMARK 构建输出一大堆日志', 'p2', T2),
    ],
  });

  {
    const t = await search.search('THINKMARK');
    const o = await search.search('OUTPUTMARK');
    const i = await search.search('BASE64MARK');
    const c = await search.search('TOOLMARK');
    check('2a. thinking 正文不索引', () => t.results.length === 0 || JSON.stringify(t.results.map((x) => x.title)));
    check('2b. toolResult 输出不索引', () => o.results.length === 0 || JSON.stringify(o.results.map((x) => x.title)));
    check('2c. 图片 base64 不索引', () => i.results.length === 0 || JSON.stringify(i.results.map((x) => x.title)));
    check('2d. toolCall 参数不索引', () => c.results.length === 0 || JSON.stringify(c.results.map((x) => x.title)));
    const ok = await search.search('执行构建');
    check('2e. 同一批 content 里的 text 片段**仍然**索引（没一刀切）', () =>
      ok.results.length === 1 || JSON.stringify(ok.results));
  }

  /* ================= 3. scope ================= */
  section('3. active / archived / all');

  {
    const r = await sessions.setArchived(I.sessionId(files.a2), true);
    check('3a. 归档调用成功', () => r.ok === true || JSON.stringify(r));
  }
  {
    const act = await search.search('迁移'); // 只在 a2 里，a2 已归档
    const arc = await search.search('迁移', 'archived');
    const all = await search.search('迁移', 'all');
    check('3b. scope=active 不含已归档', () => act.results.length === 0 || JSON.stringify(act.results.map((x) => x.title)));
    check('3c. scope=archived 只含已归档', () => arc.results.length === 1 && arc.results[0].archived === true || JSON.stringify(arc.results));
    check('3d. scope=all 两者都含', () => all.results.length === 1 || JSON.stringify(all.results));
    check('3e. 结果里带 archived 标记', () => arc.results[0] && arc.results[0].archived === true || JSON.stringify(arc.results[0]));
  }
  {
    await sessions.setArchived(I.sessionId(files.a2), false);
    const act = await search.search('迁移');
    check('3f. 取消归档后立刻回到 active（flags 每次现读，不进缓存）', () =>
      act.results.length === 1 && act.results[0].archived === false || JSON.stringify(act.results));
  }

  /* ================= 4. 软删除 ================= */
  section('4. 软删除');

  files.gone = mkSession(dirA, { id: 'gone', cwd: PROJ_A, ts: T2, entries: [user('这条马上要被删掉 DELETEME', 'q0', T2)] });
  const goneId = I.sessionId(files.gone);
  {
    const before = await search.search('DELETEME');
    check('4a. 删除前搜得到', () => before.results.length === 1 || JSON.stringify(before.results));
    const del = await sessions.remove(goneId);
    check('4b. 删除调用成功', () => del.ok === true || JSON.stringify(del));
    const after = await search.search('DELETEME');
    check('4c. 删除后搜不到', () => after.results.length === 0 || JSON.stringify(after.results.map((x) => x.title)));
  }
  {
    /* 把文件从回收站手工挪回 sessions 目录 —— flags 里还记着它已删除，
     * 所以它**不能复活**。这是删除语义的兜底。
     * 注意回收站里的文件名用的是 **pi 的 sessionId**（header 里的 UUID），
     * 不是我们那个「路径 sha1」ID —— 前者跟着会话走，文件挪了位置也不失配。 */
    const trashDir = path.join(sessions.dataDir, 'trash-sessions');
    let trashed = null;
    try {
      const names = fs.readdirSync(trashDir).filter((f) => f.endsWith('.jsonl'));
      trashed = names.length ? path.join(trashDir, names[0]) : null;
    } catch {
      trashed = null;
    }
    if (trashed) {
      const restored = path.join(dirA, 'restored_manually.jsonl');
      fs.copyFileSync(trashed, restored);
      const again = await search.search('DELETEME');
      check('4d. 文件被手工挪回来也不出现（flags 兜底）', () => again.results.length === 0 || JSON.stringify(again.results.map((x) => x.title)));
      fs.rmSync(restored, { force: true });
    } else {
      skip('回收站里没找到被删的文件，4d 未验');
    }
  }

  /* ================= 5. 安全边界 ================= */
  section('5. 安全边界');

  files.b1 = mkSession(dirB, {
    id: 'b1',
    cwd: PROJ_B,
    ts: T2,
    entries: [user('B 项目的机密内容 SECRETB', 'r0', T2)],
  });
  {
    const r = await search.search('SECRETB');
    check('5a. 别的项目的会话搜不到（只认 header.cwd）', () => r.results.length === 0 || JSON.stringify(r.results));
    current = PROJ_B;
    const inB = await search.search('SECRETB');
    check('5b. 换到 B 项目之后就能搜到（证明刚才不是「文件不存在」）', () => inB.results.length === 1 || JSON.stringify(inB.results));
    current = PROJ_A;
    const backA = await search.search('SECRETB');
    check('5c. 切回 A 之后又搜不到（不串项目）', () => backA.results.length === 0 || JSON.stringify(backA.results));
  }
  {
    const r = await search.search('登录');
    const raw = JSON.stringify(r);
    check('5e. 响应里不含 sessions 根目录的绝对路径', () => !raw.includes(ROOT) || '响应里出现了 ' + ROOT);
    check('5f. 响应里不含项目目录的绝对路径', () => !raw.includes(PROJ_A) || '响应里出现了 ' + PROJ_A);
    check('5g. 响应里不含文件名（.jsonl）', () => !/\.jsonl/.test(raw) || '响应里出现了 .jsonl');
    check('5h. 只回稳定 ID（16 位 hex）与 pi 的 sessionId', () => {
      const it = r.results[0];
      return it && /^[0-9a-f]{16}$/.test(it.id) && typeof it.sessionId === 'string' || JSON.stringify(it && { id: it.id, sessionId: it.sessionId });
    });
  }
  {
    /* symlink 越界：在 sessions 目录里放一个指向**外面**的链接。 */
    const outside = path.join(TMP, 'outside', 'evil.jsonl');
    fs.mkdirSync(path.dirname(outside), { recursive: true });
    fs.writeFileSync(
      outside,
      JSON.stringify({ type: 'session', version: 3, id: 'evil', timestamp: T1, cwd: PROJ_A }) +
        '\n' +
        JSON.stringify(user('外部文件被链接进来了 SYMLINKMARK', 's0', T1, null)) +
        '\n',
      'utf8'
    );
    const link = path.join(dirA, 'linked.jsonl');
    let linked = false;
    try {
      fs.symlinkSync(outside, link, 'file');
      linked = true;
    } catch {
      /* Windows 上建符号链接要权限/开发者模式 */
    }
    if (linked) {
      const r = await search.search('SYMLINKMARK');
      check('5i. symlink 解析到 sessions 根之外 → 不索引', () => r.results.length === 0 || JSON.stringify(r.results.map((x) => x.title)));
      fs.rmSync(link, { force: true });
    } else {
      skip('本机建不了符号链接（需要权限或开发者模式），5i 未验');
    }
  }

  /* ================= 6. 上限 ================= */
  section('6. 上限与预算');

  {
    const long = 'A'.repeat(400) + 'NEEDLE' + 'B'.repeat(400);
    files.long = mkSession(dirA, { id: 'long', cwd: PROJ_A, ts: T3, entries: [user(long, 't0', T3)] });
    const r = await search.search('NEEDLE');
    const m = r.results[0] && r.results[0].matches[0];
    check('6a. snippet 长度有上限', () => m && m.snippet.length <= LIMITS.maxSnippet + 1 || (m && m.snippet.length));
    check('6b. snippet 折掉了连续空白与换行', () => m && !/\s{2,}/.test(m.snippet) || JSON.stringify(m && m.snippet));
    check('6c. 命中词在 snippet 里（定位没被截掉）', () => m && /NEEDLE/.test(m.snippet) || JSON.stringify(m && m.snippet));
  }
  {
    for (const n of ['s1', 's2', 's3']) mkSession(dirA, { id: n, cwd: PROJ_A, ts: T3, entries: [user(`${n} 共同关键词 MANYHIT`, 'z0', T3)] });
    const small = createSessionSearch({ runtime, sessions, limits: { maxResults: 2 } });
    const r = await small.search('MANYHIT');
    check('6d. 结果数量有上限（maxResults=2）', () => r.results.length <= 2 || r.results.length);
  }
  {
    /* 单会话读取上限：把上限压到很小，文件里靠后的内容就搜不到，并标 truncated。 */
    const big = mkSession(dirA, {
      id: 'big',
      cwd: PROJ_A,
      ts: T3,
      entries: [user('开头有 EARLYMARK', 'b0', T3), user('结尾有 LATEMARK', 'b1', T3)],
    });
    const tiny = createSessionSearch({ runtime, sessions, limits: { maxSessionBytes: 200 } });
    const early = await tiny.search('EARLYMARK');
    const late = await tiny.search('LATEMARK');
    check('6e. 上限内的内容搜得到', () => early.results.length === 1 || JSON.stringify(early.results));
    check('6f. 超出读取上限的内容搜不到（不是无限读）', () => late.results.length === 0 || JSON.stringify(late.results));
    check('6g. 被截断会在 scanned 里标出来', () => early.scanned.truncated === true || JSON.stringify(early.scanned));
    fs.rmSync(big, { force: true });
  }
  {
    const r = await search.search('x');
    check('6h. 关键词过短 → 直接返回空且标 tooShort（一次磁盘都不碰）', () =>
      r.ok === true && r.results.length === 0 && r.tooShort === true && r.scanned.sessions === 0 || JSON.stringify(r));
    const r2 = await search.search('   ');
    check('6i. 纯空白也算过短', () => r2.tooShort === true || JSON.stringify(r2));
  }
  {
    const r = await search.search('a'.repeat(500));
    check('6j. 超长关键词被截断（不报错）', () => r.ok === true && r.query.length <= LIMITS.maxQuery || JSON.stringify({ ok: r.ok, len: r.query.length }));
  }

  /* ================= 7. 坏文件 ================= */
  section('7. 坏文件不拖垮整体');

  {
    const bad = path.join(dirA, 'corrupt.jsonl');
    fs.writeFileSync(bad, 'this is not json at all\n{"broken":\n', 'utf8');
    const noHeader = path.join(dirA, 'noheader.jsonl');
    fs.writeFileSync(noHeader, JSON.stringify({ type: 'not-a-session' }) + '\n', 'utf8');
    const mixed = path.join(dirA, 'mixed.jsonl');
    const healthy = mkSession(dirA, { id: 'healthy-mixed-neighbor', cwd: PROJ_A,
      entries: [user('正常会话 GOODLINE', 'healthy-user')] });
    const r = await search.search('GOODLINE');
    check('7a. 同目录有坏 header 文件时，正常会话照样能搜到', () => r.ok === true && r.results.length === 1
      && r.results.some(s => s.id === I.sessionId(healthy)) || JSON.stringify(r));
    check('7c. 不可信 header 文件被计入 skipped（可见，不是静默）', () => r.scanned.skipped >= 2 || JSON.stringify(r.scanned));
    fs.writeFileSync(
      mixed,
      [
        JSON.stringify({ type: 'session', version: 3, id: 'mixed', timestamp: T1, cwd: PROJ_A }),
        '{ 半行坏 JSON',
        JSON.stringify({ ...user('坏文件里也有 GOODLINE', 'x0', T1), parentId: null }),
      ].join('\n') + '\n',
      'utf8'
    );

    const unknown = await search.search('GOODLINE');
    check('7d. 畸形 v3 记录不猜当前分支或返回正文定位', () =>
      unknown.ok === false && unknown.code === 'session_lookup_unconfirmed' && unknown.results.length === 0 || JSON.stringify(unknown));
    fs.rmSync(healthy, { force: true });
    const r2 = await search.search('登录');
    check('7b. 稳定 header 后的完整非法行返回可识别的 unknown', () => r2.ok === false
      && r2.code === 'session_lookup_unconfirmed' && r2.results.length === 0 || JSON.stringify(r2));
    fs.rmSync(bad, { force: true });
    fs.rmSync(noHeader, { force: true });
    fs.rmSync(mixed, { force: true });
  }

  /* ================= 8. 改名 ================= */
  section('8. 改名后标题更新');

  {
    files.ren = mkSession(dirA, { id: 'ren', cwd: PROJ_A, ts: T3, entries: [user('原始标题 RENAMEOLD', 'v0', T3)] });
    const before = await search.search('RENAMEOLD');
    check('8a. 改名前的标题搜得到', () => before.results.length === 1 || JSON.stringify(before.results));
    /* pi 的 set_session_name 往文件里追加一条 session_info（这里模拟同样的效果） */
    fs.appendFileSync(files.ren, JSON.stringify({ type: 'session_info', id: 'si2', parentId: 'v0', timestamp: T3, name: '我改的新标题 RENAMENEW' }) + '\n', 'utf8');
    const after = await search.search('RENAMENEW');
    check('8b. 改名后的新标题立刻搜得到', () => after.results.length === 1 || JSON.stringify(after.results));
    check('8c. 结果里的 title 就是新名字', () => after.results[0] && after.results[0].title === '我改的新标题 RENAMENEW' || JSON.stringify(after.results[0] && after.results[0].title));
    const stale = await search.search('RENAMEOLD');
    check('8d. 旧标题不再命中标题（正文里还有，但那是 body 命中）', () =>
      stale.results.every((x) => x.matches.every((m) => m.type !== 'title')) || JSON.stringify(stale.results.map((x) => x.matches.map((m) => m.type))));
  }

  /* ================= 9. userIndex（跳转定位用） ================= */
  section('9. userIndex');

  {
    files.idx = mkSession(dirA, {
      id: 'idx',
      cwd: PROJ_A,
      ts: T3,
      entries: [
        user('第一次提问 FIRSTQ', 'w0', T3),
        assistantText('第一次回答 指向第二个标记 ANSWERA', 'w1', T3),
        user('第二次提问 SECONDQ', 'w2', T3),
        assistantText('第二次回答 ANSWBER', 'w3', T3),
      ],
    });
    const r1 = await search.search('FIRSTQ');
    const r2 = await search.search('SECONDQ');
    const ra = await search.search('ANSWERA');
    const rb = await search.search('ANSWBER');
    const ui = (r, q) => (r.results.find((x) => x.id === I.sessionId(files.idx)) || {}).matches?.find((m) => m.type !== 'title');
    check('9a. 第一次提问 userIndex=0', () => ui(r1).userIndex === 0 || JSON.stringify(ui(r1)));
    check('9b. 第二次提问 userIndex=1', () => ui(r2).userIndex === 1 || JSON.stringify(ui(r2)));
    check('9c. 第一次回答归到第 0 次提问', () => ui(ra).userIndex === 0 || JSON.stringify(ui(ra)));
    check('9d. 第二次回答归到第 1 次提问', () => ui(rb).userIndex === 1 || JSON.stringify(ui(rb)));
    check('9e. 命中带 messageId（不用于定位，但便于诊断）', () => ui(r1).messageId === 'w0' || JSON.stringify(ui(r1)));
  }

  /* ================= 10. 缓存 ================= */
  section('10. 缓存失效');

  {
    files.cache = mkSession(dirA, { id: 'cache', cwd: PROJ_A, ts: T3, entries: [user('缓存测试 CACHEONE', 'c0', T3)] });
    const first = await search.search('CACHEONE');
    check('10a. 首次搜到', () => first.results.length === 1 || JSON.stringify(first.results));
    fs.appendFileSync(files.cache, JSON.stringify(user('缓存测试 CACHETWO', 'c1', T3, 'c0')) + '\n', 'utf8');
    const second = await search.search('CACHETWO');
    check('10b. 文件追加内容后（mtime+size 变了）能搜到新内容', () => second.results.length === 1 || JSON.stringify(second.results));
    const again = await search.search('CACHEONE');
    check('10c. 旧内容仍然搜得到（缓存不是整条换掉）', () => again.results.length === 1 || JSON.stringify(again.results));
    const s1 = await search.search('CACHEONE');
    const s2 = await search.search('CACHEONE');
    check('10d. 同一关键词连搜两次结果完全一致（缓存不引入抖动）', () => JSON.stringify(s1) === JSON.stringify(s2) || '两次结果不同');
  }

  /* ================= 11. HTTP 层与路由顺序 ================= */
  section('11. HTTP 层');

  {
    const { createRouter } = await import('../server/router.js');
    const { createAuth } = await import('../server/auth.js');
    const passthrough = (name) => (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, handler: name }));
    };
    const router = createRouter({
      auth: createAuth({ token: 'T', port: 7788, appId: 'pi-gui', protocol: 1, version: '0.0.0' }),
      sse: { subscribe: passthrough('sse') },
      rpc: { send: passthrough('rpc.send'), restart: passthrough('rpc.restart'), getState: () => ({ ok: true }) },
      providers: { handle: passthrough('providers'), handleModels: passthrough('providers.models') },
      projects: { handle: passthrough('projects'), handleFs: passthrough('projects.fs') },
      projectConfig: { handle: passthrough('projectConfig') },
      skills: { handle: passthrough('skills') },
      mcp: { handle: passthrough('mcp') },
      sessions,
      sessionSearch: search,
      planner: { handle: passthrough('planner') },
      gitRoutes: { handle: passthrough('git') },
      uploads: { handle: passthrough('uploads') },
      diagnostics: { handle: passthrough('diagnostics') },
    });
    const mockRes = () => {
      const chunks = [];
      let finish;
      const completed = new Promise(resolve => { finish = resolve; });
      return {
        code: null,
        completed,
        writeHead(c) { this.code = c; return this; },
        write(s) { chunks.push(String(s)); return true; },
        end(s) { if (s) chunks.push(String(s)); finish(); },
        body: () => chunks.join(''),
        json() { try { return JSON.parse(this.body()); } catch { return null; } },
      };
    };
    const mockReq = ({ method = 'GET', url = '/', headers = {} } = {}) => {
      const ls = new Map();
      const req = { method, url, headers, on(ev, fn) { if (!ls.has(ev)) ls.set(ev, []); ls.get(ev).push(fn); return req; }, emit(ev, a) { for (const fn of ls.get(ev) || []) fn(a); } };
      return req;
    };
    const hit = async (method, url, headers = {}, body = null) => {
      const req = mockReq({ method, url, headers });
      const res = mockRes();
      router(req, res);
      if (body !== null) {
        req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
        req.emit('end');
      }
      let timeout;
      try {
        await Promise.race([res.completed, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('HTTP fixture response did not finish')), 60000);
        })]);
      } finally { clearTimeout(timeout); }
      return res;
    };
    const AUTH = { 'x-pi-gui-token': 'T' };

    const res = await hit('GET', '/api/sessions/search?q=' + encodeURIComponent('登录'), AUTH);
    const j = res.json();
    check('11a. GET /api/sessions/search 命中搜索模块（不被 /api/sessions/ 前缀吃掉）', () =>
      (res.code === 200 && j && j.ok === true && Array.isArray(j.results) && j.query === '登录') || JSON.stringify({ code: res.code, body: j }));
    check('11b. 返回体带 query / scope / results / scanned', () => {
      return j && j.scope === 'active' && Array.isArray(j.results) && j.scanned && typeof j.scanned.bytes === 'number' || JSON.stringify(Object.keys(j || {}));
    });
    const noTok = await hit('GET', '/api/sessions/search?q=abc');
    check('11c. 搜索同样要令牌（不带 → 401）', () => noTok.code === 401 || noTok.code);
    const post = await hit('POST', '/api/sessions/search?q=abc', AUTH);
    check('11d. POST /api/sessions/search → 405', () => post.code === 405 || post.code);
    const scoped = await hit('GET', '/api/sessions/search?q=' + encodeURIComponent('迁移') + '&scope=all', AUTH);
    check('11e. scope 参数能透传', () => scoped.json() && scoped.json().scope === 'all' || JSON.stringify(scoped.json() && scoped.json().scope));
    const badScope = await hit('GET', '/api/sessions/search?q=' + encodeURIComponent('登录') + '&scope=%3Cscript%3E', AUTH);
    check('11f. 非法 scope 被归一成 active（不报错、不透传）', () => badScope.json() && badScope.json().scope === 'active' || JSON.stringify(badScope.json() && badScope.json().scope));
    const listStill = await hit('GET', '/api/sessions', AUTH);
    check('11g. /api/sessions 本身仍然走会话列表（没被搜索路由抢走）', () =>
      listStill.json() && Array.isArray(listStill.json().sessions) || listStill.body().slice(0, 120));
  }

  /* ================= 12. 大量会话下的性能边界 ================= */
  section('12. 大量会话（性能边界）');

  {
    /* 单独一套目录：200 个会话，每个 10 条消息。规模取规格给的上界附近。
     * 断言都留了很宽的余量 —— 这里要拦的是**架构性**的毛病
     * （O(N × 巨型全文 × 无限复制)、一次同步扫描按住事件循环），
     * 不是「CI runner 比开发机慢」这种抖动。 */
    const BIG = path.join(TMP, 'big-agent');
    const BIG_PROJ = path.join(TMP, 'proj-big');
    fs.mkdirSync(BIG_PROJ, { recursive: true });
    const bigRuntime = { getCurrentCwd: () => BIG_PROJ };
    const bigSessions = createSessions({
      runtime: bigRuntime,
      rpc: null,
      env: { HOME: TMP, PI_CODING_AGENT_DIR: BIG },
      dataDir: path.join(TMP, 'big-data'),
    });
    const bigDir = path.join(bigSessions.root, bigSessions._internals.dirNameFor(BIG_PROJ));
    let parseReads = 0;
    const measuredSessions = { ...bigSessions, forSearch: { ...bigSessions.forSearch,
      readCapped(...args) { parseReads++; return bigSessions.forSearch.readCapped(...args); },
      readCappedBatch(candidates, maxBytes) { if (maxBytes > 0) parseReads += candidates.length;
        return bigSessions.forSearch.readCappedBatch(candidates, maxBytes); },
    } };
    const bigSearch = createSessionSearch({
      runtime: bigRuntime,
      sessions: measuredSessions,
      limits: { maxResults: 20, maxTotalBytes: 4 * 1024 * 1024 },
    });

    const N = 200;
    const MSGS = 10;
    const marked = [];
    for (let i = 0; i < N; i++) {
      const entries = [];
      for (let m = 0; m < MSGS; m++) {
        entries.push(
          m % 2 === 0
            ? user(`会话 ${i} 的第 ${m} 次提问 filler-${i}-${m}`, `u${i}-${m}`, T1)
            : assistantText(`会话 ${i} 的第 ${m} 次回答 filler-${i}-${m}`, `a${i}-${m}`, T1)
        );
      }
      if (i % 13 === 0) {
        marked.push(i);
        entries.push(user(`这个会话里有 NEEDLE 标记 big-${i}`, `n${i}`, T2));
      }
      mkSession(bigDir, { id: `big-${i}`, cwd: BIG_PROJ, ts: T1, entries });
    }

    /* 用 interval 量「事件循环被按住多久」：搜索分片让出的话，这个 tick
     * 能在分片之间插进来；如果是一口气同步跑完，这里就会量到一个大缺口。 */
    let maxGap = 0;
    let lastTick = Date.now();
    const tick = setInterval(() => {
      const now = Date.now();
      if (now - lastTick > maxGap) maxGap = now - lastTick;
      lastTick = now;
    }, 5);

    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = Date.now();
    const r = await bigSearch.search('NEEDLE');
    const elapsed = Date.now() - t0;
    const heapMb = (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024;
    clearInterval(tick);

    console.log(
      `       ${N} 个会话 / 每个 ${MSGS} 条消息：耗时 ${elapsed}ms · 事件循环最大停顿 ${maxGap}ms · ` +
        `堆增长 ${heapMb.toFixed(1)}MB · 读取 ${(r.scanned.bytes / 1024).toFixed(0)}KB`
    );

    check('12a. 200 个会话里能搜到正确的结果', () =>
      (r.ok === true && r.results.length === marked.length) ||
      JSON.stringify({ ok: r.ok, got: r.results.length, want: marked.length, scanned: r.scanned }));
    check('12b. 每条结果都真的含关键词（不是被 filler 命中）', () =>
      r.results.every((x) => x.matches.some((m) => /NEEDLE/.test(m.snippet))) ||
      JSON.stringify(r.results.slice(0, 3).map((x) => x.matches.map((m) => m.snippet))));
    check('12c. 结果数量受上限约束', () => r.results.length <= 20 || r.results.length);
    check('12d. 读取总量受预算约束（不是无限读）', () =>
      (r.scanned.bytes > 0 && r.scanned.bytes <= bigSearch._limits.maxTotalBytes) || JSON.stringify(r.scanned));
    check('12e. 单次搜索不会长时间按住事件循环（<1500ms）', () => maxGap < 1500 || `最大停顿 ${maxGap}ms`);
    check('12f. 不产生巨量临时对象（堆增长 <200MB）', () => heapMb < 200 || `堆增长 ${heapMb.toFixed(1)}MB`);

    /* 缓存资格按实际解析读取判断，耗时只作观测。共享 runner 的调度延迟
     * 不代表缓存失效；清空缓存的对照还必须证明计数器确实覆盖读取路径。 */
    const firstReads = parseReads;
    const t1 = Date.now();
    const cachedResult = await bigSearch.search('NEEDLE');
    const second = Date.now() - t1;
    check('12g. 再搜一次重新读取正文窗口并保持完整响应一致', () =>
      (firstReads === N && parseReads === firstReads + N && JSON.stringify(cachedResult) === JSON.stringify(r)) ||
      `首次解析读取 ${firstReads} / 再次累计 ${parseReads}`);
    console.log(`       第二次（命中缓存）耗时 ${second}ms`);
    bigSearch.clearCache();
    await bigSearch.search('NEEDLE');
    check('12h. 清空解析缓存仍逐请求读取全部会话', () => parseReads === firstReads + 2 * N || `累计解析读取 ${parseReads}`);
  }

  /* ================= 13. 原生当前分支与 ordinal ================= */
  section('13. 原生当前分支与 ordinal');
  {
    // Static upstream evidence: SessionManager._buildIndex selects the last
    // appended entry, getBranch walks parentId, appendMessage nests message.
    // No upstream imports or Pi dependency at test runtime.
    const { readSessionMessages } = await import('../server/session-history.js');
    const branch = mkSession(dirA, { id: 'native-branch', cwd: PROJ_A, name: 'branch fixture', entries: [
      user('共同根问题', 'root', T1, null),
      assistantText('共同回答', 'shared', T1),
      user('重复问题 REPEATEDPROMPT', 'abandoned-u1', T1),
      assistantText('ABANDONEDSIBLING', 'abandoned-a1', T1),
      user('重复问题 REPEATEDPROMPT', 'abandoned-u2', T1),
      assistantText('abandoned second answer', 'abandoned-a2', T1),
      { type: 'model_change', id: 'model', parentId: 'shared', timestamp: T2, provider: 'fixture', modelId: 'fixture' },
      user('重复问题 REPEATEDPROMPT', 'active-u1', T2),
      assistantText('ACTIVEANSWER first', 'active-a1', T2),
      user('重复问题 REPEATEDPROMPT', 'active-u2', T3),
      assistantText('ACTIVEANSWER second', 'active-a2', T3),
    ] });
    const before = fs.readFileSync(branch);
    const history = readSessionMessages(branch, { nativeBranch: true });
    const repeated = (await search.search('REPEATEDPROMPT')).results.find(s => s.id === I.sessionId(branch));
    check('13a. 废弃兄弟分支不进入搜索命中', (await search.search('ABANDONEDSIBLING')).results.length === 0);
    check('13b. 重复提示词只匹配当前分支原生消息 ID 与 ordinal', () =>
      JSON.stringify(repeated?.matches.map(m => [m.messageId, m.userIndex])) === JSON.stringify([['active-u1', 1], ['active-u2', 2]])
      || JSON.stringify(repeated));
    check('13c. 搜索命中与实际分支历史的 userIndex 一致', () => repeated?.matches.every(m =>
      history.messages.some(body => body.messageId === m.messageId && body.userIndex === m.userIndex)) === true || JSON.stringify(repeated));
    const answers = (await search.search('ACTIVEANSWER')).results.find(s => s.id === I.sessionId(branch));
    check('13d. 当前分支 assistant 归属它前面的提问而非物理行计数', () =>
      JSON.stringify(answers?.matches.map(m => m.userIndex)) === '[1,2]' || JSON.stringify(answers));
    fs.appendFileSync(branch, JSON.stringify(user('NEWBRANCHMARK', 'replacement-u', T3, 'shared')) + '\n');
    const switched = (await search.search('NEWBRANCHMARK')).results.find(s => s.id === I.sessionId(branch));
    check('13e. 追加新分支后缓存失效并重新编号', () => switched?.matches.some(m =>
      m.messageId === 'replacement-u' && m.userIndex === 1) === true || JSON.stringify(switched));
    check('13f. 新 leaf 不再继承旧活动分支正文', (await search.search('ACTIVEANSWER')).results.length === 0);
    const appended = fs.readFileSync(branch);
    await search.search('NEWBRANCHMARK'); readSessionMessages(branch, { nativeBranch: true });
    check('13g. 历史与搜索均不写原生文件', fs.readFileSync(branch).equals(appended) && appended.subarray(0, before.length).equals(before));
    fs.rmSync(branch, { force: true });
  }
  {
    const cappedFile = mkSession(dirA, { id: 'native-prefix', cwd: PROJ_A, name: 'CAPTITLEMARK', entries: [
      user('prefix root', 'prefix-root', T1, null),
      user('TRUNCATEDSIBLING', 'prefix-old', T1),
      assistantText('X'.repeat(5000), 'prefix-large', T1),
      user('actual selected branch', 'prefix-current', T2, 'prefix-root'),
    ] });
    const lines = fs.readFileSync(cappedFile, 'utf8').split('\n');
    const maxSessionBytes = Buffer.byteLength(lines.slice(0, 3).join('\n') + '\n');
    const bounded = createSessionSearch({ runtime, sessions, limits: { maxSessionBytes } });
    const absent = await bounded.search('TRUNCATEDSIBLING');
    check('13h. 截断前缀不把废弃分支当作已证明的当前正文', absent.results.length === 0 && absent.scanned.truncated);
    const title = (await bounded.search('CAPTITLEMARK')).results.find(s => s.id === I.sessionId(cappedFile));
    check('13i. 截断仍可匹配独立标题但不编造消息 ordinal', () => title?.matches.length === 1
      && title.matches[0].type === 'title' && title.matches[0].userIndex === null || JSON.stringify(title));
    fs.rmSync(cappedFile, { force: true });
  }
  {
    const invalid = [
      ['bad JSON', '{"broken":'],
      ['duplicate ID', { ...user('duplicate', 'unsafe-root'), parentId: null }],
      ['missing parent', user('orphan', 'orphan', T1, 'absent')],
      ['forward parent', user('forward', 'forward', T1, 'unsafe-tip')],
      ['self parent', user('self', 'self', T1, 'self')],
      ['missing entry type', { id: 'unknown-type', parentId: 'unsafe-root' }],
      ['second session header', { type: 'session', version: 3, id: 'foreign', parentId: 'unsafe-root', cwd: PROJ_A }],
    ];
    for (const [reason, bad] of invalid) {
      const unsafe = mkSession(dirA, { id: 'unsafe-branch', cwd: PROJ_A, name: 'UNSAFETITLE', entries: [
        user('unsafe root', 'unsafe-root', T1, null),
        ...(typeof bad === 'string' ? [] : [bad]),
        user('MALFORMEDNEEDLE', 'unsafe-tip', T1, 'unsafe-root'),
      ] });
      if (typeof bad === 'string') fs.appendFileSync(unsafe, bad + '\n');
      const r = await search.search('MALFORMEDNEEDLE');
      check('13j. 不可信原生结构拒绝正文定位：' + reason, !r.results.some(s => s.id === I.sessionId(unsafe))
        && (typeof bad === 'string' ? r.ok === false && r.code === 'session_lookup_unconfirmed' : r.scanned.skipped > 0));
      check('13k. 不可信原生结构不能借标题复活：' + reason, !(await search.search('UNSAFETITLE')).results.some(s => s.id === I.sessionId(unsafe)));
      fs.rmSync(unsafe, { force: true });
    }
  }

  /* ================= 14. 普通 Registry 会话的权威标题 ================= */
  section('14. 普通 Registry 登记、Runtime 改名与原生搜索合并');
  {
    const { randomUUID } = require('node:crypto');
    const { createOrdinarySessions } = await import('../server/ordinary-sessions.js');
    const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
    const { createSessionTitleStore } = await import('../server/session-title-store.js');
    const { createSessionTitles } = await import('../server/session-titles.js');
    const { readSessionText } = await import('../server/session-history.js');
    const home = path.join(TMP, 'registry-title'), project = path.join(home, 'project'), other = path.join(home, 'other');
    for (const dir of [project, other]) fs.mkdirSync(dir, { recursive: true });
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, 'empty-config') }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(project, 'init', '-b', 'main'); git(project, 'config', 'user.name', 'Fixture'); git(project, 'config', 'user.email', 'fixture@example.invalid');
    fs.writeFileSync(path.join(project, 'base'), 'fixture'); git(project, 'add', '.'); git(project, 'commit', '-m', 'fixture');
    const realAgent = path.join(home, 'agent-real'), aliasAgent = path.join(home, 'agent');
    fs.mkdirSync(realAgent, { recursive: true });
    let junctionReady = false;
    try { fs.symlinkSync(realAgent, aliasAgent, 'junction'); junctionReady = true; }
    catch { skip('本机不能创建目录 junction，R3 实物路径用例未验'); }
    const projects = [{ path: project }, { path: other }], nativeId = randomUUID();
    const nativeRuntime = { getCurrentCwd: () => project };
    const store = createSessionTitleStore({ dataDir: path.join(home, 'titles') });
    const nativeSessions = createSessions({ runtime: nativeRuntime, titles: store, getProjects: () => projects,
      env: { HOME: home, PI_CODING_AGENT_DIR: realAgent }, dataDir: path.join(home, 'sessions') });
    const worktrees = (await import('../server/worktrees.js')).createWorktrees({ dataDir: path.join(home, 'worktrees'),
      getProjects: () => projects, getContext: () => ({ cwd: project, generation: 1 }) });
    const dir = path.join(nativeSessions.root, nativeSessions._internals.dirNameFor(project));
    const file = mkSession(dir, { id: nativeId, cwd: project, entries: [
      user('ordinary original title', 'ordinary-root'), assistantText('common answer', 'ordinary-shared'),
      user('REGISTRYABANDONED', 'ordinary-abandoned'),
      user('active REGISTRYBODY', 'ordinary-active', T2, 'ordinary-shared'),
      assistantText('current REGISTRYANSWER', 'ordinary-answer', T2),
    ] });
    const stableId = nativeSessions._internals.sessionId(file), beforeBytes = fs.readFileSync(file);
    let registry, parseReads = 0;
    const ordinary = createOrdinarySessions({ getProjects: () => projects, sessions: nativeSessions,
      getRegistry: () => registry });
    const worktree = (await worktrees.create({ nonce: (await worktrees.prepare({ project, branch: 'fixture/search-title' })).nonce })).workspace;
    const titles = createSessionTitles({ store, readSessionText, resolveRuntime: id => registry.historyTarget(id),
      sdk: { generate: async () => { throw Error('search must not call a model'); } } });
    let parallelFile = null, parallelNativeId = null;
    registry = createRuntimeRegistry({ dataDir: path.join(home, 'registry'),
      admission: (args, action) => worktrees.withWorkspace(args, action),
      resolveWorkspace: args => worktrees.withWorkspace(args, workspace => workspace),
      validateWorkspace: w => w.workspaceId.startsWith('project-') ? ordinary.validate(w)
        : worktrees.withWorkspace({ id: w.workspaceId, epoch: w.workspaceEpoch }, () => {}),
      factory: async (context, emit) => {
        parallelNativeId = randomUUID();
        parallelFile = mkSession(path.join(nativeSessions.root, nativeSessions._internals.dirNameFor(context.cwd)),
          { id: parallelNativeId, cwd: context.cwd, entries: [user('worktree-only WORKTREECANDIDATE', 'worktree-root')] });
        return { start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
          request: async () => ({ sessionId: parallelNativeId, sessionName: 'worktree title' }),
          sessionLocator: () => fs.realpathSync(parallelFile), getState: () => ({ state: 'ready' }), send() {},
          dispose: async () => {}, cleanupConfirmed: () => true };
      },
      sessionTitle: { resolve: (record, options) => titles.resolveRuntimeRecord(record, options) } });
    const proofReads = [];
    const candidates = createRuntimeSearchCandidates({ worktrees, ordinarySessions: ordinary, getRegistry: () => registry });
    let ordinaryGetterCalls = 0;
    const lazyCandidates = createRuntimeSearchCandidates({ worktrees, getOrdinarySessions: () => { ordinaryGetterCalls++; return ordinary; },
      getRegistry: () => registry });
    check('14a-1. 生产 resolver 创建时不提前解引用后初始化的 ordinarySessions', ordinaryGetterCalls === 0);
    const readCandidate = (target, maxBytes) => {
      proofReads.push(maxBytes);
      return readSessionText(target.sessionLocator, { expected: target, maxBytes });
    };
    const searchOptions = { runtime: nativeRuntime, sessions: { ...nativeSessions, forSearch: { ...nativeSessions.forSearch,
      readCapped(...args) { parseReads++; return nativeSessions.forSearch.readCapped(...args); },
      readCappedBatch(candidates, maxBytes) { if (maxBytes > 0) parseReads += candidates.length;
        return nativeSessions.forSearch.readCappedBatch(candidates, maxBytes); },
    } }, runtimeCandidates: candidates, readRuntimeCandidate: readCandidate };
    const merged = createSessionSearch(searchOptions);
    try {
      const registered = await ordinary.open({ project, session: stableId, readOnly: true });
      const parallel = await registry.start({ id: worktree.id, epoch: worktree.epoch });
      await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
      const ordinaryWorkspace = await ordinary.workspaceFor(project), worktreeListing = await worktrees.list({ project });
      const productionGitCandidates = await candidates(project);
      check('14a0. 普通 Git projectId 与 worktrees projectId 不同，生产 resolver 仍找到普通候选',
        ordinaryWorkspace.projectId !== worktreeListing.projectId
        && productionGitCandidates.some(target => target.locator.conversationId === registered.conversationId));
      check('14a1. 生产 resolver 同时保留 worktree Registry 候选且按 conversation 去重',
        productionGitCandidates.some(target => target.locator.conversationId === parallel.conversationId)
        && new Set(productionGitCandidates.map(target => target.locator.conversationId)).size === productionGitCandidates.length);
      const lazyGitCandidates = await lazyCandidates(project);
      check('14a-2. resolver 首次调用时才读取 ordinarySessions 并返回 Git 项目候选', ordinaryGetterCalls === 1
        && lazyGitCandidates.some(target => target.locator.conversationId === registered.conversationId));
      if (junctionReady) {
        const target = registry.historyTarget(registered.conversationId);
        const aliasFile = path.join(aliasAgent, path.relative(realAgent, file));
        check('14a2. Junction alias 与 Registry realpath 是同一物理文件',
          nativeSessions.forSearch.normCwd(aliasFile) !== nativeSessions.forSearch.normCwd(target.sessionLocator)
          && fs.realpathSync(aliasFile) === target.sessionLocator);
        const linkedSessions = createSessions({ runtime: nativeRuntime, getProjects: () => projects,
          env: { HOME: home, PI_CODING_AGENT_DIR: aliasAgent }, dataDir: path.join(home, 'linked-sessions') });
        check('14a2b. sessions 根的 Junction alias 即使 header 合法也不授权扫描',
          (await linkedSessions.list()).sessions.length === 0);
        const ordinaryCandidates = async cwd => registry.searchTargets((await ordinary.workspaceFor(cwd)).projectId);
        const junctionSearch = createSessionSearch({ ...searchOptions, runtimeCandidates: ordinaryCandidates });
        const junctionBody = await junctionSearch.search('REGISTRYBODY');
        check('14a3. 安全真实根下 Runtime/原生同文件只返回 scanner 一条且不重复预算',
          junctionBody.results.length === 1 && junctionBody.results[0].id === stableId
          && junctionBody.scanned.sessions === 1 && junctionBody.scanned.bytes === beforeBytes.length || JSON.stringify(junctionBody));
      }
      const renamed = await titles.renameRuntime(registered.conversationId, 'Runtime 新标题 REGISTRYRENAMED', registered.item.titleRevision);
      check('14a. 真实 ordinary resolver/Registry/title service 完成 runtime scope 改名', renamed.ok === true
        && store.entry('runtime:' + registered.conversationId)?.manual?.title === renamed.title
        && !store.entry('classic:' + nativeId)?.manual && registry.snapshot().liveCount === 1);
      const scanner = (await nativeSessions.forSearch.ownedSessions(project)).items[0];
      check('14b. 原生 scanner 仍读 classic 兜底，回归不是把 fixture 标题直接改掉', scanner.title === 'ordinary original title');
      const byTitle = await merged.search('REGISTRYRENAMED');
      check('14c. Runtime 新标题立即命中恰好一条原生会话', () => byTitle.results.length === 1
        && byTitle.results[0].id === stableId && byTitle.results[0].title === renamed.title
        && byTitle.results[0].matches[0]?.type === 'title' || JSON.stringify(byTitle));
      const firstReads = parseReads;
      const byBody = await merged.search('REGISTRYBODY');
      const expectedBytes = beforeBytes.length + fs.statSync(parallelFile).size;
      check('14d. 正文命中显示同一权威标题且未重复计入原生候选或读取预算', () => byBody.results.length === 1
        && byBody.results[0].title === renamed.title && byBody.scanned.sessions === 2
        && byBody.scanned.bytes === expectedBytes || JSON.stringify(byBody));
      const hit = byBody.results[0];
      check('14e. 元数据合并保留 scanner 的稳定 ID、时间、计数和原生导航资格', () => hit?.id === stableId
        && hit.sessionId === nativeId && !hit.locator && !hit.archived && hit.createdAt === scanner.createdAt
        && hit.updatedAt === scanner.updatedAt && hit.messageCount === scanner.messageCount || JSON.stringify(hit));
      check('14f. 合并标题后正文仍走当前原生 leaf 与 user ordinal', hit?.matches.some(m => m.messageId === 'ordinary-active' && m.userIndex === 1) === true
        && (await merged.search('REGISTRYABANDONED')).results.length === 0);
      check('14g. Registry 元数据校验仍逐请求读取原生正文窗口', firstReads > 0 && parseReads === firstReads + 2);
      const latest = await titles.renameRuntime(registered.conversationId, 'Runtime 最新标题 REGISTRYLATEST', renamed.revision);
      const refreshed = await merged.search('REGISTRYLATEST'), stale = await merged.search('REGISTRYRENAMED');
      check('14h. 仅标题存储变化也更新暖缓存结果，旧标题不再命中', () => latest.ok && refreshed.results.length === 1
        && refreshed.results[0].title === latest.title && stale.results.length === 0 && parseReads === firstReads + 4 || JSON.stringify(refreshed));
      check('14i. 标题证明复用受信零正文读取且预算只统计实际 Runtime 正文', proofReads.includes(0)
        && proofReads.filter(maxBytes => maxBytes === 0).length > 0 && byBody.scanned.bytes === expectedBytes);

      const archived = await nativeSessions.setArchived(stableId, true), beforeActiveProofs = proofReads.length;
      const active = await merged.search('REGISTRYBODY');
      check('14j. Registry 不会把已归档的普通会话复活进 active', archived.ok && active.results.length === 0
        && active.scanned.sessions === 1 && proofReads.slice(beforeActiveProofs).every(maxBytes => maxBytes !== 0));
      const archivedTitle = await merged.search('REGISTRYLATEST', 'archived'), allTitle = await merged.search('REGISTRYLATEST', 'all');
      check('14k. archived 新标题仍命中且保留 scanner 的归档状态与稳定 locator', () => archivedTitle.results.length === 1
        && archivedTitle.results[0].id === stableId && archivedTitle.results[0].archived === true
        && !archivedTitle.results[0].locator && archivedTitle.results[0].title === latest.title || JSON.stringify(archivedTitle));
      check('14l. all 仍只含一条，归档数据不被 Registry 的默认 false 覆盖', allTitle.results.length === 1 && allTitle.results[0].archived === true);
      await nativeSessions.setArchived(stableId, false);

      const prefixLimit = Buffer.byteLength(beforeBytes.toString('utf8').split('\n').slice(0, 3).join('\n') + '\n');
      const bounded = createSessionSearch({ ...searchOptions, limits: { maxSessionBytes: prefixLimit } });
      const prefixBody = await bounded.search('REGISTRYBODY'), prefixTitle = await bounded.search('REGISTRYLATEST');
      check('14m. 合并标题不放宽截断前缀的正文资格', prefixBody.results.length === 0 && prefixBody.scanned.truncated);
      check('14n. 截断仍可命中权威标题，但不编造正文 ordinal', () => prefixTitle.results.length === 1
        && prefixTitle.results[0].matches.length === 1 && prefixTitle.results[0].matches[0].userIndex === null || JSON.stringify(prefixTitle));
      const readsBeforeBudget = proofReads.length;
      const noBudget = await createSessionSearch({ ...searchOptions, limits: { maxTotalBytes: 0 } }).search('REGISTRYLATEST');
      const noResults = await createSessionSearch({ ...searchOptions, limits: { maxResults: 0 } }).search('REGISTRYLATEST');
      check('14o. 总预算/结果预算耗尽前不提前读取 Registry 证明', noBudget.results.length === 0 && noBudget.scanned.bytes === 0
        && noBudget.scanned.truncated && noResults.results.length === 0 && proofReads.length === readsBeforeBudget);

      const denied = createSessionSearch({ ...searchOptions, readRuntimeCandidate: () => ({ ok: false, code: 'stale_runtime' }) });
      const deniedTitle = await denied.search('REGISTRYLATEST'), deniedBody = await denied.search('REGISTRYBODY');
      check('14p. 陈旧/被拒绝 Registry 证明不能覆盖已授权原生标题', deniedTitle.results.length === 0
        && deniedBody.results.length === 1 && deniedBody.results[0].title === scanner.title && !deniedBody.results[0].locator);
      const target = registry.historyTarget(registered.conversationId);
      fs.renameSync(file, file + '.original'); fs.writeFileSync(file, beforeBytes);
      const replacedTitle = await merged.search('REGISTRYLATEST'), replacedBody = await merged.search('REGISTRYBODY');
      check('14q. 同路径同 header 的新文件不能继承旧 Registry 文件身份与标题', replacedTitle.results.length === 0
        && replacedBody.results.length === 1 && replacedBody.results[0].title === scanner.title);
      fs.rmSync(file); fs.renameSync(file + '.original', file);

      const duplicate = mkSession(dir, { id: nativeId, cwd: project, ts: T2, entries: [user('same UUID other file', 'duplicate-root')] });
      const duplicateId = nativeSessions._internals.sessionId(duplicate);
      const duplicateHit = (await merged.search('same UUID')).results.find(s => s.id === duplicateId);
      check('14r. 同 UUID 不同文件不继承另一原生会话的 Runtime 标题', duplicateHit?.title === 'same UUID other file'
        && !duplicateHit.locator && (await merged.search('REGISTRYLATEST')).results.length === 1);
      const otherDir = path.join(nativeSessions.root, nativeSessions._internals.dirNameFor(other));
      const otherFile = mkSession(otherDir, { id: nativeId, cwd: other, entries: [user('other project REGISTRYBODY', 'other-root')] });
      const otherRegistered = await ordinary.open({ project: other, session: nativeSessions._internals.sessionId(otherFile), readOnly: true });
      const otherRenamed = await titles.renameRuntime(otherRegistered.conversationId, '其他项目 REGISTRYOTHERPROJECT', otherRegistered.item.titleRevision);
      const explicitOther = await merged.search('REGISTRYOTHERPROJECT', 'active', other);
      const nonGitCandidates = await candidates(other);
      let nonGitWorktreeList = null;
      try { nonGitWorktreeList = await worktrees.list({ project: other }); } catch { /* expected for non-Git project */ }
      check('14s0. 非 Git worktrees.list 失败不吞掉普通项目 Runtime 候选', !nonGitWorktreeList
        && nonGitCandidates.some(target => target.locator.conversationId === otherRegistered.conversationId));
      check('14s. 不同项目同 UUID 的标题按真实项目与文件分别合并', otherRenamed.ok && explicitOther.results.length === 1
        && explicitOther.results[0].id === nativeSessions._internals.sessionId(otherFile) && explicitOther.results[0].title === otherRenamed.title
        && (await merged.search('REGISTRYOTHERPROJECT')).results.length === 0 && (await merged.search('REGISTRYLATEST', 'active', other)).results.length === 0);
      check('14t. 显式项目查询不改变当前项目，响应不泄露私有文件证明', nativeRuntime.getCurrentCwd() === project
        && !JSON.stringify(explicitOther).includes(home) && !JSON.stringify(explicitOther).includes('sessionIdentity'));
      const wrongCwd = createSessionSearch({ ...searchOptions, runtimeCandidates: async () => [{ ...target, cwd: other, title: 'WRONGCWDSECRET' }] });
      check('14u. 同 UUID/同路径但错误 cwd 的候选不能合并或放宽读取资格', (await wrongCwd.search('WRONGCWDSECRET')).results.length === 0);
      const throwProof = createSessionSearch({ ...searchOptions, readRuntimeCandidate: () => { throw Error('proof revoked'); } });
      check('14v. 标题证明异常不吞掉独立授权的原生正文结果', (await throwProof.search('REGISTRYBODY')).results[0]?.title === scanner.title);

      check('14w. 登记、改名、归档与所有搜索均未写入原生日志', fs.readFileSync(file).equals(beforeBytes));
      fs.appendFileSync(file, '{broken JSON\n');
      const corruptTitle = await merged.search('REGISTRYLATEST'), corruptBody = await merged.search('REGISTRYBODY');
      check('14x. 损坏分支不能借权威 Runtime 标题恢复搜索资格', corruptTitle.results.length === 0
        && corruptBody.results.length === 0 && corruptTitle.ok === false && corruptBody.ok === false
        && corruptTitle.code === 'session_lookup_unconfirmed' && corruptBody.code === 'session_lookup_unconfirmed');
    } finally { titles.dispose(); await registry.dispose(); }
  }

  cleanup();
  console.log('');
  console.log(`${pass}/${pass + fail} 通过; skipped=${skipped}`);
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 500);
})().catch((e) => {
  console.error(e);
  cleanup();
  process.exit(1);
});
