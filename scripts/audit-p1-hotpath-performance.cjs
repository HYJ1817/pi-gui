'use strict';
// Opt-in real HTTP/RPC P1 benchmark. All source snapshots and writable fixtures
// are in TEMP; no installed Pi, model, credentials or external network is used.
// node scripts/audit-p1-hotpath-performance.cjs --out <evidence.json>
const assert = require('node:assert/strict'), cp = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto'), { Socket } = require('node:net');
const { performance } = require('node:perf_hooks'), { syncBuiltinESMExports } = require('node:module');
const { pathToFileURL } = require('node:url');
const REPO = path.resolve(__dirname, '..'), BASE = 'c14356aefa8f0fa921620144dc28dc708aa0354a';
const P1 = '9481bb65a83c6eee5be2c76e7d5801d7769d6a84';
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const round = value => Math.round(value * 1000) / 1000;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function secureHelper(command, args) {
  if (!/(?:^|[\\/])powershell\.exe$/i.test(String(command))) return false;
  const i = Array.isArray(args) ? args.indexOf('-EncodedCommand') : -1;
  if (i < 0) return false;
  const script = Buffer.from(args[i + 1] || '', 'base64').toString('utf16le');
  return script.includes('FromBase64String($l)') && script.includes('$h -cne');
}

function preload() {
  const original = { spawn: cp.spawn, spawnSync: cp.spawnSync, write: Socket.prototype.write };
  let current = null, timer = null, last = 0;
  const helper = command => /(?:^|[\\/])powershell\.exe$/i.test(String(command));
  const op = request => { if (current && request?.op) current.nativeOperations[request.op] = (current.nativeOperations[request.op] || 0) + 1; };
  cp.spawn = function(command, ...args) {
    if (current && helper(command)) current[secureHelper(command, args[0]) ? 'asyncStarts' : 'otherPowerShellStarts']++;
    return original.spawn.call(this, command, ...args);
  };
  cp.spawnSync = function(command, args, options) {
    if (current && helper(command)) {
      current[secureHelper(command, args) ? 'syncStarts' : 'otherPowerShellStarts']++;
      try { op(JSON.parse(String(options?.input).split('\n')[1])); } catch {}
    }
    return original.spawnSync.call(this, command, args, options);
  };
  Socket.prototype.write = function(chunk, ...args) {
    if (current && (typeof chunk === 'string' || Buffer.isBuffer(chunk)) && String(chunk).startsWith('{')) {
      try { const value = JSON.parse(String(chunk)); op(value.request || value); } catch {}
    }
    return original.write.call(this, chunk, ...args);
  };
  syncBuiltinESMExports();
  process.on('message', message => {
    if (message?.type !== 'p1-audit') return;
    if (message.action === 'begin') {
      clearInterval(timer);
      current = { syncStarts: 0, asyncStarts: 0, otherPowerShellStarts: 0, nativeOperations: {}, eventLoopMaxGapMs: 0, timerTicks: 0 };
      last = performance.now();
      timer = setInterval(() => {
        const now = performance.now();
        if (current) { current.eventLoopMaxGapMs = Math.max(current.eventLoopMaxGapMs, now - last); current.timerTicks++; }
        last = now;
      }, 10);
      timer.unref();
      process.send({ type: 'p1-audit-result', id: message.id, ok: true });
    } else if (message.action === 'end') {
      if (current) current.eventLoopMaxGapMs = round(Math.max(current.eventLoopMaxGapMs, performance.now() - last));
      const result = current; current = null; clearInterval(timer); timer = null;
      process.send({ type: 'p1-audit-result', id: message.id, ok: true, result });
    }
  });
}

function fixture(world) {
  fs.rmSync(world, { recursive: true, force: true });
  const home = path.join(world, 'home'), data = path.join(world, 'data'), project = path.join(world, 'project');
  const pkg = path.join(world, 'node_modules/@earendil-works/pi-coding-agent');
  const agent = path.join(home, '.pi/agent'), bucket = path.join(agent, 'sessions', '--' + project.replace(/[\\/:]/g, '-') + '--');
  for (const dir of [home, data, project, bucket, path.join(world, 'tmp'), path.join(project, '.pi-gui'),
    path.join(pkg, 'dist/core/extensions'), path.join(pkg, 'dist/cli')]) fs.mkdirSync(dir, { recursive: true });
  const instructions = 'P1 HTTP benchmark isolated fixture instructions\n';
  fs.writeFileSync(path.join(project, '.pi-gui/config.json'), JSON.stringify({ version: 1, instructions }));
  fs.writeFileSync(path.join(project, '.pi-gui/instructions.generated.md'), instructions);
  fs.writeFileSync(path.join(data, 'projects.json'), JSON.stringify({ active: '', items: [{ name: 'HTTP fixture', path: project }] }));
  fs.writeFileSync(path.join(data, 'revert-evidence'), 'capture-disabled-fixture');
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.6.0', bin: { pi: 'cli.cjs' } }));
  fs.writeFileSync(path.join(pkg, 'dist/core/extensions/types.d.ts'), `
export interface ExtensionAPI {
 on(event: "session_start", handler: ExtensionHandler<SessionStartEvent>): () => void;
 on(event: "tool_call", handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>): () => void;
 on(event: "tool_result", handler: ExtensionHandler<ToolResultEvent, ToolResultEventResult>): () => void;
 on(event: "tool_execution_end", handler: ExtensionHandler<ToolExecutionEndEvent>): () => void;
 on(event: "agent_settled", handler: ExtensionHandler<AgentSettledEvent>): () => void;
 getAllTools(): ToolInfo[]; registerTool<T>(definition: ToolDefinition<T>): void;
}
export interface ToolDefinition<T> { promptSnippet?: string; promptGuidelines?: string[]; execute(toolCallId: string, params: T): Promise<unknown>; }
export interface ToolCallEventResult { block?: boolean; reason?: string; }
export type ExtensionHandler<E, R = undefined> = (event: E, ctx: ExtensionContext) => Promise<R | void> | R | void;
`);
  fs.writeFileSync(path.join(pkg, 'dist/core/session-manager.d.ts'), 'export declare class SessionManager { getSessionId(): string; getLeafId(): string | null; getBranch(leafId?: string): SessionEntry[]; }');
  fs.writeFileSync(path.join(pkg, 'dist/cli/args.js'), 'const flags = ["--extension"];');
  fs.copyFileSync(path.join(REPO, 'tests/fixtures/html-artifact-fake-pi.cjs'), path.join(pkg, 'cli.cjs'));
  const historyIds = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const historyText = 'P1_HTTP_HISTORY_CANARY_' + 'x'.repeat(128 * 1024);
  for (const [index, id] of historyIds.entries()) {
    const timestamp = '2026-12-10T00:00:00.000Z', message = { type: 'message', id: 'a' + index, parentId: null, timestamp,
      message: { role: 'user', content: [{ type: 'text', text: historyText }] } };
    fs.writeFileSync(path.join(bucket, `2026-12-10T00-00-00-000Z_${id}.jsonl`), [
      { type: 'session', version: 3, id, timestamp, cwd: project }, message].map(JSON.stringify).join('\n') + '\n');
  }
  return { home, data, project, pkg, agent, instructions, historyIds, historyText };
}

async function benchmark(source, world) {
  const f = fixture(world), token = crypto.randomUUID(), env = {};
  const { TOKEN_HEADER } = await import(pathToFileURL(path.join(source, 'server/auth.js')).href);
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'])
    if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { HOME: f.home, USERPROFILE: f.home, APPDATA: path.join(f.home, 'AppData/Roaming'), LOCALAPPDATA: path.join(f.home, 'AppData/Local'),
    XDG_CONFIG_HOME: path.join(f.home, '.config'), XDG_DATA_HOME: path.join(f.home, '.local/share'),
    TEMP: path.join(world, 'tmp'), TMP: path.join(world, 'tmp'), TMPDIR: path.join(world, 'tmp'),
    PORT: '0', PI_CWD: '', PI_BIN: path.join(f.pkg, 'cli.cjs'), PI_CODING_AGENT_DIR: f.agent,
    PI_GUI_DATA: f.data, PI_GUI_RUNTIME_DIR: path.join(world, 'runtime'), PI_GUI_OPEN: '0', PI_GUI_OFFLINE: '1', PI_OFFLINE: '1',
    PI_GUI_TOKEN: token, PI_NO_CONTINUE: '1', PI_GUI_PROVIDER_KEY_INPUT: '0', PI_GUI_AUDIT_PRELOAD: '1' });
  const probe = require('node:net').createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve)); env.PORT = String(probe.address().port);
  await new Promise(resolve => probe.close(resolve)); const base = 'http://127.0.0.1:' + env.PORT;
  const child = cp.spawn(process.execPath, ['--require', __filename, path.join(source, 'server.js')], {
    cwd: world, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  let stdout = '', stderr = ''; child.stdout.on('data', b => { stdout = (stdout + b).slice(-8192); });
  child.stderr.on('data', b => { stderr = (stderr + b).slice(-8192); });
  const ipc = (type, action) => new Promise((resolve, reject) => {
    const id = type === 'app-update' ? Math.floor(Math.random() * 1e9) : crypto.randomUUID();
    const cleanup = () => { clearTimeout(timer); child.off('message', read); child.off('exit', stop); };
    const read = message => { if (message.type === (type === 'p1-audit' ? 'p1-audit-result' : 'app-update') && message.id === id) { cleanup(); resolve(message); } };
    const stop = () => { cleanup(); reject(Error('backend_exited')); };
    const timer = setTimeout(() => { cleanup(); reject(Error('audit_ipc_timeout:' + action)); }, 60000);
    child.on('message', read); child.on('exit', stop); child.send({ type, id, action }, error => { if (error) { cleanup(); reject(error); } });
  });
  const api = async (url, body, method) => {
    const response = await fetch(base + url, { method: method || (body === undefined ? 'GET' : 'POST'),
      headers: { [TOKEN_HEADER]: token, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60000) });
    const text = await response.text(); return { status: response.status, body: JSON.parse(text) };
  };
  const until = async (action, label) => {
    const end = Date.now() + 90000;
    while (Date.now() < end) { const value = await action(); if (value) return value; await delay(25); }
    throw Error('audit_wait_timeout:' + label);
  };
  const rpc = body => api('/api/runtime-sessions', body);
  const ready = id => until(async () => {
    const value = (await api('/api/runtime-sessions')).body.items.find(row => row.conversationId === id);
    if (value?.lifecycle === 'error') throw Error('runtime_start_failed');
    return value?.lifecycle === 'ready' && value.owner?.sessionId && value;
  }, 'runtime_ready');
  const samples = [];
  const measure = async (label, action) => {
    await delay(20); await ipc('p1-audit', 'begin'); const start = performance.now();
    let value, error = null;
    try { value = await action(); } catch (failure) { error = failure.code || failure.message; }
    const elapsedMs = round(performance.now() - start), stats = (await ipc('p1-audit', 'end')).result;
    samples.push({ label, elapsedMs, ...stats, semanticPass: !error, ...(error ? { error } : {}) });
    console.log(path.basename(source) + ' ' + label + ': ' + elapsedMs + 'ms; ' + (error || 'verified'));
    if (error) throw Error(label + ':' + error); return value;
  };
  try {
    await until(() => /http:\/\/127\.0\.0\.1:\d+/.test(stdout) || child.exitCode !== null && Promise.reject(Error('backend_boot_failed')), 'listen');
    assert.equal((await api('/api/health')).body.app, 'pi-gui');
    assert.equal((await api('/api/status')).body.bridgeState, 'no-project', 'same no-Classic initial state as html-artifact-process fixture');
    const listed = await api('/api/sessions?project=' + encodeURIComponent(f.project));
    assert.equal(listed.status, 200);
    const targets = f.historyIds.map(id => listed.body.sessions.find(row => row.sessionId === id));
    assert.ok(targets.every(Boolean), 'both native fixture sessions listed');
    await delay(31000); // Exceed the current 30-second compiled helper idle lease.
    const row = await measure('runtime-create-through-ready', async () => {
      const response = await rpc({ action: 'open-session', args: { project: f.project, requestId: crypto.randomUUID() } });
      assert.equal(response.status, 200); assert.equal(response.body.ok, true); return ready(response.body.conversationId);
    });
    await measure('runtime-close', async () => { assert.equal((await rpc({ action: 'close', owner: row.owner })).status, 200); });
    await delay(31000);
    const resumed = await measure('runtime-resume-through-ready', async () => {
      const response = await rpc({ action: 'resume', conversationId: row.conversationId });
      assert.equal(response.status, 200); const current = await ready(row.conversationId);
      assert.equal(current.owner.sessionId, row.owner.sessionId); return current;
    });
    await rpc({ action: 'close', owner: resumed.owner });
    await measure('runtime-open-history-list-id-through-ready', async () => {
      const response = await rpc({ action: 'open-session', args: { project: f.project, session: targets[1].id } });
      assert.equal(response.status, 200); const current = await ready(response.body.conversationId);
      assert.equal(current.owner.sessionId, targets[1].sessionId); await rpc({ action: 'close', owner: current.owner });
    });
    return { samples, semanticPass: true, fixtureHistoryBytes: Buffer.byteLength(f.historyText), fixtureHistorySha256: digest(f.historyText) };
  } catch (error) {
    return { samples, semanticPass: false, error: error.code || error.message,
      backendExit: child.exitCode, stderrPresent: Boolean(stderr) };
  } finally {
    if (child.exitCode === null) {
      try {
        for (const row of (await api('/api/runtime-sessions')).body.items.filter(row => row.owner)) await rpc({ action: 'close', owner: row.owner });
        await ipc('app-update', 'prepare'); await ipc('app-update', 'shutdown');
        await Promise.race([exited, delay(12000).then(() => { throw Error('backend_shutdown_timeout'); })]);
      } catch { child.kill('SIGKILL'); await exited; }
    }
  }
}

async function businessWorker(source, world, output) {
  const f = fixture(world), original = { spawn: cp.spawn, spawnSync: cp.spawnSync, write: Socket.prototype.write };
  let stats = null, secure;
  const helper = command => /(?:^|[\\/])powershell\.exe$/i.test(String(command));
  const op = request => { if (stats && request?.op) stats.nativeOperations[request.op] = (stats.nativeOperations[request.op] || 0) + 1; };
  cp.spawn = function(command, ...args) { if (stats && helper(command)) stats[secureHelper(command, args[0]) ? 'asyncStarts' : 'otherPowerShellStarts']++; return original.spawn.call(this, command, ...args); };
  cp.spawnSync = function(command, args, options) {
    if (stats && helper(command)) { stats[secureHelper(command, args) ? 'syncStarts' : 'otherPowerShellStarts']++; try { op(JSON.parse(String(options?.input).split('\n')[1])); } catch {} }
    return original.spawnSync.call(this, command, args, options);
  };
  Socket.prototype.write = function(chunk, ...args) {
    if (stats && (typeof chunk === 'string' || Buffer.isBuffer(chunk)) && String(chunk).startsWith('{')) {
      try { const value = JSON.parse(String(chunk)); op(value.request || value); } catch {}
    }
    return original.write.call(this, chunk, ...args);
  };
  syncBuiltinESMExports();
  const samples = [], cleanups = [];
  const measure = async (label, action) => {
    await delay(20); let max = 0, last = performance.now(), ticks = 0;
    const timer = setInterval(() => { const now = performance.now(); max = Math.max(max, now - last); last = now; ticks++; }, 10);
    stats = { syncStarts: 0, asyncStarts: 0, otherPowerShellStarts: 0, nativeOperations: {} };
    const start = performance.now(); let error = null, value;
    try { value = await action(); } catch (e) { error = e.code || e.message; }
    const elapsedMs = round(performance.now() - start), counts = stats; stats = null;
    await delay(15); clearInterval(timer);
    samples.push({ label, elapsedMs, ...counts, eventLoopMaxGapMs: round(max), timerTicks: ticks, semanticPass: !error, ...(error ? { error } : {}) });
    console.log(path.basename(source) + ' ' + label + ': ' + elapsedMs + 'ms; ' + (error || 'verified'));
    return value;
  };
  try {
    const load = file => import(pathToFileURL(path.join(source, file)).href);
    const { createProjectConfig } = await load('server/project-config.js');
    try { secure = await load('lib/secure-files.js'); } catch {}
    const config = createProjectConfig({ runtime: { getCurrentCwd: () => f.project }, env: { HOME: f.home, PI_CODING_AGENT_DIR: f.agent } });
    await measure('config-module-read-cold', async () => { const result = await (config.readAsync || config.read)(); assert.equal(result.config.instructions, f.instructions); });
    await measure('config-module-read-warm', async () => { const result = await (config.readAsync || config.read)(); assert.equal(result.config.instructions, f.instructions); });
    fs.writeFileSync(path.join(f.project, '.pi-gui/instructions.generated.md'), 'previous instructions');
    await measure('instruction-sync-changed', async () => {
      const result = await (config.syncInstructionsFileAsync || config.syncInstructionsFile)();
      assert.equal(result.ok, true); assert.equal(result.changed, true);
      assert.equal(digest(fs.readFileSync(path.join(f.project, '.pi-gui/instructions.generated.md'))), digest(f.instructions));
    });
    await measure('instruction-sync-unchanged', async () => {
      const result = await (config.syncInstructionsFileAsync || config.syncInstructionsFile)(); assert.equal(result.ok, true); assert.equal(result.changed, false);
    });
    // Reuse the accepted branch test's production Router/renderer/store fixture.
    // Native branch movement is the same explicit fixture boundary as that test.
    const { fixture: branches, loaded } = require(path.join(source, 'tests/fixtures/html-artifact-branches-fixture.cjs'));
    const w = await branches({ after: cleanup => cleanups.push(cleanup) }, assert);
    const inherited = [w.source.fork('40000001'), w.source.fork()];
    const listed = await w.sessions.list(w.cwd), targets = inherited.map(native => listed.sessions.find(row => row.sessionId === native.sessionId));
    assert.ok(targets.every(Boolean));
    for (const native of [w.source, ...inherited]) {
      const request = native.request.bind(native);
      native.request = async command => {
        if (command.type !== 'switch_session') return request(command);
        const next = inherited.find(candidate => candidate.file === command.sessionPath);
        assert.ok(next, 'production stable-ID resolver supplied one exact fixture native path');
        w.classic = next; return { ok: true, data: { cancelled: false } };
      };
    }
    await delay(31000);
    const historyOutputs = [];
    await measure('classic-history-http-cold', async () => {
      const response = await w.request('/api/sessions/history?id=' + targets[0].id + '&project=' + encodeURIComponent(w.cwd));
      assert.equal(response.status, 200); assert.equal(response.body.ok, true);
      assert.equal(response.body.sessionId, inherited[0].sessionId);
      assert.equal(response.body.messages.find(message => message.role === 'user').text, 'question 1');
      assert.equal(response.body.truncated, false);
      historyOutputs.push({ label: 'cold', envelopeSha256: digest(JSON.stringify(response.body)), bytes: Buffer.byteLength(JSON.stringify(response.body)) });
    });
    await measure('classic-history-http-warm', async () => {
      const response = await w.request('/api/sessions/history?id=' + targets[0].id + '&project=' + encodeURIComponent(w.cwd));
      assert.equal(response.status, 200); assert.equal(response.body.sessionId, inherited[0].sessionId);
      assert.equal(response.body.messages.find(message => message.role === 'user').text, 'question 1');
      historyOutputs.push({ label: 'warm', envelopeSha256: digest(JSON.stringify(response.body)), bytes: Buffer.byteLength(JSON.stringify(response.body)) });
    });
    const surface = w.surface('classic');
    for (const [index, native] of [inherited[0], inherited[1], inherited[0]].entries()) await measure('classic-switch-hydrate-http-' + index, async () => {
      const target = targets[inherited.indexOf(native)], switched = await w.request('/api/sessions/switch', { id: target.id });
      assert.equal(switched.status, 200); assert.equal(switched.body.ok, true); assert.equal(switched.body.sessionId, native.sessionId);
      assert.equal(w.classic, native); surface.clear(); await surface.hydrate(native);
      const refs = native === inherited[0] ? [w.artifacts[0]] : w.artifacts;
      await loaded(surface, refs, assert);
      assert.equal(surface.document.querySelectorAll('.html-artifact iframe').length, refs.length);
    });
    fs.writeFileSync(output, JSON.stringify({ samples, semanticPass: samples.every(row => row.semanticPass),
      classicFixture: 'Existing html-artifact-branches fixture: production Router, renderer, authenticated HTTP and immutable store. Native branch movement is fixture-provided; no real Pi or Electron.',
      historyOutputs, artifactOutputs: w.reads.map(read => ({ id: read.request.id, status: read.status,
        ...(read.status === 200 ? { bytes: Buffer.byteLength(read.body.html), htmlSha256: digest(read.body.html), envelopeSha256: digest(JSON.stringify(read.body)) } : {}) })),
      instructionSha256: digest(f.instructions) }, null, 2));
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await secure?.closeNativeFiles?.();
    cp.spawn = original.spawn; cp.spawnSync = original.spawnSync; Socket.prototype.write = original.write; syncBuiltinESMExports();
  }
}

async function main() {
  if (process.argv[2] === '--business-worker') return businessWorker(process.argv[3], process.argv[4], process.argv[5]);
  assert.equal(process.platform, 'win32');
  const index = process.argv.indexOf('--out'); assert.ok(index >= 0 && process.argv[index + 1], '--out required');
  const output = path.resolve(process.argv[index + 1]), temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p1-http-perf-'));
  const paths = ['lib', 'server', 'public', 'extensions', 'server.js', 'package.json'];
  const select = process.argv.indexOf('--state'), selected = select >= 0 ? process.argv[select + 1] : null;
  const states = [{ label: 'pre-p1', sha: BASE }, { label: 'p1-original', sha: P1 }, { label: 'p1-fixed', sha: 'working-tree' }].filter(state => !selected || state.label === selected), results = [];
  try {
    for (const state of states) {
      const source = path.join(temp, state.label); fs.mkdirSync(source);
      if (state.sha === 'working-tree') for (const file of paths) fs.cpSync(path.join(REPO, file), path.join(source, file), { recursive: true });
      else {
        const archive = path.join(temp, state.label + '.tar');
        fs.writeFileSync(archive, cp.execFileSync('git', ['archive', state.sha, ...paths], { cwd: REPO, maxBuffer: 128 * 1024 * 1024 }));
        cp.execFileSync('tar.exe', ['-xf', archive, '-C', source]);
      }
      fs.mkdirSync(path.join(source, 'tests/fixtures'), { recursive: true });
      for (const file of ['tests/esm-bundle.cjs', 'tests/fixtures/html-artifact-branches-fixture.cjs']) fs.copyFileSync(path.join(REPO, file), path.join(source, file));
      fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(source, 'node_modules'), 'junction');
      const businessOutput = path.join(temp, state.label + '-business.json');
      cp.execFileSync(process.execPath, [__filename, '--business-worker', source, path.join(temp, 'business-world'), businessOutput], { stdio: 'inherit', timeout: 300000 });
      console.log('Measuring real HTTP/RPC ' + state.label);
      const measured = process.argv.includes('--business-only') ? {} : await benchmark(source, path.join(temp, 'world'));
      const files = ['server.js', 'server/project-config.js', 'server/rpc-bridge.js', 'server/session-runtime.js', 'server/ordinary-sessions.js', 'server/sessions.js', 'server/session-history.js', 'lib/session-jsonl.js', 'lib/secure-files.js', 'lib/secure-files-transport.js', 'server/secure-files-native.ps1'];
      results.push({ ...state, sources: files.filter(file => fs.existsSync(path.join(source, file))).map(file => ({ file, sha256: digest(fs.readFileSync(path.join(source, file))) })),
        business: JSON.parse(fs.readFileSync(businessOutput, 'utf8')), ...measured });
      fs.writeFileSync(output, JSON.stringify({ recordedAt: new Date().toISOString(), node: process.version, platform: process.platform,
        sameFixturePath: true, sampleCountPerCell: 1, coldDefinition: 'Helper idle retirement before cold operation; OS filesystem cache is not reset.',
        instrumentation: 'Preload identifies secure-files PowerShell bootstrap by byte-verification script; other PowerShell starts are counted separately. Native JSON frames and 10ms interval inside actual shared backend.',
        runnerSha256: digest(fs.readFileSync(__filename)), results }, null, 2));
      if (measured.semanticPass === false) console.log('Controlled benchmark failure: ' + measured.error);
    }
    console.log('P1 HTTP performance evidence: ' + output);
  } finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); }
}

if (process.env.PI_GUI_AUDIT_PRELOAD === '1') preload();
else if (require.main === module) main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
module.exports = { fixture };
