const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

(async () => {
  let pass = 0;
  const ok = (name, fn) => {
    try {
      fn();
      pass += 1;
      console.log('✓', name);
    } catch (err) {
      console.error('✗', name);
      throw err;
    }
  };

  const { createDiagnostics, redactDiagnosticValue } = await import('../server/diagnostics.js');
  const { createPiCompat } = await import('../server/pi-compat.js');

  ok('递归脱敏 secret key 与 Bearer/sk token', () => {
    const v = redactDiagnosticValue({
      apiKey: 'abc',
      nested: {
        authorization: 'Bearer real-secret-token',
        note: 'Authorization: Bearer top-secret and sk-abcdefghijklmnop',
        env: 'OPENAI_API_KEY=hello-world',
      },
    });
    const text = JSON.stringify(v);
    assert.equal(v.apiKey, '[REDACTED]');
    assert.equal(v.nested.authorization, '[REDACTED]');
    assert.ok(!text.includes('real-secret-token'));
    assert.ok(!text.includes('top-secret'));
    assert.ok(!text.includes('abcdefghijklmnop'));
    assert.ok(!text.includes('hello-world'));
  });

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-diag-'));
  const project = path.join(root, 'my-project');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(project);
  fs.mkdirSync(dataDir);

  const runtime = { getCurrentCwd: () => project };
  const rpc = {
    getState: () => ({
      piRunning: true,
      pid: 4242,
      bridgeRun: 7,
      cwd: project,
      hasProject: true,
      argCount: 4,
      args: ['--mode', 'rpc', '--append-system-prompt', path.join(project, '.pi-gui', 'instructions.generated.md')],
      /* 维护态投影：只允许 reason 出去（`at` 这种时间戳不进快照）。 */
      maintenance: { reason: 'pi-update', at: 1759000000000 },
    }),
  };
  const agentRegistry = {
    list: () => [
      {
        id: 'pi',
        available: true,
        /* 故意与规范来源不一致：规范来源必须赢（否则诊断又显示「另一份 pi」）。 */
        version: '0.99.9',
        reason: null,
        detail: 'Bearer ultra-secret',
        capabilities: { toolEvents: true },
      },
      {
        id: 'codex',
        available: false,
        version: null,
        reason: 'not-installed',
        detail: 'OPENAI_API_KEY=do-not-leak',
      },
    ],
  };
  const mcp = {
    readReport: () => ({
      supported: false,
      piVersion: '0.99.8',
      evidence: path.join(os.homedir(), '.pi', 'agent', 'package.json'),
    }),
  };

  /* 兼容层（P4）：喂一套「部分兼容」的证据。
   * 里面**故意塞一个 secret 和一条绝对路径** —— 兼容报告绝不能带出它们
   * （它本来就不存 payload；这条断言是防止以后有人往异常里塞原始值）。 */
  const SECRET_VALUE = 'sk-live-should-never-appear-1234567890';
  const compat = createPiCompat({
    piVersionProbe: () => '0.87.0',
    versionSourceProbe: () => ({ source: 'package.json', status: 'known', updatedAt: '2026-10-01T00:00:00.000Z' }),
  });
  compat.observeBridge({ state: 'ready' });
  compat.observeUpstream({
    type: 'response',
    command: 'get_state',
    success: true,
    data: { sessionFile: path.join(root, 'sess.jsonl'), sessionId: 'sid-1' },
  });
  compat.observeUpstream({ type: 'response', command: 'set_session_name', success: false, error: SECRET_VALUE });
  compat.observeUpstream({ type: 'some_future_event', payload: SECRET_VALUE });
  compat.observeSessionScan({ attempted: 1, headerOk: 1, cwdOk: 1 });

  const diagnostics = createDiagnostics({
    runtime,
    rpc,
    agentRegistry,
    mcp,
    compat,
    /* P20.5 Blocker A：规范版本状态 + launch identity 的脱敏摘要。
     * 这里**故意让两者与 agentRegistry / mcp 报告不一致** ——
     * 规范来源必须赢，否则诊断又会显示「另一份 pi」。 */
    piVersion: () => ({ value: '0.87.0', source: 'package.json', status: 'known', updatedAt: '2026-10-01T00:00:00.000Z' }),
    launch: () => ({ source: 'env', binName: 'pi.cmd', entryKnown: true, packageDirKnown: true }),
    /* Pi 运行时更新：投影必须只带白名单字段（版本/相位/错误码），
     * 路径、命令、updater 原始输出都不许进来。这里故意塞入敌意字段。 */
    piUpdate: () => ({
      phase: 'failed',
      currentVersion: '0.99.2',
      latestVersion: '1.0.0',
      updateAvailable: false,
      canUpdate: false,
      verification: 'unverified',
      reason: null,
      running: false,
      cached: false,
      errorCode: 'update-failed',
      /* 下面这些都不该出现在快照里 */
      command: `npm install -g evil ${root}`,
      args: ['--all'],
      rawStderr: `Bearer ${SECRET_VALUE}`,
      entryPath: path.join(root, 'secret', 'cli.js'),
      token: 'must-not-leak',
    }),
    dataDir,
    version: '0.10.0',
    env: {
      PI_BIN: path.join(root, 'bin', 'pi.cmd'),
      PI_GUI_TOKEN: 'must-not-leak',
      OPENAI_API_KEY: 'must-not-leak-either',
    },
    now: () => new Date('2026-09-26T00:00:00.000Z'),
  });

  const snapshot = diagnostics.readSnapshot();
  const serialized = JSON.stringify(snapshot);

  ok('诊断快照包含稳定 schema 与基础版本信息', () => {
    assert.equal(snapshot.schemaVersion, 1);
    assert.equal(snapshot.generatedAt, '2026-09-26T00:00:00.000Z');
    assert.equal(snapshot.app.id, 'pi-gui');
    assert.equal(snapshot.app.version, '0.10.0');
    assert.equal(snapshot.bridge.piRunning, true);
    assert.equal(snapshot.bridge.bridgeRun, 7);
    assert.equal(snapshot.pi.version, '0.87.0');
  });

  /* Pi 运行时更新（Built-in Pi Updater）的投影：这一层以前没有断言。
   * 它决定了诊断面板与「复制诊断摘要」会显示什么，所以必须钉住白名单。 */
  ok('Pi 更新投影只带白名单字段（没有命令 / 参数 / 路径 / 原始输出）', () => {
    const p = snapshot.piUpdate;
    assert.equal(p.phase, 'failed');
    assert.equal(p.errorCode, 'update-failed');
    assert.equal(p.currentVersion, '0.99.2');
    assert.equal(p.latestVersion, '1.0.0');
    assert.deepEqual(
      Object.keys(p).sort(),
      ['cached', 'canUpdate', 'currentVersion', 'errorCode', 'latestVersion', 'phase', 'reason', 'running', 'updateAvailable', 'verification']
    );
    const json = JSON.stringify(p);
    assert.ok(!json.includes('npm install -g evil'), '命令行不能进快照');
    assert.ok(!json.includes('--all'), '参数不能进快照');
    assert.ok(!json.includes('Bearer'), '原始输出不能进快照');
    assert.ok(!json.includes(root), '绝对路径不能进快照');
    assert.ok(!json.includes('must-not-leak'), 'token 不能进快照');
  });

  ok('维护态只投影 reason（时间戳不进快照）', () => {
    assert.deepEqual(snapshot.bridge.maintenance, { reason: 'pi-update' });
    assert.ok(!serialized.includes('1759000000000'), '维护开始时间不该出现在快照里');
  });

  ok('项目只暴露目录名，不暴露绝对路径或 PID', () => {
    assert.equal(snapshot.project.selected, true);
    assert.equal(snapshot.project.name, 'my-project');
    assert.equal(snapshot.bridge.pid, undefined);
    assert.ok(!serialized.includes(project));
    assert.ok(!serialized.includes(dataDir));
    assert.ok(!serialized.includes(os.homedir()));
    assert.equal(snapshot.bridge.argCount, 4);
    assert.equal(Object.hasOwn(snapshot.bridge, 'args'), false);
    assert.ok(!serialized.includes('instructions.generated.md'));
  });

  ok('诊断快照不包含环境变量或 secret', () => {
    assert.ok(!serialized.includes('must-not-leak'));
    assert.ok(!serialized.includes('ultra-secret'));
    assert.ok(!serialized.includes('do-not-leak'));
    assert.equal(snapshot.privacy.environmentIncluded, false);
    assert.equal(snapshot.privacy.redactionApplied, true);
  });

  /* ---------- P4：Pi 兼容性 ---------- */

  ok('兼容性块存在，且状态与三值能力正确', () => {
    const c = snapshot.compatibility;
    assert.ok(c, '没有 compatibility 块');
    assert.equal(c.status, 'partial');
    assert.equal(c.piVersion, '0.87.0');
    assert.equal(c.versionKnown, true);
    // P20.5：版本值的出处也要进诊断（只有枚举与时间戳，没有 payload）
    assert.deepEqual(c.versionSource, { source: 'package.json', status: 'known', updatedAt: '2026-10-01T00:00:00.000Z' });
    assert.equal(c.detected, true);
    assert.equal(c.capabilities.rpc, true);
    assert.equal(c.capabilities.getState, true);
    // 明确失败过的才是 false
    assert.equal(c.capabilities.sessionNaming, false);
    // 还没用到的一律是 null（未验证 ≠ 不支持）
    assert.equal(c.capabilities.toolEvents, null);
    assert.deepEqual(c.missing, ['sessionNaming']);
    assert.ok(c.missing.indexOf('toolEvents') === -1, '未验证的能力不该进 missing');
    assert.ok(c.unverified.includes('toolEvents'));
    assert.equal(c.protocol.expected, 1);
    assert.equal(c.protocol.observed, 1);
    assert.ok(Array.isArray(c.issues) && c.issues.length > 0);
  });

  ok('兼容性异常只记结构：不带 secret、不带绝对路径、不带 payload 值', () => {
    const raw = JSON.stringify(snapshot.compatibility);
    assert.ok(!raw.includes(SECRET_VALUE), '把 secret 带进兼容报告了');
    assert.ok(!raw.includes(root), '把绝对路径带进兼容报告了');
    assert.ok(!raw.includes(os.homedir()), '把 HOME 带进兼容报告了');
    /* 钉住异常对象的**字段白名单** —— 以后谁往异常里加 payload / 原始值字段，
     * 这条会当场红。 */
    const allowed = new Set(['at', 'category', 'operation', 'issue', 'field', 'expected', 'actual']);
    for (const i of snapshot.compatibility.issues) {
      for (const k of Object.keys(i)) assert.ok(allowed.has(k), '异常里出现了计划外的字段：' + k);
    }
    // 异常里该有的是操作名与问题类型
    assert.ok(raw.includes('set_session_name') && raw.includes('command-failed'));
    assert.ok(raw.includes('some_future_event') && raw.includes('unknown-event'));
    assert.equal(snapshot.privacy.protocolPayloadsIncluded, false);
  });

  ok('未注入兼容层时该块为 null（老调用方不受影响）', () => {
    const bare = createDiagnostics({ runtime, rpc, agentRegistry, mcp, dataDir, version: '0.10.0', env: {} }).readSnapshot();
    assert.equal(bare.compatibility, null);
  });

  ok('目录健康检查是只读 access 检查', () => {
    assert.equal(snapshot.data.readable, true);
    assert.equal(snapshot.data.writable, true);
    assert.equal(snapshot.project.readable, true);
    assert.equal(snapshot.project.writable, true);
    assert.equal(snapshot.checks.find((x) => x.id === 'pi-running').ok, true);
  });

  ok('PI_BIN 只暴露 basename', () => {
    assert.equal(snapshot.pi.configuredBin, 'pi.cmd');
    assert.ok(!serialized.includes(path.join(root, 'bin')));
  });

  ok('launch identity 进诊断（只有枚举与 basename，无绝对路径）', () => {
    assert.deepEqual(snapshot.pi.launch, {
      source: 'env',
      binName: 'pi.cmd',
      entryKnown: true,
      packageDirKnown: true,
    });
    assert.ok(!serialized.includes(root), 'launch 摘要把绝对路径带出来了');
  });

  ok('规范版本状态优先于 agent 与 MCP 报告，且带出处', () => {
    /* agent 给 0.99.9、mcp 给 0.99.8 —— 规范来源给 0.87.0，必须是它赢。 */
    assert.equal(snapshot.pi.version, '0.87.0');
    assert.equal(snapshot.pi.versionSource, 'package.json');
  });

  ok('没注入 launch / 版本源时字段为 null（老调用方不受影响）', () => {
    const bare = createDiagnostics({ runtime, rpc, agentRegistry, mcp, dataDir, version: '0.10.0', env: {} }).readSnapshot();
    assert.equal(bare.pi.launch, null);
    assert.equal(bare.pi.versionSource, null);
    assert.equal(bare.pi.version, '0.99.9'); // 退回 agent 报告
  });

  ok('Pi 运行状态汇总 Classic 与 Runtime，不借用工作区/会话身份，无法读取时不报错停', () => {
    for (const [classic, active, expected] of [
      [false, true, true], [true, false, true], [false, false, false], [false, null, null],
      [true, null, true], [false, 'PRIVATE', null],
    ]) {
      const result = createDiagnostics({ runtime, rpc: { getState: () => ({ piRunning: classic }) },
        runtimePiRunning: () => { if (active === null) throw Error('PRIVATE'); return active; },
        agentRegistry, mcp, dataDir, version: '0.10.0', env: {} }).readSnapshot();
      assert.equal(result.bridge.piRunning, classic);
      assert.equal(result.pi.running, expected);
      assert.equal(result.checks.find(check => check.id === 'pi-running').ok, expected);
      assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
    }
  });

  const noProject = createDiagnostics({
    runtime: { getCurrentCwd: () => null },
    rpc: { getState: () => ({ piRunning: false, bridgeRun: 0, hasProject: false, argCount: 2 }) },
    agentRegistry: { list: () => [] },
    mcp: { readReport: () => ({ supported: null }) },
    dataDir,
    version: '0.10.0',
  }).readSnapshot();

  ok('无项目时项目与 pi-running 检查返回不可适用', () => {
    assert.equal(noProject.project.selected, false);
    assert.equal(noProject.project.name, null);
    assert.equal(noProject.project.readable, null);
    assert.equal(noProject.project.writable, null);
    assert.equal(noProject.checks.find((x) => x.id === 'pi-running').ok, null);
  });

  const { createPiVersion } = await import('../server/pi-version.js');
  let clock = 0;
  let syncCalls = 0;
  let asyncCalls = 0;
  let identity = 'A';
  const version = createPiVersion({
    identityKey: () => identity,
    ttlMs: 10,
    now: () => clock,
    probeVersion: () => { syncCalls++; return '1.0.0'; },
    probeVersionAsync: async () => {
      asyncCalls++;
      await new Promise(resolve => setImmediate(resolve));
      return '1.1.0';
    },
  });
  const about = createDiagnostics({
    runtime, rpc, agentRegistry, mcp, dataDir, env: {},
    withPreparedVersion: version.withPreparedVersion,
    piVersion: () => version.read(),
  });
  ok('直接读取诊断快照保留同步契约', () => {
    assert.equal(about.readSnapshot().pi.version, '1.0.0');
    assert.equal(syncCalls, 1);
    assert.equal(asyncCalls, 0);
  });
  clock = 10;
  async function request(method) {
    const response = {
      writeHead(code) { this.statusCode = code; },
      end(text) { this.body = JSON.parse(text); },
    };
    await about.handle({ method }, response);
    return response;
  }
  const rejected = await request('POST');
  ok('非 GET 请求不触发诊断预读', () => {
    assert.equal(rejected.statusCode, 405);
    assert.equal(asyncCalls, 0);
  });
  const responses = await Promise.all([request('GET'), request('GET')]);
  ok('版本 TTL 到期的并发诊断等待同一个异步探测，避免同步启动 CLI', () => {
    assert.equal(syncCalls, 1);
    assert.equal(asyncCalls, 1);
    for (const response of responses) {
      assert.equal(response.statusCode, 200);
      assert.equal(response.body.diagnostics.pi.version, '1.1.0');
    }
  });

  clock = 20;
  const changed = request('GET');
  identity = 'B';
  const stale = await changed;
  ok('预读期间安装变化时诊断不会同步启动替代 CLI', () => {
    assert.equal(stale.statusCode, 200);
    assert.equal(stale.body.diagnostics.pi.version, null);
    assert.equal(syncCalls, 1);
    assert.equal(asyncCalls, 2);
    assert.equal(version.peek(), null);
  });
  const retry = await request('GET');
  ok('下一次诊断异步重新核对新安装', () => {
    assert.equal(retry.body.diagnostics.pi.version, '1.1.0');
    assert.equal(syncCalls, 1);
    assert.equal(asyncCalls, 3);
  });

  fs.rmSync(root, { recursive: true, force: true });
  console.log(`diagnostics: ${pass} passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
