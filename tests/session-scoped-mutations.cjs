/* Registered-project archive/delete: real Router + Sessions + production menus.
 * Native fixture shape was checked against Pi session-manager.newSession() and
 * appendMessage(): v3 header, UUID, nested message, parentId and timestamps.
 * All writes stay in os.tmpdir(); no Pi, model, external network or dependencies.
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { test, after } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const code = bundle(path.join(root, 'public/sessions.js')).code;
const modules = Promise.all([import('../server/sessions.js'), import('../server/router.js'), import('../server/auth.js')]);
let cases = 0, passed = 0, failed = 0, assertions = 0;
function ok(value, label) { assertions++; assert.ok(value, label); }
function equal(actual, expected, label) { assertions++; assert.deepEqual(actual, expected, label); }
function scenario(name, body) {
  test(name, async () => {
    cases++;
    try { await body(); passed++; } catch (error) { failed++; throw error; }
  });
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const pendingRequests = new Set();
async function settle() {
  for (let i = 0; i < 16 || pendingRequests.size; i++) {
    if (pendingRequests.size) await Promise.allSettled([...pendingRequests]);
    await tick();
  }
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
const actions = ['archive', 'unarchive', 'delete'];
const endpoint = action => '/api/sessions/project-' + (action === 'delete' ? 'delete' : 'archive');
const bodyFor = (f, action) => ({ project: f.B, id: f.idB, sessionId: f.native.B, ...(action === 'delete' ? {} : { archived: action === 'archive' }) });

async function fixture() {
  const [{ createSessions }, { createRouter }, { createAuth }] = await modules;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-project-mutations-'));
  const A = path.join(dir, 'project-A'), B = path.join(dir, 'project-B');
  fs.mkdirSync(A); fs.mkdirSync(B);
  const agent = path.join(dir, 'agent'), data = path.join(dir, 'data');
  /* Production startup creates the data directory before serving (see
   * resolveDataDir in server/data-dir.js). The fixture must mirror that
   * shape: with strict flags semantics an unprovable DATA root reads as
   * unavailable, while a missing flags file is the legitimate empty state. */
  fs.mkdirSync(data, { recursive: true });
  const encode = cwd => '--' + cwd.replace(/[\\/:]/g, '-') + '--';
  const native = {};
  function session(key, cwd) {
    const id = native[key] = randomUUID(), timestamp = '2026-12-01T12:00:00.000Z';
    const bucket = path.join(agent, 'sessions', encode(cwd)); fs.mkdirSync(bucket, { recursive: true });
    const file = path.join(bucket, timestamp.replace(/[:.]/g, '-') + '_' + id + '.jsonl');
    fs.writeFileSync(file, [
      { type: 'session', version: 3, id, timestamp, cwd },
      { type: 'message', id: 'a1b2c3d4', parentId: null, timestamp,
        message: { role: 'user', content: [{ type: 'text', text: 'Session ' + key }], timestamp: Date.parse(timestamp) } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
    return file;
  }
  const fileA = session('A', A), idleA = session('idleA', A), fileB = session('B', B), otherB = session('otherB', B);
  const rpcCalls = [], owner = { backendInstance: 'project-mutation-fixture', sessionId: native.A };
  let projects = [{ path: A }, { path: B }], cwd = A, edit = false, writer = '', epoch = 0, generation = 0;
  let onState = async () => ({ sessionFile: fileA, sessionId: native.A });
  const sessions = createSessions({ runtime: { getCurrentCwd: () => cwd, getWorkspaceGeneration: () => generation },
    rpc: { request: async command => { rpcCalls.push(command); return onState(); },
      providerSessionEpoch: () => epoch, getState: () => ({ state: 'ready', bridgeRun: 1 }) },
    env: { HOME: dir, PI_CODING_AGENT_DIR: agent }, dataDir: data, getProjects: () => projects,
    mutationBlocked: id => edit && id === native.B, runtimeMutationBlocked: id => writer && id === native.B });
  const idA = sessions._internals.sessionId(fileA), idIdleA = sessions._internals.sessionId(idleA), idB = sessions._internals.sessionId(fileB);
  const originals = { A: fs.readFileSync(fileA, 'utf8'), idleA: fs.readFileSync(idleA, 'utf8'), B: fs.readFileSync(fileB, 'utf8') };
  let router;
  const server = http.createServer((req, res) => Promise.resolve(router(req, res)).catch(() => {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, code: 'fixture_unhandled' }));
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, token = ['fixture', 'token'].join('-');
  router = createRouter({ auth: createAuth({ token, port, appId: 'fixture', protocol: 1, version: '0' }),
    sessions, requireLegacyScope: () => true, legacyScope: () => owner });
  const calls = [];
  async function request(route, body, options = {}) {
    const method = options.method || (body === undefined ? 'GET' : 'POST');
    const headers = { 'Content-Type': 'application/json', ['x-pi-gui-' + 'token']: token, ...options.headers };
    calls.push({ route, body, method, headers });
    const pending = new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: route, method, headers }, res => {
        let text = ''; res.setEncoding('utf8'); res.on('data', part => { text += part; });
        res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(text) }); } catch (error) { reject(error); } });
      });
      req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
    });
    pendingRequests.add(pending);
    try { return await pending; } finally { pendingRequests.delete(pending); }
  }
  return { dir, A, B, native, data, fileA, fileB, idleA, otherB, originals, idA, idIdleA, idB, owner, sessions, rpcCalls, calls, request,
    flags: () => sessions._internals.readFlags(),
    setProjects(value) { projects = value; }, setCwd(value) { cwd = value; },
    setEdit(value) { edit = value; }, setWriter(value) { writer = value === true ? 'running' : value === false ? '' : value; }, setState(fn) { onState = fn; },
    changeEpoch() { epoch++; }, changeGeneration() { generation++; },
    cwd: () => cwd,
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); },
  };
}
async function run(body) { const f = await fixture(); try { await body(f); } finally { await f.close(); } }
function unchangedA(f) {
  equal(fs.readFileSync(f.fileA, 'utf8'), f.originals.A, 'Classic A native bytes stay unchanged');
  equal(fs.readFileSync(f.idleA, 'utf8'), f.originals.idleA, 'other A native bytes stay unchanged');
  equal(f.cwd(), f.A, 'no Classic project activation');
  ok(f.rpcCalls.every(command => command.type === 'get_state'), 'no switch/new/restart/spawn command');
}
function rejected(f, response) {
  equal(response.body.ok, false, 'request is rejected');
  ok(response.status < 500, 'failure is controlled, not an exception');
  equal(fs.readFileSync(f.fileB, 'utf8'), f.originals.B, 'target native file stays unchanged');
  equal(f.flags(), { archived: [], deleted: [] }, 'rejection writes neither archive nor deletion state');
  unchangedA(f);
}

async function ui(f) {
  const errors = [], console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(html, { url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console });
  const w = dom.window, d = w.document, held = [];
  let holdResults = false;
  w.fetch = async (input, options = {}) => {
    const url = new URL(input, w.location.href), body = options.body ? JSON.parse(options.body) : undefined;
    const response = await f.request(url.pathname + url.search, body, { method: options.method, headers: options.headers });
    const result = { status: response.status, json: async () => JSON.parse(JSON.stringify(response.body)) };
    if (holdResults && options.method === 'POST') { const gate = deferred(); held.push({ gate, result }); return gate.promise; }
    return result;
  };
  w.eval(code); w.S.hasProject = true; w.S.legacyOwner = JSON.parse(JSON.stringify(f.owner)); w.S.state = { sessionId: f.native.A };
  w.setSessionOpenHandler(() => { throw Error('archive/delete must not open a session'); });
  const conversationB = randomUUID(), conversationOtherB = randomUUID();
  const workspace = { projectId: 'project-B', repoId: null, workspaceId: 'project-B', workspaceEpoch: 'epoch-B', cwd: f.B };
  w.seedRuntimeSnapshot({ backendInstance: 'project-mutation-fixture', items: [
    [conversationB, f.native.B], [conversationOtherB, f.native.otherB],
  ].map(([conversationId, nativeSessionId]) => ({ kind: 'project', conversationId, nativeSessionId, hasHistory: true,
    title: 'Dormant ' + nativeSessionId, titleRevision: 0, workspace, revision: 1, owner: null,
    lifecycle: 'dormant', activity: 'idle', createdAt: '2026-12-01T12:00:00.000Z' })) });
  let host;
  async function render(project) {
    host?.remove(); host = d.createElement('div'); const row = d.createElement('div'); row.title = project; host.append(row); d.body.append(host);
    await w.renderSidebarSessions(row, { path: project }, { ordinary: true });
  }
  const find = (container, label) => [...container.querySelectorAll('button')].find(node => node.querySelector('.action-menu-label')?.textContent === label || node.textContent === label);
  function menu(label) {
    const row = d.querySelector(`.pj-sess[data-session-id="${f.native.B}"]`); ok(row, 'B native-listed dormant row exists');
    row.querySelector('.pj-sess-menu-trigger').click(); const button = find(d.getElementById('actionMenu'), label);
    ok(button && !button.disabled, label + ' is enabled without activating Classic B'); return button;
  }
  await render(f.B);
  return { w, d, render, menu, errors, conversationB, conversationOtherB,
    confirm() { const button = find(d.getElementById('confirmCard'), '删除会话'); ok(button, 'production delete confirmation is present'); button.click(); },
    hold() { holdResults = true; },
    async release() { holdResults = false; for (const entry of held.splice(0)) entry.gate.resolve(entry.result); await settle(); },
    async waitForPost() {
      await settle();
      for (let i = 0; i < 200 && !held.length; i++) await tick();
      ok(held.length > 0, 'captured mutation reached held response');
    },
    async close() { await this.release(); dom.window.close(); },
  };
}
async function withUi(body) { return run(async f => { const u = await ui(f); try { await body(f, u); equal(u.errors, [], 'production menu has no jsdom errors'); } finally { await u.close(); } }); }

scenario('production B menu archives, unarchives and deletes while Classic stays A', () => withUi(async (f, u) => {
  equal((await f.sessions.list(f.B)).sessions.length, 2, 'B owns two native sessions');
  u.menu('归档').click(); await settle();
  equal(f.flags().archived, [f.native.B], 'menu archive writes B, not Classic A');
  const expand = u.d.querySelector('.pj-sess-arch-toggle'); ok(expand, 'archive group is refreshed'); expand.click();
  u.menu('取消归档').click(); await settle(); equal(f.flags().archived, [], 'menu unarchive restores B');
  u.menu('删除会话').click(); u.confirm(); await settle();
  ok(!fs.existsSync(f.fileB), 'B native file moves to trash');
  equal(fs.readFileSync(path.join(f.data, 'trash-sessions', f.native.B + '.jsonl'), 'utf8'), f.originals.B, 'trash preserves exact native bytes');
  const posts = f.calls.filter(call => call.method === 'POST'); equal(posts.length, 3, 'exactly three explicit mutations');
  for (const post of posts) {
    equal(post.body.project, f.B, 'every mutation carries stable B project scope');
    equal(post.headers['X-Pi-Gui-Owner'], undefined, 'new project action does not inherit Classic owner');
  }
  unchangedA(f);
}));

scenario('archive captures B at menu creation, not the project selected before click', () => withUi(async (f, u) => {
  const button = u.menu('归档'); await u.render(f.A); const reads = f.calls.filter(call => call.method === 'GET').length;
  button.click(); await settle(); equal(f.flags().archived, [f.native.B], 'retained menu still archives B');
  equal(f.calls.filter(call => call.method === 'GET').length, reads, 'late result does not refresh the newly selected A list');
  unchangedA(f);
}));

scenario('delete confirmation retains B after project and selected conversation change', () => withUi(async (f, u) => {
  u.menu('删除会话').click(); await u.render(f.A); u.w.setSelectedSession(u.conversationOtherB);
  u.w.runtimeStore.get(u.conversationOtherB).draft = 'new draft must survive'; const reads = f.calls.filter(call => call.method === 'GET').length;
  u.confirm(); await settle(); ok(!fs.existsSync(f.fileB), 'confirmation deletes captured B');
  equal(f.calls.find(call => call.method === 'POST').body.project, f.B, 'confirmation does not recapture A');
  equal(f.calls.filter(call => call.method === 'GET').length, reads, 'delete result does not refresh new scope');
  equal(u.w.runtimeStore.get(u.conversationOtherB).draft, 'new draft must survive', 'other selected draft is untouched');
  unchangedA(f);
}));

scenario('delayed failure cannot notify or refresh a newly selected view', () => withUi(async (f, u) => {
  f.setEdit(true); u.hold(); u.menu('归档').click(); await u.waitForPost();
  await u.render(f.A); u.w.setSelectedSession(u.conversationOtherB); u.w.runtimeStore.get(u.conversationOtherB).draft = 'keep late draft';
  const reads = f.calls.filter(call => call.method === 'GET').length; await u.release();
  ok(!u.d.querySelector('#toasts .ui4-feedback-toast:not([data-context-stale="true"])'), 'no current-view failure notification from old B');
  equal(f.calls.filter(call => call.method === 'GET').length, reads, 'failure does not refresh unrelated list');
  equal(u.w.runtimeStore.get(u.conversationOtherB).draft, 'keep late draft', 'late failure leaves new draft intact');
  unchangedA(f);
}));

for (const action of actions) {
  scenario('scoped ' + action + ' accepts B without a Classic owner', () => run(async f => {
    const response = await f.request(endpoint(action), bodyFor(f, action)); equal(response.status, 200, 'scoped endpoint responds');
    equal(response.body.ok, true, 'registered stable target succeeds');
    equal(f.flags().archived.includes(f.native.B), action === 'archive', 'only requested B archive state changes');
    equal(fs.existsSync(f.fileB), action !== 'delete', 'only delete moves B file');
    ok(!JSON.stringify(response.body).includes(f.dir), 'response does not leak a file or project path'); unchangedA(f);
  }));
  for (const block of ['running', 'starting', 'editing']) scenario(action + ' blocks a target already ' + block, () => run(async f => {
    if (block === 'editing') f.setEdit(true); else f.setWriter(block);
    const response = await f.request(endpoint(action), bodyFor(f, action)); rejected(f, response);
    equal(response.body.code, block === 'editing' ? 'edit_in_progress' : 'session_running', 'existing backend authority decides');
    equal(f.rpcCalls.length, 0, 'known block does not need an RPC read');
  }));
}

const invalid = [
  ['missing project', f => { const value = bodyFor(f, 'archive'); delete value.project; return value; }],
  ['empty project', f => ({ ...bodyFor(f, 'archive'), project: '' })],
  ['non-string project', f => ({ ...bodyFor(f, 'archive'), project: {} })],
  ['unknown project', f => ({ ...bodyFor(f, 'archive'), project: path.join(f.dir, 'unknown') })],
  ['cross-project id', f => ({ ...bodyFor(f, 'archive'), id: f.idIdleA })],
  ['path as id', f => ({ ...bodyFor(f, 'archive'), id: f.fileB })],
  ['native UUID instead of list id', f => ({ ...bodyFor(f, 'archive'), id: f.native.B })],
  ['extra sessionPath', f => ({ ...bodyFor(f, 'archive'), sessionPath: f.fileA })],
  ['extra owner', f => ({ ...bodyFor(f, 'archive'), owner: f.owner })],
  ['invalid archived value', f => ({ ...bodyFor(f, 'archive'), archived: 'false' })],
  ['array body', () => []], ['null body', () => null],
];
for (const [label, make] of invalid) scenario('scoped archive rejects ' + label + ' without falling back to Classic', () => run(async f => {
  rejected(f, await f.request(endpoint('archive'), make(f))); equal(f.rpcCalls.length, 0, 'invalid scope cannot query Classic');
}));
scenario('scoped delete also rejects missing project, paths and extra fields', () => run(async f => {
  for (const body of [{ id: f.idIdleA }, { project: f.B, id: f.fileB }, { ...bodyFor(f, 'delete'), sessionPath: f.fileB }])
    rejected(f, await f.request(endpoint('delete'), body));
}));

scenario('scoped mutation requires the registered project directory to exist', () => run(async f => {
  fs.rmdirSync(f.B); rejected(f, await f.request(endpoint('archive'), bodyFor(f, 'archive')));
}));
scenario('scoped mutation rejects an unsafe native header id before using trash paths', () => run(async f => {
  const changed = fs.readFileSync(f.fileB, 'utf8').split('\n'); const header = JSON.parse(changed[0]); header.id = '../escape'; changed[0] = JSON.stringify(header);
  fs.writeFileSync(f.fileB, changed.join('\n')); f.originals.B = fs.readFileSync(f.fileB, 'utf8');
  rejected(f, await f.request(endpoint('delete'), bodyFor(f, 'delete')));
}));
scenario('scoped endpoints still require token, trusted Origin, trusted Host and POST', () => run(async f => {
  for (const [headers, expected] of [[{ ['x-pi-gui-' + 'token']: '' }, 401], [{ Origin: 'https://untrusted.invalid' }, 403], [{ Host: 'untrusted.invalid' }, 403]]) {
    const response = await f.request(endpoint('archive'), bodyFor(f, 'archive'), { headers }); equal(response.status, expected, 'global access policy stays enforced'); rejected(f, response);
  }
  equal((await f.request(endpoint('archive'))).status, 405, 'GET cannot mutate');
  equal((await f.request('/api/sessions/project-delete-extra', bodyFor(f, 'delete'))).body.code, 'stale_runtime', 'only exact endpoints bypass Classic owner gate');
}));

const faults = [
  ['registration revoked', f => f.setProjects([{ path: f.A }])],
  ['project removed', f => fs.rmdirSync(f.B)],
  ['project replaced', f => { fs.renameSync(f.B, f.B + '-old'); fs.mkdirSync(f.B); }],
  ['native file replaced with same UUID', f => { fs.renameSync(f.fileB, f.fileB + '.old'); fs.writeFileSync(f.fileB, f.originals.B); }],
  ['native file changed in place', f => { fs.appendFileSync(f.fileB, JSON.stringify({ type: 'session_info', id: 'b2c3d4e5', parentId: 'a1b2c3d4', timestamp: '2026-12-01T12:01:00.000Z', name: 'new writer' }) + '\n'); }],
  ['native header identity changed', f => { const lines = f.originals.B.split('\n'), header = JSON.parse(lines[0]); header.id = randomUUID(); lines[0] = JSON.stringify(header); fs.writeFileSync(f.fileB, lines.join('\n')); }],
  ['native bucket replaced', f => { const bucket = path.dirname(f.fileB); fs.renameSync(bucket, bucket + '-old'); fs.mkdirSync(bucket); for (const name of fs.readdirSync(bucket + '-old')) fs.renameSync(path.join(bucket + '-old', name), path.join(bucket, name)); }],
  ['new native writer', f => f.setWriter(true)],
  ['new edit transaction', f => f.setEdit(true)],
  ['Classic cwd changed', f => f.setCwd(f.B)],
  ['Classic session epoch changed', f => f.changeEpoch()],
  ['Classic workspace generation changed', f => f.changeGeneration()],
];
for (const action of actions) for (const [label, inject] of faults) scenario(action + ' revalidates after get_state: ' + label, () => run(async f => {
  const reached = deferred(), release = deferred();
  f.setState(async () => { reached.resolve(); await release.promise; return { sessionFile: f.fileA, sessionId: f.native.A }; });
  const flight = f.request(endpoint(action), bodyFor(f, action));
  try {
    await Promise.race([reached.promise, flight.then(response => assert.fail('must reach get_state before fault injection: ' + JSON.stringify(response)))]);
    inject(f); const before = fs.readFileSync(f.fileB, 'utf8'); release.resolve(); const response = await flight;
    equal(response.body.ok, false, 'stale authority or target cannot mutate'); ok(response.status < 500, 'race rejection is controlled');
    equal(fs.readFileSync(f.fileB, 'utf8'), before, 'no native mutation after injected race');
    equal(f.flags(), { archived: [], deleted: [] }, 'no metadata mutation after injected race');
    equal(fs.readFileSync(f.fileA, 'utf8'), f.originals.A, 'Classic native bytes stay unchanged');
    equal(f.rpcCalls.map(command => command.type), ['get_state'], 'read-only Classic check never activates a session');
  } finally { release.resolve(); await flight; }
}));

scenario('scoped archive/delete cannot touch the current Classic native session', () => run(async f => {
  for (const action of actions) {
    const response = await f.request(endpoint(action), { ...bodyFor(f, action), project: f.A, id: f.idA, sessionId: f.native.A });
    equal(response.body.ok, false, 'current Classic session is protected for ' + action);
  }
  unchangedA(f); equal(f.flags(), { archived: [], deleted: [] }, 'current file protection leaves flags untouched');
}));
scenario('legacy Classic endpoints retain their owner gate, cwd resolution and successful behavior', () => run(async f => {
  equal((await f.request('/api/sessions/archive', { id: f.idIdleA })).body.code, 'stale_runtime', 'old endpoint still requires Classic owner');
  const headers = { 'X-Pi-Gui-Owner': JSON.stringify(f.owner) };
  equal((await f.request('/api/sessions/archive', { id: f.idB }, { headers })).body.ok, false, 'legacy B id cannot borrow Classic A cwd');
  equal((await f.request('/api/sessions/archive', { id: f.idIdleA, archived: true }, { headers })).body.ok, true, 'old archive still works for A');
  equal((await f.request('/api/sessions/archive', { id: f.idIdleA, archived: false }, { headers })).body.ok, true, 'old unarchive still works for A');
  equal((await f.request('/api/sessions/delete', { id: f.idIdleA }, { headers })).body.ok, true, 'old delete still works for A');
  equal(fs.readFileSync(f.fileB, 'utf8'), f.originals.B, 'legacy calls never modify ordinary B');
  equal((await f.request('/api/sessions/switch', { id: f.idIdleA })).body.code, 'stale_runtime', 'switch has not been moved before the owner gate');
}));

after(() => console.log(`Session-scoped mutations: cases=${cases}; passed=${passed}; failed=${failed}; assertions=${assertions}; skipped=0; jsdom is not pixel acceptance`));
