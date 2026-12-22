/* MCP「诊断启动」与错误输出脱敏的离线契约。
 *
 * 不启动 pi、不联网；配置、工作区和假服务全在 os.tmpdir()。
 * 假服务是 `process.execPath` 运行的小脚本：
 *   - exit3：写 stderr 后以 3 退出（Windows 另测 .cmd 包装，走 cross-spawn 的 cmd.exe 路径）；
 *   - alive：一直不退出并拉起一个孙进程，二者都往心跳文件里追加；
 *     结束判据是**心跳停止增长**（身份/文件内容），不看 PID（AGENTS 七：PID 会被复用）。
 *
 * 上游形状来自 Pi 1.11.0：`dist/extensions/mcp/runtime.js` 的 `createDefaultTransport` /
 * `expandHome`，`dist/core/resolve-config-value.js` 的模板规则。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let count = 0;
const checkAsync = async (name, fn) => { await fn(); count++; console.log('  ok  ' + name); };
const section = (t) => console.log('\n--- ' + t + ' ---');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-mcpdiag-'));
const HOME = path.join(TMP, 'home');
const AGENT = path.join(TMP, 'agent');
const WORK = path.join(TMP, 'workspace');
const BIN = path.join(TMP, 'bin');
for (const dir of [HOME, AGENT, path.join(WORK, '.pi'), path.join(WORK, 'tools'), BIN]) fs.mkdirSync(dir, { recursive: true });
const USER_FILE = path.join(AGENT, 'mcp.json');
const PROJECT_FILE = path.join(WORK, '.pi', 'mcp.json');

/* 凭据形态的假值在运行时拼出来：仓库里不出现完整的密钥形态字面值。 */
const FAKE_KEY = ['sk', 'fixture', 'notreal', '0000'].join('-');
const FAKE_TOKEN = ['fixture', 'token', 'value', '42'].join('-');
const GUI_TOKEN = ['gui', 'private', 'token', '7'].join('-');
const FAKE_PASS = ['pass', 'fixture', '9'].join('-');

const node = process.execPath;
const script = (name, body) => {
  const file = path.join(BIN, name);
  fs.writeFileSync(file, body, 'utf8');
  return file;
};
const EXIT3 = script('exit3.js', [
  "process.stderr.write('Error: Cannot find module ' + require('path').join(require('os').homedir(), 'demo', 'missing.js') + '\\n');",
  "process.stderr.write('API_KEY=' + (process.env.API_KEY || 'none') + ' leaked\\n');",
  "process.stderr.write('token in url https://user:' + (process.env.API_KEY || '') + '@example.com/x?key=' + (process.env.API_KEY || '') + '\\n');",
  "process.stderr.write('gui token present: ' + (process.env.PI_GUI_TOKEN !== undefined || process.env.pi_gui_token !== undefined) + '\\n');",
  "process.stderr.write('cwd=' + process.cwd() + '\\n');",
  "process.stdout.write('stdout line\\n');",
  'process.exitCode = 3;',
].join('\n'));
const HEART = path.join(TMP, 'heartbeat.txt');
const ALIVE = script('alive.js', [
  "const fs = require('fs');",
  "const { spawn } = require('child_process');",
  "const file = process.argv[2];",
  "if (process.argv[3] === 'grandchild') {",
  "  setInterval(() => fs.appendFileSync(file, 'g'), 50);",
  "} else {",
  "  spawn(process.execPath, [__filename, file, 'grandchild'], { stdio: 'ignore' });",
  "  process.stderr.write('server waiting for MCP handshake\\n');",
  "  setInterval(() => fs.appendFileSync(file, 'p'), 50);",
  "}",
].join('\n'));
const MARKER = path.join(TMP, 'command-value-ran.txt');

const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
const sha = (file) => require('node:crypto').createHash('sha256')
  .update(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''), 'utf8').digest('hex');
const revisions = () => ({ user: fs.existsSync(USER_FILE) ? sha(USER_FILE) : '', project: fs.existsSync(PROJECT_FILE) ? sha(PROJECT_FILE) : '' });

/** 等心跳停止增长：连续 600ms 文件大小不变才算停。 */
async function heartbeatStops(file, { within = 6000 } = {}) {
  const deadline = Date.now() + within;
  let last = -1;
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size !== last) { last = size; stableSince = Date.now(); }
    else if (Date.now() - stableSince >= 600) return true;
    await sleep(100);
  }
  return false;
}

(async () => {
  const output = await import('../server/mcp-output.js');
  const diag = await import('../server/mcp-diagnose.js');
  const { killTree } = await import('../server/agents/cli.js');
  const { redactMcpOutput, resolveMcpConfigValue, mcpEntrySecretValues } = output;

  const baseEnv = {
    ...process.env,
    HOME, USERPROFILE: HOME, PI_CODING_AGENT_DIR: AGENT,
    PI_GUI_TOKEN: GUI_TOKEN, PI_GUI_TEST_KEY: FAKE_KEY, PI_GUI_TEST_TOKEN: FAKE_TOKEN,
  };
  delete baseEnv.PI_GUI_DIAG_UNSET;
  const make = (opts = {}) => diag.createMcpDiagnose({
    runtime: { getCurrentCwd: () => WORK },
    env: baseEnv,
    readTrust: () => ({ trusted: true }),
    killTree,
    waitMs: 1500,
    loadAnsiLabel: async () => null,
    ...opts,
  });
  const spyObserve = () => {
    const calls = [];
    const observe = async (launch) => { calls.push(launch); return { exitCode: 3, signal: null, elapsedMs: 5, stderr: { text: 'boom', dropped: false }, stdout: { text: '', dropped: false } }; };
    return { calls, observe };
  };

  section('Pi 配置值模板（照 resolve-config-value.js）');

  await checkAsync('字面值、$VAR / ${VAR}、$$ 与 $! 转义、非法名按字面、缺失或空串都算缺失', () => {
    const env = { A: 'x', B: 'y', EMPTY: '' };
    assert.deepEqual(resolveMcpConfigValue('plain', env, 'linux'), { value: 'plain' });
    assert.deepEqual(resolveMcpConfigValue('$A-${B}', env, 'linux'), { value: 'x-y' });
    assert.deepEqual(resolveMcpConfigValue('cost $$5 $!bang', env, 'linux'), { value: 'cost $5 !bang' });
    assert.deepEqual(resolveMcpConfigValue('${bad-name} $ ${open', env, 'linux'), { value: '${bad-name} $ ${open' });
    assert.deepEqual(resolveMcpConfigValue('${MISSING}$EMPTY$MISSING', env, 'linux'), { code: 'env-missing', names: ['MISSING', 'EMPTY'] });
    assert.deepEqual(resolveMcpConfigValue('!echo hi', env, 'linux'), { code: 'command-value' });
    assert.deepEqual(resolveMcpConfigValue('$a', env, 'linux'), { code: 'env-missing', names: ['a'] }, 'POSIX 区分大小写');
    assert.deepEqual(resolveMcpConfigValue('$a', env, 'win32'), { value: 'x' }, 'Windows 不区分大小写');
  });

  await checkAsync('分离的敏感参数会收集并遮住已解析的环境值', () => {
    const value = 'custom-secret-123';
    const secrets = mcpEntrySecretValues({ args: ['--token', '${CUSTOM_SECRET}'] }, { CUSTOM_SECRET: value });
    assert.ok(secrets.includes(value));
    assert.equal(redactMcpOutput(`token=${value}`, { secrets }).text, 'token=[已隐藏]');
  });

  await checkAsync('子进程环境先去掉 GUI 私有键（任意大小写），引用私有键视为缺失；!命令 只报告不执行', () => {
    const built = diag.buildLaunchEnv({ USE: '${PI_GUI_TEST_TOKEN}', LIT: 'v' }, { Pi_Gui_Token: GUI_TOKEN, PI_GUI_TEST_TOKEN: FAKE_TOKEN, PATH: 'p' }, 'win32');
    assert.equal(built.env.USE, FAKE_TOKEN);
    assert.equal(built.env.LIT, 'v');
    assert.equal(Object.keys(built.env).some((k) => k.toUpperCase() === 'PI_GUI_TOKEN'), false);
    assert.deepEqual(diag.buildLaunchEnv({ LEAK: '${PI_GUI_TOKEN}' }, { PI_GUI_TOKEN: GUI_TOKEN }, 'linux'),
      { code: 'env-missing', names: ['PI_GUI_TOKEN'] });
    const marker = MARKER.replace(/\\/g, '/');
    const cmd = `!"${node.replace(/\\/g, '/')}" -e "require('fs').writeFileSync('${marker}','ran')"`;
    assert.deepEqual(diag.buildLaunchEnv({ TOKEN: cmd, OTHER: 'x' }, {}, process.platform), { code: 'command-value', key: 'TOKEN' });
    assert.deepEqual(diag.buildLaunchEnv({ 'bad key': '!x' }, {}, process.platform), { code: 'command-value', key: '' }, '键名不合规不回显');
    assert.equal(fs.existsSync(MARKER), false, '!命令 没有被执行');
  });

  section('从 mcp.json 取得 Pi 会运行的条目');

  await checkAsync('用户行、项目行、项目覆盖合并全局 base；HTTP、无效、缺失分别拒绝', () => {
    const user = { data: { mcpServers: {
      a: { command: 'node', args: ['x'], env: { K: 'v' } },
      web: { url: 'https://example.com/mcp' },
      bad: { command: 'node', args: 'not-array' },
    } } };
    const project = { data: { mcpServers: {
      a: { enabled: false },
      p: { command: 'node', args: ['p.js'], cwd: 'tools' },
      web: { exposure: 'direct' },
    } } };
    assert.deepEqual(diag.resolveRowEntry({ user, project: null, scope: 'user', name: 'a' }), { ok: true, raw: user.data.mcpServers.a });
    assert.deepEqual(diag.resolveRowEntry({ user, project: null, scope: 'user', name: 'web' }), { ok: false, code: 'not-stdio' });
    assert.deepEqual(diag.resolveRowEntry({ user, project: null, scope: 'user', name: 'bad' }), { ok: false, code: 'invalid-config' });
    assert.deepEqual(diag.resolveRowEntry({ user, project: null, scope: 'user', name: 'none' }), { ok: false, code: 'not-found' });
    assert.deepEqual(diag.resolveRowEntry({ user, project, scope: 'project', name: 'a' }),
      { ok: true, raw: { command: 'node', args: ['x'], env: { K: 'v' }, enabled: false } }, '覆盖条目继承全局命令');
    assert.deepEqual(diag.resolveRowEntry({ user, project, scope: 'project', name: 'p' }), { ok: true, raw: project.data.mcpServers.p });
    assert.deepEqual(diag.resolveRowEntry({ user, project, scope: 'project', name: 'web' }), { ok: false, code: 'not-stdio' });
    assert.deepEqual(diag.resolveRowEntry({ user: { data: null }, project, scope: 'project', name: 'a' }), { ok: false, code: 'invalid-config' }, '覆盖缺 base');
  });

  section('启动前的拒绝：不运行任何命令');

  await checkAsync('参数、版本、信任、准入不满足时拒绝，observe 一次都不调用', async () => {
    writeJson(USER_FILE, { mcpServers: { srv: { command: node, args: [EXIT3] }, web: { url: 'https://example.com/mcp' } } });
    writeJson(PROJECT_FILE, { mcpServers: { psrv: { command: node, args: [EXIT3] } } });
    const spy = spyObserve();
    const d = make({ observe: spy.observe });
    const rev = revisions();
    const cases = [
      [{ scope: 'global', name: 'srv', expectedRevisions: rev }, 'bad-scope'],
      [{ scope: 'user', name: '../srv', expectedRevisions: rev }, 'bad-name'],
      [{ scope: 'user', name: '__proto__', expectedRevisions: rev }, 'bad-name'],
      [{ scope: 'user', name: 'srv' }, 'missing-revision'],
      [{ scope: 'project', name: 'psrv', expectedRevisions: { user: rev.user } }, 'missing-revision'],
      [{ scope: 'user', name: 'srv', expectedRevisions: { user: 'x'.repeat(64), project: rev.project } }, 'stale-config'],
      [{ scope: 'project', name: 'psrv', expectedRevisions: { user: rev.user, project: 'x' } }, 'stale-config'],
      [{ scope: 'user', name: 'web', expectedRevisions: rev }, 'not-stdio'],
      [{ scope: 'user', name: 'nope', expectedRevisions: rev }, 'not-found'],
    ];
    for (const [body, code] of cases) {
      const r = await d.run(body);
      assert.equal(r.ok, false, JSON.stringify(body));
      assert.equal(r.code, code, JSON.stringify(body));
    }
    for (const readTrust of [() => ({ trusted: false }), () => null, () => { throw new Error('x'); }, async () => ({ trusted: 'yes' })]) {
      const r = await make({ observe: spy.observe, readTrust }).run({ scope: 'project', name: 'psrv', expectedRevisions: rev });
      assert.deepEqual(r, { ok: false, code: 'project-untrusted' });
    }
    const noProject = make({ observe: spy.observe, runtime: { getCurrentCwd: () => null } });
    assert.deepEqual(await noProject.run({ scope: 'project', name: 'psrv', expectedRevisions: rev }), { ok: false, code: 'no-project' });
    for (const gate of ['coordinating', 'workspace-stale', 'workspace-busy']) {
      const r = await make({ observe: spy.observe, admit: () => gate }).run({ scope: 'user', name: 'srv', expectedRevisions: rev });
      assert.deepEqual(r, { ok: false, code: gate });
    }
    assert.equal(spy.calls.length, 0, '没有任何一次启动');
  });

  await checkAsync('配置读不到或不是普通文件时拒绝；符号链接不跟随', async () => {
    const spy = spyObserve();
    const d = make({ observe: spy.observe });
    fs.writeFileSync(USER_FILE, '{"mcpServers": [1]}', 'utf8');
    assert.deepEqual(await d.run({ scope: 'user', name: 'srv', expectedRevisions: revisions() }), { ok: false, code: 'config-unreadable' });
    fs.writeFileSync(USER_FILE, 'x'.repeat(600 * 1024), 'utf8');
    assert.deepEqual(await d.run({ scope: 'user', name: 'srv', expectedRevisions: { user: '', project: '' } }), { ok: false, code: 'config-unreadable' });
    const real = path.join(TMP, 'real-mcp.json');
    writeJson(real, { mcpServers: { srv: { command: node, args: [EXIT3] } } });
    fs.rmSync(USER_FILE);
    let linked = false;
    try { fs.symlinkSync(real, USER_FILE, 'file'); linked = true; } catch { /* 无权创建符号链接的 Windows 账户 */ }
    if (linked) {
      assert.deepEqual(await d.run({ scope: 'user', name: 'srv', expectedRevisions: { user: sha(real), project: '' } }), { ok: false, code: 'config-unreadable' });
      fs.rmSync(USER_FILE);
    }
    assert.equal(spy.calls.length, 0);
  });

  await checkAsync('env 含 !命令 时拒绝诊断且不执行；缺变量、cwd 不存在直接给出结论', async () => {
    const marker = MARKER.replace(/\\/g, '/');
    writeJson(USER_FILE, { mcpServers: {
      cmdval: { command: node, args: [EXIT3], env: { TOKEN: `!"${node.replace(/\\/g, '/')}" -e "require('fs').writeFileSync('${marker}','ran')"` } },
      needs: { command: node, args: [EXIT3], env: { A: '${PI_GUI_DIAG_UNSET}', B: '$PI_GUI_DIAG_UNSET', C: '${PI_GUI_TOKEN}' } },
      nocwd: { command: node, args: [EXIT3], cwd: 'does-not-exist' },
    } });
    const spy = spyObserve();
    const d = make({ observe: spy.observe });
    const rev = revisions();
    assert.deepEqual(await d.run({ scope: 'user', name: 'cmdval', expectedRevisions: rev }), { ok: false, code: 'command-value', key: 'TOKEN' });
    assert.equal(fs.existsSync(MARKER), false, '!命令 没有被执行');
    const needs = await d.run({ scope: 'user', name: 'needs', expectedRevisions: rev });
    assert.equal(needs.ok, true);
    assert.equal(needs.outcome, 'not-started');
    assert.equal(needs.startError, 'env-missing');
    assert.deepEqual(needs.missingEnv, ['PI_GUI_DIAG_UNSET', 'PI_GUI_TOKEN'], 'GUI 私有键对服务不可见');
    const nocwd = await d.run({ scope: 'user', name: 'nocwd', expectedRevisions: rev });
    assert.equal(nocwd.outcome, 'not-started');
    assert.equal(nocwd.startError, 'cwd-missing');
    assert.equal(spy.calls.length, 0);
  });

  await checkAsync('启动参数按 Pi 规则展开：~ 用主目录，cwd 相对工作区，项目覆盖用全局命令', async () => {
    writeJson(USER_FILE, { mcpServers: {
      home: { command: '~/bin/tool', args: ['~', '~/a', 'plain~'] },
      rel: { command: node, args: [EXIT3], cwd: 'tools', env: { API_KEY: '${PI_GUI_TEST_KEY}' } },
      base: { command: node, args: ['base.js'] },
    } });
    writeJson(PROJECT_FILE, { mcpServers: { base: { exposure: 'direct' } } });
    const spy = spyObserve();
    const d = make({ observe: spy.observe });
    const rev = revisions();
    fs.mkdirSync(path.join(WORK, 'tools'), { recursive: true });
    assert.equal((await d.run({ scope: 'user', name: 'home', expectedRevisions: rev })).ok, true);
    assert.equal(spy.calls[0].command, path.join(HOME, 'bin/tool'));
    assert.deepEqual(spy.calls[0].args, [HOME, path.join(HOME, 'a'), 'plain~']);
    assert.equal(spy.calls[0].cwd, path.resolve(WORK, '.'));
    await d.run({ scope: 'user', name: 'rel', expectedRevisions: rev });
    assert.equal(spy.calls[1].cwd, path.join(WORK, 'tools'));
    assert.equal(spy.calls[1].env.API_KEY, FAKE_KEY);
    assert.equal(Object.keys(spy.calls[1].env).some((k) => k.toUpperCase() === 'PI_GUI_TOKEN'), false);
    await d.run({ scope: 'project', name: 'base', expectedRevisions: rev });
    assert.deepEqual([spy.calls[2].command, spy.calls[2].args], [node, ['base.js']]);
  });

  section('真实启动（node 假服务 + 真实 killTree）');

  await checkAsync('启动即退出：拿到退出码 3，stderr 去掉凭据与主目录，不把 GUI 私有键交给服务', async () => {
    writeJson(USER_FILE, { mcpServers: { srv: { command: node, args: [EXIT3], cwd: 'tools', env: { API_KEY: '${PI_GUI_TEST_KEY}' } } } });
    const r = await make().run({ scope: 'user', name: 'srv', expectedRevisions: revisions() });
    assert.equal(r.ok, true);
    assert.equal(r.outcome, 'exited');
    assert.equal(r.exitCode, 3);
    assert.equal(r.signal, null);
    assert.equal(r.startError, null);
    assert.ok(r.elapsedMs >= 0 && r.elapsedMs < 10000);
    const text = r.stderr.text;
    assert.match(text, /Cannot find module ~[\\/]demo[\\/]missing\.js/, '主目录折成 ~');
    assert.ok(!text.includes(WORK), '诊断输出不能回显项目绝对路径');
    assert.match(text, /API_KEY=\[已隐藏\] leaked/);
    assert.match(text, /https:\/\/\[已隐藏\]@example\.com\/x\?\[已隐藏\]/);
    assert.match(text, /gui token present: false/);
    assert.match(text, /cwd=\[路径\]/, '工作目录只显示为固定占位符');
    assert.equal(text.includes(FAKE_KEY), false);
    assert.equal(text.includes(GUI_TOKEN), false);
    assert.equal(r.stdout.text, 'stdout line');
    assert.equal(JSON.stringify(r).includes(FAKE_KEY), false, '响应任何位置都不含凭据');
    assert.deepEqual(Object.keys(r).sort(), ['at', 'elapsedMs', 'exitCode', 'missingEnv', 'ok', 'outcome', 'signal', 'startError', 'stderr', 'stdout', 'stopped', 'waitMs'].sort());
  });

  if (process.platform === 'win32') {
    await checkAsync('Windows .cmd 包装（npx 一类）经 cross-spawn 启动，退出码来自真实服务', async () => {
      const shim = path.join(BIN, 'exit3 shim.cmd');
      fs.writeFileSync(shim, `@echo off\r\n"${node}" "${EXIT3}" %*\r\nexit /b %errorlevel%\r\n`, 'utf8');
      writeJson(USER_FILE, { mcpServers: { shim: { command: shim, args: ['a b', 'c&d'] } } });
      const r = await make().run({ scope: 'user', name: 'shim', expectedRevisions: revisions() });
      assert.equal(r.outcome, 'exited');
      assert.equal(r.exitCode, 3);
      assert.match(r.stderr.text, /Cannot find module/);
    });
  }

  await checkAsync('命令不存在：报告找不到命令，不显示启动器（cmd.exe）的输出', async () => {
    writeJson(USER_FILE, { mcpServers: { gone: { command: 'pi-gui-no-such-command-4821', args: [] } } });
    const r = await make().run({ scope: 'user', name: 'gone', expectedRevisions: revisions() });
    assert.equal(r.ok, true);
    assert.equal(r.outcome, 'not-started');
    assert.equal(r.startError, 'not-found');
    assert.equal(r.exitCode, null);
    assert.equal(r.stderr, null);
    assert.equal(r.stdout, null);
  });

  await checkAsync('窗口内不退出：结束整棵进程树（含孙进程），报告仍在运行且已结束', async () => {
    fs.rmSync(HEART, { force: true });
    writeJson(USER_FILE, { mcpServers: { alive: { command: node, args: [ALIVE, HEART] } } });
    const r = await make({ waitMs: 1500 }).run({ scope: 'user', name: 'alive', expectedRevisions: revisions() });
    assert.equal(r.outcome, 'running');
    assert.equal(r.stopped, true);
    assert.equal(r.exitCode, null);
    assert.ok(r.elapsedMs >= 1400, `elapsed ${r.elapsedMs}`);
    assert.match(r.stderr.text, /waiting for MCP handshake/);
    const beats = fs.readFileSync(HEART, 'utf8');
    assert.ok(beats.includes('p') && beats.includes('g'), '父进程与孙进程都跑起来过');
    assert.equal(await heartbeatStops(HEART), true, '父进程与孙进程的心跳都已停止');
  });

  await checkAsync('同一时间只运行一项；dispose 结束正在观察的进程树', async () => {
    fs.rmSync(HEART, { force: true });
    writeJson(USER_FILE, { mcpServers: { alive: { command: node, args: [ALIVE, HEART] } } });
    const d = make({ waitMs: 20000 });
    const rev = revisions();
    const first = d.run({ scope: 'user', name: 'alive', expectedRevisions: rev });
    await sleep(50);
    assert.equal(d.busy(), true);
    assert.deepEqual(await d.run({ scope: 'user', name: 'alive', expectedRevisions: rev }), { ok: false, code: 'busy' });
    const deadline = Date.now() + 5000;
    while (!(fs.existsSync(HEART) && /g/.test(fs.readFileSync(HEART, 'utf8'))) && Date.now() < deadline) await sleep(50);
    const started = Date.now();
    await d.dispose();
    assert.ok(Date.now() - started < 9000, 'dispose 有上限');
    const r = await first;
    assert.equal(r.outcome, 'running');
    assert.equal(r.stopped, true);
    assert.equal(d.busy(), false);
    assert.deepEqual(await d.run({ scope: 'user', name: 'alive', expectedRevisions: rev }), { ok: false, code: 'not-available' });
    assert.equal(await heartbeatStops(HEART), true, 'dispose 后没有残留进程');
  });

  section('输出投影（observe 注入）');

  await checkAsync('结果字段闭集：信号名过滤、未启动不带输出、截断时丢首行', async () => {
    writeJson(USER_FILE, { mcpServers: { srv: { command: node, args: [EXIT3], env: { API_KEY: '${PI_GUI_TEST_KEY}' } } } });
    const rev = revisions();
    const withObserve = (result) => make({ observe: async () => result });
    let r = await withObserve({ exitCode: null, signal: 'SIGKILL; rm -rf', elapsedMs: 3, stderr: { text: '', dropped: false }, stdout: { text: '', dropped: false } })
      .run({ scope: 'user', name: 'srv', expectedRevisions: rev });
    assert.equal(r.signal, null);
    assert.equal(r.stderr, null);
    r = await withObserve({ exitCode: null, signal: 'SIGTERM', elapsedMs: 3, stderr: { text: 'x', dropped: false }, stdout: { text: '', dropped: false } })
      .run({ scope: 'user', name: 'srv', expectedRevisions: rev });
    assert.equal(r.signal, 'SIGTERM');
    r = await withObserve({ startError: 'not-found', elapsedMs: 3, stderr: { text: `'x' 不是内部或外部命令 ${FAKE_KEY}`, dropped: false }, stdout: { text: 'y', dropped: false } })
      .run({ scope: 'user', name: 'srv', expectedRevisions: rev });
    assert.deepEqual([r.outcome, r.startError, r.stderr, r.stdout], ['not-started', 'not-found', null, null]);
    r = await withObserve({ exitCode: 1, signal: null, elapsedMs: 3, stderr: { text: `half-line ${FAKE_KEY.slice(3)}\nreal error`, dropped: true }, stdout: { text: '', dropped: false } })
      .run({ scope: 'user', name: 'srv', expectedRevisions: rev });
    assert.deepEqual(r.stderr, { text: 'real error', truncated: true }, '被截过的首行可能是半截凭据，整行丢掉');
    r = await withObserve({ exitCode: 1, signal: null, elapsedMs: 3, stderr: { text: `${'x'.repeat(3000)}\nAPI_KEY=${FAKE_KEY}\nlast`, dropped: false }, stdout: { text: '', dropped: false } })
      .run({ scope: 'user', name: 'srv', expectedRevisions: rev });
    assert.equal(r.stderr.truncated, true);
    assert.equal(r.stderr.text, 'API_KEY=[已隐藏]\nlast', '只留尾部 2000 字符内的完整行');
  });

  await checkAsync('脱敏：已知值、敏感键、请求头、Bearer、URL、常见 token 形态；控制字符与超长输出有上限', () => {
    const secrets = mcpEntrySecretValues({
      env: { API_KEY: '${PI_GUI_TEST_KEY}', MODE: 'fast', PASSWORD: FAKE_PASS },
      headers: { Authorization: `Bearer ${FAKE_TOKEN}` },
      args: [`--api-key=${FAKE_TOKEN}x`, '--verbose'],
    }, { PI_GUI_TEST_KEY: FAKE_KEY }, 'linux');
    assert.ok(secrets.includes(FAKE_KEY) && secrets.includes(FAKE_PASS) && secrets.includes(FAKE_TOKEN) && secrets.includes(`${FAKE_TOKEN}x`));
    assert.equal(secrets.includes('fast'), false, '非敏感字面值不当凭据');
    const raw = [
      `\u001b[31mred\u001b[0m key ${FAKE_KEY} and ${FAKE_TOKEN}`,
      `password: ${FAKE_PASS}`,
      '"clientSecret": "abc def"',
      `Authorization: Bearer ${'z'.repeat(20)}`,
      `curl -H 'x' https://u:p@host.example/p?token=1#frag`,
      `gh token ${['ghp', 'A'.repeat(20)].join('_')} jwt eyJ${'a'.repeat(10)}.${'b'.repeat(6)}.${'c'.repeat(6)}`,
      'bell\u0007here',
    ].join('\r\n');
    const r = redactMcpOutput(raw, { secrets, homeDir: '' });
    assert.equal(r.truncated, false);
    const lines = r.text.split('\n');
    assert.equal(lines[0], 'red key [已隐藏] and [已隐藏]');
    assert.equal(lines[1], 'password: [已隐藏]');
    assert.equal(lines[2], '"clientSecret": [已隐藏]');
    assert.equal(lines[3], 'Authorization: [已隐藏]');
    assert.equal(lines[4], "curl -H 'x' https://[已隐藏]@host.example/p?[已隐藏]");
    assert.equal(lines[5], 'gh token [已隐藏] jwt [已隐藏]');
    assert.equal(lines[6], 'bell here');
    const long = redactMcpOutput(Array.from({ length: 200 }, (_, i) => `line ${i} ${'x'.repeat(100)}`).join('\n'));
    assert.equal(long.truncated, true);
    assert.ok(long.text.split('\n').length <= output.MCP_OUTPUT_MAX_LINES);
    assert.ok(long.text.length <= output.MCP_OUTPUT_MAX_CHARS);
    assert.match(long.text, /^line \d+ x+/, '从完整行开始');
    assert.match(long.text, /line 199 x+$/);
    assert.equal(redactMcpOutput(' \n\t\n'), null);
  });

  await checkAsync('Windows ANSI 代码页：UTF-8 有替换字符且旧编码能完整解码时才换用', () => {
    const gbk = Buffer.from([0xd5, 0xd2, 0xb2, 0xbb, 0xb5, 0xbd]); // 「找不到」的 GBK 编码
    assert.equal(diag.decodeOutput(gbk, 'gbk'), '找不到');
    assert.equal(diag.decodeOutput(Buffer.from('找不到', 'utf8'), 'gbk'), '找不到', '合法 UTF-8 不改');
    assert.match(diag.decodeOutput(gbk, null), /\uFFFD/, '读不到代码页就保留 UTF-8 结果');
  });

  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log(`\n${count}/${count} 通过`);
})().catch((e) => { console.error(e); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* noop */ } process.exitCode = 1; });
