/* P25.1 offline state-machine regressions. All writes stay in temp fixtures. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
let passed = 0, failed = 0;
async function check(name, fn) { try { await fn(); passed++; console.log('  ok  ' + name); } catch (e) { failed++; console.error(' FAIL ' + name + ': ' + e.message); } }
const tick = () => new Promise(r => setTimeout(r, 20));
const res = () => ({ code: 0, headers: {}, body: null, writeHead(code, headers) { this.code = code; this.headers = headers; }, end(body) { this.body = body; } });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-hotfix-'));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

async function exportRouteFixture({ A, B, pkg, pauseRuntime = false, resolveRuntime = true, staleOnCheck = 0 }) {
  const { randomUUID } = require('node:crypto');
  const { isDeepStrictEqual } = require('node:util');
  const { createSessionExport } = await import('../server/session-export.js');
  const { createRouter } = await import('../server/router.js');
  const owner = { backendInstance: randomUUID(), projectId: 'project-a', repoId: null,
    workspaceId: randomUUID(), workspaceEpoch: randomUUID(), conversationId: randomUUID(),
    runtimeId: randomUUID(), runtimeGeneration: randomUUID(), sessionId: randomUUID() };
  const classicOwner = { ...owner, projectId: 'project-b', workspaceId: randomUUID(), workspaceEpoch: '1',
    conversationId: 'classic-chat', runtimeId: randomUUID(), runtimeGeneration: '7', sessionId: randomUUID() };
  let currentOwner = { ...owner };
  const calls = { runtime: [], classic: [], resolved: [], current: 0 };
  const bytes = { runtime: Buffer.from('<!doctype html><p>Runtime A · 独立导出</p>\n'),
    classic: Buffer.from('<!doctype html><p>Classic B · 另一个会话</p>\n') };
  const exporting = deferred(), release = deferred();
  const invalidate = (field = 'runtimeGeneration') => { currentOwner = { ...currentOwner, [field]: randomUUID() }; };
  const sessionExport = createSessionExport({ runtime: { getCurrentCwd: () => B }, resolvePackageDir: () => pkg,
    rpc: { getState: () => ({ bridgeRun: 7 }), request: async (command, options) => {
      if (command.type === 'get_state') return { sessionId: classicOwner.sessionId, sessionFile: path.join(B, 'classic.jsonl'), messageCount: 2 };
      assert.equal(command.type, 'export_html'); assert.equal(command.__bridgeRun, 7);
      assert.equal(options.timeoutMs, 30_000);
      calls.classic.push(command.outputPath); fs.writeFileSync(command.outputPath, bytes.classic);
      return { path: command.outputPath };
    } },
    ...(resolveRuntime ? { resolveConversation: async expected => {
      calls.resolved.push(structuredClone(expected));
      if (!isDeepStrictEqual(expected, currentOwner)) throw Object.assign(Error('private ' + A), { code: 'stale_runtime' });
      const captured = structuredClone(expected);
      return { cwd: A, current: async () => {
        calls.current++;
        if (calls.current === staleOnCheck) invalidate();
        return isDeepStrictEqual(captured, currentOwner);
      }, request: async outputPath => {
        calls.runtime.push(outputPath); fs.writeFileSync(outputPath, bytes.runtime); exporting.resolve();
        if (pauseRuntime) await release.promise;
        return { path: outputPath };
      } };
    } } : {}),
  });
  const route = createRouter({ sessionExport, requireLegacyScope: () => true, legacyScope: () => classicOwner,
    auth: { denyRequest: request => request.headers['x-test-deny'] ? { code: 403, error: 'Forbidden' } : null } });
  return { owner, classicOwner, bytes, calls, exporting, release, invalidate,
    runtimeHeaders: { 'x-pi-gui-runtime-owner': JSON.stringify(owner) },
    classicHeaders: { 'x-pi-gui-owner': JSON.stringify(classicOwner) },
    async hit(headers) { const response = res(); await route({ method: 'POST', url: '/api/session-export', headers }, response); return response; } };
}

async function realAdapterExportFixture() {
  const { createSessionRuntime } = await import('../server/session-runtime.js');
  const { createSessionExport } = await import('../server/session-export.js');
  const { randomUUID } = require('node:crypto');
  const { isDeepStrictEqual } = require('node:util');
  const world = path.join(tmp, 'real-export-adapter'), cwd = path.join(world, 'workspace');
  const pkg = path.join(world, 'node_modules/@earendil-works/pi-coding-agent');
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(path.join(pkg, 'dist/modes/rpc'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.4', bin: { pi: 'cli.cjs' } }));
  fs.writeFileSync(path.join(pkg, 'dist/modes/rpc/rpc-types.d.ts'), 'type RpcCommand = { type: "export_html"; outputPath?: string; };');
  const cli = path.join(pkg, 'cli.cjs'), modeFile = path.join(world, 'mode.json'), traceFile = path.join(world, 'exports.jsonl');
  fs.writeFileSync(modeFile, '{}');
  fs.writeFileSync(cli, [
    "const fs = require('node:fs'), path = require('node:path');",
    "const world = path.dirname(process.cwd());",
    "const send = value => process.stdout.write(JSON.stringify(value) + '\\n');",
    "require('node:readline').createInterface({ input: process.stdin }).on('line', line => {",
    "  const command = JSON.parse(line), mode = JSON.parse(fs.readFileSync(path.join(world, 'mode.json'), 'utf8'));",
    "  const response = { type: 'response', command: command.type, id: command.id };",
    "  if (command.type === 'export_html') {",
    "    fs.appendFileSync(path.join(world, 'exports.jsonl'), JSON.stringify({ outputPath: command.outputPath }) + '\\n');",
    "    fs.writeFileSync(command.outputPath, '<!doctype html><p>real adapter fixture</p>');",
    "    if (Object.hasOwn(mode, 'error')) return send({ ...response, success: false, error: mode.error });",
    "    return send({ ...response, success: true, data: { path: command.outputPath } });",
    "  }",
    "  if (command.type === 'get_session_stats' && Object.hasOwn(mode, 'error')) return send({ ...response, success: false, error: mode.error });",
    "  const data = command.type === 'get_state' ? { sessionId: 'native-fixture',",
    "    sessionFile: path.join(process.cwd(), 'native.jsonl'), isStreaming: false, messageCount: 2 } : {};",
    "  send({ ...response, success: true, data });",
    "});",
  ].join('\n'));
  const owner = { backendInstance: randomUUID(), projectId: 'export-fixture', repoId: null, workspaceId: randomUUID(),
    workspaceEpoch: randomUUID(), conversationId: randomUUID(), runtimeId: randomUUID(), runtimeGeneration: randomUUID(), sessionId: 'native-fixture' };
  const failures = [], events = []; let current = true;
  const adapter = await createSessionRuntime({ piBin: cli, dataDir: path.join(world, 'data'), browser: null,
    env: { ...process.env, PI_NO_CONTINUE: '1', PI_CODING_AGENT_DIR: path.join(world, 'agent') },
    context: { cwd, owner, getOwner: () => ({ ...owner }), isCurrent: () => current }, emit: event => events.push(event) });
  const exporter = createSessionExport({ resolvePackageDir: () => pkg,
    rpc: { getState() { throw Error('Classic fallback forbidden'); } }, runtime: { getCurrentCwd() { throw Error('Classic fallback forbidden'); } },
    resolveConversation: async expected => {
      if (!current || !isDeepStrictEqual(expected, owner)) return null;
      return { cwd, current: () => current, request: async outputPath => {
        try { return await adapter.request({ type: 'export_html', outputPath }); }
        catch (error) { failures.push(error); throw error; }
      } };
    } });
  try {
    await adapter.start();
    const deadline = Date.now() + 15000;
    while (adapter.getState().state !== 'ready') { if (Date.now() > deadline) throw Error('export adapter readiness timeout'); await tick(); }
    assert.equal((await adapter.request({ type: 'get_state' })).sessionId, owner.sessionId);
    return { adapter, owner, failures, events, setMode: mode => fs.writeFileSync(modeFile, JSON.stringify(mode)),
      outputs: () => fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').trim().split('\n').map(line => JSON.parse(line).outputPath) : [],
      retire: () => { current = false; },
      hit: async (expected = owner) => { const response = res(); await exporter.handle({ method: 'POST',
        headers: { 'x-pi-gui-runtime-owner': JSON.stringify(expected) } }, response); return response; } };
  } catch (error) { await adapter.dispose(); throw error; }
}

async function main() {
  const { createRuntime } = await import('../server/runtime.js');
  const { createRpcBridge } = await import('../server/rpc-bridge.js');
  const { createProjects } = await import('../server/projects.js');
  const A = path.join(tmp, 'A'), B = path.join(tmp, 'B'); fs.mkdirSync(A); fs.mkdirSync(B);
  const runtime = createRuntime({ initialCwd: A });
  const events = [], observed = [], launches = []; let child;
  const bridge = createRpcBridge({ runtime, isWin: false, piBin: 'fixture', env: { PI_GUI_TOKEN: 'gui-secret', OPENAI_API_KEY: 'provider-secret' }, publish: e => events.push(e), compat: { observeUpstream: e => observed.push(e) },
    spawnProcess: (_cmd, _args, opts) => {
      launches.push(opts); child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdout.setEncoding = child.stderr.setEncoding = () => {};
      child.stdin = new EventEmitter(); child.stdin.end = () => {}; child.stdin.write = line => { const cmd = JSON.parse(line); queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ type: 'response', command: cmd.type, id: cmd.id, success: true, data: { readback: cmd.type } }) + '\n')); };
      child.kill = () => { queueMicrotask(() => child.emit('exit', 0)); return true; }; queueMicrotask(() => child.emit('spawn')); return child;
    } });
  try {
    bridge.start(); await tick();
    await check('H1 internal numeric readback resolves without SSE', async () => {
      for (const type of ['get_state', 'get_available_models', 'get_available_thinking_levels']) assert.deepEqual(await bridge.request({ type }), { readback: type });
      assert.equal(events.filter(e => e.type === 'response').length, 0);
    });
    await check('H1 compatibility observes internal responses including readiness handshake', () => assert.equal(observed.filter(e => e.type === 'response').length, 4));
    await check('H5 native export failure becomes a private string __error through the production bridge', async () => {
      const saved = child.stdin.write, count = events.length;
      child.stdin.write = line => {
        const command = JSON.parse(line);
        queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ type: 'response', command: command.type,
          id: command.id, success: false, error: 'No session to export' }) + '\n'));
      };
      try {
        const result = await bridge.request({ type: 'export_html', outputPath: path.join(tmp, 'not-written.html') });
        assert.equal(typeof result.__error, 'string'); assert.equal(result.__error, 'No session to export');
        assert.equal(events.length, count);
      } finally { child.stdin.write = saved; }
    });
    await check('H1 renderer string response remains an event', async () => { bridge.send({ type: 'get_state', id: 'composer-state-1' }); await tick(); assert.equal(events.at(-1).id, 'composer-state-1'); });
    await check('H1 late internal responses remain private after timeout', async () => { const saved = child.stdin.write; let command; child.stdin.write = line => { command = JSON.parse(line); }; const waiting = bridge.request({ type: 'get_state' }, { timeoutMs: 5 }); await tick(); assert.equal(await waiting, null); const count = events.length; child.stdout.emit('data', JSON.stringify({ type: 'response', id: command.id, command: command.type, success: true, data: {} }) + '\n'); assert.equal(events.length, count); child.stdin.write = saved; });
    await check('H4 GUI token stripped, provider environment retained', () => { assert.equal(launches[0].env.PI_GUI_TOKEN, undefined); assert.equal(launches[0].env.OPENAI_API_KEY, 'provider-secret'); assert.ok(!JSON.stringify(events).includes('provider-secret')); });
    let busy = null; const file = path.join(tmp, 'projects.json');
    const projects = createProjects({ projectsFile: file, runtime, isWin: false, restartPi: bridge.restart, beforeActivate: () => busy });
    projects.write({ active: A, items: [{ path: A }, { path: B }] });
    const remove = async target => { const response = res(); await projects.handle({ method: 'DELETE' }, response, new URL('http://fixture/api/projects?path=' + encodeURIComponent(target))); return response; };
    await check('H7 removing noncurrent B never restarts A', async () => { const n = launches.length; assert.equal((await remove(B)).code, 200); assert.equal(runtime.getCurrentCwd(), A); assert.equal(launches.length, n); });
    await check('H7 busy removal is rejected before configuration write', async () => { busy = '先停止正在运行的工作'; const before = fs.readFileSync(file, 'utf8'); assert.equal((await remove(A)).code, 409); assert.equal(fs.readFileSync(file, 'utf8'), before); assert.equal(runtime.getCurrentCwd(), A); busy = null; });
    await check('H7 active removal closes runtime and bridge', async () => { assert.equal((await remove(A)).code, 200); assert.equal(runtime.getCurrentCwd(), null); await tick(); assert.equal(bridge.getState().hasProject, false); assert.equal(events.at(-1).state, 'no-project'); });
    await check('H7 deleted old folder cannot spawn or be recreated on restart', async () => { fs.rmSync(A, { recursive: true }); const n = launches.length; bridge.restart(); await tick(); assert.equal(launches.length, n); assert.equal(fs.existsSync(A), false); });
    await check('H7 re-add remains closed until explicit activation', async () => {
      const { Readable } = require('node:stream'); fs.mkdirSync(A);
      const add = Readable.from([Buffer.from(JSON.stringify({ path: A }))]); add.method = 'POST'; await projects.handle(add, res(), new URL('http://fixture/api/projects')); assert.equal(runtime.getCurrentCwd(), null);
      const activate = Readable.from([Buffer.from(JSON.stringify({ path: A }))]); activate.method = 'POST'; await projects.handle(activate, res(), new URL('http://fixture/api/projects/activate')); await tick(); assert.equal(runtime.getCurrentCwd(), A); assert.equal(events.at(-1).state, 'ready'); assert.equal(launches.at(-1).cwd, A);
    });
  } finally { runtime.setShuttingDown(true); bridge.stop(); }
  const { createPiLaunch } = await import('../server/pi-launch.js');
  const { createAgentRegistry } = await import('../server/agents/index.js');
  await check('P25 user-level OAuth survives closing current workspace', async () => {
    const { createProviderAuth } = await import('../server/provider-auth.js');
    const { authDescriptor } = await import('../server/provider-auth-sdk.js');
    let release; const gate = new Promise(r => { release = r; });
    const controller = createProviderAuth({ adapter: { identityKey: () => 'same-pi', list: async () => ({ capability: { sdkAvailable: true }, providers: [authDescriptor({ providerId: 'fixture', methods: [{ type: 'oauth', canLogin: true }] })] }), login: async () => gate, dispose() {} }, synchronize: async () => ({ ok: true }) });
    try { await controller.start('fixture', 'oauth'); const id = controller.snapshot().flow.id; controller.observeRuntime({ type: 'bridge_status', state: 'no-project' }); assert.equal(controller.snapshot().flow.id, id); assert.notEqual(controller.snapshot().flow.state, 'cancelled'); } finally { release(); controller.dispose(); }
  });
  const pkg = path.join(tmp, 'custom', 'node_modules', '@earendil-works', 'pi-coding-agent'); fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
  const entry = path.join(pkg, 'dist', 'cli.js'); fs.writeFileSync(entry, 'console.log(JSON.stringify({type:"message_end",message:{role:"assistant",content:"canonical fixture"}}));');
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.0.0', bin: { pi: 'dist/cli.js' } }));
  const env = { PI_BIN: entry, PATH: '', APPDATA: path.join(tmp, 'other-global') };
  const launch = createPiLaunch({ piBin: entry, env, isWin: false }); const registry = createAgentRegistry({ env, piLaunch: launch });
  await check('H2 non-global canonical Pi is available in registry and auto', () => { assert.equal(registry.detect('pi').available, true); assert.equal(registry.resolveAuto(), 'pi'); });
  await check('H2 Planner executes canonical package', async () => { const r = await registry.get('pi').start({ task: {}, prompt: 'fixture', cwd: B }); assert.equal(r.success, true); assert.equal(r.summary, 'canonical fixture'); });
  await check('H2 invalid explicit PI_BIN never falls back', () => { const bad = createPiLaunch({ piBin: path.join(tmp, 'missing'), env, isWin: false }); assert.equal(createAgentRegistry({ env, piLaunch: bad }).detect('pi').available, false); });
  await check('H2 two Pi packages never mix registry or diagnostics', async () => {
    const other = path.join(env.APPDATA, 'npm', 'node_modules', '@earendil-works', 'pi-coding-agent'); fs.mkdirSync(path.join(other, 'dist'), { recursive: true }); fs.writeFileSync(path.join(other, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '9.9.9', bin: { pi: 'dist/cli.js' } })); fs.writeFileSync(path.join(other, 'dist', 'cli.js'), '// other');
    const { createDiagnostics } = await import('../server/diagnostics.js');
    const diag = createDiagnostics({ runtime: { getCurrentCwd: () => B }, rpc: { getState: () => ({}) }, agentRegistry: registry, dataDir: tmp, env: {} }).readSnapshot();
    assert.equal(registry.detect('pi').version, '1.0.0'); assert.ok(!JSON.stringify(diag).includes('9.9.9')); assert.ok(!JSON.stringify(diag).includes(entry));
  });
  await check('H5 export endpoint and cleanup', async () => {
    const { createSessionExport } = await import('../server/session-export.js');
    const types = path.join(pkg, 'dist', 'modes', 'rpc'); fs.mkdirSync(types, { recursive: true }); fs.writeFileSync(path.join(types, 'rpc-types.d.ts'), 'type RpcCommand = { type: "export_html"; outputPath?: string; };');
    execFileSync('git', ['init', '--quiet'], { cwd: B });
    const before = fs.readdirSync(B), status = execFileSync('git', ['status', '--porcelain'], { cwd: B }).toString(); let output;
    const fx = createSessionExport({ runtime: { getCurrentCwd: () => B }, resolvePackageDir: () => pkg, rpc: { getState: () => ({ bridgeRun: 1 }), request: async cmd => {
      if (cmd.type === 'get_state') return { sessionId: 'classic', sessionFile: path.join(B, 'classic.jsonl'), messageCount: 2 };
      output = cmd.outputPath; assert.equal(path.relative(B, output).startsWith('..'), true); fs.writeFileSync(output, '<!doctype html><p>fixture</p>'); assert.deepEqual(fs.readdirSync(B), before); return { path: output }; } } });
    const response = res(); await fx.handle({ method: 'POST', headers: {} }, response); assert.equal(response.code, 200); assert.equal(response.headers['Content-Type'], 'text/html; charset=utf-8'); assert.ok(response.body.toString().includes('fixture')); assert.equal(fs.existsSync(path.dirname(output)), false); assert.deepEqual(fs.readdirSync(B), before); assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: B }).toString(), status); assert.ok(!JSON.stringify(response.headers).includes(tmp));
  });
  for (const mode of ['error', 'wrong-path', 'stale', 'symlink']) await check('H5 failure cleanup and path privacy: ' + mode, async () => {
    const { createSessionExport } = await import('../server/session-export.js'); let output, run = 1;
    const fx = createSessionExport({ runtime: { getCurrentCwd: () => B }, resolvePackageDir: () => pkg, rpc: { getState: () => ({ bridgeRun: run }), request: async cmd => {
      if (cmd.type === 'get_state') return { sessionId: 'classic', sessionFile: path.join(B, 'classic.jsonl'), messageCount: 2 };
      output = cmd.outputPath;
      if (mode === 'symlink') fs.symlinkSync(path.join(pkg, 'package.json'), output); else fs.writeFileSync(output, 'partial');
      if (mode === 'stale') run++;
      return mode === 'error' ? { __error: 'secret ' + output } : { path: mode === 'wrong-path' ? path.join(B, 'not-created.html') : output };
    } } });
    const response = res(); await fx.handle({ method: 'POST', headers: {} }, response); assert.equal(response.code, 502); assert.equal(fs.existsSync(path.dirname(output)), false); assert.ok(!response.body.includes(tmp));
  });
  for (const code of ['EPERM', 'EBUSY']) for (const exportFails of [false, true]) await check('H5 cleanup failure remains contained: ' + code + '/' + exportFails, async () => {
    const { createSessionExport } = await import('../server/session-export.js');
    const promises = require('node:fs/promises');
    const originalRm = promises.rm, originalWarn = console.warn;
    let output; const warnings = [];
    const fx = createSessionExport({ runtime: { getCurrentCwd: () => B }, resolvePackageDir: () => pkg, rpc: { getState: () => ({ bridgeRun: 1 }), request: async cmd => {
      if (cmd.type === 'get_state') return { sessionId: 'classic', sessionFile: path.join(B, 'classic.jsonl'), messageCount: 2 };
      output = cmd.outputPath; fs.writeFileSync(output, 'fixture');
      return exportFails ? { __error: 'fixture-secret' } : { path: output };
    } } });
    promises.rm = async target => { assert.equal(target, path.dirname(output)); throw Object.assign(new Error('fixture-secret ' + target), { code }); };
    console.warn = message => warnings.push(message);
    try {
      const response = res(); await assert.doesNotReject(fx.handle({ method: 'POST', headers: {} }, response));
      assert.equal(response.code, exportFails ? 502 : 200);
      assert.equal(warnings.length, 1); assert.ok(!warnings[0].includes(tmp)); assert.ok(!warnings[0].includes('fixture-secret'));
      assert.ok(!response.body.toString().includes('fixture-secret'));
      assert.equal(fs.existsSync(output), true);
    } finally {
      promises.rm = originalRm; console.warn = originalWarn;
      if (output) await originalRm(path.dirname(output), { recursive: true, force: true });
    }
  });
  await check('H5 unsent Classic native state rejects before export or TEMP allocation', async () => {
    const { createSessionExport } = await import('../server/session-export.js');
    const commands = [];
    const fx = createSessionExport({ runtime: { getCurrentCwd: () => B }, resolvePackageDir: () => pkg,
      rpc: { getState: () => ({ bridgeRun: 1 }), request: async command => {
        commands.push(command.type);
        return command.type === 'get_state' ? { sessionId: 'unsent', sessionFile: path.join(B, 'unsent.jsonl'), messageCount: 0 }
          : { __error: 'No session to export' };
      } } });
    const response = res(); await fx.handle({ method: 'POST', headers: {} }, response);
    assert.equal(response.code, 409); assert.match(JSON.parse(response.body).error, /先发送.*消息.*导出/);
    assert.deepEqual(commands, ['get_state']); assert.doesNotMatch(response.body, /项目.*切换/);
  });
  for (const error of ['No session to export', 'Nothing to export yet - start a conversation first', 'Cannot export in-memory session to HTML']) {
    await check('H5 native empty export is actionable and cleans TEMP: ' + error, async () => {
      const { createSessionExport } = await import('../server/session-export.js'); let output;
      const fx = createSessionExport({ runtime: { getCurrentCwd: () => B }, resolvePackageDir: () => pkg,
        rpc: { getState: () => ({ bridgeRun: 1 }), request: async command => {
          if (command.type === 'get_state') return { sessionId: 'classic', sessionFile: path.join(B, 'classic.jsonl'), messageCount: 2 };
          output = command.outputPath; fs.writeFileSync(output, 'partial'); return { __error: error };
        } } });
      const response = res(); await fx.handle({ method: 'POST', headers: {} }, response);
      assert.equal(fs.existsSync(path.dirname(output)), false);
      assert.equal(response.code, 409); assert.match(JSON.parse(response.body).error, /先发送.*消息.*导出/);
      assert.doesNotMatch(response.body, /项目.*切换/); assert.ok(!response.body.includes(tmp));
    });
  }
  for (const field of ['sessionId', 'sessionFile']) await check('H5 Classic same-run session switch rejects foreign export: ' + field, async () => {
    const { createSessionExport } = await import('../server/session-export.js'); let output;
    const state = { sessionId: 'classic', sessionFile: path.join(B, 'classic.jsonl'), messageCount: 2 };
    const fx = createSessionExport({ runtime: { getCurrentCwd: () => B }, resolvePackageDir: () => pkg,
      rpc: { getState: () => ({ bridgeRun: 1 }), request: async command => {
        if (command.type === 'get_state') return { ...state };
        output = command.outputPath; fs.writeFileSync(output, 'foreign session');
        state[field] = field === 'sessionFile' ? path.join(B, 'foreign.jsonl') : 'foreign';
        return { path: output };
      } } });
    const response = res(); await fx.handle({ method: 'POST', headers: {} }, response);
    assert.equal(fs.existsSync(path.dirname(output)), false); assert.equal(response.code, 502);
    assert.match(JSON.parse(response.body).error, /会话已变化/);
    assert.ok(!response.body.includes('foreign session'));
  });
  for (const [label, unreadable] of [['null', null], ['native error', { __error: 'state read failed: ' + path.join(tmp, 'private-native.jsonl') }]]) {
    for (const failedRead of [2, 3, 4]) await check('F3 Classic unconfirmed state is not a session switch: ' + label + '/read-' + failedRead, async () => {
      const { createSessionExport } = await import('../server/session-export.js'); let reads = 0, output;
      const fx = createSessionExport({ runtime: { getCurrentCwd: () => B }, resolvePackageDir: () => pkg,
        rpc: { getState: () => ({ bridgeRun: 1 }), request: async command => {
          if (command.type === 'get_state') return ++reads === failedRead ? unreadable
            : { sessionId: 'classic', sessionFile: path.join(B, 'classic.jsonl'), messageCount: 2 };
          output = command.outputPath; fs.writeFileSync(output, 'fixture'); return { path: output };
        } } });
      const response = res(); await fx.handle({ method: 'POST', headers: {} }, response);
      assert.equal(response.code, 502); assert.equal(reads, failedRead);
      if (output) assert.equal(fs.existsSync(path.dirname(output)), false);
      assert.equal(JSON.parse(response.body).error, '会话导出失败，请稍后重试。');
      assert.doesNotMatch(response.body, /会话已变化|项目.*切换|private-native/); assert.ok(!response.body.includes(tmp));
    });
  }
  await check('H5 old Pi rejects before issuing export command', async () => { const { createSessionExport } = await import('../server/session-export.js'); let called = false; const fx = createSessionExport({ runtime: { getCurrentCwd: () => B }, resolvePackageDir: () => null, rpc: { getState: () => ({}), request: () => { called = true; } } }); const response = res(); await fx.handle({ method: 'POST', headers: {}, body: { outputPath: B } }, response); assert.equal(response.code, 409); assert.equal(called, false); });
  await check('H5 router rejects raw exports and reserved numeric client IDs', async () => {
    const { createRouter } = await import('../server/router.js'); const { Readable } = require('node:stream'); const sent = [];
    const route = createRouter({ auth: { denyRequest: () => null }, rpc: { send: cmd => sent.push(cmd) } });
    async function hit(command) { const request = Readable.from([Buffer.from(JSON.stringify(command))]); request.method = 'POST'; request.url = '/api/command'; request.headers = {}; const response = res(); route(request, response); await tick(); return response; }
    assert.equal((await hit({ type: 'export_html', outputPath: B })).code, 400); assert.equal((await hit({ type: 'get_state', id: 1 })).code, 400); assert.equal((await hit({ type: 'get_state', id: 'renderer-fixture' })).code, 200); assert.equal(sent.length, 1);
  });
  const realExport = await realAdapterExportFixture();
  try {
    const emptyErrors = ['Cannot export in-memory session to HTML', 'Nothing to export yet - start a conversation first', 'No session to export'];
    for (const error of emptyErrors) await check('I2 real Runtime adapter and RPC child classify empty export: ' + error, async () => {
      realExport.setMode({ error }); const response = await realExport.hit();
      const output = realExport.outputs().at(-1); assert.ok(output); assert.equal(fs.existsSync(path.dirname(output)), false);
      assert.equal(response.code, 409); assert.match(JSON.parse(response.body).error, /先发送.*消息.*导出/);
      const failure = realExport.failures.at(-1);
      assert.equal(failure.code, 'empty_session'); assert.equal(failure.message, 'empty_session');
      assert.deepEqual(Object.keys(failure), ['code']);
      assert.ok(!response.body.includes(error)); assert.ok(!response.body.includes(tmp));
      assert.ok(!JSON.stringify(realExport.events).includes(error), 'private RPC error does not enter public events');
    });
    for (const [label, error] of [
      ['unknown text', 'Permission denied: ' + path.join(tmp, 'private-native.html')],
      ['known prefix with private path', 'No session to export: ' + path.join(tmp, 'private-native.html')],
      ['non-string error', true],
    ]) await check('I2 real Runtime export leaves other failures generic: ' + label, async () => {
      realExport.setMode({ error }); const response = await realExport.hit();
      assert.equal(response.code, 502); assert.equal(JSON.parse(response.body).error, '会话导出失败，请稍后重试。');
      assert.equal(realExport.failures.at(-1).code, 'pi_request_failed');
      assert.ok(!response.body.includes(tmp)); assert.ok(!response.body.includes('private-native'));
      assert.equal(fs.existsSync(path.dirname(realExport.outputs().at(-1))), false);
    });
    await check('I2 empty text on another private command remains pi_request_failed', async () => {
      for (const error of emptyErrors) {
        realExport.setMode({ error });
        await assert.rejects(realExport.adapter.request({ type: 'get_session_stats' }), failure =>
          failure.code === 'pi_request_failed' && failure.message === 'pi_request_failed');
      }
    });
    await check('I2 real Runtime export still downloads successful bytes and cleans TEMP', async () => {
      realExport.setMode({}); const response = await realExport.hit();
      assert.equal(response.code, 200); assert.equal(response.body.toString(), '<!doctype html><p>real adapter fixture</p>');
      assert.equal(fs.existsSync(path.dirname(realExport.outputs().at(-1))), false);
    });
    await check('I2 existing Runtime owner guard still rejects stale export owners', async () => {
      const before = realExport.outputs().length;
      const response = await realExport.hit({ ...realExport.owner, runtimeGeneration: 'stale' });
      assert.equal(response.code, 409); assert.equal(realExport.outputs().length, before);
      realExport.retire();
      await assert.rejects(realExport.adapter.request({ type: 'export_html', outputPath: path.join(tmp, 'never-created.html') }), failure => failure.code === 'stale_runtime');
      assert.equal(realExport.outputs().length, before);
    });
  } finally { await realExport.adapter.dispose(); }
  await check('H5 captured Runtime A exports its own bytes while Classic B exports concurrently', async () => {
    const f = await exportRouteFixture({ A, B, pkg, pauseRuntime: true });
    const beforeA = fs.readdirSync(A), beforeB = fs.readdirSync(B);
    const pending = f.hit(f.runtimeHeaders);
    try {
      await Promise.race([f.exporting.promise, pending.then(() => { throw Error('Runtime export never reached its captured adapter'); })]);
      const classic = await f.hit(f.classicHeaders);
      assert.equal(classic.code, 200); assert.deepEqual(classic.body, f.bytes.classic);
      assert.equal(f.calls.runtime.length, 1); assert.equal(f.calls.classic.length, 1);
      assert.equal(fs.existsSync(f.calls.runtime[0]), true, 'Runtime A remains in flight while Classic B completes');
      assert.equal(fs.existsSync(path.dirname(f.calls.classic[0])), false);
      f.release.resolve();
      const response = await pending;
      assert.equal(response.code, 200); assert.deepEqual(response.body, f.bytes.runtime);
      assert.notDeepEqual(response.body, f.bytes.classic);
      assert.deepEqual(f.calls.resolved, [f.owner]); assert.equal(f.calls.current, 3);
      assert.equal(response.headers['Content-Length'], f.bytes.runtime.length);
      assert.equal(response.headers['Content-Type'], 'text/html; charset=utf-8');
      assert.equal(fs.existsSync(path.dirname(f.calls.runtime[0])), false);
      for (const output of [...f.calls.runtime, ...f.calls.classic]) {
        assert.equal(path.relative(A, output).startsWith('..' + path.sep), true);
        assert.equal(path.relative(B, output).startsWith('..' + path.sep), true);
      }
      assert.deepEqual(fs.readdirSync(A), beforeA); assert.deepEqual(fs.readdirSync(B), beforeB);
      assert.equal(JSON.stringify(response.headers).includes(tmp), false);
      console.log(`      export bytes: Runtime A=${response.body.length}, Classic B=${classic.body.length}; exact owner bytes and both TEMP cleanups verified`);
    } finally { f.release.resolve(); await pending; }
  });
  const badOwnerHeaders = [
    ['malformed JSON', () => '{'], ['empty header', () => ''], ['null', () => 'null'],
    ['empty object', () => '{}'], ['array', () => '[]'],
    ...['runtimeId', 'runtimeGeneration', 'sessionId', 'workspaceEpoch'].map(field => [field, owner => JSON.stringify({ ...owner, [field]: 'stale' })]),
    ['extra field', owner => JSON.stringify({ ...owner, path: A })],
  ];
  for (const [label, header] of badOwnerHeaders) await check('H5 invalid Runtime owner never falls back to valid Classic B: ' + label, async () => {
    const f = await exportRouteFixture({ A, B, pkg });
    const response = await f.hit({ ...f.classicHeaders, 'x-pi-gui-runtime-owner': header(f.owner) });
    assert.equal(response.code, 409); assert.equal(JSON.parse(response.body).ok, false);
    assert.equal(f.calls.runtime.length, 0); assert.equal(f.calls.classic.length, 0);
    assert.equal(response.body.includes(tmp), false); assert.equal(response.body.includes('private'), false);
    assert.equal((await f.hit(f.classicHeaders)).code, 200, 'Classic B really is available, not a disabled fallback');
    assert.equal(f.calls.classic.length, 1); assert.equal(fs.existsSync(path.dirname(f.calls.classic[0])), false);
  });
  await check('H5 absent Runtime resolver rejects owner instead of using Classic B', async () => {
    const f = await exportRouteFixture({ A, B, pkg, resolveRuntime: false });
    const response = await f.hit({ ...f.classicHeaders, ...f.runtimeHeaders });
    assert.equal(response.code, 409); assert.equal(f.calls.classic.length, 0);
    assert.equal((await f.hit(f.classicHeaders)).code, 200);
    assert.equal(fs.existsSync(path.dirname(f.calls.classic[0])), false);
  });
  await check('H5 Runtime export still requires application authentication', async () => {
    const f = await exportRouteFixture({ A, B, pkg });
    assert.equal((await f.hit({ ...f.runtimeHeaders, 'x-test-deny': 'yes' })).code, 403);
    assert.deepEqual(f.calls.resolved, []); assert.equal(f.calls.runtime.length, 0); assert.equal(f.calls.classic.length, 0);
  });
  await check('H5 owner invalidated before export command rejects and cleans the allocated TEMP directory', async () => {
    const promises = require('node:fs/promises'), originalMkdtemp = promises.mkdtemp;
    const f = await exportRouteFixture({ A, B, pkg, staleOnCheck: 1 }), created = [];
    promises.mkdtemp = async (...args) => {
      const dir = await originalMkdtemp(...args);
      if (args[0] === path.join(os.tmpdir(), 'pi-gui-export-')) created.push(dir);
      return dir;
    };
    try {
      const response = await f.hit(f.runtimeHeaders);
      assert.equal(response.code, 502); assert.equal(f.calls.runtime.length, 0); assert.equal(f.calls.classic.length, 0);
      assert.equal(created.length, 1); assert.equal(fs.existsSync(created[0]), false);
      assert.equal(response.body.includes(tmp), false);
    } finally { promises.mkdtemp = originalMkdtemp; for (const dir of created) fs.rmSync(dir, { recursive: true, force: true }); }
  });
  for (const field of ['runtimeId', 'runtimeGeneration', 'sessionId', 'workspaceEpoch']) await check('H5 Runtime owner switched while exporting rejects and cleans TEMP: ' + field, async () => {
    const f = await exportRouteFixture({ A, B, pkg, pauseRuntime: true });
    const pending = f.hit({ ...f.classicHeaders, ...f.runtimeHeaders });
    try {
      await Promise.race([f.exporting.promise, pending.then(() => { throw Error('Runtime export never reached its captured adapter'); })]);
      assert.equal(fs.existsSync(f.calls.runtime[0]), true); f.invalidate(field); f.release.resolve();
      const response = await pending;
      assert.equal(response.code, 502); assert.equal(f.calls.current, 2);
      assert.equal(f.calls.classic.length, 0); assert.equal(f.calls.runtime.length, 1);
      assert.equal(fs.existsSync(path.dirname(f.calls.runtime[0])), false);
      assert.equal(response.body.includes(tmp), false); assert.equal(response.body.includes('Runtime A'), false);
    } finally { f.release.resolve(); await pending; }
  });
  await check('H5 Runtime owner switched during HTML read cannot return stale bytes and cleans TEMP', async () => {
    const promises = require('node:fs/promises'), originalReadFile = promises.readFile;
    const f = await exportRouteFixture({ A, B, pkg }), reading = deferred(), releaseRead = deferred();
    let readBytes, pending;
    promises.readFile = async (file, ...args) => {
      const bytes = await originalReadFile(file, ...args);
      if (file === f.calls.runtime[0]) { readBytes = bytes; reading.resolve(); await releaseRead.promise; }
      return bytes;
    };
    try {
      pending = f.hit({ ...f.classicHeaders, ...f.runtimeHeaders });
      await Promise.race([reading.promise, pending.then(() => { throw Error('Runtime HTML was not read from its captured output'); })]);
      assert.deepEqual(readBytes, f.bytes.runtime); f.invalidate('runtimeId'); releaseRead.resolve();
      const response = await pending;
      assert.equal(response.code, 502); assert.equal(f.calls.current, 3);
      assert.equal(f.calls.classic.length, 0); assert.equal(f.calls.runtime.length, 1);
      assert.equal(fs.existsSync(path.dirname(f.calls.runtime[0])), false);
      assert.equal(response.body.includes('Runtime A'), false); assert.equal(response.body.includes(tmp), false);
    } finally { releaseRead.resolve(); promises.readFile = originalReadFile; if (pending) await pending; }
  });
  console.log(`\n${passed}/${passed + failed} 通过`); process.exitCode = failed ? 1 : 0;
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
