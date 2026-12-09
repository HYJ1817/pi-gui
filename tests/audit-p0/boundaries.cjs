'use strict';
// Opt-in defect observations. A reproduced result is not a security acceptance.
const http = require('node:http');
const { fork } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { syncBuiltinESMExports } = require('node:module');
const zlib = require('node:zlib');
const { assert, fs, path, fixture, snapshot, inside } = require('./support.cjs');

function assertions() {
  let count = 0;
  return { check(fn) { fn(); count++; }, count: () => count };
}

function response() {
  return { status: null, chunks: [], writeHead(code) { this.status = code; return this; },
    end(chunk) { if (chunk !== undefined) this.chunks.push(String(chunk)); },
    value() { return JSON.parse(this.chunks.join('')); } };
}

async function call(handler, body, url = 'http://127.0.0.1/fixture', method = 'POST') {
  const req = new EventEmitter(); req.method = method; req.headers = {};
  const res = response();
  const pending = handler(req, res, new URL(url));
  setImmediate(() => { req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))); req.emit('end'); });
  await pending;
  return { status: res.status, value: res.value() };
}

function localRequest(port, { pathname = '/', method = 'GET', body, headers = {}, agent = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers, agent }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.once('error', reject); res.once('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.once('error', reject); req.setTimeout(5000, () => req.destroy(Object.assign(Error('timeout'), { code: 'PROBE_TIMEOUT' })));
    req.end(body);
  });
}

async function listen(server) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return server.address().port;
}

async function close(server) {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
}

async function crashProbe(id) {
  const a = assertions();
  const control = http.createServer((_req, res) => { res.writeHead(200); res.end('control'); });
  const controlPort = await listen(control);
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (['path', 'systemroot', 'windir', 'comspec', 'pathext', 'temp', 'tmp', 'tmpdir', 'systemdrive'].includes(key.toLowerCase())) env[key] = value;
  }
  const child = fork(path.join(__dirname, 'http-child.cjs'), [id], { env, execArgv: ['--unhandled-rejections=strict'],
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let fatal = null, stderrBytes = 0, exited = false, timedOut = false;
  child.stderr.on('data', chunk => { stderrBytes += chunk.length; });
  child.on('message', message => { if (message?.type === 'fatal-observation') fatal = message; });
  const exit = new Promise(resolve => child.once('close', (code, signal) => { exited = true; resolve({ code, signal }); }));
  const deadline = setTimeout(() => { timedOut = true; child.kill(); }, 15000);
  try {
    const ready = await new Promise((resolve, reject) => {
      child.on('message', message => { if (message?.type === 'ready') resolve(message); });
      child.once('error', reject); child.once('exit', () => reject(Error('target exited before ready')));
    });
    a.check(() => assert.equal(Boolean(control.address()) && !exited, true));
    const healthy = await localRequest(ready.port, { pathname: '/api/health' });
    a.check(() => assert.equal(healthy.status, 200));
    let requestError = null;
    try {
      await localRequest(ready.port, id === 'F-06'
        ? { pathname: '/api/status', headers: { Host: '[' } }
        : { pathname: '/api/sessions/delete', method: 'POST', body: 'null',
          headers: { Authorization: 'Bearer ' + ready.token, 'Content-Type': 'application/json' } });
    } catch (error) {
      if (error.code !== 'ECONNRESET') throw error;
      requestError = error.code;
    }
    const outcome = await exit;
    const independent = await localRequest(controlPort);
    a.check(() => assert.equal(timedOut, false));
    a.check(() => assert.equal(outcome.code, 1));
    a.check(() => assert.equal(outcome.signal, null));
    a.check(() => assert.equal(requestError, 'ECONNRESET'));
    a.check(() => assert.equal(independent.status, 200));
    a.check(() => assert.equal(independent.text, 'control'));
    a.check(() => assert.ok(fatal));
    a.check(() => assert.equal(id === 'F-06' ? fatal.invalidUrl && fatal.routerFrame : fatal.typeError && fatal.sessionsFrame, true));
    return { status: 'reproduced', checks: a.count(), evidence: { healthyStatus: healthy.status,
      targetExitCode: outcome.code, connectionReset: requestError === 'ECONNRESET', fatalRouterFrame: fatal.routerFrame,
      fatalSessionsFrame: fatal.sessionsFrame, independentListenerAlive: independent.status === 200, stderrBytes,
      productionHandler: id === 'F-06' ? 'createRouter' : 'createRouter+createSessions',
      authentication: id === 'F-06' ? 'malformed Host before token check' : 'synthetic private Bearer token' },
      limitation: 'Production handlers in a dedicated loopback HTTP grandchild; full server.js composition and real Pi are not started.' };
  } finally {
    clearTimeout(deadline);
    if (!exited) { child.kill(); await exit; }
    await close(control);
  }
}

async function mcpSecrets() {
  const a = assertions(), temp = fixture('mcp-secrets');
  const { createMcpNative } = await import('../../server/mcp-native.js');
  const cwd = temp.mkdir('project'), pkg = temp.mkdir('package');
  temp.write('package/package.json', JSON.stringify({ bin: { pi: 'cli.js' } }));
  temp.write('package/cli.js', 'throw Error("fixture CLI must never execute");\n');
  const sentinel = 'AUDIT_P0_SYNTHETIC_CREDENTIAL_VALUE';
  let calls = 0, leakedArgv = 0;
  const service = createMcpNative({ runtime: { getCurrentCwd: () => cwd },
    env: { HOME: temp.mkdir('home'), PI_CODING_AGENT_DIR: temp.mkdir('agent') }, resolvePackageDir: () => pkg,
    readTrust: async () => ({ trusted: true }), runCli: async (entry, argv) => {
      calls++; leakedArgv += Number(argv.some(value => value.includes(sentinel)));
      a.check(() => assert.equal(inside(temp.root, entry.entryPath), true));
      return { exitCode: 1, stderr: 'Authorization: Bearer ' + sentinel, stdout: '', timedOut: false, spawnFailed: false };
    } });
  const base = { action: 'add', name: 'audit', scope: 'user', expectedCwd: cwd };
  const shapes = [
    { transport: 'http', url: 'https://audit-user:' + sentinel + '@example.invalid/mcp' },
    { transport: 'http', url: 'https://example.invalid/mcp?access_token=' + sentinel },
    { transport: 'stdio', command: 'fixture-only', args: ['--token', sentinel] },
    { transport: 'stdio', command: 'fixture-only', args: ['--key=' + sentinel] },
  ];
  let responseLeaks = 0;
  for (const shape of shapes) {
    const before = calls;
    const result = await call(service.handleServers, { ...base, ...shape });
    a.check(() => assert.equal(calls, before + 1));
    a.check(() => assert.equal(result.status, 200));
    a.check(() => assert.equal(result.value.code, 'pi-error'));
    a.check(() => assert.equal(result.value.error.includes(sentinel), true));
    responseLeaks += Number(result.value.error.includes(sentinel));
  }
  const control = await call(service.handleServers, { ...base, transport: 'stdio', command: 'fixture-only', token: sentinel });
  a.check(() => assert.equal(control.value.code, 'secret-input-unsupported'));
  a.check(() => assert.equal(calls, shapes.length));
  a.check(() => assert.equal(leakedArgv, shapes.length));
  return { status: 'reproduced', checks: a.count(), evidence: { testedCredentialShapes: shapes.length,
    credentialArgvCount: leakedArgv, syntheticStderrResponseLeaks: responseLeaks, injectedRunnerCalls: calls,
    topLevelCredentialRejected: control.value.code === 'secret-input-unsupported', actualCliExecutions: 0 },
    limitation: 'All credential values are a synthetic sentinel; injected runner only, with no Pi, MCP server, model, DNS, or outbound request.' };
}

async function projectsEnospc() {
  const a = assertions(), temp = fixture('projects-enospc');
  const { createProjects } = await import('../../server/projects.js');
  const cwd = temp.mkdir('project');
  const file = temp.write('data/projects.json', JSON.stringify({ active: cwd, items: [{ path: cwd, name: 'fixture' }] }));
  const service = createProjects({ projectsFile: file, runtime: { getCurrentCwd: () => cwd }, restartPi() {}, isWin: process.platform === 'win32' });
  const before = snapshot(file), oldWrite = fs.writeFileSync;
  let injected = 0, failureCode = null;
  try {
    fs.writeFileSync = function(target, data, options) {
      if (path.resolve(String(target)) === file) {
        injected++;
        oldWrite.call(fs, target, '{"active":', options);
        throw Object.assign(Error('synthetic disk exhaustion'), { code: 'ENOSPC' });
      }
      return oldWrite.call(fs, target, data, options);
    };
    syncBuiltinESMExports();
    try { service.write({ active: cwd, items: [{ path: cwd, name: 'replacement' }] }); }
    catch (error) {
      if (error.code !== 'ENOSPC') throw error;
      failureCode = error.code;
    }
  } finally { fs.writeFileSync = oldWrite; syncBuiltinESMExports(); }
  const after = snapshot(file);
  const partialJson = fs.readFileSync(file, 'utf8');
  let validJson = true;
  try { JSON.parse(partialJson); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; validJson = false; }
  const listing = service.read();
  a.check(() => assert.equal(before.exists, true));
  a.check(() => assert.equal(injected, 1));
  a.check(() => assert.equal(failureCode, 'ENOSPC'));
  a.check(() => assert.equal(after.exists, true));
  a.check(() => assert.notEqual(after.sha256, before.sha256));
  a.check(() => assert.equal(after.bytes, 10));
  a.check(() => assert.equal(validJson, false));
  a.check(() => assert.deepEqual(listing.items, []));
  return { status: 'reproduced', checks: a.count(), evidence: { injectedFailures: injected, failureCode,
    before, after, postFailureJsonValid: validJson, postFailureProjectCount: listing.items.length },
    limitation: 'Deterministic writeFileSync fault after a truncated prefix, modeling partial ENOSPC; this does not exhaust the real disk.' };
}

async function titleBackupEio() {
  const a = assertions(), temp = fixture('title-eio');
  const { createSessionTitleStore } = await import('../../server/session-title-store.js');
  const dataDir = temp.mkdir('data');
  const file = temp.write('data/session-titles.json', '{broken title bytes for recovery');
  const before = snapshot(file), oldRename = fs.renameSync, oldUnlink = fs.unlinkSync;
  let backupFailures = 0, originalUnlinked = 0;
  let store;
  try {
    fs.renameSync = function(source, destination) {
      if (String(source) === file && String(destination).startsWith(file + '.corrupt-')) {
        backupFailures++;
        throw Object.assign(Error('synthetic backup I/O failure'), { code: 'EIO' });
      }
      return oldRename.call(fs, source, destination);
    };
    fs.unlinkSync = function(target) {
      if (String(target) === file) originalUnlinked++;
      return oldUnlink.call(fs, target);
    };
    syncBuiltinESMExports();
    store = createSessionTitleStore({ dataDir });
    const result = store.setManual('classic:audit-session', { title: 'replacement title' });
    a.check(() => assert.equal(result.manual.title, 'replacement title'));
  } finally { fs.renameSync = oldRename; fs.unlinkSync = oldUnlink; syncBuiltinESMExports(); }
  const after = snapshot(file), backups = fs.readdirSync(dataDir).filter(name => name.startsWith('session-titles.json.corrupt-'));
  const newFile = JSON.parse(fs.readFileSync(file, 'utf8'));
  a.check(() => assert.equal(backupFailures, 1));
  a.check(() => assert.equal(originalUnlinked, 1));
  a.check(() => assert.equal(backups.length, 0));
  a.check(() => assert.equal(after.exists, true));
  a.check(() => assert.notEqual(after.sha256, before.sha256));
  a.check(() => assert.equal(newFile.items.length, 1));
  a.check(() => assert.equal(store.resolve({ scope: 'classic', sessionId: 'audit-session' }).title, 'replacement title'));
  return { status: 'reproduced', checks: a.count(), evidence: { injectedBackupEioCount: backupFailures,
    originalUnlinkCount: originalUnlinked, corruptBackupCount: backups.length, replacementItems: newFile.items.length, before, after },
    limitation: 'Only the corrupt-original backup rename is faulted; replacement rename remains functional, and all writes stay in the unique TEMP data root.' };
}

async function deniedProcesses() {
  const a = assertions(), temp = fixture('denied-processes');
  const { createManagedProcesses } = await import('../../server/managed-processes.js');
  let launches = 0, denied = 0, canStartCalls = 0;
  const cwd = temp.mkdir('project');
  const service = createManagedProcesses({ context: () => ({ cwd, sessionId: 'audit-session' }),
    launch() { launches++; throw Error('must not launch'); }, canStart: () => { canStartCalls++; return false; } });
  try {
    const generation = service.snapshot().generation;
    service.enable(true, generation);
    const attempts = 700;
    for (let index = 0; index < attempts; index++) {
      let code = null;
      try { await service.action('start', { command: 'fixture-only', args: [] }, generation); }
      catch (error) {
        if (error.code !== 'process_limit') throw error;
        code = error.code;
      }
      a.check(() => assert.equal(code, 'process_limit'));
      denied += Number(code === 'process_limit');
    }
    const status = service.snapshot(), statusBytes = Buffer.byteLength(JSON.stringify(status));
    a.check(() => assert.equal(denied, attempts));
    a.check(() => assert.equal(canStartCalls, attempts));
    a.check(() => assert.equal(launches, 0));
    a.check(() => assert.equal(status.processes.length, attempts));
    a.check(() => assert.equal(status.processes.every(item => item.state === 'failed' && item.cleanupConfirmed && item.code === 'process_limit'), true));
    a.check(() => assert.equal(status.activeCount, 0));
    a.check(() => assert.ok(statusBytes > 131072));
    return { status: 'reproduced', checks: a.count(), evidence: { attempts, denied, canStartCalls, launches,
      retainedFailedRecords: status.processes.length, activeCount: status.activeCount, statusBytes,
      extensionResponseBudgetBytes: 131072, statusExceedsTransportBudget: statusBytes > 131072 },
      limitation: 'Managed-process status JSON is measured directly against the existing extension transport limit; no actual process or extension/Pi session is launched.' };
  } finally { await service.dispose(); }
}

// Minimal standards-shaped ZIP writer, including CRC, without dependencies.
function singleEntryZip(name, data) {
  const filename = Buffer.from(name), compressed = zlib.deflateRawSync(data);
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(filename.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10); central.writeUInt32LE(crc, 16); central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(data.length, 24); central.writeUInt16LE(filename.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + filename.length, 12);
  end.writeUInt32LE(local.length + filename.length + compressed.length, 16);
  return Buffer.concat([local, filename, compressed, central, filename, end]);
}

async function docxExpansion() {
  const a = assertions(), temp = fixture('docx-expansion');
  const extract = await import('../../lib/extract.js');
  const prefix = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>';
  const suffix = '</w:t></w:r></w:p></w:body></w:document>';
  const expandedBudget = 8 * 1024 * 1024;
  const textLength = expandedBudget - Buffer.byteLength(prefix + suffix);
  const xml = Buffer.from(prefix + 'x'.repeat(textLength) + suffix);
  const archive = singleEntryZip('word/document.xml', xml);
  const file = temp.write('bounded-expansion.docx', archive);
  const original = zlib.inflateRawSync;
  let inflatedBytes = 0, calls = 0, hadMaxOutputLength = false, parsed;
  const rssBefore = process.memoryUsage().rss;
  try {
    zlib.inflateRawSync = function(data, options) {
      calls++; hadMaxOutputLength ||= Boolean(options && Number.isFinite(options.maxOutputLength));
      const output = original.call(zlib, data, options); inflatedBytes += output.length; return output;
    };
    syncBuiltinESMExports();
    parsed = await extract.extract(file, 'bounded-expansion.docx');
  } finally { zlib.inflateRawSync = original; syncBuiltinESMExports(); }
  const rssAfter = process.memoryUsage().rss, clamped = extract.clampInline(parsed.text);
  a.check(() => assert.equal(xml.length, expandedBudget));
  a.check(() => assert.ok(archive.length < extract.maxBytes()));
  a.check(() => assert.equal(calls, 1));
  a.check(() => assert.equal(hadMaxOutputLength, false));
  a.check(() => assert.equal(inflatedBytes, expandedBudget));
  a.check(() => assert.equal(parsed.text.length, textLength));
  a.check(() => assert.equal(parsed.kind, 'text'));
  a.check(() => assert.equal(clamped.text.length, extract.MAX_INLINE_CHARS));
  a.check(() => assert.equal(clamped.truncated, true));
  a.check(() => assert.ok(parsed.text.length > clamped.text.length * 60));
  return { status: 'reproduced', checks: a.count(), evidence: { archiveBytes: archive.length,
    uploadLimitBytes: extract.maxBytes(), inflatedBytes, extractedTextChars: parsed.text.length,
    inlineChars: clamped.text.length, truncatedAfterExpansion: clamped.truncated, inflateMaxOutputLengthSupplied: hadMaxOutputLength,
    rssBefore, rssAfter, rssDeltaBytes: rssAfter - rssBefore, archive: snapshot(file) },
    limitation: 'Synthetic single-document ZIP is bounded to exactly 8 MiB expanded XML. RSS is an observational sample, not an acceptance threshold or an unbounded bomb test.' };
}

async function browserPermits() {
  const a = assertions();
  const { createBrowserAgentBridge } = require('../../electron/browser-agent-bridge.cjs');
  const NativeMap = globalThis.Map, maps = [];
  let actionCalls = 0, bridge;
  const target = { tabId: 'audit-tab', generation: 1, documentGeneration: 1, revision: 1 };
  const agent = { target: () => ({ ...target }), invalidate() {}, async setEnabled() {},
    async execute() { actionCalls++; return { ok: true }; } };
  try {
    // Observe only maps created by the unmodified production factory.
    // Restore before any asynchronous operation or server construction.
    globalThis.Map = class ObservedMap extends NativeMap { constructor(...args) { super(...args); maps.push(this); } };
    bridge = createBrowserAgentBridge({ agent, runtime: true, bodyTimeoutMs: 60000 });
  } finally { globalThis.Map = NativeMap; }
  const connectionAgent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  let retained = 0, oldestRemainingMs = 0, accepted = 0;
  const start = performance.now();
  try {
    await bridge.start();
    const connection = bridge.connection(), port = Number(new URL(connection.url).port);
    const post = (pathname, token, body) => localRequest(port, { pathname, method: 'POST',
      headers: { 'X-Pi-Browser-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body), agent: connectionAgent });
    const denied = await post('/state', '', { requestId: 'unauthorized' });
    a.check(() => assert.equal(denied.status, 403));
    const lifecycle = await post('/session', connection.token, { requestId: 'audit-lifecycle' });
    const credential = JSON.parse(lifecycle.text);
    a.check(() => assert.equal(lifecycle.status, 200));
    a.check(() => assert.equal(typeof credential.token, 'string'));
    const count = 5000;
    for (let index = 0; index < count; index++) {
      const result = await post('/state', credential.token, { requestId: 'audit-permit-' + index, tabId: target.tabId });
      const body = JSON.parse(result.text);
      a.check(() => assert.equal(result.status === 200 && body.ok === true && typeof body.nonce === 'string', true));
      accepted++;
    }
    const issued = maps.find(map => map.size && [...map.values()].every(value => value && typeof value.nonce === 'string' && value.target && Number.isFinite(value.expires)));
    a.check(() => assert.ok(issued, 'observed production permit map must be identifiable by record shape'));
    retained = issued.size;
    oldestRemainingMs = Math.min(...[...issued.values()].map(value => value.expires - Date.now()));
    a.check(() => assert.equal(accepted, count));
    a.check(() => assert.equal(retained, count));
    a.check(() => assert.ok(oldestRemainingMs > 0));
    a.check(() => assert.equal(actionCalls, 0));
    await bridge.stop();
    a.check(() => assert.equal(issued.size, 0));
    return { status: 'reproduced', checks: a.count(), evidence: { authenticatedStateRequests: accepted,
      retainedUnusedPermits: retained, oldestPermitRemainingMs: oldestRemainingMs,
      fixtureBodyTimeoutMs: 60000, actionCalls, unauthenticatedStatus: denied.status, clearedOnStop: issued.size === 0,
      elapsedMs: Math.round(performance.now() - start) },
      limitation: 'Production runtime bridge HTTP with a fake host and in-memory private fixture credentials. Factory-created Map observation and a 60-second injected expiry make accumulation measurable; this is authenticated session behavior, not an unauthenticated remote entry or real browser test.' };
  } finally { connectionAgent.destroy(); await bridge.stop(); }
}

async function statePrivacy() {
  const a = assertions(), temp = fixture('state-privacy');
  const [{ sanitizeModelEvent }, { createEventBus }, { createRpcBridge }, { createRouter }, { createAuth }] = await Promise.all([
    import('../../server/provider-auth-sdk.js'), import('../../server/sse.js'), import('../../server/rpc-bridge.js'),
    import('../../server/router.js'), import('../../server/auth.js'),
  ]);
  const sessionFile = temp.resolve('agent/sessions/private-fixture/session.jsonl');
  const event = { type: 'response', command: 'get_state', success: true,
    data: { sessionFile, sessionId: 'audit-session', model: null, apiKey: 'SYNTHETIC_PRIVATE_FIELD' } };
  const projected = sanitizeModelEvent(event);
  a.check(() => assert.equal(path.isAbsolute(sessionFile), true));
  a.check(() => assert.equal(projected.data.sessionFile, sessionFile));
  a.check(() => assert.equal(Object.hasOwn(projected.data, 'apiKey'), false));
  let spawns = 0;
  const runtime = { getCurrentCwd: () => temp.root, isShuttingDown: () => true };
  const rpc = createRpcBridge({ runtime, publish() {}, env: {}, isWin: process.platform === 'win32', piBin: 'fixture-only',
    spawnProcess() { spawns++; throw Error('must not launch Pi'); } });
  const bus = createEventBus({ getBridgeSnapshot: () => rpc.getState() });
  bus.publish(projected);
  let route;
  const server = http.createServer((req, res) => route(req, res));
  try {
    const port = await listen(server), token = require('node:crypto').randomBytes(32).toString('hex');
    route = createRouter({ auth: createAuth({ token, port, appId: 'audit-fixture', protocol: 1, version: 'fixture' }), rpc, sse: bus });
    const headers = { Authorization: 'Bearer ' + token };
    const status = await localRequest(port, { pathname: '/api/status', headers });
    const statusData = JSON.parse(status.text);
    a.check(() => assert.equal(status.status, 200));
    a.check(() => assert.equal(Object.hasOwn(statusData, 'sessionFile'), false));
    a.check(() => assert.equal(statusData.cwd, temp.root));
    const frames = await new Promise((resolve, reject) => {
      let settled = false;
      const req = http.get({ host: '127.0.0.1', port, path: '/api/events', headers, agent: false }, res => {
        let text = '';
        const values = [];
        res.on('data', chunk => {
          text += chunk.toString('utf8');
          const complete = text.split('\n\n');
          text = complete.pop();
          try {
            for (const part of complete) if (part.startsWith('data: ')) values.push(JSON.parse(part.slice(6)));
          } catch (error) { settled = true; req.destroy(); reject(error); return; }
          if (values.some(value => value.type === 'bridge_snapshot')) { settled = true; req.destroy(); resolve(values); }
        });
        res.once('error', error => { if (!settled) reject(error); });
        res.once('end', () => { if (!settled) reject(Error('SSE ended before bridge snapshot')); });
      });
      req.once('error', error => { if (!settled) reject(error); });
      req.setTimeout(5000, () => req.destroy(Object.assign(Error('timeout'), { code: 'PROBE_TIMEOUT' })));
    });
    const stateFrame = frames.find(value => value.type === 'response' && value.command === 'get_state');
    const bridgeFrame = frames.find(value => value.type === 'bridge_snapshot');
    a.check(() => assert.ok(stateFrame));
    a.check(() => assert.equal(stateFrame._replay, true));
    a.check(() => assert.equal(stateFrame.data.sessionFile, sessionFile));
    a.check(() => assert.equal(bridgeFrame.cwd, temp.root));
    a.check(() => assert.equal(Object.hasOwn(bridgeFrame, 'sessionFile'), false));
    a.check(() => assert.equal(spawns, 0));
    return { status: 'reproduced', checks: a.count(), evidence: { sanitizedGetStateRetainsAbsoluteSessionFile: true,
      nativeStateSseReplayRetainsSessionFile: stateFrame.data.sessionFile === sessionFile,
      actualBridgeStatusHasSessionFile: Object.hasOwn(statusData, 'sessionFile'),
      actualBridgeStatusRetainsCwd: statusData.cwd === temp.root, actualBridgeSnapshotRetainsCwd: bridgeFrame.cwd === temp.root,
      actualBridgeSnapshotHasSessionFile: Object.hasOwn(bridgeFrame, 'sessionFile'), spawns },
      limitation: 'A native-shaped synthetic get_state response is passed through the production sanitizer and real local SSE. Actual unstarted createRpcBridge.getState() is used for HTTP status/snapshot: it retains cwd but has no sessionFile. No full server.js/Pi/renderer end-to-end proof, UI rendering, or cross-origin file-access claim.' };
  } finally { bus.closeAll(); await close(server); await rpc.stop(); }
}

module.exports = { cases: { 'F-06': () => crashProbe('F-06'), 'F-07': () => crashProbe('F-07'),
  'F-08': mcpSecrets, 'F-09': projectsEnospc, 'F-10': titleBackupEio, 'F-11': deniedProcesses,
  'F-12': docxExpansion, 'F-13': browserPermits, 'F-16': statePrivacy } };
