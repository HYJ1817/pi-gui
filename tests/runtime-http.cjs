const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
let checks = 0; const check = async (name, fn) => { await fn(); checks++; console.log('  ok  ' + name); };
(async () => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createRuntimeRoutes } = await import('../server/runtime-routes.js');
  const { createRouter } = await import('../server/router.js');
  const { createAuth } = await import('../server/auth.js');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'p32-runtime-http-')), cwd = path.join(fixture, 'workspace'); fs.mkdirSync(cwd);
  const sessionFile = path.join(fixture, 'private', 'runtime-session.jsonl');
  let wire = [], resolveHealth, healthEntered, pendingHealth = null;
  const registry = createRuntimeRegistry({ dataDir: fixture, resolveWorkspace: async () => ({ projectId: 'p', repoId: 'r', workspaceId: 'w', workspaceEpoch: 'e', cwd, root: cwd, branch: 'branch' }),
    validateWorkspace: async () => { if (pendingHealth) { healthEntered?.(); await pendingHealth; } },
    factory: async (_context, emit) => ({ start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
      send: cmd => wire.push(cmd), request: async cmd => cmd.type === 'get_state' ? { sessionId: 'native', sessionFile } : { messages: [] },
      abortAndWait: async () => { wire.push({ type: 'abort' }); return { ok: true }; }, getState: () => ({ state: 'ready' }), dispose: async () => {}, cleanupConfirmed: () => true }) });
  const starts = [], resumes = [], start = registry.start, resume = registry.resume;
  registry.start = args => { starts.push(args); return start(args); };
  registry.resume = (...args) => { resumes.push(args); return resume(...args); };
  const auth = createAuth({ token: 'fixture-auth', port: 7788, appId: 'pi-gui', protocol: 1, version: '0.22.0' });
  const legacy = { backendInstance: 'primary', runtimeId: 'classic', runtimeGeneration: '1' };
  let afterAdmission = null;
  const router = createRouter({ auth, commandAdmission: async () => { afterAdmission?.(); return false; }, sse: { subscribe() {} }, rpc: { getState: () => ({ state: 'ready' }), send: cmd => wire.push({ legacy: true, ...cmd }) },
    runtimeSessions: createRuntimeRoutes({ registry }), requireLegacyScope: () => registry.liveCount() > 0, legacyScope: () => legacy });
  const server = http.createServer(router); await new Promise(r => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (body, headers = {}, endpoint = '/api/runtime-sessions') => { const r = await fetch(base + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pi-Gui-Token': 'fixture-auth', ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  try {
    await check('Classic clone requires the original owner even without a parallel runtime, including across admission', async () => {
      const cmd = { id: 'clone-fixture', type: 'clone' };
      const headers = { 'X-Pi-Gui-Owner': JSON.stringify(legacy) };
      assert.equal((await post(cmd, {}, '/api/command')).status, 409);
      afterAdmission = () => { legacy.runtimeGeneration = '2'; };
      assert.equal((await post(cmd, headers, '/api/command')).status, 409);
      afterAdmission = null; legacy.runtimeGeneration = '1';
      assert.equal(wire.length, 0);
      assert.equal((await post(cmd, headers, '/api/command')).status, 200);
      assert.deepEqual(wire.pop(), { legacy: true, ...cmd });
    });
    await check('runtime HTTP受现有 token鉴权', async () => { const r = await fetch(base + '/api/runtime-sessions'); assert.equal(r.status, 401); });
    await check('跨 Origin token正确仍拒绝', async () => assert.equal((await post({ action: 'start', args: { id: 'w', epoch: 'e' } }, { Origin: 'https://foreign.invalid' })).status, 403));
    const started = await post({ action: 'start', allowThird: true, args: { id: 'w', epoch: 'e', allowThird: true } }); assert.equal(started.body.ok, true);
    const snapshot = await (await fetch(base + '/api/runtime-sessions', { headers: { 'X-Pi-Gui-Token': 'fixture-auth' } })).json(); const owner = snapshot.items[0].owner;
    await check('启动/快照 owner齐全，不按activeUI路由', () => { assert.ok(owner.sessionId); assert.equal(owner.workspaceId, 'w'); assert.ok(owner.runtimeId); });
    await check('runtime state HTTP keeps owner identity while removing the internal locator', async () => {
      const command = { type: 'get_state' };
      assert.equal((await registry.read(owner, command)).sessionFile, sessionFile);
      const result = await post({ action: 'read', owner, command });
      assert.equal(result.status, 200);
      assert.deepEqual(result.body, { ok: true, data: { sessionId: owner.sessionId, sessionFileName: 'runtime-session.jsonl' } });
      assert.ok(!JSON.stringify(snapshot).includes('private'));
      const stale = await post({ action: 'read', owner: { ...owner, runtimeGeneration: 'stale-generation' }, command });
      assert.equal(stale.body.code, 'stale_runtime');
      assert.ok(!JSON.stringify(stale.body).includes(path.basename(fixture)));
    });
    await check('旧启动标志在 HTTP 边界丢弃，快照没有伪 quota 字段', () => {
      assert.deepEqual(starts, [{ id: 'w', epoch: 'e' }]);
      assert.equal(Object.hasOwn(snapshot, 'limit'), false); assert.equal(Object.hasOwn(snapshot, 'hardLimit'), false);
    });
    await check('旧兼容字段不放宽封闭启动 schema', async () => {
      const result = await post({ action: 'start', args: { id: 'w', epoch: 'e', allowThird: true, sessionPath: cwd } });
      assert.equal(result.body.code, 'invalid_request'); assert.equal(registry.liveCount(), 1);
    });
    await check('执行历史只接受当前原生 owner 和封闭请求体', async () => {
      const request = { action: 'execution-history', owner };
      assert.equal((await post(request, { 'X-Pi-Gui-Token': '' })).status, 401);
      assert.equal((await post(request, { Origin: 'https://foreign.invalid' })).status, 403);
      assert.equal((await post({ ...request, owner: { ...owner, sessionId: 'foreign' } })).body.code, 'stale_runtime');
      assert.equal((await post({ ...request, args: { path: 'foreign.jsonl' } })).body.code, 'invalid_request');
      assert.deepEqual((await post(request)).body, { ok: false, code: 'history_unavailable' });
      assert.equal(wire.length, 0);
    });
    await check('当前分支历史沿用认证与封闭请求，不接受调用方指定路径、末节点或游标', async () => {
      const request = { action: 'branch-history', owner };
      assert.equal((await post(request, { 'X-Pi-Gui-Token': '' })).status, 401);
      assert.equal((await post(request, { Origin: 'https://foreign.invalid' })).status, 403);
      for (const extra of [{ args: { path: sessionFile } }, { command: { type: 'get_entries' } }, { leafId: 'a' }, { cursor: 1 }]) {
        assert.equal((await post({ ...request, ...extra })).status, 400);
      }
      assert.deepEqual(await post(request), { status: 409, body: { ok: false, code: 'history_unavailable' } });
      assert.equal(wire.length, 0);
    });
    await check('command缺身份拒绝', async () => assert.equal((await post({ action: 'command', command: { type: 'prompt', message: 'x' } })).body.code, 'stale_runtime'));
    await check('经典写入口在并行时缺scope拒绝', async () => assert.equal((await post({ type: 'prompt', message: 'x' }, {}, '/api/command')).body.code, 'stale_runtime'));
    await check('经典 owner不能发独立会话命令', async () => assert.equal((await post({ action: 'command', owner: legacy, command: { type: 'prompt', message: 'x' } })).body.code, 'stale_runtime'));
    await check('scoped命令接受且仅写目标', async () => { assert.equal((await post({ action: 'command', owner, command: { type: 'prompt', message: 'owned' } })).body.ok, true); assert.equal(wire.at(-1).message, 'owned'); });
    await check('重启核验只回摘要和版本，既有鉴权、完整 owner 与封闭参数仍生效', async () => {
      const probe = { action: 'restart-impact', owner }, before = wire.length;
      assert.equal((await post(probe, { 'X-Pi-Gui-Token': '' })).status, 401);
      assert.equal((await post(probe, { Origin: 'https://foreign.invalid' })).status, 403);
      assert.equal((await post({ ...probe, args: {} })).status, 400);
      assert.equal((await post({ ...probe, owner: { ...owner, sessionId: null } })).body.code, 'stale_runtime');
      const report = await post(probe);
      assert.equal(report.status, 200); assert.equal(report.body.impact.turn, true);
      assert.deepEqual(Object.keys(report.body).sort(), ['impact', 'ok', 'version']);
      assert.doesNotMatch(JSON.stringify(report.body), /native|owned|private|runtimeId|sessionId/);
      const restart = { action: 'restart', owner }, { version } = report.body;
      for (const args of [null, {}, { confirmed: true }, { version }, { version, confirmed: 1 }, { version, confirmed: true, extra: '' }]) {
        assert.equal((await post({ ...restart, args })).status, 400);
      }
      assert.equal((await post({ ...restart, command: {} })).status, 400);
      assert.equal((await post(restart)).body.code, 'restart_confirmation_required');
      assert.equal((await post({ ...restart, args: { version, confirmed: false } })).body.code, 'restart_confirmation_required');
      const changed = await post({ ...restart, args: { version: '0'.repeat(64), confirmed: true } });
      assert.equal(changed.status, 409); assert.equal(changed.body.code, 'restart_impact_changed');
      assert.deepEqual(registry.getOwner(owner.conversationId), owner); assert.equal(wire.length, before);
    });
    await check('只读回读不成为prompt旁路', async () => assert.equal((await post({ action: 'read', owner, command: { type: 'prompt', message: 'escape' } })).body.code, 'invalid_command'));
    await check('分叉专用入口校验完整 owner 和命令形状，不允许任意 RPC 或路径', async () => {
      const before = wire.length;
      const request = { action: 'branch', owner, command: { type: 'fork', entryId: 'fixture-user-entry' } };
      assert.equal((await post({ ...request, owner: legacy })).body.code, 'stale_runtime');
      assert.equal((await post({ ...request, args: { sessionPath: cwd } })).body.code, 'invalid_request');
      assert.equal((await post({ ...request, command: { ...request.command, sessionPath: cwd } })).body.code, 'invalid_command');
      assert.equal((await post({ ...request, command: { type: 'prompt', message: 'escape' } })).body.code, 'invalid_command');
      assert.equal((await post({ ...request, command: { type: 'fork', entryId: '../other.jsonl' } })).body.code, 'invalid_command');
      assert.equal((await post({ ...request, action: 'command' })).body.code, 'invalid_command');
      assert.equal(wire.length, before);
    });
    await check('客户端未知控制字段拒绝', async () => assert.equal((await post({ action: 'command', owner, command: { type: 'prompt' }, pid: 1 })).body.ok, false));
    await check('P5 HTTP 普通停止拒绝空目标和旧目标，只向 Pi 发一次当前停止', async () => {
      const body = { action: 'command', owner, command: { type: 'abort' } };
      const before = wire.length, stopTarget = registry.snapshot().items[0].stopTarget;
      assert.ok(stopTarget);
      assert.equal((await post(body)).body.code, 'stale_runtime');
      assert.equal((await post({ ...body, stopTarget: 'stale' })).body.code, 'stale_runtime');
      assert.equal((await post({ ...body, stopTarget })).body.ok, true);
      assert.equal((await post({ ...body, stopTarget })).body.code, 'stale_runtime');
      assert.deepEqual(wire.slice(before), [{ type: 'abort' }]);
    });
    await check('经典scope正确仍可独立发命令', async () => { assert.equal((await post({ type: 'get_state' }, { 'X-Pi-Gui-Owner': JSON.stringify(legacy) }, '/api/command')).body.ok, true); assert.equal(wire.at(-1).legacy, true); });
    pendingHealth = new Promise(r => resolveHealth = r);
    const entered=new Promise(r=>healthEntered=r);
    const late = post({ action: 'command', owner, command: { type: 'prompt', message: 'late' } });
    await entered; await registry.close(owner); resolveHealth(); pendingHealth = null;
    await check('body/read/preflight晚到owner失效，未写stdin', async () => { assert.equal((await late).body.code, 'stale_runtime'); assert.ok(!wire.some(c => c.message === 'late')); });
    await check('关闭保留conversation且不信旧owner', async () => assert.equal((await post({ action: 'command', owner, command: { type: 'abort' } })).body.code, 'stale_runtime'));
    await check('旧恢复标志仅边界接受，不作为内部 options 传递', async () => {
      const result = await post({ action: 'resume', conversationId: started.body.conversationId, allowThird: true });
      assert.equal(result.body.ok, true); assert.deepEqual(resumes.at(-1), [started.body.conversationId]);
      assert.notEqual(result.body.owner.runtimeId, owner.runtimeId);
    });
  } finally { await registry.dispose(); server.closeAllConnections(); await new Promise(r => server.close(r)); fs.rmSync(fixture, { recursive: true, force: true }); }
  await require('./fixtures/runtime-branch-history.cjs')(check);
  console.log(`Runtime HTTP: ${checks}/${checks}`);
})().catch(e => { console.error(e); process.exitCode = 1; });
