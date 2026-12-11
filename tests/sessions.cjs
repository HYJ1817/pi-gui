/* 会话列表与切换的测试（server/sessions.js）。
 *
 * 全部在 os.tmpdir() 里造 fixture，**绝不碰真实的 ~/.pi/agent/sessions** ——
 * 这一点是硬要求：开发这个模块时就是因为拿真实项目测「改名」，
 * 把用户的一个会话文件追加了一行（已备份并恢复）。改名这类**会写盘**的用例
 * 一律走临时 fixture。
 *
 * 用法：node tests/sessions.cjs
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let pass = 0;
let fail = 0;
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

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-sessions-'));
const created = [TMP];
function cleanup() {
  for (const d of created.reverse()) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* Windows 偶发占用 */
    }
  }
}

/* ---------- fixture 构造 ---------- */

/** 造一个会话文件。lines 是除 header 外的额外条目。 */
function mkSession(dir, { id, cwd, ts, messages = 0, firstUser = null, extra = [], name = null }) {
  fs.mkdirSync(dir, { recursive: true });
  const out = [];
  out.push(JSON.stringify({ type: 'session', version: 3, id, timestamp: ts, cwd }));
  for (let i = 0; i < messages; i++) {
    const isFirst = i === 0;
    const role = isFirst ? 'user' : i % 2 === 0 ? 'user' : 'assistant';
    out.push(
      JSON.stringify({
        type: 'message',
        id: `m${i}`,
        parentId: i === 0 ? null : `m${i - 1}`,
        timestamp: ts,
        // 真实 pi 的形状：消息体嵌在 message 字段下
        message: { role, content: isFirst && firstUser ? [{ type: 'text', text: firstUser }] : [{ type: 'text', text: `第 ${i} 条` }] },
      })
    );
  }
  for (const e of extra) out.push(JSON.stringify(e));
  if (name) out.push(JSON.stringify({ type: 'session_info', id: 'si', parentId: 'm0', timestamp: ts, name }));
  const file = path.join(dir, `${ts.replace(/[:.]/g, '-')}_${id}.jsonl`);
  fs.writeFileSync(file, out.join('\n') + '\n', 'utf8');
  return file;
}

(async () => {
  const { createSessions } = await import('../server/sessions.js');
  const I = createSessions({ runtime: { getCurrentCwd: () => null }, env: { HOME: TMP, PI_CODING_AGENT_DIR: path.join(TMP, 'agent') } })._internals;

  const AGENT = path.join(TMP, 'agent');
  const ROOT = path.join(AGENT, 'sessions');
  const PROJ_A = path.join(TMP, 'projA');
  const PROJ_B = path.join(TMP, 'projB');
  fs.mkdirSync(PROJ_A, { recursive: true });
  fs.mkdirSync(PROJ_B, { recursive: true });

  const dirA = path.join(ROOT, I.dirNameFor(PROJ_A));
  const dirB = path.join(ROOT, I.dirNameFor(PROJ_B));

  /* ================= 1. 目录名编码 ================= */
  section('1. 目录名编码');

  check('dirNameFor 把盘符与分隔符换成 -，两边各加 --', () =>
    I.dirNameFor('C:\\Users\\x\\proj') === '--C--Users-x-proj--' || I.dirNameFor('C:\\Users\\x\\proj'));
  check('dirNameFor 保留中文与空格（实测的真实目录名）', () =>
    I.dirNameFor('C:\\新建文件夹 (2)') === '--C--新建文件夹 (2)--' || I.dirNameFor('C:\\新建文件夹 (2)'));
  check('normCwd 归一化分隔符与大小写', () => {
    const a = I.normCwd('C:\\Users\\X\\P');
    const b = I.normCwd('c:/users/x/p');
    return a === b || `${a} vs ${b}`;
  });

  /* ================= 2. summarize ================= */
  section('2. 单个会话文件的解析');

  {
    const f = mkSession(dirA, { id: 'sid-1', cwd: PROJ_A, ts: '2026-09-25T10:00:00.000Z', messages: 3, firstUser: '你好，帮我写个登录功能' });
    const s = I.summarize(f);
    check('2a. 读出 header 的 id / cwd / 时间', () => (s && s.sessionId === 'sid-1' && s.cwd === PROJ_A) || JSON.stringify(s));
    check('2b. 消息条数正确', () => (s && s.messageCount === 3) || (s && s.messageCount));
    check('2c. 标题取第一条用户消息（不是最后一条、也不是助手消息）', () =>
      (s && s.title === '你好，帮我写个登录功能') || (s && s.title));
    check('2d. 消息体嵌在 message 字段下也能读出来', () =>
      (s && s.title && s.title !== '（还没有消息）') || (s && s.title));
  }
  {
    const f = mkSession(dirA, { id: 'sid-empty', cwd: PROJ_A, ts: '2026-09-25T09:00:00.000Z', messages: 0 });
    const s = I.summarize(f);
    check('2e. 没有消息时给中性标题，不报错', () => (s && s.messageCount === 0 && /还没有消息/.test(s.title)) || JSON.stringify(s));
  }
  {
    /* 大文件：头部只读前 4MB，最后一次 `session_info` 在尾部。
     * 不能把「头里没读到」当成「用户没改过名」—— 那会让手动标题被旧标题盖掉。 */
    const ts = '2026-09-25T09:30:00.000Z';
    const f = mkSession(dirA, { id: 'sid-big', cwd: PROJ_A, ts, messages: 1, firstUser: '首条用户消息' });
    fs.appendFileSync(f, JSON.stringify({
      type: 'message', id: 'pad', timestamp: ts,
      message: { role: 'user', content: [{ type: 'text', text: 'x'.repeat(4.2 * 1024 * 1024) }] },
    }) + '\n' + JSON.stringify({ type: 'session_info', id: 'si-tail', timestamp: ts, name: '尾部最新名字' }) + '\n');
    const s = I.summarize(f);
    check('2e1. 超过 4MB 时从尾部确认最新原生名（不把截断当没改名）', () =>
      (s && s.title === '尾部最新名字' && s.truncated === true) || JSON.stringify(s));
  }
  {
    /* 尾部确认不到 session_info 时，必须把 nativeConfirmed=false 交给标题裁决，
     * 而不是当作「没有任何原生名」。 */
    const ts = '2026-09-25T09:31:00.000Z';
    const f = mkSession(dirA, { id: 'sid-big-2', cwd: PROJ_A, ts, messages: 1, firstUser: '首条用户消息' });
    fs.appendFileSync(f, JSON.stringify({
      type: 'message', id: 'pad', timestamp: ts,
      message: { role: 'user', content: [{ type: 'text', text: 'y'.repeat(4.2 * 1024 * 1024) }] },
    }) + '\n');
    let seen = null;
    const probe = createSessions({
      runtime: { getCurrentCwd: () => null },
      env: { HOME: TMP, PI_CODING_AGENT_DIR: path.join(TMP, 'agent') },
      titles: { resolve: (args) => { seen = args; return { title: args.fallback, source: 'fallback', revision: 0 }; } },
    })._internals;
    probe.summarize(f);
    check('2e2. 尾部没有 session_info → nativeConfirmed=false（交给裁决，不猜）', () =>
      (seen && seen.nativeConfirmed === false && seen.nativeName === '') || JSON.stringify(seen));
  }
  {
    // 顶层的 role/content 形状也要认（pi 换格式时不至于静默失效）
    const dir = path.join(ROOT, I.dirNameFor(PROJ_A));
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'flat.jsonl');
    fs.writeFileSync(
      f,
      [
        JSON.stringify({ type: 'session', version: 3, id: 'sid-flat', timestamp: '2026-09-25T08:00:00.000Z', cwd: PROJ_A }),
        JSON.stringify({ type: 'message', id: 'm0', timestamp: '2026-09-25T08:00:00.000Z', role: 'user', content: [{ type: 'text', text: '顶层形状的标题' }] }),
      ].join('\n') + '\n',
      'utf8'
    );
    const s = I.summarize(f);
    check('2f. 顶层 role/content 形状也认（两种都兼容）', () => (s && s.title === '顶层形状的标题') || JSON.stringify(s));
  }
  {
    const bad = path.join(dirA, 'broken.jsonl');
    fs.writeFileSync(bad, '{ 这不是 JSON\n', 'utf8');
    check('2g. 坏文件 → null（不抛）', () => I.summarize(bad) === null || JSON.stringify(I.summarize(bad)));
    check('2h. 文件不存在 → null（不抛）', () => I.summarize(path.join(dirA, 'nope.jsonl')) === null || '没返回 null');
    const notSession = path.join(dirA, 'not-session.jsonl');
    fs.writeFileSync(notSession, JSON.stringify({ type: 'other', id: 'x' }) + '\n', 'utf8');
    check('2i. 第一行不是 session header → null', () => I.summarize(notSession) === null || '没返回 null');
  }

  /* ================= 3. list ================= */
  section('3. 列表');

  let files = {};
  {
    // 重新铺一遍目录，保证可预期
    fs.rmSync(ROOT, { recursive: true, force: true });
    files.a1 = mkSession(dirA, { id: 'a1', cwd: PROJ_A, ts: '2026-09-25T10:00:00.000Z', messages: 4, firstUser: 'A 的第一次对话' });
    files.a2 = mkSession(dirA, { id: 'a2', cwd: PROJ_A, ts: '2026-09-25T12:00:00.000Z', messages: 2, firstUser: 'A 的第二次对话' });
    files.b1 = mkSession(dirB, { id: 'b1', cwd: PROJ_B, ts: '2026-09-25T11:00:00.000Z', messages: 6, firstUser: 'B 项目的对话' });
    // 把旧 a1 的 mtime 改新一点，验证更新时间不影响创建顺序
    const future = Date.now() + 5000;
    fs.utimesSync(files.a1, future / 1000, future / 1000);
  }

  const mk = (cwd, rpc) =>
    createSessions({
      runtime: { getCurrentCwd: () => cwd },
      rpc,
      env: { HOME: TMP, PI_CODING_AGENT_DIR: AGENT },
      // 归档 / 回收站落在自己的数据目录里，测试全程隔离在 TMP 下
      dataDir: path.join(TMP, 'data'),
      getProjects: () => [{ path: PROJ_A }, { path: PROJ_B }],
    });

  section('P32 agent目录tilde展开与真实会话定位');
  for (const configured of ['~/agent', '~\\agent']) {
    const tilde = createSessions({ runtime: { getCurrentCwd: () => PROJ_A }, env: { HOME: TMP, PI_CODING_AGENT_DIR: configured }, dataDir: path.join(TMP, 'tilde-data') });
    const found = await tilde.list();
    check(`agentDir ${configured} 展开TestHOME后扫描已有session`, () => found.ok && found.sessions.some(s => s.sessionId === 'a1'));
    const located = tilde.resolveByUuid('a1');
    check(`agentDir ${configured} 精确locator仍归属fixture header`, () => located && path.resolve(located.file) === path.resolve(files.a1));
    const locatedAsync = await tilde.resolveByUuidAsync('a1');
    check(`agentDir ${configured} 异步精确locator与同步API解析同一fixture`, () =>
      locatedAsync && path.resolve(locatedAsync.file) === path.resolve(located.file));
  }
  const bareHome = path.join(TMP, 'bare-home'), bareCwd = path.join(TMP, 'bare-project');fs.mkdirSync(bareCwd);
  const bareFile = mkSession(path.join(bareHome, 'sessions', I.dirNameFor(bareCwd)), { id: 'bare-tilde', cwd: bareCwd, ts: '2026-09-25T10:00:00.000Z' });
  const bare = createSessions({ runtime: { getCurrentCwd: () => bareCwd }, env: { HOME: bareHome, PI_CODING_AGENT_DIR: '~' }, dataDir: path.join(TMP, 'bare-data') });
  check('bare tilde使用TestHOME自身而非默认.pi/agent', () => bare.agentDir === bareHome && bare.resolveByUuid('bare-tilde')?.file === bareFile);
  const injectedHome = createSessions({ runtime: { getCurrentCwd: () => PROJ_A }, homeDir: TMP, env: { HOME: path.join(TMP, 'unused-home'), PI_CODING_AGENT_DIR: '~/agent' }, dataDir: path.join(TMP, 'injected-home-data') });
  check('显式homeDir优先于env.HOME参与tilde展开', () => injectedHome.resolveByUuid('a1')?.file === files.a1);

  {
    let rpcCalls = 0;
    const preview = createSessions({
      runtime: { getCurrentCwd: () => PROJ_A },
      rpc: { request: async () => { rpcCalls++; return { sessionFile: files.a1 }; } },
      env: { HOME: TMP, PI_CODING_AGENT_DIR: AGENT },
      dataDir: path.join(TMP, 'preview-data'),
      getProjects: () => [{ path: PROJ_A }, { path: PROJ_B }],
    });
    const before = fs.readFileSync(files.b1, 'utf8');
    const result = await preview.list(PROJ_B);
    check('项目预览：只列注册项目 B 的会话', () => result.ok && result.sessions.length === 1 && result.sessions[0].sessionId === 'b1');
    check('项目预览：不会调用 Pi 或伪造当前会话', () => rpcCalls === 0 && result.currentId === null && result.sessions.every(s => !s.current && !s.pending));
    check('项目预览：文件内容不变且不返回路径', () => before === fs.readFileSync(files.b1, 'utf8') && !JSON.stringify(result).includes(PROJ_B) && !result.sessions[0].file);
    const denied = await preview.list(path.join(TMP, 'unregistered'));
    const traversal = await preview.list(path.join(PROJ_B, '..'));
    check('项目预览：未知目录拒绝', () => !denied.ok && denied.sessions.length === 0);
    check('项目预览：上级目录拒绝', () => !traversal.ok && traversal.sessions.length === 0);
    const active = await preview.list(PROJ_A);
    check('项目预览：当前项目仍可读取当前会话', () => active.currentId === I.sessionId(files.a1) && rpcCalls === 1);
  }

  {
    const mod = mk(PROJ_A, { request: async () => ({ sessionFile: files.a1 }) });
    const asyncResolved = await mod.resolveProjectSessionAsync(I.sessionId(files.a1), PROJ_A);
    const asyncDenied = await mod.resolveProjectSessionAsync(I.sessionId(files.b1), PROJ_A);
    check('项目会话异步resolver保留注册项目与会话cwd边界', () =>
      asyncResolved?.sessionId === 'a1' && asyncDenied === null);
    const manyResolved = await mod.resolveManyByUuidAsync(['a1', 'b1'], PROJ_A);
    check('批量异步UUID resolver只返回项目内且header匹配的会话', () =>
      manyResolved.get('a1')?.sessionId === 'a1' && !manyResolved.has('b1'));
    const r = await mod.list();
    check('3a. 只列当前项目的会话（B 项目的不出现）', () => {
      const ids = r.sessions.map((s) => s.sessionId);
      return (r.sessions.length === 2 && ids.includes('a1') && ids.includes('a2') && !ids.includes('b1')) || JSON.stringify(ids);
    });
    check('3b. 按创建时间倒序（旧会话更新也不置顶）', () => (r.sessions[0].sessionId === 'a2') || r.sessions.map((s) => s.sessionId).join(','));
    check('3c. 标题是第一条用户消息', () => r.sessions.some((s) => s.title === 'A 的第二次对话') || JSON.stringify(r.sessions.map((s) => s.title)));
    check('3d. 从 pi 的 get_state 拿到当前会话并标出来', () => {
      const cur = r.sessions.find((s) => s.current);
      return (r.currentId && cur && cur.sessionId === 'a1') || JSON.stringify({ currentId: r.currentId, cur: cur && cur.sessionId });
    });
    check('3e. 每条的 id 是 16 位 hex（前端拿不到路径）', () => r.sessions.every((s) => /^[0-9a-f]{16}$/.test(s.id)) || r.sessions.map((s) => s.id).join(','));
    check('3f. 返回里**不含**任何绝对路径字段', () => {
      const raw = JSON.stringify(r);
      return !/[A-Za-z]:\\\\|[A-Za-z]:\//.test(raw) || '出现了疑似路径';
    });
  }
  {
    // 归属判定只认 header.cwd：把一个 B 项目的会话塞进 A 的目录
    const wrongDir = path.join(dirA, 'planted.jsonl');
    fs.writeFileSync(
      wrongDir,
      JSON.stringify({ type: 'session', version: 3, id: 'planted', timestamp: '2026-09-25T13:00:00.000Z', cwd: PROJ_B }) + '\n',
      'utf8'
    );
    const mod = mk(PROJ_A, { request: async () => ({ sessionFile: files.a1 }) });
    const r = await mod.list();
    check('3g. 目录在 A 但 header.cwd 是 B → **不列出**（只认 header，不信目录名）', () =>
      !r.sessions.some((s) => s.sessionId === 'planted') || JSON.stringify(r.sessions.map((s) => s.sessionId)));
    fs.rmSync(wrongDir, { force: true });
  }
  {
    const mod = mk(PROJ_A, {});
    const r = await mod.list();
    check('3h. pi 没连接（没有 rpc）时不报错，只是 currentId 为 null', () => (r.ok && r.currentId === null && r.sessions.length === 2) || JSON.stringify({ ok: r.ok, cur: r.currentId }));
  }
  {
    const mod = mk(null, { request: async () => ({}) });
    const r = await mod.list();
    check('3i. 没选项目 → hasProject=false、空列表', () => (r.ok && r.hasProject === false && r.sessions.length === 0) || JSON.stringify(r));
  }
  {
    // pi 没应答（子进程没起）时列表照样能用
    const mod = mk(PROJ_A, { request: async () => null });
    const r = await mod.list();
    check('3j. pi 没应答时列表仍然正常，currentId 为 null', () => (r.sessions.length === 2 && r.currentId === null) || JSON.stringify({ n: r.sessions.length, cur: r.currentId }));
  }
  {
    // 目录名规则变了 → 退回全量扫描
    fs.mkdirSync(path.join(ROOT, '--完全不一样的目录名--'), { recursive: true });
    const moved = mkSession(path.join(ROOT, '--完全不一样的目录名--'), { id: 'moved', cwd: PROJ_A, ts: '2026-09-25T14:00:00.000Z', messages: 1, firstUser: '被挪走的会话' });
    const mod = mk(PROJ_A, { request: async () => ({ sessionFile: files.a1 }) });
    // 先删掉「猜出来的」那个目录，逼它走全量扫描
    const guessDir = path.join(ROOT, I.dirNameFor(PROJ_A));
    const backup = guessDir + '.bak';
    fs.renameSync(guessDir, backup);
    const r = await mod.list();
    check('3k. 猜不到目录时退回全量扫描，仍能按 header.cwd 找到会话', () =>
      r.sessions.some((s) => s.sessionId === 'moved') || JSON.stringify(r.sessions.map((s) => s.sessionId)));
    fs.renameSync(backup, guessDir);
    fs.rmSync(moved, { force: true });
  }
  {
    // 坏文件不能拖垮整个列表
    const dir = path.join(ROOT, I.dirNameFor(PROJ_A));
    fs.writeFileSync(path.join(dir, 'zz-broken.jsonl'), 'garbage\n', 'utf8');
    const mod = mk(PROJ_A, { request: async () => ({ sessionFile: files.a1 }) });
    const r = await mod.list();
    check('3l. 一个坏文件不影响其余会话（并给一条诊断）', () =>
      (r.sessions.length === 2 && r.diagnostics.length >= 1) || JSON.stringify({ n: r.sessions.length, d: r.diagnostics.length }));
  }

  /* ================= 4. 安全 ================= */
  section('4. 安全边界');

  {
    const mod = mk(PROJ_A, { request: async (cmd) => ({ ok: true, __cmd: cmd }) });
    const okId = (await mod.list()).sessions.find((s) => s.sessionId === 'a1').id;

    const r1 = await mod.switchTo('0'.repeat(16));
    check('4a. 未知 id → not-found', () => (!r1.ok && r1.code === 'not-found') || JSON.stringify(r1));
    const r2 = await mod.switchTo('../../../../etc/passwd');
    check('4b. 路径穿越字符串当 id → not-found（不会被当路径用）', () => (!r2.ok && r2.code === 'not-found') || JSON.stringify(r2));
    const r3 = await mod.switchTo('C:\\Windows\\win.ini');
    check('4c. 绝对路径当 id → not-found', () => (!r3.ok && r3.code === 'not-found') || JSON.stringify(r3));
    check('4d. not-found 的响应里不回显被请求的字符串', () => !r3.error.includes('win.ini') || r3.error);

    // 拿 B 项目的会话 id 来切（B 的 id 是合法的 16 位 hex，但不属于当前项目）
    const modB = mk(PROJ_B, { request: async () => ({}) });
    const bId = (await modB.list()).sessions[0].id;
    const r4 = await mod.switchTo(bId);
    check('4e. 拿另一个项目的会话 id 来切 → not-found（归属只认 header.cwd）', () => (!r4.ok && r4.code === 'not-found') || JSON.stringify(r4));

    // 正常切换：确认传给 pi 的是**真实路径**，而且是对的那一个
    let seen = null;
    const mod2 = mk(PROJ_A, { request: async (cmd) => { seen = cmd; return { cancelled: false }; } });
    const r5 = await mod2.switchTo(okId);
    check('4f. 正常切换：给 pi 发 switch_session + 真实路径', () =>
      (r5.ok && seen && seen.type === 'switch_session' && seen.sessionPath === files.a1) || JSON.stringify({ r5, seen }));
  }

  /* ================= 4g. 编辑事务互斥 ================= */
  for (const transition of ['A-B', 'A-B-A', 'same-cwd-session', 'same-cwd-bridge']) {
    let cwd = PROJ_A, generation = 1, epoch = 1, bridgeRun = 1, requests = 0;
    const mod = createSessions({
      runtime: { getCurrentCwd: () => cwd, getWorkspaceGeneration: () => generation },
      rpc: { providerSessionEpoch: () => epoch, getState: () => ({ bridgeRun }),
        request: async () => { requests++;return {}; } },
      env: { HOME: TMP, PI_CODING_AGENT_DIR: AGENT }, dataDir: path.join(TMP, 'data'),
    });
    const pending = mod.switchTo(mod._internals.sessionId(files.a1));
    if (transition === 'A-B') { cwd = PROJ_B;generation++; }
    if (transition === 'A-B-A') { cwd = PROJ_B;generation++;cwd = PROJ_A;generation++; }
    if (transition === 'same-cwd-session') epoch++;
    if (transition === 'same-cwd-bridge') bridgeRun++;
    const result = await pending;
    check(`4-owner ${transition}: async resolution rejects the stale owner`, () => !result.ok && result.code === 'stale_workspace');
    check(`4-owner ${transition}: stale switch emits no RPC`, () => requests === 0);
  }
  {
    /* 互斥必须在后端：切换、归档、删除都走同一份 session 表，不能只靠
     * Renderer 禁用按钮。switchBlocked 返回字符串时保留 edit_in_progress，
     * 不能一律降级成 session_running。 */
    const locked = createSessions({
      runtime: { getCurrentCwd: () => PROJ_A },
      rpc: { request: async () => ({ cancelled: false }) },
      env: { HOME: TMP, PI_CODING_AGENT_DIR: AGENT },
      dataDir: path.join(TMP, 'data'),
      getProjects: () => [{ path: PROJ_A }, { path: PROJ_B }],
      switchBlocked: () => 'edit_in_progress',
      mutationBlocked: sessionId => sessionId === 'a1',
    });
    const list = await locked.list();
    const a1 = list.sessions.find((s) => s.sessionId === 'a1');
    const a2 = list.sessions.find((s) => s.sessionId === 'a2');
    const sw = await locked.switchTo(a1.id);
    check('4g. 编辑事务期间切换会话 → edit_in_progress', () =>
      (!sw.ok && sw.code === 'edit_in_progress' && /编辑/.test(sw.error)) || JSON.stringify(sw));
    const archived = await locked.setArchived(a1.id, true);
    check('4h. 编辑中的会话不能被归档', () => (!archived.ok && archived.code === 'edit_in_progress') || JSON.stringify(archived));
    const removed = await locked.remove(a1.id);
    check('4i. 编辑中的会话不能被删除', () => (!removed.ok && removed.code === 'edit_in_progress') || JSON.stringify(removed));
    const other = await locked.setArchived(a2.id, true);
    check('4j. 互斥只针对被编辑的会话，其它会话照常归档', () => other.ok === true || JSON.stringify(other));
    if (other.ok) await locked.setArchived(a2.id, false);
  }

  /* A provider read can finish after another Runtime reserves the target. */
  {
    let reserved = false;
    const runtimeSessions = createSessions({
      runtime: { getCurrentCwd: () => PROJ_A },
      rpc: { request: async () => { reserved = true; return {}; } },
      env: { HOME: TMP, PI_CODING_AGENT_DIR: AGENT },
      dataDir: path.join(TMP, 'data'),
      getProjects: () => [{ path: PROJ_A }],
      runtimeMutationBlocked: nativeId => reserved && nativeId === 'a1',
    });
    const id = runtimeSessions._internals.sessionId(files.a1);
    const archived = await runtimeSessions.setArchived(id, true);
    check('4k. 拒绝归档 RPC 查询期间刚被独立会话占用的目标', () =>
      (!archived.ok && archived.code === 'session_running') || JSON.stringify(archived));
    if (archived.ok) await runtimeSessions.setArchived(id, false);
    const removed = await runtimeSessions.remove(id);
    check('4l. 拒绝删除独立会话占用的原生文件', () =>
      (!removed.ok && removed.code === 'session_running' && fs.existsSync(files.a1)) || JSON.stringify(removed));
    if (removed.ok) {
      fs.renameSync(path.join(TMP, 'data', 'trash-sessions', 'a1.jsonl'), files.a1);
      const flagFile = path.join(TMP, 'data', 'session-flags.json');
      const flags = JSON.parse(fs.readFileSync(flagFile, 'utf8'));
      flags.deleted = flags.deleted.filter(row => row.sessionId !== 'a1');
      fs.writeFileSync(flagFile, JSON.stringify(flags));
    }
  }

  /* ================= 5. switch / rename 的降级 ================= */
  section('5. 切换与改名的降级');

  {
    const mod = mk(PROJ_A, null);
    const r = await mod.switchTo((await mod.list()).sessions[0].id);
    check('5a. 没有 rpc → no-rpc（不抛）', () => (!r.ok && r.code === 'no-rpc') || JSON.stringify(r));
  }
  {
    const mod = mk(PROJ_A, { request: async () => null });
    const r = await mod.switchTo((await mod.list()).sessions[0].id);
    check('5b. pi 没应答 → no-answer（不假装成功）', () => (!r.ok && r.code === 'no-answer') || JSON.stringify(r));
  }
  {
    const mod = mk(PROJ_A, { request: async () => ({ __error: 'fixture native error: ' + files.a1 }) });
    const r = await mod.switchTo((await mod.list()).sessions[0].id);
    check('5c. pi 明确报错 → failed，响应保留安全提示', () =>
      (!r.ok && r.code === 'failed' && /切换会话/.test(r.error) && !JSON.stringify(r).includes(path.basename(TMP))) || JSON.stringify(r));
  }
  {
    const mod = mk(PROJ_A, { request: async () => ({ cancelled: true }) });
    const r = await mod.switchTo((await mod.list()).sessions[0].id);
    check('5d. 被扩展取消 → cancelled', () => (!r.ok && r.code === 'cancelled') || JSON.stringify(r));
  }
  {
    const mod = mk(PROJ_A, { request: async cmd => cmd.type === 'get_state'
      ? { sessionFile: files.a1 } : { __error: 'fixture native rename error: ' + files.a1 } });
    const result = await mod.rename('Fixture');
    check('Pi 重命名失败不会投影原生路径', () =>
      !result.ok && result.code === 'failed' && /重命名/.test(result.error) && !JSON.stringify(result).includes(path.basename(TMP)));
  }
  {
    let seen = null;
    const mod = mk(PROJ_A, { request: async (cmd) => { seen = cmd; return {}; } });
    const r1 = await mod.rename('我的登录功能开发');
    check('5e. 改名 → 给 pi 发 set_session_name', () => (r1.ok && seen.type === 'set_session_name' && seen.name === '我的登录功能开发') || JSON.stringify({ r1, seen }));
    const r2 = await mod.rename('   ');
    check('5f. 空名字被拒（不会发一条空名字过去）', () => !r2.ok || JSON.stringify(r2));
    const r3 = await mod.rename('x'.repeat(500));
    check('5g. 超长名字被截断到 120', () => (r3.ok && seen.name.length === 120) || seen.name.length);
  }

  /* ================= 6. HTTP 层 ================= */
  section('6. HTTP 层');

  {
    const { createRouter } = await import('../server/router.js');
    const { createAuth } = await import('../server/auth.js');
    const mod = mk(PROJ_A, { request: async () => ({ sessionFile: files.a1 }) });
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
      sessions: mod,
      sessionSearch: { handle: passthrough('sessionSearch') },
      planner: { handle: passthrough('planner') },
      gitRoutes: { handle: passthrough('git') },
      uploads: { handle: passthrough('uploads') },
    });
    const mockRes = () => {
      const chunks = [];
      return {
        code: null,
        writeHead(c) { this.code = c; return this; },
        write(s) { chunks.push(String(s)); return true; },
        end(s) { if (s) chunks.push(String(s)); },
        body: () => chunks.join(''),
        json() { try { return JSON.parse(this.body()); } catch { return null; } },
      };
    };
    const mockReq = ({ method = 'GET', url = '/', headers = {} } = {}) => {
      const ls = new Map();
      const req = { method, url, headers, on(ev, fn) { if (!ls.has(ev)) ls.set(ev, []); ls.get(ev).push(fn); return req; }, emit(ev, a) { for (const fn of ls.get(ev) || []) fn(a); } };
      return req;
    };
    const hit = async (method, url, headers = {}, body = undefined) => {
      const req = mockReq({ method, url, headers });
      const res = mockRes();
      const done = router(req, res);
      if (body !== undefined) {
        req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
        req.emit('end');
      }
      await done;
      return res;
    };

    const list = await hit('GET', '/api/sessions', { 'x-pi-gui-token': 'T' });
    check('6a. GET /api/sessions 命中 sessions 模块并返回列表', () =>
      (list.code === 200 && Array.isArray(list.json().sessions)) || list.body().slice(0, 200));
    const noTok = await hit('GET', '/api/sessions');
    check('6b. 不带令牌 → 401', () => noTok.code === 401 || noTok.code);
    const previewRoute = '/api/sessions?project=' + encodeURIComponent(PROJ_B);
    const previewList = await hit('GET', previewRoute, { 'x-pi-gui-token': 'T' });
    check('项目预览 HTTP：query 正确传入独立项目列表', () => previewList.json().sessions.length === 1 && previewList.json().sessions[0].sessionId === 'b1' && previewList.json().currentId === null);
    const unauthPreview = await hit('GET', previewRoute);
    check('项目预览 HTTP：仍需认证', () => unauthPreview.code === 401);
    const sw = await hit('POST', '/api/sessions/switch', { 'x-pi-gui-token': 'T' }, { id: '0'.repeat(16) });
    check('6c. POST /api/sessions/switch 不被 405 兜底吃掉（路由顺序正确）', () =>
      (sw.code === 200 && sw.json().ok === false) || JSON.stringify({ code: sw.code, body: sw.json() }));
    const badId = await hit('POST', '/api/sessions/switch', { 'x-pi-gui-token': 'T' }, { id: 123 });
    check('6d. id 不是字符串 → 400', () => badId.code === 400 || badId.code);
    const put = await hit('PUT', '/api/sessions', { 'x-pi-gui-token': 'T' });
    check('6e. PUT /api/sessions → 405', () => put.code === 405 || put.code);
    /* 新增的两条路由也要确认**没被前缀匹配吃掉**。
     * 只测「不被 405 兜底」和「坏 id → 400」，不传合法 id —— 那会真的删掉东西。 */
    const archGet = await hit('GET', '/api/sessions/archive', { 'x-pi-gui-token': 'T' });
    check('6f. GET /api/sessions/archive → 405（不被静态兜底吃掉）', () => archGet.code === 405 || archGet.code);
    const delBad = await hit('POST', '/api/sessions/delete', { 'x-pi-gui-token': 'T' }, { id: '' });
    check('6g. POST /api/sessions/delete 空 id → 400', () => delBad.code === 400 || delBad.code);
    const delNoTok = await hit('POST', '/api/sessions/delete', {}, { id: '0'.repeat(16) });
    check('6h. 删除同样要令牌（不带 → 401）', () => delNoTok.code === 401 || delNoTok.code);
    for (const endpoint of ['switch', 'delete', 'archive', 'name']) {
      for (const body of [null, [], 1, true, 'text']) {
        const invalid = await hit('POST', '/api/sessions/' + endpoint, { 'x-pi-gui-token': 'T' }, body);
        check(`${endpoint} rejects ${JSON.stringify(body)}`, () => invalid.code === 400 || invalid.code);
      }
    }
    const invalidArchive = await hit('POST', '/api/sessions/archive', { 'x-pi-gui-token': 'T' }, { id: '0'.repeat(16), archived: 'false' });
    check('archive requires a boolean flag', () => invalidArchive.code === 400);
  }

  /* ================= 7. 归档 / 删除 ================= */
  section('7. 归档 / 删除（Pi GUI 自己的状态，不碰 pi）');

  {
    const DATA = path.join(TMP, 'data');
    const TRASH = path.join(DATA, 'trash-sessions');
    const FLAGS = path.join(DATA, 'session-flags.json');
    const mod = mk(PROJ_A, { request: async () => ({ sessionFile: files.a1 }) });
    const idOf = async (sid) => (await mod.list()).sessions.find((s) => s.sessionId === sid).id;
    const a1 = await idOf('a1');
    const a2 = await idOf('a2');

    /* ---- 归档 ---- */
    const r1 = await mod.setArchived(a2, true);
    check('7a. 归档成功', () => (r1.ok && r1.archived === true) || JSON.stringify(r1));
    check('7b. 归档响应里不含绝对路径', () => !/[A-Za-z]:\\\\|[A-Za-z]:\//.test(JSON.stringify(r1)) || JSON.stringify(r1));
    {
      const s = (await mod.list()).sessions.find((x) => x.sessionId === 'a2');
      check('7c. 列表里该条 archived=true', () => (s && s.archived === true) || JSON.stringify(s));
    }
    check('7d. 归档**不动磁盘**：文件还在原处（可逆的纯组织动作）', () => fs.existsSync(files.a2) || '文件不见了');
    {
      const s = (await mod.list()).sessions.find((x) => x.sessionId === 'a1');
      check('7e. 没归档的那条仍是 archived=false', () => (s && s.archived === false) || JSON.stringify(s));
    }
    check('7f. flags 用 pi 的 sessionId 记（文件挪位置也不失配）', () => {
      const j = JSON.parse(fs.readFileSync(FLAGS, 'utf8'));
      return j.archived.includes('a2') || JSON.stringify(j);
    });
    check('7g. flags 是原子写：目录里没有 .tmp 残留', () => {
      const left = fs.readdirSync(DATA).filter((n) => n.includes('.tmp-'));
      return left.length === 0 || JSON.stringify(left);
    });

    const r2 = await mod.setArchived(a2, false);
    check('7h. 取消归档', () => (r2.ok && r2.archived === false) || JSON.stringify(r2));
    {
      const s = (await mod.list()).sessions.find((x) => x.sessionId === 'a2');
      check('7i. 取消归档后 archived=false', () => (s && s.archived === false) || JSON.stringify(s));
    }

    const rCur = await mod.setArchived(a1, true);
    check('7j. 当前会话拒绝归档（pi 正开着它）', () => (!rCur.ok && /正在进行/.test(rCur.error)) || JSON.stringify(rCur));
    check('7k. 被拒的归档没有偷偷写进 flags', () => {
      const j = JSON.parse(fs.readFileSync(FLAGS, 'utf8'));
      return !j.archived.includes('a1') || JSON.stringify(j);
    });

    const rBad = await mod.setArchived('0'.repeat(16), true);
    check('7l. 未知 id 归档 → 报错不抛', () => (!rBad.ok && /找不到/.test(rBad.error)) || JSON.stringify(rBad));

    /* ---- 删除（软删除） ---- */
    const rDel = await mod.remove(a2);
    check('7m. 删除成功', () => (rDel.ok && rDel.title === 'A 的第二次对话') || JSON.stringify(rDel));
    check('7n. 删除响应里不含绝对路径', () => !/[A-Za-z]:\\\\|[A-Za-z]:\//.test(JSON.stringify(rDel)) || JSON.stringify(rDel));
    check('7o. 原文件已被移走（不是留在原地）', () => !fs.existsSync(files.a2) || '原文件还在');
    check('7p. 文件进了回收站目录（**不是 unlink** —— 误点可人工找回）', () =>
      fs.existsSync(path.join(TRASH, 'a2.jsonl')) || JSON.stringify(fs.readdirSync(TRASH)));
    check('7q. 回收站里那份内容与原文件一致', () => {
      const t = fs.readFileSync(path.join(TRASH, 'a2.jsonl'), 'utf8');
      return (t.includes('"id":"a2"') && t.includes('A 的第二次对话')) || t.slice(0, 120);
    });
    {
      const ids = (await mod.list()).sessions.map((s) => s.sessionId);
      check('7r. 删除后不再出现在列表里', () => !ids.includes('a2') || JSON.stringify(ids));
    }
    check('7s. 删除记进了 flags（可追溯是谁被删的）', () => {
      const j = JSON.parse(fs.readFileSync(FLAGS, 'utf8'));
      const rec = j.deleted.find((x) => x.sessionId === 'a2');
      return (rec && rec.title === 'A 的第二次对话' && rec.trashedAs === 'a2.jsonl') || JSON.stringify(j.deleted);
    });

    const rDelCur = await mod.remove(a1);
    check('7t. 当前会话拒绝删除', () => (!rDelCur.ok && /正在进行/.test(rDelCur.error)) || JSON.stringify(rDelCur));
    check('7u. 被拒的删除没有动文件', () => fs.existsSync(files.a1) || '当前会话的文件被删了');

    const rDelBad = await mod.remove('0'.repeat(16));
    check('7v. 未知 id 删除 → 报错不抛', () => (!rDelBad.ok && /找不到/.test(rDelBad.error)) || JSON.stringify(rDelBad));
    const rDelTrav = await mod.remove('../../../../etc/passwd');
    check('7w. 路径穿越字符串当 id → 拒绝（不会被当路径删）', () => !rDelTrav.ok || JSON.stringify(rDelTrav));

    /* ---- 坏 flags 不能拖垮列表 ---- */
    fs.writeFileSync(FLAGS, '{ 这不是 JSON\n', 'utf8');
    {
      const r = await mod.list();
      const s = r.sessions.find((x) => x.sessionId === 'a1');
      check('7x. flags 坏掉时列表照常打开，归档状态当 false', () =>
        (r.ok && s && s.archived === false) || JSON.stringify({ ok: r.ok, s }));
      check('7x2. flags 坏掉时列表显式诊断降级，不再伪装成干净的空状态', () =>
        (r.ok && Array.isArray(r.diagnostics) && r.diagnostics.some(d => typeof d.message === 'string' && d.message.includes('归档与删除记录暂时不可用')))
        || JSON.stringify(r.diagnostics));
      check('7x3. flags 坏掉时 _internals.readFlags 回 null（不可用），不是空集合', () =>
        mod._internals.readFlags() === null || JSON.stringify(mod._internals.readFlags()));
      const blockedArchive = await mod.setArchived(r.sessions.find((x) => x.sessionId === 'a2')?.id || 'f'.repeat(16), true);
      check('7x4. flags 损坏时归档 mutation fail-closed', () =>
        !blockedArchive.ok || JSON.stringify(blockedArchive));
      check('7x5. 被拒绝的归档没有重写损坏的 flags', () =>
        fs.readFileSync(FLAGS, 'utf8') === '{ 这不是 JSON\n' || 'flags 被改了');
    }
  }

  /* ---- 会话状态记录不能被固定条数裁剪 ---- */
  {
    const largeCwd = path.join(TMP, 'large-project'); fs.mkdirSync(largeCwd);
    const largeDir = path.join(AGENT, 'sessions', I.dirNameFor(largeCwd));
    const lg1 = mkSession(largeDir, { id: 'lg1', cwd: largeCwd, ts: '2026-09-25T14:00:00.000Z' });
    const lg2 = mkSession(largeDir, { id: 'lg2', cwd: largeCwd, ts: '2026-09-25T15:00:00.000Z' });
    const largeData = path.join(TMP, 'large-flags-data'), largeFlags = path.join(largeData, 'session-flags.json');
    fs.mkdirSync(largeData, { recursive: true });
    const history = Array.from({ length: 5000 }, (_, i) => 'old-' + i);
    fs.writeFileSync(largeFlags, JSON.stringify({ version: 1, archived: [...history, 'lg1'], deleted: [] }), 'utf8');
    const large = createSessions({ runtime: { getCurrentCwd: () => largeCwd }, env: { HOME: TMP, PI_CODING_AGENT_DIR: AGENT }, dataDir: largeData, getProjects: () => [{ path: largeCwd }] });
    const listed = await large.list();
    check('7y. 超过旧 5000 条归档状态仍保留，较早记录不会复活', () => {
      const s = listed.sessions.find((x) => x.sessionId === 'lg1');
      return (listed.ok && s && s.archived === true) || JSON.stringify({ ok: listed.ok, s });
    });
    const id2 = listed.sessions.find((x) => x.sessionId === 'lg2').id;
    const archived = await large.setArchived(id2, true);
    const saved = JSON.parse(fs.readFileSync(largeFlags, 'utf8'));
    check('7z. 写入归档状态不按固定条数裁剪既有历史', () =>
      (archived.ok && saved.archived.length === 5002 && saved.archived.includes('old-0') && saved.archived.includes('lg1') && saved.archived.includes('lg2'))
      || JSON.stringify({ ok: archived.ok, length: saved.archived.length }));
    fs.rmSync(lg1, { force: true }); fs.rmSync(lg2, { force: true });
  }

  /* ================= 8. 当前会话补位（pi 还没落盘） ================= */
  section('8. 当前会话补位');

  {
    /* 实测（.probe/probe-sessions-new.cjs）：pi 在会话没有内容时**不落盘** ——
     * new_session 之后 get_state 已经给了新的 sessionFile，但磁盘上还没有它。
     * 不补这一条的话，刚开的空会话不在列表里，界面上「当前项」仍然是旧会话，
     * 而当前项不给点 ⇒ 用户再也回不到旧对话（「开新对话后旧对话消失」）。 */
    const ghost = path.join(ROOT, I.dirNameFor(PROJ_A), '2026-09-26T00-00-00-000Z_ghost-1.jsonl');
    const mod = mk(PROJ_A, {
      request: async () => ({ sessionFile: ghost, sessionId: 'ghost-1', sessionName: '', messageCount: 0 }),
    });
    const r = await mod.list();
    check('8a. 磁盘上不存在的当前会话会被补进列表', () => {
      const g = r.sessions.find((s) => s.pending);
      return Boolean(g) || JSON.stringify(r.sessions.map((s) => ({ t: s.title, p: s.pending })));
    });
    check('8b. 补位那条带 current 与 pending 两个标记', () => {
      const g = r.sessions.find((s) => s.pending);
      return (g && g.current === true && g.pending === true) || JSON.stringify(g);
    });
    check('8c. 补位那条给了中性标题（不显示成空字符串）', () => {
      const g = r.sessions.find((s) => s.pending);
      return (g && g.title && g.title.length > 0) || JSON.stringify(g);
    });
    check('8d. 新建补位按文件名创建时间排在最前面', () => r.sessions[0].pending === true || JSON.stringify(r.sessions.map((s) => s.pending)));
    check('8e. 磁盘上的会话仍然都在（补位不是替换）', () => {
      const ids = r.sessions.filter((s) => !s.pending).map((s) => s.sessionId);
      return ids.includes('a1') || JSON.stringify(ids);
    });
    const gId = r.sessions.find((s) => s.pending).id;
    const rArch = await mod.setArchived(gId, true);
    check('8f. 补位那条不能被归档（磁盘上还没有它）', () => !rArch.ok || JSON.stringify(rArch));
  }

  {
    /* pi 给了 sessionName 就用它 */
    const mod = mk(PROJ_A, {
      request: async () => ({ sessionFile: path.join(ROOT, 'x', 'nope.jsonl'), sessionId: 'ghost-2', sessionName: '给新会话起的名字', messageCount: 3 }),
    });
    const r = await mod.list();
    const g = r.sessions.find((s) => s.pending);
    check('8g. 有名字就用名字，messageCount 也带过来', () =>
      (g && g.title === '给新会话起的名字' && g.messageCount === 3) || JSON.stringify(g));
  }

  {
    /* 当前会话在磁盘上时**不该**再补一条（否则列表里会出现两个「当前」） */
    const mod = mk(PROJ_A, { request: async () => ({ sessionFile: files.a1, sessionId: 'a1', sessionName: 'A 的第一次对话' }) });
    const r = await mod.list();
    const cur = r.sessions.filter((s) => s.current);
    check('8h. 当前会话已在磁盘上时不重复补位', () => (cur.length === 1 && !cur[0].pending) || JSON.stringify(r.sessions.map((s) => ({ t: s.title, c: s.current, p: s.pending }))));
  }

  /* ---------- 收尾 ---------- */
  cleanup();
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
})().catch((err) => {
  console.error('\n测试自身崩了：', err);
  cleanup();
  process.exitCode = 1;
});
