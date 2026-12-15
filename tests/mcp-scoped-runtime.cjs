/* tests/mcp-scoped-runtime.cjs
 * F2 合并门槛：scoped MCP 链的 fail-closed / 并发回归（独立复审要求至少 6 条）。
 *
 * 整条链（x-pi-gui-mcp-workspace → handleScopedMcp → ALS 作用域 → mcp 配置/
 * 动作模块）此前在 tests/ 下零命中 —— 本套件起真实的 server.js，用隔离假包
 * （mcp-scoped-fake-pi.cjs）驱动真实的 Runtime 会话，覆盖：
 *
 *   1. 作用域证明 fail-closed：畸形头 / 未注册项目 / 未知会话一律 409，
 *      且不产生任何写入或 spawn；
 *   2. scoped 读写的落点正好是目标项目的 .pi/mcp.json，跨项目互不污染，
 *      用户级文件不受影响；
 *   3. 并发 scoped 请求下 AsyncLocalStorage 不串台（A/B 交错写各自命中各自）；
 *   4. F1 回归：Runtime 会话存活期间 scoped login/logout 必须在 spawn 之前
 *      被拒绝（不留下任何 argv 痕迹），而带 -l 的项目级 remove 仍然放行，
 *      会话关闭后 login/logout 重新放开 —— 证明收窄精确、不是一刀切。
 *
 * 不联网、不读真实 pi、不碰用户真实数据：包、HOME、agent 目录、项目目录
 * 全部在 os.tmpdir() 下的隔离 world 里。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) { const result = await read(); if (result) return result; await wait(25); }
  throw Error('fixture_timeout:' + label);
}

let pass = 0, fail = 0;
function check(name, cond, extra) {
  const ok = typeof cond === 'function' ? cond() : cond;
  if (ok === true) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + (typeof ok === 'string' ? '  → ' + ok : extra ? '  → ' + extra : '')); }
}

(async () => {
  /* ---------- 隔离 world ---------- */
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-mcp-scoped-'));
  const data = path.join(world, 'data'), home = path.join(world, 'home');
  const projectA = path.join(world, 'project-a'), projectB = path.join(world, 'project-b');
  const pkg = path.join(world, 'node_modules/@earendil-works/pi-coding-agent');
  const traceFile = path.join(world, 'pi-trace.jsonl');
  for (const dir of [data, home, projectA, projectB, path.join(pkg, 'dist/core/extensions'), path.join(pkg, 'dist/cli'), path.join(world, 'tmp')])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(data, 'projects.json'), JSON.stringify({ active: '',
    items: [projectA, projectB].map(project => ({ name: path.basename(project), path: project })) }));
  /* 项目级写入的信任闸门：readTrustState 会沿祖先目录找 .agents/skills，
   * 这条链会走出隔离 world、取决于跑测试这台机器的真实 HOME（机器相关）。
   * 在隔离 agent 目录里种一份 trust.json，把两个项目显式标记为已信任 ——
   * 键必须与服务端 path.resolve 后的字符串逐字符一致。 */
  const agentSeedDir = path.join(home, '.pi/agent');
  fs.mkdirSync(agentSeedDir, { recursive: true });
  fs.writeFileSync(path.join(agentSeedDir, 'trust.json'),
    JSON.stringify({ [path.resolve(projectA)]: true, [path.resolve(projectB)]: true }));
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.6.0', bin: { pi: 'cli.cjs' } }));
  fs.writeFileSync(path.join(pkg, 'dist/core/extensions/types.d.ts'),
    '"tool_call" "tool_execution_end" getAllTools() registerTool<');
  fs.writeFileSync(path.join(pkg, 'dist/cli/args.js'), 'if (arg === "--extension") {}');
  fs.copyFileSync(path.join(__dirname, 'fixtures/mcp-scoped-fake-pi.cjs'), path.join(pkg, 'cli.cjs'));

  const token = randomUUID();
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'])
    if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'),
    TEMP: path.join(world, 'tmp'), TMP: path.join(world, 'tmp'), TMPDIR: path.join(world, 'tmp'),
    PORT: '0', PI_CWD: '', PI_BIN: path.join(pkg, 'cli.cjs'), PI_CODING_AGENT_DIR: path.join(home, '.pi/agent'),
    PI_GUI_DATA: data, PI_GUI_RUNTIME_DIR: path.join(world, 'runtime'), PI_GUI_OPEN: '0', PI_GUI_OFFLINE: '1', PI_OFFLINE: '1',
    PI_GUI_TOKEN: token, PI_NO_CONTINUE: '1', PI_GUI_PROVIDER_KEY_INPUT: '0', PI_FAKE_PI_TRACE: traceFile });

  const trace = () => {
    try {
      return fs.readFileSync(traceFile, 'utf8').trim().split('\n').filter(Boolean)
        .map(line => JSON.parse(line).argv);
    } catch { return []; }
  };
  const cliCalls = filter => trace().filter(argv => !argv.includes('--mode') && filter(argv));
  const mcpActionCalls = () => cliCalls(argv => argv[0] === 'mcp');

  /* ---------- 启动真实后端 ---------- */
  const probe = require('node:net').createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  env.PORT = String(probe.address().port);
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: world, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit'); exited.catch(() => {});
  let banner = '';
  child.stdout.on('data', chunk => { banner = (banner + chunk.toString()).slice(-8192); });
  child.stderr.on('data', chunk => { banner = (banner + chunk.toString()).slice(-8192); });

  let base = '';
  const api = async (url, body, { headers = {}, method } = {}) => {
    const response = await fetch(base + url, { method: method || (body === undefined ? 'GET' : 'POST'),
      headers: { 'x-pi-gui-token': token, 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000) });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* 保留原文进断言输出 */ }
    return { status: response.status, body: parsed, text };
  };
  const scopeHeader = target => ({ 'x-pi-gui-mcp-workspace': encodeURIComponent(JSON.stringify(target)) });
  const scoped = (target, url, body) => api(url, body, { headers: scopeHeader(target) });
  const rpc = body => api('/api/runtime-sessions', body);

  const configFile = project => path.join(project, '.pi', 'mcp.json');
  const userFile = path.join(home, '.pi/agent/mcp.json');
  const readConfig = project => {
    try { return JSON.parse(fs.readFileSync(configFile(project), 'utf8')); } catch { return null; }
  };

  try {
    const port = await until(() => /http:\/\/127\.0\.0\.1:(\d+)/.exec(banner)?.[1], 'server_listen');
    base = 'http://127.0.0.1:' + port;
    assert.equal((await api('/api/health')).body.app, 'pi-gui');

    /* 一个合法项目的 scope 头与保存/读取辅助。 */
    const targetA = () => ({ project: projectA });
    const targetB = () => ({ project: projectB });
    const readRevisions = async target => (await scoped(target, '/api/mcp/config')).body;
    const saveServer = async (target, name, command) => {
      const revisions = await readRevisions(target);
      assert.equal(revisions.ok, true, 'revisions prerequisite');
      return scoped(target, '/api/mcp/config', { action: 'save', scope: 'project', name,
        transport: 'stdio', command, expectedRevision: revisions.revisions?.project ?? '', __expectedCwd: target.project });
    };

    /* ---------- 1. 作用域证明 fail-closed ---------- */
    for (const [label, raw] of [
      ['非 JSON 头', '%%%not-json'],
      ['数组头', encodeURIComponent('[]')],
      ['多键头', encodeURIComponent(JSON.stringify({ project: projectA, extra: 1 }))],
      ['空对象头', encodeURIComponent('{}')],
    ]) {
      const r = await api('/api/mcp/config', undefined, { headers: { 'x-pi-gui-mcp-workspace': raw } });
      check('畸形作用域头 fail-closed（' + label + '）',
        r.status === 409 && r.body?.code === 'workspace-stale',
        `status=${r.status} body=${r.text.slice(0, 120)}`);
    }
    {
      const r = await scoped({ project: path.join(world, 'never-registered') }, '/api/mcp/config');
      check('未注册项目的作用域 fail-closed', r.status === 409 && r.body?.code === 'workspace-stale', `status=${r.status}`);
    }
    {
      const r = await scoped({ conversationId: randomUUID() }, '/api/mcp/config');
      check('未知会话的作用域 fail-closed', r.status === 409 && r.body?.code === 'workspace-stale', `status=${r.status}`);
    }
    check('作用域证明失败不产生任何 CLI spawn', mcpActionCalls().length === 0, JSON.stringify(mcpActionCalls()));

    /* BUG-42: 已经有 .pi/mcp.json 或首次添加时都要有明确决定。 */
    {
      const file = path.join(agentSeedDir, 'trust.json');
      const other = fs.realpathSync(projectB);
      fs.writeFileSync(file, JSON.stringify({ [other]: true }));
      const plan = async () => (await readRevisions(targetA())).projectTrust;
      const change = (target, token, trusted, extra = {}) => scoped(target, '/api/mcp/config',
        { action: 'set-project-trust', scope: 'project', __expectedCwd: target.project, confirm: true, trusted, token, ...extra });
      const readA = async () => (await scoped(targetA(), '/api/mcp/servers')).body;
      check('没有保存的决定不能写入第一个项目 MCP', (await saveServer(targetA(), 'no', 'ignored')).body?.code === 'project-untrusted'
        && !fs.existsSync(configFile(projectA)));
      fs.mkdirSync(path.dirname(configFile(projectA)), { recursive: true });
      fs.writeFileSync(configFile(projectA), JSON.stringify({ mcpServers: { alpha: { command: 'alpha-command' } } }));
      const before = await readA();
      check('仅有 .pi/mcp.json 也需要信任', before.trust?.trusted === false && before.servers?.[0]?.effective?.active === false);
      const p = await plan();
      check('预览必须明确给出未信任，不能把信任库路径或其他项目泄漏给页面',
        p?.trusted === false && !!p?.token && !JSON.stringify(p).includes(other));
      check('跨项目不能重放确认', (await change(targetB(), p?.token, true)).body?.ok === false);
      check('缺少显式确认不能授权', (await change(targetA(), (await plan())?.token, true, { confirm: false })).body?.ok === false);
      check('错误当前目录被拒', (await change(targetA(), (await plan())?.token, true, { __expectedCwd: projectB })).status === 409);
      const grant = await change(targetA(), (await plan())?.token, true);
      const after = await readA();
      check('显式授权后回读目录记录，原配置生效且未假报连接',
        grant.body?.ok === true && after.trust?.trusted === true && after.servers?.[0]?.effective?.active === true
        && after.runtime?.ok !== true && JSON.parse(fs.readFileSync(file, 'utf8'))[other] === true,
        grant.text.slice(0, 140));
      check('撤销后立即恢复写闸门', (await change(targetA(), (await plan())?.token, false)).body?.ok === true
        && (await saveServer(targetA(), 'no', 'ignored')).body?.code === 'project-untrusted');
      assert.equal((await change(targetA(), (await plan()).token, true)).body.ok, true);
      check('所有预览和信任决定都不执行 MCP 命令', mcpActionCalls().length === 0);
      fs.unlinkSync(configFile(projectA));
    }

    /* ---------- 2. scoped 写读的落点与跨项目隔离 ---------- */
    {
      const save = await saveServer(targetA(), 'alpha', 'alpha-command');
      check('scoped 项目级保存成功', save.status === 200 && save.body?.ok === true, `status=${save.status} ${save.text.slice(0, 160)}`);
      const fileA = readConfig(projectA);
      check('写入落点是项目 A 的 .pi/mcp.json', fileA?.mcpServers?.alpha?.command === 'alpha-command',
        fileA ? JSON.stringify(fileA).slice(0, 160) : '文件不存在');
      check('项目 B 没有被写入', readConfig(projectB) === null);
      check('用户级 mcp.json 没有被写入', !fs.existsSync(userFile));
    }
    {
      const detail = await scoped(targetA(), '/api/mcp/config?scope=project&name=alpha');
      check('scoped 读命中目标项目的配置', detail.status === 200 && detail.body?.ok === true
        && detail.body?.entry?.command === 'alpha-command', detail.text.slice(0, 160));
      const cross = await scoped(targetB(), '/api/mcp/config?scope=project&name=alpha');
      check('项目 B 的作用域读不到项目 A 的条目', cross.body?.ok === false && cross.body?.code === 'not-found',
        cross.text.slice(0, 160));
      const saveB = await saveServer(targetB(), 'beta', 'beta-command');
      check('scoped 写项目 B 成功且不覆盖项目 A', saveB.body?.ok === true
        && readConfig(projectB)?.mcpServers?.beta?.command === 'beta-command'
        && !readConfig(projectB)?.mcpServers?.alpha
        && readConfig(projectA)?.mcpServers?.alpha?.command === 'alpha-command'
        && !readConfig(projectA)?.mcpServers?.beta);
      check('跨项目写入后用户级仍未受影响', !fs.existsSync(userFile));
    }

    /* ---------- 3. 并发 scoped 请求的 ALS 隔离 ---------- */
    {
      /* 同一项目的并发写合法地会撞 revision（stale-config 是产品语义，不是
       * 缺陷）—— 遇到就重取 revision 重试。本用例的断言目标是最终落点：
       * ALS 串台的标志是 A 的条目出现在 B 的文件里（或反过来），与重试无关。 */
      const saveWithRetry = async (target, name, command) => {
        for (let attempt = 0; attempt < 12; attempt++) {
          const r = await saveServer(target, name, command);
          if (r.body?.ok === true) return r;
          if (r.body?.code !== 'stale-config') return r;
        }
        return { status: 0, body: { ok: false, code: 'retry-exhausted' }, text: 'stale-config retry exhausted' };
      };
      const pairs = await Promise.all([0, 1, 2, 3, 4].flatMap(i => [
        saveWithRetry(targetA(), 'alpha-' + i, 'alpha-cmd-' + i),
        saveWithRetry(targetB(), 'beta-' + i, 'beta-cmd-' + i),
      ]));
      check('并发 scoped 写全部成功', pairs.every(r => r.status === 200 && r.body?.ok === true),
        pairs.filter(r => !r.body?.ok).map(r => r.text.slice(0, 100)).join(' | ') || undefined);
      const fileA = readConfig(projectA), fileB = readConfig(projectB);
      const aNames = Object.keys(fileA?.mcpServers || {}), bNames = Object.keys(fileB?.mcpServers || {});
      check('并发下 A 文件只含 A 条目（ALS 不串台）',
        aNames.length === 6 && aNames.every(n => n === 'alpha' || n.startsWith('alpha-')), JSON.stringify(aNames));
      check('并发下 B 文件只含 B 条目（ALS 不串台）',
        bNames.length === 6 && bNames.every(n => n === 'beta' || n.startsWith('beta-')), JSON.stringify(bNames));
      check('并发下每条命令没有串项目',
        Boolean(fileA && fileB) && [0, 1, 2, 3, 4].every(i => fileA.mcpServers?.['alpha-' + i]?.command === 'alpha-cmd-' + i
          && fileB.mcpServers?.['beta-' + i]?.command === 'beta-cmd-' + i));
    }

    /* ---------- 4. 无作用域头的写入 fail-closed（统一运行时无 Classic cwd） ---------- */
    {
      const before = fs.existsSync(userFile) ? fs.readFileSync(userFile, 'utf8') : null;
      const r = await api('/api/mcp/config', { action: 'save', scope: 'project', name: 'unscoped-write',
        transport: 'stdio', command: 'x', expectedRevision: '', __expectedCwd: projectA });
      check('无作用域头的项目级写入被拒绝（fail-closed）', r.body?.ok === false && r.status !== 500,
        `status=${r.status} ${r.text.slice(0, 120)}`);
      const after = fs.existsSync(userFile) ? fs.readFileSync(userFile, 'utf8') : null;
      check('无作用域头的写入没有落盘', before === after);
    }

    /* ---------- 5. F1 回归：live 会话期间 login/logout 收窄 ---------- */
    {
      const opened = await rpc({ action: 'open-session', args: { project: projectA, requestId: randomUUID() } });
      assert.equal(opened.status, 200, 'open-session: ' + opened.text.slice(0, 200));
      assert.equal(opened.body.ok, true, 'open-session body: ' + opened.text.slice(0, 200));
      const conversationId = opened.body.conversationId;
      const snapshot = async () => (await api('/api/runtime-sessions')).body;
      const readyItem = await until(async () => {
        const row = (await snapshot()).items.find(item => item.conversationId === conversationId);
        return row?.lifecycle === 'ready' && row.owner?.sessionId ? row : null;
      }, 'runtime_ready');
      const owner = readyItem.owner;
      check('Runtime 会话真实存活（liveCount ≥ 1）', (await snapshot()).liveCount >= 1);

      const traceBefore = mcpActionCalls().length;
      const convTarget = { conversationId };
      const scopedHeaders = { headers: scopeHeader(convTarget) };
      const loginBody = { action: 'logout', name: 'some-server', __expectedCwd: projectA };

      const deniedScopedConversation = await api('/api/mcp/servers', loginBody, scopedHeaders);
      check('live 会话期间 scoped logout（会话作用域）被拒绝',
        deniedScopedConversation.body?.ok === false && /登录|会话/.test(deniedScopedConversation.body?.error || ''),
        JSON.stringify(deniedScopedConversation.body));
      const deniedScopedProject = await scoped(targetA(), '/api/mcp/servers', { action: 'login', name: 'some-server', __expectedCwd: projectA });
      check('live 会话期间 scoped login（项目作用域）被拒绝',
        deniedScopedProject.body?.ok === false && /登录|会话/.test(deniedScopedProject.body?.error || ''),
        JSON.stringify(deniedScopedProject.body));
      check('拒绝发生在 spawn 之前（无任何 login/logout argv 痕迹）',
        cliCalls(argv => ['login', 'logout'].includes(argv[1])).length === 0,
        JSON.stringify(cliCalls(argv => argv[0] === 'mcp')));

      /* 收窄的反面必须同样成立：带 -l 的项目级 remove 只写目标项目自己的
       * mcp.json，pi 只在启动时读它，scoped 时应当放行。 */
      const removed = await scoped(targetA(), '/api/mcp/servers', { action: 'remove', name: 'alpha', scope: 'project', __expectedCwd: projectA });
      check('live 会话期间带 -l 的 scoped 项目级 remove 放行（收窄不过度）',
        removed.body?.ok === true || mcpActionCalls().some(argv => argv[0] === 'mcp' && argv[1] === 'remove'),
        JSON.stringify(removed.body));
      check('项目级 remove 的 argv 带 -l', mcpActionCalls().some(argv => argv[1] === 'remove' && argv.includes('-l')),
        JSON.stringify(mcpActionCalls()));
      check('login/logout 痕迹仍然为零', cliCalls(argv => ['login', 'logout'].includes(argv[1])).length === 0);

      /* 关闭会话后守卫必须重新打开 —— 否则就是一刀切，不是按存活状态收窄。 */
      assert.equal((await rpc({ action: 'close', owner })).status, 200);
      await until(async () => (await snapshot()).liveCount === 0 || null, 'live_drained');
      const traceAtClose = mcpActionCalls().length;
      const reopened = await scoped(targetA(), '/api/mcp/servers', { action: 'logout', name: 'some-server', __expectedCwd: projectA });
      check('会话关闭后 scoped logout 重新放行到 spawn 层',
        cliCalls(argv => argv[1] === 'logout').length >= 1 || reopened.body?.ok !== false && !/登录|会话/.test(reopened.body?.error || ''),
        JSON.stringify(reopened.body));
      check('放行后确实产生了 logout argv（守卫按存活状态开关，非常闭）',
        cliCalls(argv => argv[1] === 'logout').length >= 1,
        JSON.stringify(cliCalls(argv => argv[0] === 'mcp')) + ' total=' + traceAtClose);
    }

    /* ---------- 6. F6 形状：作用域失败与内部错误分流 ---------- */
    {
      /* 作用域链失败的对外形状必须统一是 409 workspace-stale，不能泄露内部
       * 异常细节，也不能把真内部错误折成「工作区不可用」。这里验证已知的
       * 作用域失败形态稳定（F6 的正向面在 server.js 内部，靠 code 单测之外的
       * 这条链保证不被回归）。 */
      const stale = await scoped({ project: path.join(world, 'gone-project') }, '/api/mcp/config');
      check('作用域失败统一为 409 workspace-stale（F6 形状）',
        stale.status === 409 && stale.body?.code === 'workspace-stale' && !/内部错误/.test(stale.body?.error || ''),
        `status=${stale.status} ${stale.text.slice(0, 120)}`);
    }
  } finally {
    /* 先走生产关闭路径，再兜底强杀 —— 子进程树的所有权属于这个测试。 */
    try {
      const snapshot = await api('/api/runtime-sessions').catch(() => null);
      for (const live of (snapshot?.body?.items || []).filter(row => row.owner))
        await rpc({ action: 'close', owner: live.owner }).catch(() => {});
    } catch { /* 已经在收尾 */ }
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([exited, wait(5000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    fs.rmSync(world, { recursive: true, force: true, maxRetries: 3 });
  }

  console.log('');
  console.log(`MCP scoped runtime: ${pass}/${pass + fail}`);
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 800);
})().catch(error => {
  console.error('失败：' + (error && error.stack || error));
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 800);
});
