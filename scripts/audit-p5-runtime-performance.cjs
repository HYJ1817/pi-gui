'use strict';
// Opt-in offline production HTTP/RPC measurements. The existing P1 fake Pi
// provides the public protocol; all writes are under an exclusive TEMP world.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Socket } = require('node:net');
const { performance, monitorEventLoopDelay } = require('node:perf_hooks');
const { syncBuiltinESMExports } = require('node:module');
const { pathToFileURL } = require('node:url');
const REPO = path.resolve(__dirname, '..'), BASE = 'd7be109486857edc44df970cfebe3b3257db090b';
const arg = (name, fallback) => { const at = process.argv.indexOf(name); return at < 0 ? fallback : process.argv[at + 1]; };
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const round = value => Math.round(value * 1000) / 1000;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function confirmList(response, historyIds) {
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true, 'HTTP 200 alone is not a confirmed list');
  assert.equal(response.body.hasProject, true);
  assert.ok(Array.isArray(response.body.sessions));
  for (const id of historyIds) assert.ok(response.body.sessions.some(row => row.sessionId === id), 'original fixture history remains available');
}
function checkedTemp(value) {
  const absolute = path.resolve(value), relative = path.relative(os.tmpdir(), absolute);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  return absolute;
}

function preload() {
  let current, loop, cpu, loopTimer, lastTick;
  const spawn = cp.spawn, spawnSync = cp.spawnSync, write = Socket.prototype.write;
  const helper = command => /(?:^|[\\/])powershell\.exe$/i.test(String(command));
  const observeRows = response => {
    if (!current || response?.ok !== true) return;
    const rows = Array.isArray(response.value) ? response.value : [response.value];
    for (const row of rows) if (Number.isSafeInteger(row?.bytesRead)) {
      current.nativeReadBytes += row.bytesRead; current.nativeReadWindows++;
      if (row.header) current.nativeHeaderBytes += Buffer.from(row.header, 'base64').length;
    }
  };
  const begin = () => {
    current = { helperStarts: 0, syncHelperStarts: 0, nativeRequests: {}, nativeReadBytes: 0, nativeReadWindows: 0, nativeHeaderBytes: 0,
      nativeWireBytes: 0, rssBefore: process.memoryUsage().rss, maxTickGapMs: 0 };
    cpu = process.cpuUsage(); loop = monitorEventLoopDelay({ resolution: 10 }); loop.enable(); lastTick = performance.now();
    loopTimer = setInterval(() => { const now = performance.now(); current.maxTickGapMs = Math.max(current.maxTickGapMs, now - lastTick); lastTick = now; }, 10);
    loopTimer.unref();
  };
  cp.spawn = function(command, ...args) {
    const child = spawn.call(this, command, ...args);
    if (!helper(command)) return child;
    if (current) current.helperStarts++;
    let pending = Buffer.alloc(0), raw = 0;
    child.stdout.on('data', bytes => {
      if (current) current.nativeWireBytes += bytes.length;
      pending = Buffer.concat([pending, bytes]);
      while (pending.length) {
        if (raw) { const used = Math.min(raw, pending.length); raw -= used; pending = pending.subarray(used); if (raw) return; }
        const at = pending.indexOf(10); if (at < 0) return;
        let frame;
        try { frame = JSON.parse(pending.subarray(0, at).toString('utf8')); } catch { pending = Buffer.alloc(0); return; }
        pending = pending.subarray(at + 1); raw = frame.rawByteCount || 0;
        observeRows(frame.response);
      }
    });
    return child;
  };
  cp.spawnSync = function(command, args, options) {
    if (current && helper(command)) {
      current.helperStarts++; current.syncHelperStarts++;
      try { const request = JSON.parse(String(options?.input).split('\n')[1]);
        if (request.op) current.nativeRequests[request.op] = (current.nativeRequests[request.op] || 0) + 1;
      } catch {}
    }
    const result = spawnSync.call(this, command, args, options);
    if (current && helper(command) && result.stdout) {
      current.nativeWireBytes += Buffer.byteLength(result.stdout);
      try { observeRows(JSON.parse(String(result.stdout).trim())); } catch {}
    }
    return result;
  };
  Socket.prototype.write = function(chunk, ...args) {
    if (current && (typeof chunk === 'string' || Buffer.isBuffer(chunk)) && String(chunk).startsWith('{')) {
      try { const value = JSON.parse(String(chunk)), request = value.request || value;
        if (request.op) current.nativeRequests[request.op] = (current.nativeRequests[request.op] || 0) + 1;
      } catch {}
    }
    return write.call(this, chunk, ...args);
  };
  syncBuiltinESMExports();
  process.on('message', message => {
    if (message?.type !== 'p5-audit') return;
    if (message.action === 'begin') { assert.equal(current, null); begin(); }
    else {
      const usage = process.cpuUsage(cpu); loop.disable(); clearInterval(loopTimer);
      current.maxTickGapMs = round(Math.max(current.maxTickGapMs, performance.now() - lastTick));
      Object.assign(current, { nodeCpuMs: round((usage.user + usage.system) / 1000), rssAfter: process.memoryUsage().rss,
        eventLoopMaxDelayMs: round(loop.max / 1e6) });
    }
    process.send({ type: 'p5-audit-result', id: message.id, ...(message.action === 'end' ? { result: current } : {}) });
    if (message.action === 'end') current = null;
  });
  begin(); // Include production module loading and cold helper initialization.
}

function snapshot(world, label, ref) {
  const target = path.join(world, label), files = ['lib', 'server', 'public', 'extensions', 'server.js', 'package.json'];
  assert.ok(!fs.existsSync(target), 'snapshot must be exclusive'); fs.mkdirSync(target);
  if (ref) {
    const archive = path.join(world, label + '.tar');
    fs.writeFileSync(archive, cp.execFileSync('git', ['archive', ref, ...files], { cwd: REPO, maxBuffer: 128 * 1024 * 1024 }));
    cp.execFileSync('tar.exe', ['-xf', archive, '-C', target]);
  } else for (const file of files) fs.cpSync(path.join(REPO, file), path.join(target, file), { recursive: true });
  // Offline generated vendor bytes are ignored by Git but imported by the
  // backend. Both snapshots use the same already verified installed inputs.
  const vendor = path.join(REPO, 'public/vendor/file-preview');
  assert.ok(fs.existsSync(path.join(vendor, 'fflate.js')), 'run npm run sync:preview offline first');
  fs.cpSync(vendor, path.join(target, 'public/vendor/file-preview'), { recursive: true });
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(target, 'node_modules'), 'junction');
  return target;
}

async function sample(source, world, sampleIndex, records, save) {
  checkedTemp(world);
  if (fs.existsSync(world)) {
    assert.equal(fs.lstatSync(world).isSymbolicLink(), false);
    assert.ok(fs.realpathSync(world).toLowerCase().startsWith(fs.realpathSync(os.tmpdir()).toLowerCase() + path.sep));
  }
  const f = require('./audit-p1-hotpath-performance.cjs').fixture(world);
  // Add deterministic model metadata to the public-protocol fake, without a
  // provider or prompt. The two histories retain the P1 fixture bytes.
  const cli = path.join(f.pkg, 'cli.cjs');
  let fake = fs.readFileSync(cli, 'utf8');
  fake = fake.replace('const input = readline.createInterface', "const model = { id: 'offline', provider: 'fixture', name: 'Offline', reasoning: true };\nconst input = readline.createInterface")
    .replace('isCompacting: false });', "isCompacting: false, model, thinkingLevel: 'medium' });")
    .replace("if (c.type === 'get_entries')", "if (c.type === 'get_available_models') return response(c, { models: [model] });\n  if (c.type === 'get_available_thinking_levels') return response(c, { levels: ['off', 'medium', 'high'] });\n  if (c.type === 'get_entries')")
    .replace("if (c.type === 'prompt')", "if (c.type === 'prompt' && c.message === 'P5 offline fixture background') { active = { controller: new AbortController() }; streaming = true; send({ type: 'agent_start' }); response(c, { disposition: 'started' }); return; }\n  if (c.type === 'prompt')");
  assert.ok(fake.includes('models: [model]')); fs.writeFileSync(cli, fake);
  // Classic uses the Windows command entry while Runtime resolves the package
  // JavaScript entry. A .cjs association is not a command launcher contract.
  const shim = path.join(f.pkg, 'pi.cmd');
  fs.writeFileSync(shim, '@echo off\r\n"' + process.execPath + '" "%~dp0cli.cjs" %*\r\n');
  const token = crypto.randomUUID(), env = {};
  const { TOKEN_HEADER } = await import(pathToFileURL(path.join(source, 'server/auth.js')));
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS']) if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, { HOME: f.home, USERPROFILE: f.home, APPDATA: path.join(f.home, 'AppData/Roaming'), LOCALAPPDATA: path.join(f.home, 'AppData/Local'),
    TEMP: path.join(world, 'tmp'), TMP: path.join(world, 'tmp'), TMPDIR: path.join(world, 'tmp'), PORT: '0', PI_CWD: '',
    PI_BIN: shim, PI_CODING_AGENT_DIR: f.agent, PI_GUI_DATA: f.data, PI_GUI_RUNTIME_DIR: path.join(world, 'runtime'),
    PI_GUI_OPEN: '0', PI_GUI_OFFLINE: '1', PI_OFFLINE: '1', PI_GUI_TOKEN: token, PI_NO_CONTINUE: '1', PI_GUI_P5_PRELOAD: '1' });
  const probe = require('node:net').createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve)); env.PORT = String(probe.address().port);
  await new Promise(resolve => probe.close(resolve));
  const base = 'http://127.0.0.1:' + env.PORT, start = performance.now();
  const child = cp.spawn(process.execPath, ['--require', __filename, path.join(source, 'server.js')], {
    cwd: world, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let stdout = '', stderr = ''; child.stdout.on('data', b => { stdout = (stdout + b).slice(-8192); });
  child.stderr.on('data', b => { stderr = (stderr + b).slice(-8192); });
  const exited = new Promise(resolve => child.once('exit', resolve));
  const ipc = (type, action) => new Promise((resolve, reject) => {
    const id = type === 'app-update' ? Math.floor(Math.random() * 1e9) : crypto.randomUUID();
    const cleanup = () => { clearTimeout(timer); child.off('message', read); child.off('exit', stop); };
    const read = m => { if (m.type === (type === 'p5-audit' ? 'p5-audit-result' : 'app-update') && m.id === id) { cleanup(); resolve(m); } };
    const stop = () => { cleanup(); reject(Error('backend_exited')); };
    const timer = setTimeout(() => { cleanup(); reject(Error('ipc_timeout')); }, 60000);
    child.on('message', read); child.on('exit', stop); child.send({ type, id, action });
  });
  const api = async (url, body) => {
    const response = await fetch(base + url, { method: body === undefined ? 'GET' : 'POST', headers: { [TOKEN_HEADER]: token, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60000) });
    return { status: response.status, body: await response.json() };
  };
  const until = async (action, label) => {
    const end = Date.now() + 90000;
    while (Date.now() < end) { if (child.exitCode !== null) {
      fs.writeFileSync(path.join(world, 'backend-startup-error.txt'), stderr.replaceAll(token, '<fixture-token>'));
      throw Error('backend_exit:' + child.exitCode);
    } const value = await action(); if (value) return value; await delay(15); }
    throw Error('wait_timeout:' + label);
  };
  const rpc = body => api('/api/runtime-sessions', body);
  const ready = id => until(async () => {
    const value = (await rpc()).body.items.find(row => row.conversationId === id);
    if (value?.lifecycle === 'error') throw Error('runtime_start_failed');
    return value?.lifecycle === 'ready' && value.owner?.sessionId && value;
  }, 'runtime_ready');
  const open = async (args = {}) => {
    const response = await rpc({ action: 'open-session', args: { project: f.project, requestId: crypto.randomUUID(), ...args } });
    assert.equal(response.status, 200, JSON.stringify(response.body)); return ready(response.body.conversationId);
  };
  const close = async row => assert.equal((await rpc({ action: 'close', owner: row.owner })).status, 200);
  const measure = async (operation, action) => {
    await ipc('p5-audit', 'begin'); const started = performance.now();
    let value, error;
    try { value = await action(); } catch (failure) { error = failure; }
    const wallMs = round(performance.now() - started), stats = (await ipc('p5-audit', 'end')).result;
    records.push({ sample: sampleIndex, operation, wallMs, ...stats, semanticPass: !error, ...(error ? { error: error.code || error.message } : {}) }); save();
    if (error) throw error; return value;
  };
  try {
    await until(() => /http:\/\/127\.0\.0\.1:\d+/.test(stdout), 'listen');
    assert.equal((await api('/api/health')).body.app, 'pi-gui');
    const startupMs = round(performance.now() - start), startupStats = (await ipc('p5-audit', 'end')).result;
    records.push({ sample: sampleIndex, operation: 'backend-process-to-health', wallMs: startupMs, ...startupStats, semanticPass: true }); save();
    const first = await measure('runtime-new-through-ready', () => open());
    await measure('runtime-model-authoritative-reads', async () => {
      const values = await Promise.all(['get_state', 'get_available_models', 'get_available_thinking_levels'].map(type => rpc({ action: 'read', owner: first.owner, command: { type } })));
      assert.ok(values.every(value => value.status === 200 && value.body.ok));
      assert.equal(values[0].body.data.model.id, 'offline'); assert.equal(values[1].body.data.models.length, 1);
      assert.deepEqual(values[2].body.data.levels, ['off', 'medium', 'high']);
    });
    await close(first);
    const resumed = await measure('runtime-resume-through-ready', async () => {
      assert.equal((await rpc({ action: 'resume', conversationId: first.conversationId })).status, 200);
      const row = await ready(first.conversationId); assert.equal(row.owner.sessionId, first.owner.sessionId); return row;
    });
    await close(resumed);
    const listing = await api('/api/sessions?project=' + encodeURIComponent(f.project)); confirmList(listing, f.historyIds);
    const target = listing.body.sessions.find(row => row.sessionId === f.historyIds[0]); assert.ok(target);
    for (const label of ['history-http-first', 'history-http-repeat']) await measure(label, async () => {
      const response = await api('/api/sessions/history?id=' + target.id + '&project=' + encodeURIComponent(f.project));
      assert.equal(response.status, 200); assert.equal(response.body.sessionId, f.historyIds[0]); assert.equal(response.body.truncated, false);
      assert.equal(response.body.messages.find(row => row.role === 'user').text, f.historyText);
    });
    const historical = await measure('runtime-open-history-through-ready', async () => { const row = await open({ session: target.id }); assert.equal(row.owner.sessionId, target.sessionId); return row; });
    await close(historical);
    await measure('project-activate-through-ready', async () => {
      assert.equal((await api('/api/projects/activate', { path: f.project })).status, 200);
      await until(async () => {
        const status = (await api('/api/status')).body.bridgeState;
        if (status === 'error') throw Error('classic_start_failed');
        return status === 'ready';
      }, 'classic_ready');
    });
    for (const label of ['config-http-first-after-activate', 'config-http-repeat']) await measure(label, async () => {
      const response = await api('/api/project-config'); assert.equal(response.body.config.instructions, f.instructions);
    });
    const background = [];
    for (let i = 0; i < 3; i++) background.push(await open());
    for (const row of background) {
      // Match html-artifact-process: this non-Git fixture explicitly disables
      // capture through the public command before sending a prompt.
      const disabled = await rpc({ action: 'command', owner: row.owner, command: { type: 'prompt', message: '/gui-capture disable' } });
      assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
      const response = await rpc({ action: 'command', owner: row.owner,
        command: { type: 'prompt', id: crypto.randomUUID(), message: 'P5 offline fixture background' } });
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
    const streaming = async () => {
      const values = await Promise.all(background.map(row => rpc({ action: 'read', owner: row.owner, command: { type: 'get_state' } })));
      assert.ok(values.every(value => value.status === 200 && value.body.data.isStreaming), 'three independent fake Pi tasks overlap');
    };
    await streaming();
    await measure('health-during-three-background-runs', async () => { assert.equal((await api('/api/health')).body.app, 'pi-gui'); });
    await measure('list-during-three-background-runs', async () => {
      confirmList(await api('/api/sessions?project=' + encodeURIComponent(f.project)), f.historyIds);
    });
    await streaming();
    for (const row of background) await close(row);
    return { historyBytes: Buffer.byteLength(f.historyText), historySha256: sha(f.historyText), fakeSha256: sha(fake) };
  } finally {
    if (child.exitCode === null) {
      try {
        for (const row of (await rpc()).body.items.filter(row => row.owner)) await close(row);
        await ipc('app-update', 'prepare'); await ipc('app-update', 'shutdown');
        await Promise.race([exited, delay(12000).then(() => { throw Error('shutdown_timeout'); })]);
      } catch { child.kill('SIGKILL'); await exited; }
    }
  }
}

async function main() {
  if (process.argv.includes('--check-driver')) {
    const good = { status: 200, body: { ok: true, hasProject: true, sessions: [{ sessionId: 'history' }] } };
    assert.doesNotThrow(() => confirmList(good, ['history']));
    assert.throws(() => confirmList({ status: 200, body: { ok: false, hasProject: true, sessions: [] } }, ['history']));
    assert.throws(() => confirmList({ ...good, status: 500 }, ['history']));
    assert.throws(() => confirmList({ status: 200, body: { ...good.body, hasProject: false } }, ['history']));
    assert.throws(() => confirmList({ status: 200, body: { ...good.body, sessions: [] } }, ['history']));
    assert.throws(() => confirmList({ status: 200, body: { ...good.body, sessions: null } }, ['history']));
    console.log('P5 Runtime driver: 6/6 list semantic contracts; no fixture, backend or native process started'); return;
  }
  assert.equal(process.platform, 'win32');
  if (process.argv.includes('--prepare')) {
    const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p5-runtime-'));
    snapshot(world, 'baseline', BASE); console.log(world); return;
  }
  const world = checkedTemp(arg('--world', '')), label = arg('--state', 'baseline'), count = Number(arg('--samples', '30'));
  assert.ok(['baseline', 'candidate'].includes(label) || /^smoke(?:-\d+)?$/.test(label)); assert.ok(Number.isSafeInteger(count) && count > 0 && count <= 1000);
  const source = label === 'candidate' ? snapshot(world, label) : path.join(world, 'baseline');
  const output = path.join(world, label + '-results.json'); assert.ok(!fs.existsSync(output));
  const records = [], summary = () => [...new Set(records.map(row => row.operation))].map(operation => {
    const rows = records.filter(row => row.operation === operation), values = rows.map(row => row.wallMs).sort((a, b) => a - b);
    return { operation, samples: values.length, p50: values[Math.ceil(values.length * .5) - 1], p95: values[Math.ceil(values.length * .95) - 1],
      p99: values.length >= 100 ? values[Math.ceil(values.length * .99) - 1] : null, p99Evidence: values.length >= 100 ? 'empirical' : 'insufficient',
      maxEventLoopMs: Math.max(...rows.map(row => row.eventLoopMaxDelayMs || 0)) };
  });
  const sourceFiles = ['server.js', 'server/projects.js', 'server/ordinary-sessions.js', 'server/rpc-bridge.js',
    'server/session-runtime.js', 'server/session-history.js', 'server/project-config.js', 'server/sessions.js',
    'server/session-search.js', 'lib/secure-files.js', 'lib/assets.js', 'lib/session-jsonl.js', 'lib/session-derived-cache.js'];
  let fixtureIdentity;
  const save = () => fs.writeFileSync(output, JSON.stringify({ recordedAt: new Date().toISOString(), base: BASE, state: label,
    node: process.version, platform: process.platform, source: sourceFiles.map(file => ({ file,
      sha256: fs.existsSync(path.join(source, file)) ? sha(fs.readFileSync(path.join(source, file))) : null })),
    coldDefinition: 'Fresh backend and native helper processes per independent sample. OS filesystem cache is not cleared.',
    scope: 'Production HTTP/RPC/guardian and native filesystem; public-contract fake Pi and model metadata, no provider or renderer.',
    ioScope: 'Successful native bytesRead windows only; header/wire bytes separate. Internal failed reads, native writer hashes and physical device I/O unobserved.',
    cpuScope: 'Backend Node CPU/RSS only; guardian/Pi/helper CPU and OS physical I/O not covered by this observer.',
    runnerSha256: sha(fs.readFileSync(__filename)), fixtureIdentity, summary: summary(), records }, null, 2));
  for (let index = 0; index < count; index++) {
    fixtureIdentity = await sample(source, path.join(world, 'fixture'), index, records, save); save();
    console.log(label + ' ' + (index + 1) + '/' + count + ': verified');
  }
  console.log(output);
}
if (process.env.PI_GUI_P5_PRELOAD === '1') preload();
else if (require.main === module) main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
