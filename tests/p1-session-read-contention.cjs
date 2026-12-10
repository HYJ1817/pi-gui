'use strict';
// Real Windows native reads. Observe frames without changing their bytes or
// responses; inject only TEMP appends, held write handles and object replacement.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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

function inside(root, file) {
  const relative = path.relative(path.resolve(root), path.resolve(file));
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function witness(frame, value) {
  return Number.isSafeInteger(value?.scopeIndex)
    ? { version: value.version, path: value.path, ...frame.witnessScopes[value.scopeIndex], target: value.target }
    : value;
}

// Each real request is written as one frame. Responses may split their JSON
// header or raw body across data events, so observe both with a per-stream parser.
// The original write/emit always receives exactly the original arguments.
function observe(f, mode) {
  const originalWrite = Socket.prototype.write, originalEmit = Readable.prototype.emit;
  const requests = new Map(), streams = new WeakMap(), captures = [], reads = [], batches = [];
  const batchMode = mode.startsWith('batch-');
  let injected = false, active = true, fd = null, observerError, originalRoot, originalLeaf;
  let staleResponses = 0, replacements = 0, firstIdentity, parkedParent = null;
  const release = () => {
    if (fd !== null) { fs.closeSync(fd); fd = null; }
    if (parkedParent !== null) {
      if (!inside(f.world, f.bucket) || !inside(f.world, parkedParent)) throw Error('fixture_restore_outside_world');
      fs.unlinkSync(f.bucket); fs.renameSync(parkedParent, f.bucket); parkedParent = null;
    }
  };
  const replace = () => {
    const source = mode === 'replace-root' ? f.root : f.file, parked = source + '.original';
    if (!inside(f.world, source) || !inside(f.world, parked)) throw Error('fixture_move_outside_world');
    fs.renameSync(source, parked);
    fs.mkdirSync(f.bucket, { recursive: true });
    fs.copyFileSync(f.sentinel, f.file);
    replacements++;
  };
  function dispatched(frame) {
    const request = frame?.request;
    if (!request || request.root !== f.root) return;
    const item = { request, frame, responses: [], phase: active ? 'contention' : 'recovery' };
    requests.set(frame.id, item);
    if (active && !injected && request.op === 'readMany' && request.items?.some(entry => entry.path === f.relative)) {
      const entry = request.items.find(entry => entry.path === f.relative);
      originalRoot = witness(frame, request.rootWitness);
      originalLeaf = witness(frame, entry.witness);
      firstIdentity = identity(f.file);
      fs.appendFileSync(f.file, f.append);
      if (identity(f.file) !== firstIdentity) throw Error('fixture_append_replaced_object');
      if (mode === 'batch-release') fd = fs.openSync(f.file, 'a');
      if (mode === 'batch-nonsharing') {
        parkedParent = f.bucket + '.original';
        if (!inside(f.world, f.bucket) || !inside(f.world, parkedParent)) throw Error('fixture_move_outside_world');
        fs.renameSync(f.bucket, parkedParent); fs.writeFileSync(f.bucket, f.replacement);
      }
      injected = true;
    } else if (active && injected && request.op === 'capture' && request.path === f.relative) {
      if (!batchMode && captures.length === 0) fd = fs.openSync(f.file, 'a');
      captures.push(item);
    }
  }
  function header(frame) {
    const item = requests.get(frame?.id);
    if (!item || frame.version !== 1 || !frame.response) return null;
    item.responses.push(frame.response);
    if (item.request.op === 'readMany') {
      const index = item.request.items.findIndex(entry => entry.path === f.relative);
      const row = frame.response.value?.[index];
      if (row?.failed && row.code === 'secure_files_stale') staleResponses++;
      if (index >= 0) {
        batches.push({ phase: item.phase, row });
        // Release only after observing the real response, before the resolver
        // consumes it. A broad retry of a nonsharing refusal would now succeed
        // and violate the fail-closed assertion below.
        if (batchMode && active && batches.length === 1) release();
      }
    }
    if (captures.includes(item) && captures[0] === item && frame.response.ok === false
      && frame.response.code === 'secure_files_refused' && frame.response.stage === 'relative_open'
      && frame.response.status === 'c0000043' && mode !== 'exhaust') {
      release();
      if (mode.startsWith('replace-')) replace();
    }
    return item;
  }
  function complete(item, frame, body) {
    if (!item || !['read', 'readMany'].includes(item.request.op) || frame.response.ok !== true) return;
    const rows = item.request.op === 'readMany' ? frame.response.value : [frame.response.value];
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index], relative = item.request.op === 'readMany' ? item.request.items[index].path : item.request.path;
      if (relative === f.relative && !row.failed) reads.push({ phase: item.phase, row,
        bytes: Buffer.from(body.subarray(row.rawOffset, row.rawOffset + row.rawLength)) });
    }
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
        if (raw.used === raw.size) {
          complete(raw.item, raw.frame, Buffer.concat(raw.chunks, raw.size)); state.raw = null;
        }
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
      if (frame.format === 'raw-v1' && Number.isSafeInteger(frame.rawByteCount) && frame.rawByteCount > 0) {
        state.raw = { frame, item, size: frame.rawByteCount, used: 0, chunks: [] };
      } else complete(item, frame, Buffer.alloc(0));
    }
  }
  Socket.prototype.write = function(chunk, ...rest) {
    try {
      if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) {
        for (const line of String(chunk).split(/\r?\n/)) {
          let frame; try { frame = JSON.parse(line); } catch { continue; }
          dispatched(frame);
        }
      }
    } catch (error) { observerError ||= error; }
    return originalWrite.call(this, chunk, ...rest);
  };
  Readable.prototype.emit = function(event, ...args) {
    if (event === 'data') try { data(this, args[0]); } catch (error) { observerError ||= error; }
    return originalEmit.call(this, event, ...args);
  };
  return {
    captures, reads,
    release() { active = false; release(); },
    close() { release(); Socket.prototype.write = originalWrite; Readable.prototype.emit = originalEmit; },
    verify() {
      if (observerError) throw observerError;
      equal(injected, true, 'append occurs immediately before the real readMany dispatch');
      equal(staleResponses, 1, 'the real batch rejects the original append-stale witness');
      truth(captures.length > 0, 'stale recovery reaches a real fresh native capture');
      const refusal = captures[0].responses[0];
      deep({ ok: refusal?.ok, code: refusal?.code, stage: refusal?.stage, status: refusal?.status },
        { ok: false, code: 'secure_files_refused', stage: 'relative_open', status: 'c0000043' },
        'a held Node write handle causes the real Windows sharing violation');
      for (const capture of captures) deep(witness(capture.frame, capture.request.rootWitness), originalRoot,
        'every retry retains the exact original root witness');
      for (const read of requests.values()) if (read.request.op === 'read' && read.phase === 'contention') {
        equal(witness(read.frame, read.request.witness)?.target?.identity, originalLeaf.target.identity,
          'a retry never authorizes a different leaf identity');
        deep(witness(read.frame, read.request.rootWitness), originalRoot, 'the read retains the original root witness');
      }
    },
    verifySummary(summary, phase = 'contention') {
      truth(summary, 'strict lookup recovers an actual summary after the writer releases');
      equal(summary.sessionId, f.nativeId); equal(summary.file, f.file); equal(summary.title, 'contention appended title');
      equal(summary.messageCount, 1); equal(summary.truncated, false);
      equal(summary.witness.target.identity, originalLeaf.target.identity, 'same original file object remains authorized');
      equal(identity(f.file), firstIdentity, 'append/retry keeps the original Windows file identity');
      const expected = Buffer.concat([f.initial, f.append]), read = reads.findLast(value => value.phase === phase);
      truth(read, 'the successful summary consumed an observed real raw body');
      equal(summary.bytes, expected.length); equal(read.bytes.length, expected.length);
      equal(digest(read.bytes), digest(expected), 'actual native raw bytes have the exact expected SHA256');
      equal(summary.witness.target.contentHash, digest(expected), 'native witness content hash matches those same bytes');
      equal(digest(fs.readFileSync(f.file)), digest(expected), 'the reader never modifies session bytes');
    },
    verifyBatch() {
      if (observerError) throw observerError;
      equal(injected, true, 'contention is installed before the first real readMany dispatch');
      equal(staleResponses, 0, 'the held writer or obstructed parent refuses before witness matching');
      equal(batches.length, 1, 'the original lookup receives exactly one real batch response');
      const row = batches[0].row;
      equal(row?.failed, true, 'the real native batch reports an individual refusal');
      if (mode === 'batch-release') {
        deep({ code: row.code, stage: row.stage, status: row.status },
          { code: 'secure_files_refused', stage: 'relative_open', status: 'c0000043' },
          'the real batch preserves the precise Windows sharing-violation classification');
        equal(captures.length, 1, 'one original-scope recapture follows the released batch sharing violation');
        truth(captures.every(item => item.responses[0]?.ok === true), 'the released writer allows the real recapture');
      } else {
        equal(row.code, 'secure_files_refused', 'opening a file as the original parent directory is a nonsharing native refusal');
        equal(captures.length, 0, 'a nonsharing refusal cannot trigger a fresh-witness retry');
        equal(reads.length, 0, 'a nonsharing refusal cannot authorize a raw read body');
      }
      equal(fd, null, 'the held writer closes at the actual batch response');
      equal(parkedParent, null, 'the same original parent is restored at the actual batch response');
      for (const capture of captures) deep(witness(capture.frame, capture.request.rootWitness), originalRoot,
        'batch recovery retains the exact original root witness');
      for (const read of requests.values()) if (read.request.op === 'read' && read.phase === 'contention') {
        equal(witness(read.frame, read.request.witness)?.target?.identity, originalLeaf.target.identity,
          'batch recovery never authorizes a different leaf identity');
        deep(witness(read.frame, read.request.rootWitness), originalRoot, 'batch recovery keeps the original root proof');
      }
    },
    evidence() {
      return { mode, staleResponses, captureResponses: captures.map(item => item.responses.map(response => ({
        ok: response.ok, code: response.code, stage: response.stage, status: response.status,
        sameLeaf: response.ok ? response.value?.target?.identity === originalLeaf?.target?.identity : undefined,
      }))), batchResponses: batches.map(({ phase, row }) => ({ phase, failed: row?.failed,
        code: row?.code, stage: row?.stage, status: row?.status })),
      replacements, rawReads: reads.map(read => ({ phase: read.phase, bytes: read.bytes.length, sha256: digest(read.bytes) })) };
    },
  };
}

async function main() {
  if (process.platform !== 'win32') {
    console.log('p1-session-read-contention: skipped Windows native qualification; 0 assertions run');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p1-session-contention-'));
  const { createSessions } = await import('../server/sessions.js');
  const secure = await import('../lib/secure-files.js');
  function fixture(label) {
    const world = path.join(tmp, label), project = path.join(world, 'project'), agent = path.join(world, 'agent');
    const root = path.join(agent, 'sessions'), bucket = path.join(root, '--' + project.replace(/[\\/:]/g, '-') + '--');
    fs.mkdirSync(project, { recursive: true }); fs.mkdirSync(bucket, { recursive: true });
    const nativeId = crypto.randomUUID(), file = path.join(bucket, `2026-12-11T00-00-00-000Z_${nativeId}.jsonl`);
    const initial = Buffer.from([
      { type: 'session', version: 3, id: nativeId, timestamp, cwd: project },
      { type: 'message', id: 'initial-user', parentId: null, timestamp,
        message: { role: 'user', content: [{ type: 'text', text: 'original fixture text' }] } },
    ].map(JSON.stringify).join('\n') + '\n');
    const append = Buffer.from(JSON.stringify({ type: 'session_info', name: 'contention appended title' }) + '\n');
    const replacement = Buffer.from(initial.toString('utf8').replace('original fixture text', 'replacement sentinel text'));
    const sentinel = path.join(world, 'sentinel.bin'); fs.writeFileSync(file, initial); fs.writeFileSync(sentinel, replacement);
    const sessions = createSessions({ runtime: { getCurrentCwd: () => project }, dataDir: path.join(world, 'data'),
      env: { HOME: world, PI_CODING_AGENT_DIR: agent } });
    return { world, project, root, bucket, file, nativeId, initial, append, sentinel, replacement, sessions,
      relative: path.relative(root, file).split(path.sep).join('/') };
  }
  async function test(name, run) {
    try { await run(); passed++; console.log('ok ' + name); }
    catch (error) { failed++; console.error('not ok ' + name + ': ' + (error.stack || error)); }
  }
  const lookup = f => f.sessions.resolveByUuidAsync(f.nativeId, f.project, { requireComplete: true });
  try {
    await test('same-object append and one real sharing violation recover under the original witnesses', async () => {
      const f = fixture('released'), observer = observe(f, 'release');
      try {
        const summary = await lookup(f);
        console.log('NATIVE_CONTENTION ' + JSON.stringify(observer.evidence()));
        observer.verify(); observer.verifySummary(summary);
        equal(observer.captures.length, 2, 'one refused capture is followed by one successful capture');
      } finally { observer.close(); }
    });
    await test('three real sharing refusals exhaust strict lookup without claiming the session disappeared', async () => {
      const f = fixture('exhausted'), observer = observe(f, 'exhaust');
      try {
        const pending = lookup(f);
        await pending.catch(() => {});
        observer.release();
        const recovered = await lookup(f);
        console.log('NATIVE_CONTENTION ' + JSON.stringify(observer.evidence()));
        observer.verify(); observer.verifySummary(recovered, 'recovery');
        await rejects(pending, { code: 'session_lookup_unconfirmed' }, 'budget exhaustion remains an explicit unconfirmed lookup');
        equal(observer.captures.length, 3, 'two retries allow exactly three real native capture attempts');
        truth(observer.captures.every(item => item.responses[0]?.status === 'c0000043'));
      } finally { observer.close(); }
    });
    for (const target of ['leaf', 'root']) await test('sharing conflict followed by ' + target + ' replacement never authorizes replacement bytes', async () => {
      const f = fixture('replace-' + target), sentinelBefore = digest(fs.readFileSync(f.sentinel));
      const observer = observe(f, 'replace-' + target);
      try {
        const result = await lookup(f).then(value => ({ value }), error => ({ error }));
        console.log('NATIVE_CONTENTION ' + JSON.stringify(observer.evidence()));
        observer.verify();
        equal(observer.evidence().replacements, 1, 'replacement occurs after the real sharing refusal');
        if (result.error) equal(result.error.code, 'session_lookup_unconfirmed');
        else equal(result.value, null, 'a replacement object cannot become the resolved original session');
        equal(observer.reads.filter(read => read.phase === 'contention').length, 0, 'replacement bytes never reach a native read body');
        equal(digest(fs.readFileSync(f.sentinel)), sentinelBefore, 'the independent sentinel remains unchanged');
        equal(digest(fs.readFileSync(f.file)), digest(f.replacement), 'replacement bytes remain unchanged');
        const parked = target === 'leaf' ? f.file + '.original' : path.join(f.root + '.original', f.relative);
        equal(digest(fs.readFileSync(parked)), digest(Buffer.concat([f.initial, f.append])), 'original appended bytes remain unchanged');
      } finally { observer.close(); }
    });
    await test('a real batch sharing refusal retains native detail and recovers the original session bytes', async () => {
      const f = fixture('batch-released'), observer = observe(f, 'batch-release');
      try {
        const result = await lookup(f).then(value => ({ value }), error => ({ error }));
        console.log('NATIVE_CONTENTION ' + JSON.stringify(observer.evidence()));
        observer.verifyBatch();
        if (result.error) throw result.error;
        observer.verifySummary(result.value);
      } finally { observer.close(); }
    });
    await test('a real nonsharing batch refusal fails closed even after the original parent is restored', async () => {
      const f = fixture('batch-nonsharing'), sentinelBefore = digest(fs.readFileSync(f.sentinel));
      const observer = observe(f, 'batch-nonsharing');
      try {
        await rejects(lookup(f), { code: 'session_lookup_unconfirmed' }, 'nonsharing failure stays unconfirmed instead of recapturing');
        console.log('NATIVE_CONTENTION ' + JSON.stringify(observer.evidence()));
        observer.verifyBatch();
        equal(digest(fs.readFileSync(f.sentinel)), sentinelBefore, 'the independent sentinel remains unchanged');
        observer.release();
        const recovered = await lookup(f);
        observer.verifySummary(recovered, 'recovery');
      } finally { observer.close(); }
    });
    console.log(`p1-session-read-contention: ${passed}/${passed + failed} cases, ${assertions} assertions, ${failed} failed`);
    if (failed) process.exitCode = 1;
  } finally {
    await secure.closeNativeFiles();
    const resolved = path.resolve(tmp);
    assert.ok(inside(os.tmpdir(), resolved) && path.basename(resolved).startsWith('pi-gui-p1-session-contention-'));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
