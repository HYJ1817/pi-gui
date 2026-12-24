/* Project settings use the selected ordinary conversation, not the Classic cwd.
 * Real app/index + API/Registry/registered-project authority. Only TEMP fixtures;
 * no Pi, model, external requests or user-data writes. jsdom is not visual proof. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { JSDOM, VirtualConsole } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const root = path.resolve(__dirname, '..');
let cases = 0, failed = 0, assertions = 0;
function equal(actual, expected, message) { assert.deepEqual(actual, expected, message); assertions++; }
function ok(value, message) { assert.ok(value, message); assertions++; }
async function check(name, run) {
  try { await run(); cases++; console.log('PASS ' + name); }
  catch (error) { failed++; console.error('FAIL ' + name + '\n' + error.stack); }
}
const tick = async () => { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); };
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
const ids = { B: '22222222-2222-4222-8222-222222222222', C: '33333333-3333-4333-8333-333333333333' };
const nativeIds = { B: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', C: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
const workspace = name => ({ projectId: 'project-' + name, repoId: 'repo-' + name, workspaceId: 'project-fixture-' + name,
  workspaceEpoch: 'epoch-' + name, cwd: '/fixture/' + name, root: '/fixture/' + name, branch: '' });
const owner = (name, generation = 'generation-1') => ({ backendInstance: 'config-fixture', projectId: workspace(name).projectId,
  repoId: workspace(name).repoId, workspaceId: workspace(name).workspaceId, workspaceEpoch: workspace(name).workspaceEpoch,
  conversationId: ids[name], runtimeId: 'runtime-' + name, runtimeGeneration: generation, sessionId: nativeIds[name] });
const item = (name, live = true) => ({ conversationId: ids[name], kind: 'project', title: '会话 ' + name, titleRevision: 1,
  nativeSessionId: nativeIds[name], hasHistory: false, revision: 1, lifecycle: live ? 'ready' : 'dormant', activity: 'idle',
  workspace: workspace(name), owner: live ? owner(name) : null });
const config = instructions => ({ version: 2, instructions, model: null, thinking: null, ignore: [], commands: [], fallback: { enabled: false, chain: [] } });
const scopeHeader = call => {
  const text = call.headers['X-Pi-Gui-Project-Scope'] || call.headers['x-pi-gui-project-scope'];
  try { return text ? JSON.parse(text) : null; } catch { return null; }
};
async function uiFixture() {
  const errors = [], calls = [], held = [];
  let hold = false, failSave = false, items = [item('B'), item('C')];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'public/index.html'), 'utf8'), {
    url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console,
  });
  const w = dom.window, d = w.document;
  w.addEventListener('error', event => errors.push(event.error?.stack || event.message));
  w.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.EventSource = class { addEventListener() {} removeEventListener() {} close() {} };
  w.HTMLElement.prototype.scrollTo = function ({ top = 0 } = {}) { this.scrollTop = top; };
  const json = data => ({ ok: true, status: 200, json: async () => data });
  w.fetch = async (input, options = {}) => {
    const url = new URL(input, w.location.href), body = options.body ? JSON.parse(options.body) : null;
    const call = { path: url.pathname, method: options.method || 'GET', body, headers: options.headers || {} }; calls.push(call);
    if (url.pathname === '/api/status') return json({ ok: true, cwd: '/fixture/A', hasProject: true, state: 'ready', bridgeRun: 1 });
    if (url.pathname === '/api/projects') return json({ ok: true, active: '/fixture/A',
      items: ['A', 'B', 'C'].map(name => ({ path: '/fixture/' + name, name: '项目 ' + name })) });
    if (url.pathname === '/api/runtime-sessions') {
      if (!body) return json({ ok: true, backendInstance: 'config-fixture', items });
      if (body.action === 'read') return json({ ok: true, data: body.command?.type === 'get_state'
        ? { sessionId: body.owner.sessionId, model: { provider: 'ordinary-' + (body.owner.conversationId === ids.B ? 'B' : 'C'), id: 'model', input: ['text'] } }
        : body.command?.type === 'get_messages' ? { messages: [] } : { models: [] } });
      return json({ ok: true });
    }
    if (url.pathname === '/api/project-config' || url.pathname === '/api/project-config/scoped') {
      const target = scopeHeader(call)?.conversationId === ids.B ? 'B' : scopeHeader(call)?.conversationId === ids.C ? 'C' : 'A';
      if (body) {
        if (failSave) return json({ ok: false, code: 'stale_runtime', error: '项目设置已失效，请重新打开。' });
        return json({ ok: true, config: config(body.instructions), restartRequired: false, restarted: false,
          ...(target !== 'A' ? { applyOnNextStart: true } : {}), warnings: [] });
      }
      const result = json({ ok: true, hasProject: true, cwd: '/fixture/' + target, config: config(target === 'A' ? 'CLASSIC-A-INSTRUCTIONS' : 'ORDINARY-' + target + '-INSTRUCTIONS'),
        defaults: config(''), warnings: [], env: { model: false, provider: true, thinking: true }, thinkingLevels: ['off', 'high'], limits: { instructions: 32768 } });
      if (hold) { const gate = deferred(); held.push({ ...gate, result }); return gate.promise; }
      return result;
    }
    if (url.pathname === '/api/session-titles') return json({ ok: true, settings: { enabled: false }, capability: { supported: false } });
    return json({ ok: true, items: [], sessions: [], files: [], providers: [], models: [], isRepo: false, capabilities: {} });
  };
  w.eval(bundle(path.join(root, 'public/app.js')).code); await tick();
  w.S.hasProject = true; w.S.cwd = '/fixture/A'; w.S.bridgeState = 'ready'; w.S.bridgeRun = 1;
  w.S.state = { model: { provider: 'CLASSIC-A-PROVIDER', id: 'CLASSIC-A-MODEL' }, thinkingLevel: 'CLASSIC-A-THINKING' };
  w.seedRuntimeSnapshot({ backendInstance: 'config-fixture', items });
  const select = name => { w.focusRuntimeById(ids[name]); };
  const button = text => [...d.querySelectorAll('#modalCard button')].find(node => node.textContent === text);
  return { w, d, errors, calls, select, button,
    hold() { hold = true; }, async release() { hold = false; held.shift()?.resolve(held[0]?.result); },
    held, failSave() { failSave = true; },
    patch(name, changes) { items = items.map(entry => entry.conversationId === ids[name] ? { ...entry, ...changes, revision: entry.revision + 1 } : entry); w.seedRuntimeSnapshot({ backendInstance: 'config-fixture', items }); },
    async close() { for (const gate of held) gate.resolve(gate.result); await tick(); dom.window.close(); },
  };
}

(async () => {
  await check('real top-bar settings reads B while Classic remains A and never displays A state/body', async () => {
    const f = await uiFixture();
    try {
      f.select('B'); await tick(); f.d.getElementById('btnProjectSettings').click(); await tick();
      equal(f.d.querySelector('#modalCard textarea')?.value, 'ORDINARY-B-INSTRUCTIONS');
      const reads = f.calls.filter(call => call.path.includes('project-config'));
      const read = reads.find(call => call.path === '/api/project-config/scoped');
      equal(read?.path, '/api/project-config/scoped'); equal(scopeHeader(read).owner, owner('B'));
      equal(scopeHeader(read).workspaceEpoch, workspace('B').workspaceEpoch);
      for (const call of reads) {
        equal(scopeHeader(call).conversationId, ids.B);
        ok(call.path === '/api/project-config/scoped' || call.path === '/api/project-config/model-options', call.path);
      }
      ok(!f.d.getElementById('modalCard').textContent.includes('CLASSIC-A-'));
      ok(f.d.getElementById('modalCard').textContent.includes('项目 B'), 'visible target identifies the selected project without exposing another project');
      ok(!f.d.getElementById('modalCard').textContent.includes('「会话 B」'), 'conversation title is not the project label');
      equal(f.w.S.cwd, '/fixture/A'); equal(f.errors, []);
    } finally { await f.close(); }
  });
  await check('opening B then selecting C before GET completes keeps captured B (not A or C)', async () => {
    const f = await uiFixture();
    try {
      f.select('B'); await tick(); f.hold(); f.d.getElementById('btnProjectSettings').click(); await tick();
      equal(f.held.length, 1); f.select('C'); await tick(); const gate = f.held.shift(); gate.resolve(gate.result); await tick();
      equal(f.d.querySelector('#modalCard textarea')?.value, 'ORDINARY-B-INSTRUCTIONS');
      equal(scopeHeader(f.calls.filter(call => call.path.includes('project-config')).at(-1)).conversationId, ids.B);
      ok(f.d.getElementById('modalCard').textContent.includes('项目 B'), 'late response uses the project label captured on open');
    } finally { await f.close(); }
  });
  await check('command settings opened for B saves B after selecting C without Classic commands or restart', async () => {
    const f = await uiFixture();
    try {
      f.select('B'); await tick(); await f.w.registeredCommands().find(command => command.id === 'app.settings').run();
      f.d.querySelector('#modalCard textarea').value = 'EDIT-B'; f.select('C'); await tick();
      const start = f.calls.length; f.button('保存').click(); await tick();
      const save = f.calls.slice(start).find(call => call.method === 'PUT'); ok(save);
      equal(save.path, '/api/project-config/scoped'); equal(scopeHeader(save).owner, owner('B'));
      equal(save.body.instructions, 'EDIT-B'); ok(!Object.hasOwn(save.body, '__expectedCwd'));
      equal(save.headers['X-Pi-Gui-Owner'], undefined);
      ok(!f.calls.slice(start).some(call => ['/api/command', '/api/restart', '/api/projects/activate'].includes(call.path)));
      equal(f.w.S.cwd, '/fixture/A');
    } finally { await f.close(); }
  });
  await check('stale B owner blocks save locally and failure keeps entered text', async () => {
    const f = await uiFixture();
    try {
      f.select('B'); await tick(); await f.w.openProjectSettings(); f.d.querySelector('#modalCard textarea').value = 'UNSAVED-B';
      f.patch('B', { owner: owner('B', 'generation-2') });
      const before = f.calls.filter(call => call.method === 'PUT').length; f.button('保存').click(); await tick();
      equal(f.calls.filter(call => call.method === 'PUT').length, before);
      equal(f.d.querySelector('#modalCard textarea')?.value, 'UNSAVED-B');
    } finally { await f.close(); }
  });
  await check('registered server refusal preserves B form and its captured target', async () => {
    const f = await uiFixture();
    try {
      f.select('B'); await tick(); await f.w.openProjectSettings(); f.d.querySelector('#modalCard textarea').value = 'PRESERVE-B';
      f.failSave(); f.button('保存').click(); await tick();
      equal(f.d.querySelector('#modalCard textarea')?.value, 'PRESERVE-B'); equal(f.button('保存').disabled, false);
      equal(scopeHeader(f.calls.findLast(call => call.method === 'PUT')).conversationId, ids.B);
    } finally { await f.close(); }
  });
  await check('ordinary and dormant settings remain available without any active Classic project', async () => {
    const f = await uiFixture();
    try {
      f.patch('B', { owner: null, lifecycle: 'dormant' }); f.select('B'); await tick();
      f.w.S.cwd = null; f.w.S.hasProject = false;
      await f.w.openProjectSettings(); equal(f.d.querySelector('#modalCard textarea')?.value, 'ORDINARY-B-INSTRUCTIONS');
      equal(scopeHeader(f.calls.filter(call => call.path.includes('project-config')).at(-1)).owner, null);
      ok(f.w.registeredCommands().find(command => command.id === 'app.settings').when());
    } finally { await f.close(); }
  });

  const mod = await import('../server/project-config.js');
  const { createOrdinarySessions } = await import('../server/ordinary-sessions.js');
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createRouter } = await import('../server/router.js');
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-config-scope-'));
  let registry, server;
  try {
    const dirs = Object.fromEntries(['A', 'B', 'C'].map(name => { const dir = path.join(world, name); fs.mkdirSync(dir); return [name, dir]; }));
    let registered = Object.values(dirs).map(value => ({ path: value })), barrier = null;
    const ordinary = createOrdinarySessions({ getProjects: () => registered, getRegistry: () => registry, resolveRoot: async cwd => cwd });
    const wsB = await ordinary.workspaceFor(dirs.B);
    registry = createRuntimeRegistry({ dataDir: path.join(world, 'registry'), resolveWorkspace: async () => wsB,
      validateWorkspace: ordinary.validate, admission: (_args, action, target) => ordinary.withResume(target, action), sharedAdmission: async () => () => true,
      factory: async (context, emit) => {
        let disposed = false;
        return { start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
          request: async () => ({ sessionId: context.sessionId || nativeIds.B }), getState: () => ({ state: 'ready' }),
          send() {}, dispose: async () => { disposed = true; }, cleanupConfirmed: () => disposed };
      },
    });
    const opened = await registry.openProjectSession({ workspace: wsB, sessionId: nativeIds.B }); await tick();
    let classicCwd = dirs.A, restarts = 0;
    const runtime = { getCurrentCwd: () => classicCwd };
    const withWorkspace = async (identity, action) => ordinary.withWorkspace(identity, async ws => {
      if (barrier) { const captured = barrier; barrier = null; captured.enter.resolve(); await captured.release.promise; }
      return action(ws);
    });
    const pc = mod.createProjectConfig({ runtime, env: {}, restartPi: () => restarts++,
      withScopedProject: mod.createProjectConfigScope?.({ getRegistry: () => registry, withWorkspace }) });
    pc.write(config('CLASSIC-A-PRIVATE'));
    const bConfig = mod.createProjectConfig({ runtime: { getCurrentCwd: () => dirs.B }, env: {} }); bConfig.write(config('ORDINARY-B-PRIVATE'));
    const oldA = fs.readFileSync(mod.configPath(dirs.A));
    const legacyOwner = { backendInstance: 'classic-fixture', workspaceGeneration: 1, bridgeRun: 1, sessionId: randomUUID() };
    const auth = { denyLocalHost: req => req.headers.host === `127.0.0.1:${server.address().port}` ? null : { code: 403 },
      denyRequest: req => req.headers.authorization === 'Bearer fixture-token' ? null : { code: 401 } };
    const route = createRouter({ auth, projectConfig: pc, requireLegacyScope: () => true,
      legacyScope: () => legacyOwner, rpc: { getState: () => ({}) }, sse: { subscribe() {} }, projects: { handle() {} } });
    server = http.createServer((req, res) => Promise.resolve().then(() => route(req, res)).catch(() => { res.writeHead(500); res.end('{"ok":false}'); }));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port;
    const scope = () => ({ conversationId: opened.conversationId, workspaceId: wsB.workspaceId, workspaceEpoch: wsB.workspaceEpoch,
      owner: registry.getOwner(opened.conversationId) });
    const request = async ({ target = scope(), method = 'GET', body, route = '/api/project-config/scoped', headers = {} } = {}) => {
      const response = await fetch(url + route, { method, headers: { Authorization: 'Bearer fixture-token',
        ...(target !== undefined ? { 'X-Pi-Gui-Project-Scope': JSON.stringify(target) } : {}), ...headers },
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() };
    };
    await check('authenticated scoped API reads B instead of A and discloses no A instructions', async () => {
      const read = await request(); equal(read.status, 200); equal(read.body.config.instructions, 'ORDINARY-B-PRIVATE');
      equal(read.body.cwd, dirs.B); ok(!JSON.stringify(read.body).includes('CLASSIC-A-PRIVATE'));
    });
    await check('scoped API atomically merges only B, strips secrets and never restarts Classic', async () => {
      const result = await request({ method: 'PUT', body: { instructions: 'NEW-B', ignore: ['dist'], apiKey: 'fixture-secret',
        projectPath: dirs.A, absolutePath: dirs.A, __expectedCwd: dirs.A, model: { provider: 'fixture', id: 'model', apiKey: 'nested-secret' } } });
      equal(result.status, 200); equal(result.body.ok, true); equal(result.body.applyOnNextStart, true); equal(result.body.restarted, false);
      equal(JSON.parse(fs.readFileSync(mod.configPath(dirs.B))).instructions, 'NEW-B'); equal(fs.readFileSync(mod.configPath(dirs.A)), oldA);
      ok(!fs.readFileSync(mod.configPath(dirs.B), 'utf8').includes('secret')); equal(restarts, 0); equal(classicCwd, dirs.A);
      ok(!fs.existsSync(mod.instructionsPath(dirs.B)), 'ordinary instructions remain in its private launch carrier');
      equal(fs.readdirSync(mod.projectDir(dirs.B)).filter(name => name.endsWith('.tmp')).length, 0);
    });
    await check('scope header is mandatory, exact and invalid scopes cannot fall back to Classic', async () => {
      for (const target of [null, {}, { ...scope(), workspaceEpoch: 'old-epoch' }, { ...scope(), owner: { ...scope().owner, runtimeGeneration: 'old-generation' } },
        { ...scope(), owner: null }, { ...scope(), path: dirs.A }]) {
        const result = await request({ target, method: 'PUT', body: { instructions: 'MUST-NOT-WRITE' } });
        equal(result.status, 409); equal(result.body.ok, false); ok(!JSON.stringify(result.body).includes('CLASSIC-A-PRIVATE'));
      }
      equal(fs.readFileSync(mod.configPath(dirs.A)), oldA);
    });
    await check('owner changed during awaited workspace proof is rejected before config write', async () => {
      const captured = scope(); barrier = { enter: deferred(), release: deferred() }; const gate = barrier;
      const pending = request({ target: captured, method: 'PUT', body: { instructions: 'STALE-WRITE' } });
      const entered = await Promise.race([gate.enter.promise.then(() => true), pending.then(() => false)]);
      if (!entered) { equal(entered, true, 'scoped authority must await the existing workspace proof'); return; }
      try { await registry.restart(captured.owner); await tick(); } finally { gate.release.resolve(); }
      const result = await pending; equal(result.status, 409);
      equal(JSON.parse(fs.readFileSync(mod.configPath(dirs.B))).instructions, 'NEW-B');
    });
    await check('unregistered and replaced workspace epochs reject reads and writes', async () => {
      const captured = scope(); registered = registered.filter(p => p.path !== dirs.B);
      try { equal((await request()).status, 409); equal((await request({ method: 'PUT', body: { instructions: 'REVOKED' } })).status, 409); }
      finally { registered.push({ path: dirs.B }); }
      fs.renameSync(dirs.B, dirs.B + '-original'); fs.mkdirSync(dirs.B);
      try { equal((await request({ target: captured })).status, 409); equal((await request({ target: captured, method: 'PUT', body: {} })).status, 409);
        ok(!fs.existsSync(mod.configPath(dirs.B))); }
      finally { fs.rmdirSync(dirs.B); fs.renameSync(dirs.B + '-original', dirs.B); }
    });
    await check('dormant registered conversation can edit project preferences without starting Pi', async () => {
      await registry.close(registry.getOwner(opened.conversationId)); const captured = scope(); equal(captured.owner, null);
      const result = await request({ target: captured, method: 'PUT', body: { ignore: ['dormant'] } });
      equal(result.status, 200); equal(result.body.ok, true); equal(registry.liveCount(), 0);
      equal(JSON.parse(fs.readFileSync(mod.configPath(dirs.B))).ignore, ['dormant']);
    });
    await check('scoped validity, corruption warnings and failed publication preserve the last valid file', async () => {
      equal((await request({ method: 'PUT', body: '[]' })).status, 400);
      equal((await request({ method: 'PUT', body: '{broken' })).status, 400);
      const file = mod.configPath(dirs.B); fs.writeFileSync(file, '{fixture-corruption');
      const read = await request(); equal(read.status, 200); ok(read.body.warnings.length > 0);
      equal(fs.readFileSync(file, 'utf8'), '{fixture-corruption');
      await request({ method: 'PUT', body: { instructions: 'VALID-B' } }); const before = fs.readFileSync(file);
      // Refuse the actual native writer, rather than monkeypatching a Node rename
      // that secure publication no longer uses. Only this TEMP fixture is changed.
      const mode = fs.statSync(file).mode; fs.chmodSync(file, 0o444);
      try { const result = await request({ method: 'PUT', body: { instructions: 'FAILED-B' } }); equal(result.status, 500); equal(result.body.ok, false); }
      finally { fs.chmodSync(file, mode); }
      equal(fs.readFileSync(file), before); equal(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.tmp')).length, 0);
    });
    await check('legacy Classic route retains owner gate, expected cwd and restart behavior', async () => {
      const classicHeaders = { 'X-Pi-Gui-Owner': JSON.stringify(legacyOwner) };
      equal((await request({ route: '/api/project-config', method: 'PUT', body: { thinking: 'high' } })).status, 409);
      const stale = await request({ route: '/api/project-config', method: 'PUT', headers: classicHeaders, body: { thinking: 'high', __expectedCwd: dirs.C } }); equal(stale.status, 409);
      const saved = await request({ route: '/api/project-config', method: 'PUT', headers: classicHeaders, body: { thinking: 'high', __expectedCwd: dirs.A } });
      equal(saved.status, 200); equal(saved.body.ok, true); equal(saved.body.restarted, true); equal(restarts, 1);
      equal(JSON.parse(fs.readFileSync(mod.configPath(dirs.A))).thinking, 'high');
    });
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await registry?.dispose(); fs.rmSync(world, { recursive: true, force: true, maxRetries: 3 });
  }
  console.log(`\nproject-config-scope: ${cases}/${cases + failed} cases, ${assertions} assertions, ${failed} failed, 0 skipped`);
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
