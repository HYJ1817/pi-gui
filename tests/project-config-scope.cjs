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
  let edit = {}, saveResult = null;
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
        if (saveResult) return json(saveResult);
        if (failSave) return json({ ok: false, code: 'stale_runtime', error: '项目设置已失效，请重新打开。' });
        return json({ ok: true, config: config(body.instructions), restartRequired: false, restarted: false,
          ...(target !== 'A' ? { applyOnNextStart: true } : {}), warnings: [] });
      }
      const result = json({ ok: true, hasProject: true, cwd: '/fixture/' + target, config: config(target === 'A' ? 'CLASSIC-A-INSTRUCTIONS' : 'ORDINARY-' + target + '-INSTRUCTIONS'),
        defaults: config(''), revision: 'first', warnings: [], env: { model: false, provider: true, thinking: true },
        thinkingLevels: ['off', 'high'], limits: { instructions: 32768 }, ...edit });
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
    disk(next) { edit = next; }, respond(next) { saveResult = next; },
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

  await check('conflict keeps draft, preview is read-only, adoption replaces the entire form and revision together', async () => {
    const f = await uiFixture();
    try {
      const puts = () => f.calls.filter(call => call.method === 'PUT');
      const input = () => f.d.querySelector('#modalCard textarea:not([readonly])');
      const press = async text => { const button = f.button(text); ok(button, text); button.click(); await tick(); };
      const latest = { ...config('EXTERNAL-B'), model: { provider: 'gone', id: 'primary' },
        fallback: { enabled: true, chain: [{ providerId: 'p', modelId: 'b' }, { providerId: 'q', modelId: 'a' }] },
        ignore: ['one', 'two'], commands: [{ name: 'Test', command: 'npm test' }] };
      f.select('B'); await tick(); await f.w.openProjectSettings();
      input().value = 'DRAFT-C';
      f.disk({ revision: 'second', config: latest });
      f.respond({ ok: false, code: 'project_config_changed' });
      await press('保存'); equal(puts()[0].body.expectedRevision, 'first');
      equal(input().value, 'DRAFT-C'); ok(f.d.querySelector('#modalCard [role=alert]'));
      await press('查看最新设置');
      ok(f.d.querySelector('#modalCard textarea[readonly]').value.includes('EXTERNAL-B'));
      await press('返回草稿'); equal(input().value, 'DRAFT-C');
      await press('保存'); equal(puts().length, 1);
      f.select('C'); await tick(); await press('查看最新设置');
      equal(scopeHeader(f.calls.findLast(call => call.path.endsWith('/scoped'))).conversationId, ids.B);
      await press('按最新版重新编辑'); equal(puts().length, 1); equal(input().value, 'EXTERNAL-B');
      ok(f.d.querySelector('#modalCard textarea[readonly]').value.includes('DRAFT-C'));
      input().value = 'NEW-EDIT'; await press('保存');
      const retry = puts()[1]; equal(retry.body.expectedRevision, 'second');
      for (const key of ['model', 'fallback', 'thinking', 'ignore', 'commands']) equal(retry.body[key], latest[key], key);
      equal(scopeHeader(retry).conversationId, ids.B); equal(input().value, 'NEW-EDIT');
      ok(f.d.querySelector('#modalCard [role=alert]')); equal(f.errors, []);
    } finally { await f.close(); }
  });
  for (const kind of ['Classic', 'Runtime']) await check(kind + ' preserves unedited multiline fields by row after editing another command', async () => {
    const f = await uiFixture();
    try {
      if (kind === 'Runtime') { f.select('B'); await tick(); }
      const source = { ...config('one\r\ntwo'), ignore: ['dist\r\ncache', 'other'], commands: [
        { name: 'remove', command: 'echo remove' }, { name: 'old\r\nname', command: 'echo A\r\necho B' },
        { name: 'unchanged', command: 'echo C\necho D' },
      ] };
      f.disk({ config: source }); await f.w.openProjectSettings();
      const rows = f.d.querySelectorAll('#modalCard .cfg-cmd');
      rows[0].querySelector('button').click();
      rows[1].querySelector('.cfg-cmd-name').value = 'new';
      f.button('添加一条').click();
      const added = f.d.querySelector('#modalCard .cfg-cmd:last-child');
      added.querySelector('.cfg-cmd-name').value = 'added';
      added.querySelector('.cfg-cmd-text').value = 'echo E\necho F';
      f.button('保存').click(); await tick();
      const put = f.calls.findLast(call => call.method === 'PUT').body;
      equal(put.commands, [{ name: 'new', command: source.commands[1].command }, source.commands[2],
        { name: 'added', command: 'echo E\necho F' }]);
      equal(put.instructions, source.instructions); equal(put.ignore, source.ignore); equal(f.errors, []);
    } finally { await f.close(); }
  });
  await check('incomplete command rows stay editable and cannot silently delete an existing command during repair', async () => {
    const f = await uiFixture();
    try {
      f.disk({ instructionsMissing: true, config: { ...config('recover'), commands: [{ name: 'test', command: 'echo example' }] } });
      await f.w.openProjectSettings();
      const style = f.d.createElement('style');
      style.textContent = fs.readFileSync(path.join(root, 'public/styles.css'), 'utf8');
      f.d.head.append(style);
      const boxes = [...f.d.querySelectorAll('#modalCard textarea')];
      equal(boxes.map(box => f.w.getComputedStyle(box).resize), ['none', 'none', 'none', 'none']);
      const name = f.d.querySelector('.cfg-cmd-name'), command = f.d.querySelector('.cfg-cmd-text');
      const save = () => f.button('修复并保存').click();
      for (const missing of [command, name]) {
        name.value = 'test'; command.value = 'echo example'; missing.value = '  ';
        save(); await tick();
        equal(f.calls.filter(call => call.method === 'PUT').length, 0);
        ok(f.d.querySelector('#modalCard [role=alert]').textContent.includes('命令'));
        ok(f.d.activeElement === missing); ok(!f.button('修复并保存').disabled);
      }
      name.value = 'renamed'; save(); await tick();
      equal(f.calls.findLast(call => call.method === 'PUT').body.commands, [{ name: 'renamed', command: 'echo example' }]);
      equal(f.errors, []);
    } finally { await f.close(); }
  });
  await check('an incomplete save receipt requires checking the latest settings before another write', async () => {
    const f = await uiFixture();
    try {
      await f.w.openProjectSettings();
      f.d.querySelector('#modalCard textarea').value = 'keep'; f.respond({});
      f.button('保存').click(); await tick();
      ok(f.button('查看最新设置')); ok(f.button('保存').disabled);
      equal(f.d.querySelector('#modalCard textarea').value, 'keep');
      f.button('保存').click(); await tick();
      equal(f.calls.filter(call => call.method === 'PUT').length, 1); equal(f.errors, []);
    } finally { await f.close(); }
  });
  await check('uncertain save never replays, unverified reads cannot replace the draft and late reads lose modal ownership', async () => {
    const f = await uiFixture();
    try {
      f.select('B'); await tick(); await f.w.openProjectSettings();
      f.d.querySelector('#modalCard textarea').value = 'CHECK ME'; f.respond({ ok: false, network: true });
      f.button('保存').click(); await tick(); ok(f.button('保存').disabled);
      f.disk({ revision: null }); f.button('查看最新设置').click(); await tick();
      ok(!f.button('按最新版重新编辑')); equal(f.d.querySelector('#modalCard textarea').value, 'CHECK ME');
      f.disk({ revision: 'second', config: config('LATE') }); f.hold();
      f.button('查看最新设置').click(); await tick(); const gate = f.held.shift();
      f.button('取消').click(); await tick(); f.w.openModal(node => { node.textContent = 'new dialog'; });
      gate.resolve(gate.result); await tick(); equal(f.d.getElementById('modalCard').textContent, 'new dialog');
      equal(f.calls.filter(call => call.method === 'PUT').length, 1); equal(f.errors, []);
    } finally { await f.close(); }
  });
  for (const endpoint of ['classic', 'runtime']) await check(endpoint + ' stalled save releases the dialog and keeps the draft for review without replay', async () => {
    const f = await uiFixture();
    try {
      if (endpoint === 'runtime') { f.select('B'); await tick(); }
      await f.w.openProjectSettings();
      const input = f.d.querySelector('#modalCard textarea');
      input.value = 'WAITING FOR RECEIPT';
      const deadline = new f.w.AbortController();
      f.w.AbortSignal.timeout = () => deadline.signal;
      let requests = 0;
      const fetch = f.w.fetch;
      f.w.fetch = (url, options) => {
        if (options?.method !== 'PUT') return fetch(url, options);
        requests++;
        return { ok: true, status: 200, json: () => new Promise((_, reject) => {
          options.signal?.addEventListener('abort', () => reject(new f.w.DOMException('timeout', 'TimeoutError')), { once: true });
        }) };
      };
      const card = f.d.getElementById('modalCard');
      f.button('保存').click(); await tick();
      equal(card.getAttribute('aria-busy'), 'true'); ok(f.button('取消').disabled);
      deadline.abort(); await tick();
      equal(card.getAttribute('aria-busy'), null); equal(input.value, 'WAITING FOR RECEIPT');
      ok(f.button('查看最新设置')); ok(f.button('保存').disabled); ok(!f.button('取消').disabled);
      equal(requests, 1); equal(f.errors, []);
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
    let classicCwd = dirs.A, restarts = 0, generation = 1, sessionEpoch = 1, refuseRestart = false;
    const runtime = { getCurrentCwd: () => classicCwd, getWorkspaceGeneration: () => generation };
    const withWorkspace = async (identity, action) => ordinary.withWorkspace(identity, async ws => {
      if (barrier) { const captured = barrier; barrier = null; captured.enter.resolve(); await captured.release.promise; }
      return action(ws);
    });
    const pc = mod.createProjectConfig({ runtime, env: {}, getClassicScope: () => ({ sessionEpoch }),
      restartPi: async () => { restarts++; if (refuseRestart) throw Error('编辑事务进行中'); },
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
      const result = await request({ method: 'PUT', body: { expectedRevision: (await request()).body.revision, instructions: 'NEW-B', ignore: ['dist'], apiKey: 'fixture-secret',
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
      const captured = scope(), expectedRevision = (await request()).body.revision;
      barrier = { enter: deferred(), release: deferred() }; const gate = barrier;
      const pending = request({ target: captured, method: 'PUT', body: { expectedRevision, instructions: 'STALE-WRITE' } });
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
      const result = await request({ target: captured, method: 'PUT', body: { expectedRevision: (await request()).body.revision, ignore: ['dormant'] } });
      equal(result.status, 200); equal(result.body.ok, true); equal(registry.liveCount(), 0);
      equal(JSON.parse(fs.readFileSync(mod.configPath(dirs.B))).ignore, ['dormant']);
    });
    await check('scoped validity, corruption warnings and failed publication preserve the last valid file', async () => {
      equal((await request({ method: 'PUT', body: '[]' })).status, 400);
      equal((await request({ method: 'PUT', body: '{broken' })).status, 400);
      const file = mod.configPath(dirs.B); fs.writeFileSync(file, '{fixture-corruption');
      const read = await request(); equal(read.status, 200); ok(read.body.warnings.length > 0);
      equal(fs.readFileSync(file, 'utf8'), '{fixture-corruption');
      equal((await request({ method: 'PUT', body: { expectedRevision: read.body.revision, instructions: 'VALID-B' } })).status, 200);
      const before = fs.readFileSync(file), expectedRevision = (await request()).body.revision;
      // Refuse the actual native writer, rather than monkeypatching a Node rename
      // that secure publication no longer uses. Only this TEMP fixture is changed.
      const mode = fs.statSync(file).mode; fs.chmodSync(file, 0o444);
      try { const result = await request({ method: 'PUT', body: { expectedRevision, instructions: 'FAILED-B' } }); equal(result.status, 500); equal(result.body.ok, false); }
      finally { fs.chmodSync(file, mode); }
      equal(fs.readFileSync(file), before); equal(fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.tmp')).length, 0);
    });
    await check('legacy Classic route retains owner gate, expected cwd and restart behavior', async () => {
      const classicHeaders = { 'X-Pi-Gui-Owner': JSON.stringify(legacyOwner) };
      equal((await request({ route: '/api/project-config', method: 'PUT', body: { thinking: 'high' } })).status, 409);
      const stale = await request({ route: '/api/project-config', method: 'PUT', headers: classicHeaders, body: { thinking: 'high', __expectedCwd: dirs.C } }); equal(stale.status, 409);
      const expectedRevision = (await request({ route: '/api/project-config', headers: classicHeaders })).body.revision;
      const saved = await request({ route: '/api/project-config', method: 'PUT', headers: classicHeaders, body: { expectedRevision, thinking: 'high', __expectedCwd: dirs.A } });
      equal(saved.status, 200); equal(saved.body.ok, true); equal(saved.body.restarted, true); equal(restarts, 1);
      equal(JSON.parse(fs.readFileSync(mod.configPath(dirs.A))).thinking, 'high');
    });
    for (const [kind, dir, endpoint] of [
      ['Classic', dirs.A, { route: '/api/project-config', headers: { 'X-Pi-Gui-Owner': JSON.stringify(legacyOwner) } }],
      ['Runtime', dirs.B, {}],
    ]) {
      const file = mod.configPath(dir), generated = mod.instructionsPath(dir);
      const open = async () => (await request(endpoint)).body;
      const submit = (draft, patch) => request({ ...endpoint, method: 'PUT', body: {
        ...draft.config, expectedRevision: draft.revision, ...patch,
      } });
      await check(kind + ' checks missing, deleted and replaced files, including an old client with no revision', async () => {
        fs.unlinkSync(file);
        const empty = await open(); equal(empty.exists, false); ok(empty.revision);
        fs.writeFileSync(file, JSON.stringify(config('B')));
        const conflict = async draft => {
          const r = await submit(draft, { thinking: 'high' });
          equal([r.status, r.body.code], [409, 'project_config_changed']);
        };
        await conflict(empty);
        const old = await open(); await conflict({ ...old, revision: undefined });
        fs.renameSync(file, file + '.original'); await conflict(old); ok(!fs.existsSync(file));
        fs.copyFileSync(file + '.original', file); await conflict(old);
        equal(fs.readFileSync(file), fs.readFileSync(file + '.original'));
        const current = await open(); ok(current.revision !== old.revision);
        fs.writeFileSync(file, JSON.stringify(config('D')));
        await conflict(current); equal((await open()).config.instructions, 'D');
      });
      await check(kind + ' skips unchanged settings, preserves ordered fallback and empty model, supports explicit reset and repair', async () => {
        const chain = [{ providerId: 'one', modelId: 'first' }, { providerId: 'two', modelId: 'second' }];
        const original = { ...config('A\r\nB'), fallback: { enabled: true, chain } };
        fs.writeFileSync(file, JSON.stringify(original));
        const initial = await open(), count = restarts;
        equal((await submit(initial)).body.unchanged, true);
        equal((await open()).revision, initial.revision); equal(restarts, count);
        equal((await submit(initial, { thinking: 'high' })).body.ok, true);
        equal(JSON.parse(fs.readFileSync(file)), { ...original, thinking: 'high' });
        fs.unlinkSync(file);
        const missing = await open(); equal((await submit(missing)).body.unchanged, true); ok(!fs.existsSync(file));
        equal((await submit(missing, { saveIntent: 'reset' })).body.ok, true);
        equal(JSON.parse(fs.readFileSync(file)), config(''));
        fs.writeFileSync(file, '{bad'); const broken = await open(); ok(broken.warnings.length);
        equal((await submit(broken)).body.unchanged, true); equal(fs.readFileSync(file, 'utf8'), '{bad');
        equal((await submit(broken, { saveIntent: 'repair' })).body.ok, true);
        equal(JSON.parse(fs.readFileSync(file)), config(''));
      });
      if (kind === 'Classic') {
        await check('same directory cannot reuse a form after a workspace or session change, or swap it between entry points', async () => {
          const old = await open(); generation++;
          equal((await submit(old, { instructions: 'OLD' })).body.code, 'project_config_changed');
          const current = await open(); sessionEpoch++;
          equal((await submit(current, { instructions: 'OLD' })).body.code, 'project_config_changed');
          classicCwd = dirs.B;
          try {
            const other = await request(), same = await open(); equal(same.cwd, other.body.cwd);
            equal((await submit(other.body, { instructions: 'SWAP' })).body.code, 'project_config_changed');
            const swapped = await request({ method: 'PUT', body: { expectedRevision: same.revision, thinking: 'high' } });
            equal(swapped.body.code, 'project_config_changed');
          } finally { classicCwd = dirs.A; }
        });
        await check('Classic can explicitly rebuild missing generated instructions and reports a rejected restart separately', async () => {
          fs.writeFileSync(file, JSON.stringify(config('Repair')));
          fs.rmSync(generated, { force: true });
          const draft = await open(), count = restarts;
          equal(draft.instructionsMissing, true);
          equal((await submit(draft)).body.unchanged, true); ok(!fs.existsSync(generated));
          refuseRestart = true;
          try {
            const repaired = await submit(draft, { saveIntent: 'repair' });
            equal([repaired.status, repaired.body.ok, repaired.body.restarted, repaired.body.applicationPending], [200, true, false, true]);
            equal(fs.readFileSync(generated, 'utf8'), 'Repair'); equal(restarts, count + 1);
            equal((await open()).revision, draft.revision, 'repair of derived instructions must not rewrite config');
            const saved = await submit(draft, { thinking: 'high' });
            equal([saved.status, saved.body.restarted, saved.body.applicationPending], [200, false, true]);
            equal((await open()).config.thinking, 'high'); equal(restarts, count + 2);
          } finally { refuseRestart = false; }
        });
        for (const race of [false, true]) await check('Classic untouched repair uses the original multiline settings, concurrent creation: ' + race, async () => {
          const f = await uiFixture();
          try {
            const command = race ? 'echo one\necho two' : 'echo one\r\necho two';
            const source = { ...config('source'), commands: [{ name: 'demo', command }] };
            const bytes = JSON.stringify(source, null, 2);
            fs.writeFileSync(file, bytes); fs.rmSync(generated, { force: true });
            const draft = await open(), before = restarts;
            equal(draft.warnings, []); equal(draft.instructionsMissing, true);
            f.w.S.cwd = draft.cwd; f.disk(draft); await f.w.openProjectSettings();
            if (race) fs.writeFileSync(generated, 'external');
            f.button('修复并保存').click(); await tick();
            const put = f.calls.findLast(call => call.method === 'PUT');
            const result = await request({ ...endpoint, method: 'PUT', body: put.body });
            equal([result.status, result.body.code, fs.readFileSync(generated, 'utf8'), restarts - before],
              race ? [409, 'project_config_changed', 'external', 0] : [200, undefined, 'source', 1]);
            equal(fs.readFileSync(file, 'utf8'), bytes); equal((await open()).revision, draft.revision);
            equal(put.body, { __expectedCwd: draft.cwd, expectedRevision: draft.revision, saveIntent: 'repair' });
            equal(f.errors, []);
          } finally { await f.close(); }
        });
        await check('Classic repair checks config bytes in the same transaction before publishing old instructions', async () => {
          const { Socket } = require('node:net');
          fs.writeFileSync(file, JSON.stringify(config('A'))); fs.rmSync(generated, { force: true });
          const draft = await open(), beforeRestarts = restarts, original = Socket.prototype.write;
          let changed = false;
          Socket.prototype.write = function (chunk, ...args) {
            try {
              const request = JSON.parse(String(chunk)).request;
              if (!changed && request?.op === 'capture' && request.path === '.pi-gui/instructions.generated.md') {
                changed = true; fs.writeFileSync(file, JSON.stringify(config('B')));
              }
            } catch {}
            return original.call(this, chunk, ...args);
          };
          let result;
          try { result = await submit(draft, { saveIntent: 'repair' }); }
          finally { Socket.prototype.write = original; }
          equal([changed, result.status, result.body.code, JSON.parse(fs.readFileSync(file, 'utf8')).instructions,
            fs.existsSync(generated), restarts - beforeRestarts], [true, 409, 'project_config_changed', 'B', false, 0]);
        });
        await check('Classic repair refuses a file created after open, including matching bytes after config changes', async () => {
          const { Socket } = require('node:net');
          const beforeRestarts = restarts; fs.writeFileSync(file, JSON.stringify(config('A'))); fs.rmSync(generated, { force: true });
          const first = await open(); fs.writeFileSync(generated, 'external wrong prompt');
          const appeared = await submit(first, { saveIntent: 'repair' });
          equal([appeared.status, appeared.body.code, fs.readFileSync(generated, 'utf8'), restarts - beforeRestarts],
            [409, 'project_config_changed', 'external wrong prompt', 0]);
          fs.rmSync(generated); const second = await open(); let changed = false; const original = Socket.prototype.write;
          Socket.prototype.write = function (chunk, ...args) {
            try { const request = JSON.parse(String(chunk)).request;
              if (!changed && request?.op === 'read' && request.path === '.pi-gui/instructions.generated.md') {
                changed = true; fs.writeFileSync(file, JSON.stringify(config('B'))); fs.writeFileSync(generated, 'A');
              }
            } catch {}
            return original.call(this, chunk, ...args);
          };
          let raced; try { raced = await submit(second, { saveIntent: 'repair' }); } finally { Socket.prototype.write = original; }
          equal([changed, raced.status, raced.body.code, JSON.parse(fs.readFileSync(file, 'utf8')).instructions,
            fs.readFileSync(generated, 'utf8'), restarts - beforeRestarts], [true, 409, 'project_config_changed', 'B', 'A', 0]);
        });
        for (const contents of ['A', 'external']) await check('Classic repair preserves a file appearing at the last read: ' + contents, async () => {
          const { Socket } = require('node:net');
          fs.writeFileSync(file, JSON.stringify(config('A'))); fs.rmSync(generated, { force: true });
          const draft = await open(), beforeRestarts = restarts, original = Socket.prototype.write;
          let created = false, writes = 0;
          Socket.prototype.write = function (chunk, ...args) {
            let request; try { request = JSON.parse(String(chunk)).request; } catch {}
            if (!created && request?.op === 'read' && request.path === '.pi-gui/instructions.generated.md') {
              fs.writeFileSync(generated, contents); created = true;
            }
            if (['mutate', 'write'].includes(request?.op)) writes++;
            return original.call(this, chunk, ...args);
          };
          let result;
          try { result = await submit(draft, { saveIntent: 'repair' }); }
          finally { Socket.prototype.write = original; }
          equal([created, writes, result.status, result.body.code, fs.readFileSync(generated, 'utf8'), restarts - beforeRestarts],
            [true, 0, 409, 'project_config_changed', contents, 0]);
        });
        await check('Classic repair checks the source and still-missing target at final dispatch', async () => {
          const { Socket } = require('node:net');
          fs.writeFileSync(file, JSON.stringify(config('A'))); fs.rmSync(generated, { force: true });
          const draft = await open(), beforeRestarts = restarts;
          const original = Socket.prototype.write; let created = false, raced = false;
          Socket.prototype.write = function (chunk, ...args) {
            try {
              const frame = JSON.parse(String(chunk)), request = frame.request;
              if (!created && request?.op === 'mutate') {
                created = true; fs.writeFileSync(generated, 'A');
                raced = true; fs.writeFileSync(file, JSON.stringify(config('B')));
              }
            } catch {}
            return original.call(this, chunk, ...args);
          };
          let result;
          try { result = await submit(draft, { saveIntent: 'repair' }); }
          finally { Socket.prototype.write = original; }
          equal([created, raced, result.status, result.body.code, JSON.parse(fs.readFileSync(file, 'utf8')).instructions,
            fs.readFileSync(generated, 'utf8'), restarts - beforeRestarts],
            [true, true, 409, 'project_config_changed', 'B', 'A', 0]);
        });
        await check('Classic repair with a lost native commit acknowledgement stays unknown and never replays', async () => {
          const { Socket } = require('node:net');
          fs.writeFileSync(file, JSON.stringify(config('A'))); fs.rmSync(generated, { force: true });
          const draft = await open(), beforeRestarts = restarts, originalWrite = Socket.prototype.write, originalEmit = Socket.prototype.emit;
          let requestId = null, intercepted = false;
          Socket.prototype.write = function (chunk, ...args) {
            try { const frame = JSON.parse(String(chunk)); if (frame.request?.op === 'mutate') requestId = frame.id; } catch {}
            return originalWrite.call(this, chunk, ...args);
          };
          Socket.prototype.emit = function (event, ...args) {
            if (event === 'data' && requestId && args[0]) {
              let frame; try { frame = JSON.parse(String(args[0])); } catch {}
              if (frame?.id === requestId && frame.response) {
                requestId = null; intercepted = true; sessionEpoch++;
                args[0] = Buffer.from(JSON.stringify({ version: 1, id: frame.id, response: { ok: false, code: 'secure_files_commit_unknown', commitState: 'unknown', stage: 'post_commit' } }) + '\n');
              }
            }
            return originalEmit.call(this, event, ...args);
          };
          let result;
          try { result = await submit(draft, { saveIntent: 'repair' }); }
          finally { Socket.prototype.write = originalWrite; Socket.prototype.emit = originalEmit; }
          equal([intercepted, result.status, result.body.code, result.body.commitState, fs.readFileSync(generated, 'utf8'), restarts - beforeRestarts],
            [true, 409, 'secure_files_commit_unknown', 'unknown', 'A', 0]);
        });
        await check('Classic reports a committed config as saved when its session changes before restart', async () => {
          const { Socket } = require('node:net');
          fs.writeFileSync(file, JSON.stringify(config('A'))); fs.writeFileSync(generated, 'A');
          const draft = await open(), beforeRestarts = restarts;
          const originalWrite = Socket.prototype.write, originalEmit = Socket.prototype.emit;
          let requestId = null, committed = false;
          Socket.prototype.write = function (chunk, ...args) {
            try { const frame = JSON.parse(String(chunk)); if (frame.request?.op === 'write' && frame.request.path === '.pi-gui/config.json') requestId = frame.id; } catch {}
            return originalWrite.call(this, chunk, ...args);
          };
          Socket.prototype.emit = function (event, ...args) {
            if (event === 'data' && requestId && args[0]) {
              let frame; try { frame = JSON.parse(String(args[0])); } catch {}
              if (frame?.id === requestId && frame.response?.ok === true) {
                requestId = null; committed = true; sessionEpoch++;
              }
            }
            return originalEmit.call(this, event, ...args);
          };
          let result;
          try { result = await submit(draft, { thinking: 'high' }); }
          finally { Socket.prototype.write = originalWrite; Socket.prototype.emit = originalEmit; }
          equal([committed, result.status, result.body.ok, result.body.config.thinking, result.body.applicationPending,
            result.body.restarted, JSON.parse(fs.readFileSync(file, 'utf8')).thinking, restarts - beforeRestarts],
            [true, 200, true, 'high', true, false, 'high', 0]);
        });
        await check('Classic repair refuses an occupied target and failed instruction sync never restarts Pi', async () => {
          const beforeRestarts = restarts;
          fs.writeFileSync(file, JSON.stringify(config('A'))); fs.rmSync(generated, { force: true });
          let draft = await open(); fs.mkdirSync(generated);
          const repair = await submit(draft, { saveIntent: 'repair' });
          equal([repair.status, repair.body.ok, fs.lstatSync(generated).isDirectory(), restarts - beforeRestarts], [500, false, true, 0]);
          fs.rmSync(generated, { recursive: true }); fs.writeFileSync(generated, 'A');
          draft = await open(); fs.rmSync(generated); fs.mkdirSync(generated);
          const update = await submit(draft, { thinking: 'high' });
          equal([update.status, update.body.ok, update.body.applicationPending, update.body.restarted,
            JSON.parse(fs.readFileSync(file, 'utf8')).thinking, restarts - beforeRestarts], [200, true, true, false, 'high', 0]);
          fs.rmSync(generated, { recursive: true }); fs.writeFileSync(generated, 'A');
        });
      }
      await check(kind + ' rejects the open form after a same-length external edit without syncing or restarting', async () => {
        fs.writeFileSync(file, JSON.stringify(config('A')));
        fs.writeFileSync(generated, 'previous');
        const draft = await open(), count = restarts;
        equal(draft.config.instructions, 'A');
        fs.writeFileSync(file, JSON.stringify(config('B')));
        const result = await submit(draft, { thinking: 'high' });
        equal([result.status, JSON.parse(fs.readFileSync(file)).instructions, fs.readFileSync(generated, 'utf8'), restarts - count],
          [409, 'B', 'previous', 0]);
        equal(result.body.code, 'project_config_changed');
        equal((await submit(draft, { instructions: 'C' })).status, 409);
        const latest = await open(); equal(latest.config.instructions, 'B');
        equal((await submit(latest, { thinking: 'high' })).status, 200);
        equal(JSON.parse(fs.readFileSync(file)), { ...config('B'), thinking: 'high' });
      });
    }
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await registry?.dispose(); fs.rmSync(world, { recursive: true, force: true, maxRetries: 3 });
  }
  console.log(`\nproject-config-scope: ${cases}/${cases + failed} cases, ${assertions} assertions, ${failed} failed, 0 skipped`);
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
