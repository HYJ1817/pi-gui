'use strict';
// Windows qualification for the P1 read contract. The first six cases retain
// the original contention-suite safety purposes, using read-window invalidation
// instead of the obsolete append-stale/hash-and-recapture expectation:
// 1 release/retry; 2 bounded exhaustion; 3-4 leaf/root replacement refusal;
// 5 per-row native refusal detail; 6 nontransient parent refusal without retry.
// TEMP source insertion only adds barriers after the real R-only oplock grant
// and before a later OpenRoot. Request/response bytes and access/share flags are
// untouched. The separate plain worker exercises unmodified production source.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork, spawn } = require('node:child_process');
const { Socket } = require('node:net');
const { Readable } = require('node:stream');
const timestamp = '2026-12-11T00:00:00.000Z';
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const identity = file => { const stat = fs.statSync(file, { bigint: true }); return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`; };
let passed = 0, failed = 0, assertions = 0;
const equal = (...args) => { assertions++; assert.equal(...args); };
const deep = (...args) => { assertions++; assert.deepEqual(...args); };
const truth = (...args) => { assertions++; assert.ok(...args); };
const rejects = (...args) => { assertions++; return assert.rejects(...args); };
const tick = () => new Promise(resolve => setImmediate(resolve));
function inside(root, file) {
  const relative = path.relative(path.resolve(root), path.resolve(file));
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
function witness(frame, value) {
  return Number.isSafeInteger(value?.scopeIndex)
    ? { version: value.version, path: value.path, ...frame.witnessScopes[value.scopeIndex], target: value.target,
      ...(value.authorization ? { authorization: value.authorization } : {}) } : value;
}
function protocol(f, hooks = {}) {
  const originalWrite = Socket.prototype.write, originalEmit = Readable.prototype.emit;
  const requests = new Map(), streams = new WeakMap(), reads = [], responses = [];
  let observerError;
  function dispatched(frame) {
    const request = frame?.request;
    if (!request || request.root !== f.root) return;
    const item = { frame, request };
    requests.set(frame.id, item); hooks.dispatched?.(item);
  }
  function header(frame) {
    const item = requests.get(frame?.id);
    if (!item || frame.version !== 1 || !frame.response) return null;
    item.response = frame.response; responses.push(item); hooks.header?.(item);
    return item;
  }
  function complete(item, frame, body) {
    if (!item || !['read', 'readMany'].includes(item.request.op) || frame.response.ok !== true) return;
    const rows = item.request.op === 'readMany' ? frame.response.value : [frame.response.value];
    rows.forEach((row, index) => {
      const relative = item.request.op === 'readMany' ? item.request.items[index].path : item.request.path;
      if (relative === f.relative && !row.failed) reads.push({ item, row,
        bytes: Buffer.from(body.subarray(row.rawOffset, row.rawOffset + row.rawLength)) });
    });
  }
  function data(stream, chunk) {
    let state = streams.get(stream);
    if (!state) { state = { chunks: [], size: 0, raw: null }; streams.set(stream, state); }
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let offset = 0;
    while (offset < bytes.length) {
      if (state.raw) {
        const raw = state.raw, count = Math.min(raw.size - raw.used, bytes.length - offset);
        raw.chunks.push(bytes.subarray(offset, offset + count)); raw.used += count; offset += count;
        if (raw.used === raw.size) { complete(raw.item, raw.frame, Buffer.concat(raw.chunks, raw.size)); state.raw = null; }
        continue;
      }
      const newline = bytes.indexOf(0x0a, offset), end = newline < 0 ? bytes.length : newline;
      state.chunks.push(bytes.subarray(offset, end)); state.size += end - offset;
      if (state.size > 16 * 1024 * 1024) throw Error('fixture_observer_header_limit');
      offset = newline < 0 ? end : newline + 1;
      if (newline < 0) break;
      const line = Buffer.concat(state.chunks, state.size); state.chunks = []; state.size = 0;
      let frame; try { frame = JSON.parse(line.toString('utf8')); } catch { continue; }
      const item = header(frame);
      if (frame.format === 'raw-v1' && Number.isSafeInteger(frame.rawByteCount) && frame.rawByteCount > 0)
        state.raw = { frame, item, size: frame.rawByteCount, used: 0, chunks: [] };
      else complete(item, frame, Buffer.alloc(0));
    }
  }
  Socket.prototype.write = function(chunk, ...rest) {
    try { if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) for (const line of String(chunk).split(/\r?\n/)) {
      let frame; try { frame = JSON.parse(line); } catch { continue; } dispatched(frame);
    } } catch (error) { observerError ||= error; }
    return originalWrite.call(this, chunk, ...rest);
  };
  Readable.prototype.emit = function(event, ...args) {
    if (event === 'data') try { data(this, args[0]); } catch (error) { observerError ||= error; }
    return originalEmit.call(this, event, ...args);
  };
  return { requests, reads, responses,
    verify() { if (observerError) throw observerError; },
    close() { Socket.prototype.write = originalWrite; Readable.prototype.emit = originalEmit; },
    readRequests() { return [...requests.values()].filter(item => ['read', 'readMany'].includes(item.request.op)); },
    failures() { return responses.flatMap(item => item.response.ok === false ? [item.response]
      : item.request.op === 'readMany' ? item.response.value.filter(row => row.failed) : []); },
    assertOriginalScope() {
      const items = this.readRequests(); truth(items.length > 0, 'real native reads were dispatched');
      const first = items[0], root = witness(first.frame, first.request.rootWitness);
      const leaf = witness(first.frame, first.request.op === 'readMany' ? first.request.items[0].witness : first.request.witness);
      equal(leaf.authorization, 'read', 'the leaf carries read-only authorization');
      equal(leaf.target.contentHash, undefined, 'pure authorization does not cache whole-file content');
      for (const item of items) {
        deep(witness(item.frame, item.request.rootWitness), root, 'retry retains the exact original root witness');
        const actual = witness(item.frame, item.request.op === 'readMany' ? item.request.items[0].witness : item.request.witness);
        deep(actual, leaf, 'retry retains the exact original parent and leaf authorization');
        equal(item.request.readOnly, true, 'all summary bodies use the pure-read contract');
      }
      const ordered = [...requests.values()];
      equal(ordered.slice(ordered.indexOf(first) + 1).filter(item => item.request.op === 'capture').length, 0,
        'read-window retry never broadens authority with a fresh capture');
      return leaf;
    },
    assertBody(summary, expected) {
      truth(summary, 'strict UUID lookup retains the persisted session');
      equal(summary.sessionId, f.nativeId); equal(summary.file, f.file);
      equal(summary.readState, 'complete'); equal(summary.truncated, false);
      const observed = reads.at(-1); truth(observed, 'the consumer received an actual native raw body');
      equal(observed.bytes.length, expected.length); equal(digest(observed.bytes), digest(expected));
      equal(summary.bytes, expected.length); equal(summary.bytesRead, expected.length);
      equal(summary.readVersion?.kind, 'ntfs-oplock-v1');
      equal(summary.readVersion?.sha256, digest(expected), 'window SHA binds the returned bytes');
      equal(summary.witness.target.identity, summary.readVersion?.identity);
      equal(observed.row.readVersion?.sha256, digest(expected));
      equal(digest(fs.readFileSync(f.file)), digest(expected), 'readers do not change session bytes');
    },
    evidence() { return { requests: this.readRequests().map(item => item.request.op),
      failures: this.failures().map(row => ({ code: row.code, stage: row.stage, status: row.status })),
      rawReads: reads.map(read => ({ bytes: read.bytes.length, sha256: digest(read.bytes) })) }; }
  };
}
function literal(value) { return '@"' + value.replace(/"/g, '""') + '"'; }
function instrumentHelper(tmp) {
  const helper = path.resolve(__dirname, '../server/secure-files-native.ps1'), original = fs.readFileSync;
  let count = 0;
  const barrier = (world, stem) => `var p1FixtureWorld=${world};if(p1FixtureWorld.StartsWith(${literal(tmp + path.sep)},StringComparison.OrdinalIgnoreCase)&&System.IO.File.Exists(System.IO.Path.Combine(p1FixtureWorld,"${stem}.armed"))){string p1FixtureToken=Guid.NewGuid().ToString("N"),p1FixtureGate=System.IO.Path.Combine(p1FixtureWorld,"${stem}-"+p1FixtureToken);System.IO.File.WriteAllText(p1FixtureGate+".ready","ready");var p1FixtureDeadline=DateTime.UtcNow.AddSeconds(20);while(!System.IO.File.Exists(p1FixtureGate+".release")){if(DateTime.UtcNow>p1FixtureDeadline)Refuse("secure_files_refused","fixture_gate_timeout");System.Threading.Thread.Sleep(1);}}`;
  fs.readFileSync = function(file, ...rest) {
    const raw = original.call(this, file, ...rest);
    if (typeof file !== 'string' || path.resolve(file) !== helper) return raw;
    let text = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw;
    const marker = '/* SECURE_FILES_READ_BEFORE_BYTES */', rootMarker = 'Scope s=OpenRoot(root);';
    assert.equal(text.split(marker).length, 2, 'one read-window qualification marker');
    assert.equal(text.split(rootMarker).length, 2, 'one exact pre-root qualification boundary');
    text = text.replace(marker, barrier('System.IO.Path.GetFullPath(System.IO.Path.Combine(o.Scope.Full,"..",".."))', 'window'));
    // The second scope is used only after a refused response; the old request
    // has disposed its directory handles before a replacement can be installed.
    text = text.replace(rootMarker, '{' + barrier('System.IO.Path.GetFullPath(System.IO.Path.Combine(root,"..",".."))', 'before-root') + '}' + rootMarker);
    count++; return Buffer.isBuffer(raw) ? Buffer.from(text) : text;
  };
  return { count: () => count, close() { fs.readFileSync = original; } };
}
function gate(f, stem, action, { once = true } = {}) {
  const armed = path.join(f.world, stem + '.armed'), seen = new Set();
  let error, calls = 0;
  fs.writeFileSync(armed, 'armed');
  function scan() {
    for (const name of fs.readdirSync(f.world)) {
      if (!name.startsWith(stem + '-') || !name.endsWith('.ready') || seen.has(name)) continue;
      seen.add(name); calls++;
      const finish = () => {
        if (once) fs.rmSync(armed, { force: true });
        fs.writeFileSync(path.join(f.world, name.slice(0, -6) + '.release'), 'release');
      };
      try {
        const result = action(calls);
        if (result && typeof result.then === 'function') result.catch(caught => { error ||= caught; }).finally(finish);
        else finish();
      } catch (caught) { error ||= caught; finish(); }
    }
  }
  const watcher = fs.watch(f.world, scan); scan();
  return { calls: () => calls, verify() { if (error) throw error; },
    close() { watcher.close(); fs.rmSync(armed, { force: true }); scan(); } };
}
async function fixture(tmp, label) {
  const { createSessions } = await import('../server/sessions.js');
  const { createSessionSearch } = await import('../server/session-search.js');
  const world = path.join(tmp, label), project = path.join(world, 'project'), agent = path.join(world, 'agent');
  const root = path.join(agent, 'sessions'), bucket = path.join(root, '--' + project.replace(/[\\/:]/g, '-') + '--');
  fs.mkdirSync(project, { recursive: true }); fs.mkdirSync(bucket, { recursive: true });
  const nativeId = crypto.randomUUID(), file = path.join(bucket, `2026-12-11T00-00-00-000Z_${nativeId}.jsonl`);
  const initial = Buffer.from([
    { type: 'session', version: 3, id: nativeId, timestamp, cwd: project },
    { type: 'message', id: 'initial-user', parentId: null, timestamp,
      message: { role: 'user', content: [{ type: 'text', text: 'ORIGINALBODYMARK fixture text' }] } },
  ].map(JSON.stringify).join('\n') + '\n');
  const append = Buffer.from(JSON.stringify({ type: 'session_info', name: 'contention appended title' }) + '\n');
  const replacement = Buffer.from(initial.toString('utf8').replace('ORIGINALBODYMARK', 'SENTINELBODYMARK'));
  const sentinel = path.join(world, 'sentinel.bin'); fs.writeFileSync(file, initial); fs.writeFileSync(sentinel, replacement);
  const runtime = { getCurrentCwd: () => project };
  const sessions = createSessions({ runtime, dataDir: path.join(world, 'data'), env: { HOME: world, PI_CODING_AGENT_DIR: agent } });
  const search = createSessionSearch({ runtime, sessions });
  return { world, project, root, bucket, file, nativeId, initial, append, sentinel, replacement, sessions, search,
    relative: path.relative(root, file).split(path.sep).join('/') };
}
const lookup = f => f.sessions.resolveByUuidAsync(f.nativeId, f.project, { requireComplete: true });
async function test(name, run) {
  const before = assertions;
  try { await run(); passed++; console.log('ok ' + name + ` (${assertions - before} assertions)`); }
  catch (error) { failed++; console.error('not ok ' + name + ': ' + (error.stack || error)); }
}
function printEvidence(observer) { console.log('NATIVE_READ_WINDOW ' + JSON.stringify(observer.evidence())); }
async function faultCases(tmp) {
  await test('same-object append breaks one real read window and retries under the original witnesses', async () => {
    const f = await fixture(tmp, 'released'), firstIdentity = identity(f.file), observer = protocol(f);
    const window = gate(f, 'window', () => fs.appendFileSync(f.file, f.append));
    try {
      const result = await lookup(f); window.verify(); observer.verify();
      equal(window.calls(), 1, 'actual append overlaps a granted native read window');
      equal(identity(f.file), firstIdentity); observer.assertOriginalScope();
      equal(observer.failures().length, 1); truth(['secure_files_read_changed', 'secure_files_read_unknown'].includes(observer.failures()[0].code));
      equal(observer.readRequests().length, 2, 'one interrupted batch is followed by one bounded read');
      equal(observer.reads.length, 1, 'only the stable retry publishes bytes');
      observer.assertBody(result, Buffer.concat([f.initial, f.append])); equal(result.title, 'contention appended title');
      equal(result.messageCount, 1); printEvidence(observer);
    } finally { window.close(); observer.close(); }
  });
  await test('continuous real append exhausts finite read windows without claiming the session disappeared', async () => {
    const f = await fixture(tmp, 'exhausted'), before = identity(f.file), observer = protocol(f);
    const window = gate(f, 'window', () => fs.appendFileSync(f.file, f.append), { once: false });
    try {
      await rejects(lookup(f), { code: 'session_lookup_unconfirmed' }); window.verify(); observer.verify();
      equal(window.calls(), 4, 'one batch plus three retries is the complete bounded read budget');
      equal(observer.readRequests().length, 4); equal(observer.failures().length, 4); equal(observer.reads.length, 0);
      truth(observer.failures().every(row => ['secure_files_read_changed', 'secure_files_read_unknown'].includes(row.code)));
      observer.assertOriginalScope(); equal(identity(f.file), before);
      window.close(); const expected = Buffer.concat([f.initial, ...Array(4).fill(f.append)]);
      observer.assertBody(await lookup(f), expected); printEvidence(observer);
    } finally { window.close(); observer.close(); }
  });
  for (const operation of ['list', 'search']) await test('continuous real append makes ' + operation + ' explicitly unconfirmed and quiet recovery restores the session', async () => {
    const f = await fixture(tmp, 'exhausted-' + operation), before = identity(f.file), observer = protocol(f);
    const appended = [];
    const window = gate(f, 'window', () => {
      const id = 'contention-info-' + (appended.length + 1);
      const bytes = Buffer.from(JSON.stringify({ type: 'session_info', id,
        parentId: appended.length ? 'contention-info-' + appended.length : 'initial-user', timestamp,
        name: 'contention appended title' }) + '\n');
      fs.appendFileSync(f.file, bytes); appended.push(bytes);
    }, { once: false });
    try {
      const result = operation === 'list' ? await f.sessions.list() : await f.search.search('ORIGINALBODYMARK');
      window.verify(); observer.verify(); observer.assertOriginalScope();
      equal(result.ok, false); equal(result.code, 'session_lookup_unconfirmed'); equal(result.hasProject, true);
      deep(operation === 'list' ? result.sessions : result.results, []);
      equal(window.calls(), 4, 'one batch plus three retries is the complete bounded read budget');
      equal(observer.readRequests().length, 4); equal(observer.failures().length, 4); equal(observer.reads.length, 0);
      truth(observer.failures().every(row => ['secure_files_read_changed', 'secure_files_read_unknown'].includes(row.code)));
      equal(identity(f.file), before);
      window.close(); const expected = Buffer.concat([f.initial, ...appended]);
      observer.assertBody(await lookup(f), expected);
      const quiet = operation === 'list' ? await f.sessions.list() : await f.search.search('ORIGINALBODYMARK');
      equal(quiet.ok, true);
      equal((operation === 'list' ? quiet.sessions : quiet.results).length, 1);
      equal((operation === 'list' ? quiet.sessions : quiet.results)[0].sessionId, f.nativeId);
      printEvidence(observer);
    } finally { window.close(); observer.close(); }
  });
  for (const target of ['leaf', 'root']) await test('a broken read window followed by ' + target + ' replacement refuses replacement bytes', async () => {
    const f = await fixture(tmp, 'replace-' + target), sentinelBefore = digest(fs.readFileSync(f.sentinel));
    let beforeRoot, replaced = 0;
    const observer = protocol(f, { header(item) {
      if (beforeRoot || !['read', 'readMany'].includes(item.request.op)) return;
      const failure = item.response.ok === false ? item.response : item.response.value.find?.(row => row.failed);
      if (!failure) return;
      beforeRoot = gate(f, 'before-root', () => {
        const source = target === 'leaf' ? f.file : f.root, parked = source + '.original';
        truth(inside(f.world, source) && inside(f.world, parked));
        fs.renameSync(source, parked); fs.mkdirSync(f.bucket, { recursive: true }); fs.copyFileSync(f.sentinel, f.file); replaced++;
      });
    } });
    const window = gate(f, 'window', () => fs.appendFileSync(f.file, f.append));
    try {
      await rejects(lookup(f), { code: 'session_lookup_unconfirmed' }); window.verify(); beforeRoot?.verify(); observer.verify();
      equal(window.calls(), 1); equal(beforeRoot?.calls(), 1); equal(replaced, 1); observer.assertOriginalScope();
      equal(observer.reads.length, 0, 'neither the broken old window nor replacement publishes a raw body');
      equal(observer.failures().length, 2, 'the identity refusal is not retried as transient contention');
      truth(['secure_files_stale', 'secure_files_refused'].includes(observer.failures()[1].code));
      equal(digest(fs.readFileSync(f.sentinel)), sentinelBefore);
      equal(digest(fs.readFileSync(f.file)), digest(f.replacement));
      const parked = target === 'leaf' ? f.file + '.original' : path.join(f.root + '.original', f.relative);
      equal(digest(fs.readFileSync(parked)), digest(Buffer.concat([f.initial, f.append]))); printEvidence(observer);
    } finally { window.close(); beforeRoot?.close(); observer.close(); }
  });
  await test('a real writable mapping preserves per-row unknown detail and quiet original-scope recovery', async () => {
    const f = await fixture(tmp, 'batch-released'); let released = false, beforeRoot;
    fs.appendFileSync(f.file, f.append);
    const script = path.join(f.world, 'mapping.ps1');
    fs.writeFileSync(script, `param([string]$Target)
$ErrorActionPreference='Stop'
$f=[IO.File]::Open($Target,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite)
$m=[IO.MemoryMappedFiles.MemoryMappedFile]::CreateFromFile($f,[guid]::NewGuid().ToString('N'),0,[IO.MemoryMappedFiles.MemoryMappedFileAccess]::ReadWrite,[IO.HandleInheritability]::None,$true)
$v=$m.CreateViewAccessor()
try{[Console]::Out.WriteLine('ready');[Console]::Out.Flush();[Console]::In.ReadLine()|Out-Null}
finally{$v.Dispose();$m.Dispose();$f.Dispose()}
`);
    const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const holder = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, f.file],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    holder.stdout.setEncoding('utf8'); holder.stderr.setEncoding('utf8');
    holder.stderr.on('data', text => { stderr += text; });
    const ready = new Promise((resolve, reject) => {
      holder.once('error', reject);
      holder.stdout.on('data', text => { stdout += text; if (stdout.includes('ready')) resolve(); });
      holder.once('exit', () => { if (!stdout.includes('ready')) reject(Error('mapping_not_ready:' + stderr)); });
    });
    const closed = new Promise((resolve, reject) => {
      holder.once('error', reject);
      holder.once('close', code => { try { equal(code, 0, stderr); equal(stderr, ''); resolve(); } catch (error) { reject(error); } });
    });
    closed.catch(() => {});
    await ready;
    const observer = protocol(f, { header(item) {
      if (released || item.request.op !== 'readMany') return;
      beforeRoot = gate(f, 'before-root', () => closed);
      holder.stdin.end('\n'); released = true;
    } });
    try {
      const result = await lookup(f); observer.verify(); observer.assertOriginalScope();
      beforeRoot?.verify(); await closed; equal(released, true); equal(beforeRoot?.calls(), 1); equal(observer.failures().length, 1);
      const failure = observer.failures()[0]; equal(failure.code, 'secure_files_read_unknown');
      equal(failure.stage, 'oplock_grant'); equal(failure.status, '0000012c', 'the real writable-mapping grant refusal is preserved');
      equal(observer.readRequests().length, 2); equal(observer.reads.length, 1);
      observer.assertBody(result, Buffer.concat([f.initial, f.append])); printEvidence(observer);
    } finally { if (!released) holder.stdin.end('\n'); await closed; beforeRoot?.close(); observer.close(); }
  });
  await test('a real nonsharing parent refusal fails closed after the original parent is restored', async () => {
    const f = await fixture(tmp, 'batch-nonsharing'), sentinelBefore = digest(fs.readFileSync(f.sentinel));
    let parked = null, restored = false;
    const observer = protocol(f, { dispatched(item) {
      if (restored || parked !== null || item.request.op !== 'readMany') return;
      parked = f.bucket + '.original'; fs.renameSync(f.bucket, parked); fs.writeFileSync(f.bucket, f.replacement);
    }, header(item) {
      if (!parked || item.request.op !== 'readMany') return;
      fs.unlinkSync(f.bucket); fs.renameSync(parked, f.bucket); parked = null; restored = true;
    } });
    try {
      await rejects(lookup(f), { code: 'session_lookup_unconfirmed' }); observer.verify(); observer.assertOriginalScope();
      equal(restored, true); equal(parked, null); equal(observer.readRequests().length, 1);
      equal(observer.failures().length, 1); equal(observer.failures()[0].code, 'secure_files_refused');
      equal(observer.reads.length, 0, 'nonsharing refusal cannot authorize any body or scope retry');
      equal(digest(fs.readFileSync(f.sentinel)), sentinelBefore);
      observer.assertBody(await lookup(f), f.initial); printEvidence(observer);
    } finally {
      if (parked) { fs.unlinkSync(f.bucket); fs.renameSync(parked, f.bucket); }
      observer.close();
    }
  });
}
async function appendWorker() {
  const file = process.argv[3]; let n = 0, parent = 'initial-user';
  process.on('message', message => {
    if (message === 'stop') { process.disconnect(); return; }
    if (message !== 'append') return;
    const id = 'live-' + (++n), bytes = Buffer.from(JSON.stringify({ type: 'message', id, parentId: parent, timestamp,
      message: { role: n % 2 ? 'user' : 'assistant', content: [{ type: 'text', text: 'LIVEAPPENDMARK ' + n }] } }) + '\n');
    try { fs.appendFileSync(file, bytes); parent = id; process.send({ ok: true, n, bytes: bytes.toString('base64') }); }
    catch (error) { process.send({ ok: false, n, code: error.code }); }
  });
  process.send({ ready: true });
}
async function plainProductCases(tmp) {
  await test('unmodified production list, search and strict UUID lookup coexist with a real Pi-style append process', async () => {
    const f = await fixture(tmp, 'plain-parallel'), originalIdentity = identity(f.file);
    const child = fork(__filename, ['--append-worker', f.file], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
    const messages = [], appended = []; let inFlight, readyResolve, readyReject, stderr = '';
    const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    child.stderr.setEncoding('utf8'); child.stderr.on('data', text => { stderr += text; });
    child.on('message', message => { if (message.ready) readyResolve(); else { messages.push(message); if (message.ok) appended.push(Buffer.from(message.bytes, 'base64')); const pending = inFlight; inFlight = null; pending?.resolve(message); } });
    const ended = error => { readyReject(error); inFlight?.reject(error); inFlight = null; };
    child.once('error', ended); child.once('exit', code => ended(Error('append_fixture_exited:' + code)));
    const append = () => new Promise((resolve, reject) => { inFlight = { resolve, reject }; child.send('append', error => { if (error) reject(error); }); });
    let rounds = 0, overlappingAppends = 0;
    try {
      await ready;
      for (let round = 0; round < 3; round++) {
        let dispatches = 0, active = true, appendStarted = false, writeResolve, writeReject;
        const writes = new Promise((resolve, reject) => { writeResolve = resolve; writeReject = reject; });
        const observer = protocol(f, { dispatched(item) {
          if (['readMany', 'read', 'list'].includes(item.request.op)) dispatches++;
          if (appendStarted || !['readMany', 'read'].includes(item.request.op)) return;
          truth(active, 'the Pi-style append starts while product readers are pending');
          appendStarted = true;
          append().then(() => { overlappingAppends++; writeResolve(); }, writeReject);
        } });
        const readers = Promise.allSettled([f.sessions.list(), f.search.search('ORIGINALBODYMARK'), lookup(f)]).finally(() => { active = false; });
        writes.catch(() => {});
        const results = await readers; observer.verify(); truth(appendStarted); await writes; observer.close();
        truth(dispatches >= 3, 'all product readers use actual native requests');
        equal(results[0].status, 'fulfilled'); equal(results[0].value.ok, true);
        const listed = results[0].value.sessions.find(item => item.sessionId === f.nativeId);
        truth(listed || results[0].value.diagnostics.length > 0, 'unconfirmed listing is diagnosed instead of silent disappearance');
        equal(results[1].status, 'fulfilled'); equal(results[1].value.ok, true);
        truth(results[1].value.results.length === 1 || results[1].value.scanned.skipped > 0,
          'unstable body is an explicit skipped search, never a false confirmed absence');
        if (results[2].status === 'rejected') equal(results[2].reason.code, 'session_lookup_unconfirmed');
        else { truth(results[2].value, 'an established UUID cannot become a confirmed missing result'); equal(results[2].value.sessionId, f.nativeId); }
        rounds++;
      }
      equal(rounds, 3); truth(overlappingAppends >= 3);
      equal(messages.filter(message => !message.ok).length, 0, 'every real Pi-style append succeeds, including during product reads');
      equal(identity(f.file), originalIdentity);
      const expected = Buffer.concat([f.initial, ...appended]); equal(fs.statSync(f.file).size, expected.length);
      equal(digest(fs.readFileSync(f.file)), digest(expected), 'all acknowledged Pi append bytes are present exactly once');
      const observer = protocol(f);
      try { observer.assertBody(await lookup(f), expected); observer.verify(); } finally { observer.close(); }
      const quiet = await f.search.search('LIVEAPPENDMARK'); equal(quiet.results.length, 1); equal(quiet.scanned.skipped, 0);
      equal(quiet.scanned.bytes, expected.length); equal((await f.sessions.list()).sessions[0].sessionId, f.nativeId);
      equal(stderr, ''); console.log('P1_PLAIN_CONCURRENCY ' + JSON.stringify({ rounds, appendsWhileRequestsPending: overlappingAppends, bytes: expected.length, sha256: digest(expected), appendFailures: 0 }));
    } finally {
      if (child.connected) child.send('stop');
      await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
    }
  });
  await test('same-identity rewrite with restored mtime and truncate invalidate actual search bytes', async () => {
    const f = await fixture(tmp, 'rewrite-cache'), before = identity(f.file);
    // Use an exactly representable FILETIME so restoring via Node's Date API
    // also restores the original metadata, including sub-millisecond rounding.
    fs.utimesSync(f.file, new Date(timestamp), new Date(timestamp));
    const originalStat = fs.statSync(f.file);
    equal((await f.search.search('ORIGINALBODYMARK')).results.length, 1);
    const replacement = Buffer.from(f.initial.toString().replace('ORIGINALBODYMARK', 'REWRITTENBODYMRK'));
    equal(replacement.length, f.initial.length); fs.writeFileSync(f.file, replacement); fs.utimesSync(f.file, originalStat.atime, originalStat.mtime);
    equal(identity(f.file), before); equal(fs.statSync(f.file).mtimeMs, originalStat.mtimeMs);
    const rewritten = await f.search.search('REWRITTENBODYMRK'), stale = await f.search.search('ORIGINALBODYMARK');
    equal(rewritten.results.length, 1); equal(stale.results.length, 0); equal(stale.scanned.skipped, 0);
    equal(rewritten.scanned.bytes, replacement.length);
    const observer = protocol(f);
    try { observer.assertBody(await lookup(f), replacement); } finally { observer.close(); }
    const header = Buffer.from(f.initial.subarray(0, f.initial.indexOf(0x0a) + 1));
    fs.truncateSync(f.file, header.length); equal(identity(f.file), before); equal(digest(fs.readFileSync(f.file)), digest(header));
    const truncated = await f.search.search('REWRITTENBODYMRK'); equal(truncated.results.length, 0); equal(truncated.scanned.skipped, 0);
    equal(truncated.scanned.bytes, header.length); const summary = await lookup(f); truth(summary); equal(summary.sessionId, f.nativeId);
    equal(summary.messageCount, 0); equal(summary.readVersion.sha256, digest(header)); equal(summary.bytesRead, header.length);
  });
  await test('a stable header and incomplete native JSONL tail retain UUID identity without stale branch search', async () => {
    const f = await fixture(tmp, 'half-tail'), before = identity(f.file);
    equal((await f.search.search('ORIGINALBODYMARK')).results.length, 1);
    const partial = Buffer.from('{"type":"message","id":"partial","parentId":"initial-user","message":{"role":"assistant","content":[{"type":"text","text":"TAILBODYMARK');
    fs.appendFileSync(f.file, partial); const partialBytes = Buffer.concat([f.initial, partial]);
    const observer = protocol(f);
    try {
      const summary = await lookup(f); observer.assertBody(summary, partialBytes); equal(summary.incompleteTail, true);
      equal(summary.sessionId, f.nativeId); equal(identity(f.file), before);
    } finally { observer.close(); }
    equal((await f.sessions.list()).sessions[0].sessionId, f.nativeId, 'partial append cannot erase the established native identity');
    const uncertain = await f.search.search('ORIGINALBODYMARK'); equal(uncertain.results.length, 0); equal(uncertain.scanned.skipped, 1);
    equal(uncertain.scanned.bytes, partialBytes.length); equal(uncertain.scanned.truncated, false);
    const close = Buffer.from('"}]}}\n'); fs.appendFileSync(f.file, close); const complete = Buffer.concat([partialBytes, close]);
    const recovered = await f.search.search('TAILBODYMARK'); equal(recovered.results.length, 1); equal(recovered.scanned.skipped, 0);
    equal(recovered.scanned.bytes, complete.length); equal((await lookup(f)).incompleteTail, false);
    equal(digest(fs.readFileSync(f.file)), digest(complete)); equal(identity(f.file), before);
  });
}
async function runPlainWorker(tmp) {
  const child = fork(__filename, ['--plain-worker', tmp], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  let report, stderr = '';
  child.stdout.on('data', bytes => process.stdout.write(bytes)); child.stderr.on('data', bytes => { stderr += bytes; process.stderr.write(bytes); });
  child.on('message', value => { report = value; });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  if (!report) throw Error('plain_product_worker_no_report:' + code + ':' + stderr.slice(0, 200));
  passed += report.passed; failed += report.failed; assertions += report.assertions;
  equal(code, report.failed ? 1 : 0, 'plain source worker reports its actual suite exit state');
}
async function main() {
  if (process.argv[2] === '--append-worker') { await appendWorker(); return; }
  if (process.platform !== 'win32') { console.log('p1-session-read-contention: skipped Windows native qualification; 0 assertions run'); return; }
  if (process.argv[2] === '--plain-worker') {
    const secure = await import('../lib/secure-files.js');
    try { await plainProductCases(process.argv[3]); }
    finally { await secure.closeNativeFiles(); }
    process.send({ passed, failed, assertions }); if (failed) process.exitCode = 1; process.disconnect(); return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p1-session-contention-')), instrument = instrumentHelper(tmp);
  const secure = await import('../lib/secure-files.js');
  try {
    await faultCases(tmp); truth(instrument.count() > 0, 'TEMP-only qualification hook executed');
    instrument.close(); await secure.closeNativeFiles();
    await runPlainWorker(tmp);
    console.log(`p1-session-read-contention: ${passed}/${passed + failed} cases, ${assertions} assertions, ${failed} failed`);
    if (failed) process.exitCode = 1;
  } finally {
    instrument.close(); await secure.closeNativeFiles();
    const resolved = path.resolve(tmp); assert.ok(inside(os.tmpdir(), resolved) && path.basename(resolved).startsWith('pi-gui-p1-session-contention-'));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
