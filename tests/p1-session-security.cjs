'use strict';
// P1 safety assertions reuse the P0 TEMP fixture and snapshot facilities. The
// historical P0 observations remain unchanged at their original commit.
const { assert, fs, path, fixture, inside, snapshot } = require('./audit-p0/support.cjs');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { Socket } = require('node:net');
const { Readable } = require('node:stream');
const { createHash } = require('node:crypto');
const stamp = '2026-12-01T12:00:00.000Z';
const nativeId = '00112233-4455-4677-8899-aabbccddeeff';
let passed = 0, failed = 0;
const identity = file => { const s = fs.statSync(file, { bigint: true }); return `${s.dev}:${s.ino}:${s.birthtimeNs}`; };
const evidence = file => ({ ...snapshot(file), identity: identity(file) });
function junction(f, location, target) {
  assert.ok(inside(f.fixtureRoot || f.root, location) && inside(f.fixtureRoot || f.root, target));
  fs.symlinkSync(target, location, 'junction');
  assert.equal(fs.lstatSync(location).isSymbolicLink(), true);
}
function nativeBody(cwd, id = nativeId, text = 'P1 searchable sentinel') {
  return [
    { type: 'session', version: 3, id, timestamp: stamp, cwd },
    { type: 'message', id: 'a1b2c3d4', parentId: null, timestamp: stamp,
      message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.parse(stamp) } },
  ].map(JSON.stringify).join('\n') + '\n';
}
async function make(label, options = {}) {
  const f = fixture(label), project = f.mkdir('project'), agent = f.mkdir('agent'), data = f.mkdir('data');
  const root = f.mkdir('agent', 'sessions');
  const bucket = f.mkdir('agent', 'sessions', '--' + project.replace(/[\\/:]/g, '-') + '--');
  const file = f.write(path.relative(f.root, path.join(bucket, 'native-session.jsonl')), nativeBody(project, options.id));
  const { createSessions } = await import('../server/sessions.js');
  const { readSessionMessages } = await import('../server/session-history.js');
  let onState = async () => ({});
  const runtime = { getCurrentCwd: () => project, getWorkspaceGeneration: () => 1 };
  let active = false;
  const mod = createSessions({ runtime, rpc: { request: () => onState(), providerSessionEpoch: () => 1,
    providerSessionChanging: () => false, getState: () => ({ bridgeRun: 1, piRunning: false }) },
    env: { HOME: f.root, PI_CODING_AGENT_DIR: agent }, dataDir: data, getProjects: () => [{ path: project }],
    runtimeMutationBlocked: () => active,
    readHistory: (target, expected) => {
      options.beforeHistory?.(target, expected);
      return readSessionMessages(target, { expected, nativeBranch: true });
    } });
  return { ...f, fixtureRoot: f.root, project, agent, data, root, bucket, file, runtime, mod, id: mod._internals.sessionId(file),
    state(fn) { onState = fn; }, active(value) { active = value; },
    remove(scoped = false) { return mod.remove(this.id, scoped ? project : null, scoped ? nativeId : null); } };
}
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok ' + name); }
  catch (error) { failed++; console.error('not ok ' + name + ': ' + (error.stack || error)); }
}
// Inject immediately before the real native invocation, after all JS checks.
// Delegate to the original child_process function; never fabricate an outcome.
async function beforeNative(predicate, attack, run) {
  const original = cp.spawnSync, originalWrite = Socket.prototype.write;
  let hits = 0, attackError; const operations = [];
  const inspect = request => {
    if (request?.op) operations.push(request.op);
    if (!predicate(request)) return;
    hits++;
    try { attack(request); } catch (error) { attackError = error; throw error; }
  };
  cp.spawnSync = function(command, args, options) {
    let request;
    try { request = JSON.parse(String(options?.input).split('\n')[1]); } catch {}
    inspect(request);
    return original.call(this, command, args, options);
  };
  // Observe the real framed write even when a compiled helper lease was
  // started before this test. Every request still reaches the original stream.
  Socket.prototype.write = function(chunk, ...rest) {
    if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) {
      for (const line of String(chunk).split(/\r?\n/)) {
        let frame;
        try { frame = JSON.parse(line); } catch { continue; }
        if (frame?.request) inspect(frame.request);
      }
    }
    return originalWrite.call(this, chunk, ...rest);
  };
  syncBuiltinESMExports();
  try { const result = await run(); if (attackError) throw attackError; assert.equal(hits, 1, 'exact final native writer reached: ' + JSON.stringify({result, operations})); return result; }
  finally { cp.spawnSync = original; Socket.prototype.write = originalWrite; syncBuiltinESMExports(); }
}
const beforeMove = (attack, run) => beforeNative(request => request?.op === 'move'
  && request.destPath?.startsWith('trash-sessions/'), attack, run);
async function rejectedWriter(predicate, run) {
  const original = Socket.prototype.write;
  let writes = 0;
  Socket.prototype.write = function(chunk, ...rest) {
    let frame;
    try { frame = JSON.parse(String(chunk).trim()); } catch {}
    if (frame?.request && predicate(frame.request)) {
      writes++;
      // A deterministic stdin failure after the transport marks dispatch:
      // product code cannot know whether a native transaction committed.
      throw Object.assign(new Error('injected stdin failure'), { code: 'EPIPE' });
    }
    return original.call(this, chunk, ...rest);
  };
  try { const result = await run(); assert.equal(writes, 1, 'uncertain writer is never replayed'); return result; }
  finally { Socket.prototype.write = original; }
}
async function lostMoveResponse(run) {
  const originalWrite = Socket.prototype.write, originalEmit = Readable.prototype.emit;
  let pending = null, writes = 0, dropped = false;
  Socket.prototype.write = function(chunk, ...rest) {
    let frame;
    try { frame = JSON.parse(String(chunk).trim()); } catch {}
    if (frame?.request?.op === 'move') { writes++; pending = { id: frame.id, stdin: this }; }
    return originalWrite.call(this, chunk, ...rest);
  };
  Readable.prototype.emit = function(event, ...args) {
    if (event === 'data' && pending && !dropped) {
      let frame;
      try { frame = JSON.parse(String(args[0]).trim()); } catch {}
      if (frame?.id === pending.id && frame.response?.ok === true) {
        // The actual native move committed; lose only its acknowledgement.
        // Replace the committed acknowledgement with a malformed frame. The
        // transport treats it as communication loss; verification then checks
        // both locations without replaying the move.
        dropped = true;
        args[0] = Buffer.from('{}\n');
        return originalEmit.call(this, event, ...args);
      }
    }
    return originalEmit.call(this, event, ...args);
  };
  try { const result = await run(); assert.equal(dropped, true); assert.equal(writes, 1, 'committed move must never be replayed'); return result; }
  finally { Socket.prototype.write = originalWrite; Readable.prototype.emit = originalEmit; }
}
async function runIsolatedDataRootSwap(project, agent, data, file) {
  const original = cp.spawn; let injected = false;
  cp.spawn = function(command, args, options) {
    const child = original.call(this, command, args, options), write = child.stdin.write;
    child.stdin.write = function(chunk, ...rest) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      for (const line of text.split(/\r?\n/)) {
        let frame;
        try { frame = JSON.parse(line); } catch { continue; }
        const request = frame?.request || frame;
        if (!injected && request?.op === 'capture' && request.root === data && request.path === 'trash-sessions') {
          injected = true;
          fs.renameSync(data, data + '-parked');
          fs.mkdirSync(data);
        }
      }
      return write.call(this, chunk, ...rest);
    };
    return child;
  };
  syncBuiltinESMExports();
  try {
    const { createSessions } = await import('../server/sessions.js');
    const runtime = { getCurrentCwd: () => project, getWorkspaceGeneration: () => 1 };
    const sessions = createSessions({ runtime, env: { HOME: path.dirname(agent), PI_CODING_AGENT_DIR: agent }, dataDir: data,
      getProjects: () => [{ path: project }],
      rpc: { request: async () => ({}), providerSessionEpoch: () => 1, providerSessionChanging: () => false,
        getState: () => ({ bridgeRun: 1, piRunning: false }) } });
    const result = await sessions.remove(sessions._internals.sessionId(file));
    assert.equal(injected, true, 'async trash capture frame reached after flags-root authorization');
    assert.equal(result.ok, false);
    assert.deepEqual(fs.readdirSync(data), []);
    assert.deepEqual(fs.readdirSync(data + '-parked'), []);
  } finally { cp.spawn = original; syncBuiltinESMExports(); }
}
(async () => {
  if (process.argv[2] === '--f15-data-root-swap') {
    try { await runIsolatedDataRootSwap(process.argv[3], process.argv[4], process.argv[5], process.argv[6]); }
    catch (error) { console.error(error.stack || error); process.exitCode = 1; }
    return;
  }
  if (process.platform !== 'win32') { console.log('p1-session-security: Windows NTFS qualification required; other platforms remain unqualified'); return; }
  await test('F-02 ordinary malicious native ID cannot traverse trash', async () => {
    const s = await make('P1-F02', { id: '../../outside/victim' });
    const outside = s.write('outside/victim.jsonl', 'outside bytes'), before = evidence(outside), source = evidence(s.file);
    assert.equal((await s.remove()).ok, false);
    assert.deepEqual(evidence(outside), before); assert.deepEqual(evidence(s.file), source);
    assert.deepEqual(s.mod._internals.readFlags().deleted, []);
  });
  await test('F-02 Windows reserved basename is refused', async () => {
    const s = await make('P1-device-id', { id: 'CON' }), source = evidence(s.file);
    assert.equal((await s.remove()).ok, false); assert.deepEqual(evidence(s.file), source);
  });
  for (const scoped of [false, true]) {
    const scope = scoped ? 'scoped' : 'ordinary';
    await test(`F-14 ${scope} await-time parent junction replacement preserves outside`, async () => {
      const s = await make('P1-await-' + scope), outside = s.mkdir('outside');
      const sentinel = s.write('outside/native-session.jsonl', nativeBody(s.project)), before = evidence(sentinel), source = evidence(s.file);
      s.state(async () => { fs.renameSync(s.bucket, s.bucket + '-parked'); junction(s, s.bucket, outside); return {}; });
      assert.equal((await s.remove(scoped)).ok, false);
      assert.deepEqual(evidence(sentinel), before); assert.deepEqual(evidence(path.join(s.bucket + '-parked', path.basename(s.file))), source);
    });
    await test(`F-03 ${scope} final writer root replacement is refused`, async () => {
      const s = await make('P1-writer-' + scope), outside = s.mkdir('outside');
      const sentinel = s.write(path.join('outside', path.basename(s.bucket), path.basename(s.file)), 'outside bytes');
      const before = evidence(sentinel), source = evidence(s.file), parked = s.resolve('sessions-parked');
      const result = await beforeMove(() => { fs.renameSync(s.root, parked); junction(s, s.root, outside); }, () => s.remove(scoped));
      assert.equal(result.ok, false); assert.deepEqual(evidence(sentinel), before);
      assert.deepEqual(evidence(path.join(parked, path.basename(s.bucket), path.basename(s.file))), source);
      assert.deepEqual(s.mod._internals.readFlags().deleted, []);
    });
    await test(`F-03 ${scope} final writer workspace replacement is refused`, async () => {
      const s = await make('P1-workspace-' + scope), source = evidence(s.file);
      const result = await beforeMove(() => { fs.renameSync(s.project, s.project + '-parked'); fs.mkdirSync(s.project); }, () => s.remove(scoped));
      assert.equal(result.ok, false); assert.deepEqual(evidence(s.file), source);
    });
  }
  await test('F-14 same-name replacement in await window preserves replacement', async () => {
    const s = await make('P1-same-name'), source = evidence(s.file); let replacement;
    s.state(async () => { fs.renameSync(s.file, s.file + '.parked'); fs.writeFileSync(s.file, nativeBody(s.project)); replacement = evidence(s.file); return {}; });
    assert.equal((await s.remove()).ok, false); assert.deepEqual(evidence(s.file), replacement);
    assert.deepEqual(evidence(s.file + '.parked'), source);
  });
  for (const scoped of [false, true]) await test(`read authorization is promoted only after strict header proof (${scoped ? 'project' : 'Classic'})`, async () => {
    const s = await make('P1-read-promotion-' + scoped), before = fs.statSync(s.file);
    let changed;
    const result = await beforeNative(request => request?.op === 'read' && request.readOnly !== true
      && request.witness?.authorization === 'read' && request.root === s.root, () => {
      const original = fs.readFileSync(s.file, 'utf8');
      const replacement = original.replace(nativeId, 'ffeeddcc-bbaa-4988-8776-554433221100');
      assert.equal(Buffer.byteLength(replacement), Buffer.byteLength(original));
      fs.writeFileSync(s.file, replacement); fs.utimesSync(s.file, before.atime, before.mtime);
      changed = evidence(s.file);
    }, () => s.remove(scoped));
    assert.equal(result.ok, false, 'read witness cannot authorize a different native session');
    assert.deepEqual(evidence(s.file), changed, 'rewritten object remains unchanged after refusal');
    assert.deepEqual(s.mod._internals.readFlags().deleted, []);
    assert.equal(fs.existsSync(path.join(s.data, 'trash-sessions', nativeId + '.jsonl')), false);
  });
  await test('F-04 external bucket junction is neither listed nor searched', async () => {
    const s = await make('P1-F04'), outside = s.mkdir('outside'), sentinel = s.write('outside/native-session.jsonl', nativeBody(s.project, nativeId, 'outside secret marker'));
    const before = evidence(sentinel); fs.renameSync(s.bucket, s.bucket + '-parked'); junction(s, s.bucket, outside);
    const listed = await s.mod.list(); assert.equal(listed.sessions.length, 1, 'only independent safe parked bucket is visible');
    assert.notEqual(listed.sessions[0].id, s.id, 'junction candidate is not authorized by matching header');
    const { createSessionSearch } = await import('../server/session-search.js');
    const search = createSessionSearch({ runtime: s.runtime, sessions: s.mod });
    assert.equal((await search.search('outside secret')).results.length, 0);
    assert.deepEqual(evidence(sentinel), before);
  });
  for (const mode of ['junction', 'missing', 'enumerated-bucket']) await test(`authorized ${mode} change remains unknown rather than confirmed empty`, async () => {
    const s = await make('P1-list-unknown-' + mode), outside = s.mkdir('outside');
    const sentinel = s.write('outside/sentinel', 'ROOT_LOOKUP_EXTERNAL_SENTINEL');
    let location = s.root, file = s.file;
    if (mode === 'enumerated-bucket') {
      location = path.join(s.root, 'safe-parked'); fs.renameSync(s.bucket, location);
      file = path.join(location, path.basename(s.file));
    }
    const before = evidence(sentinel), original = evidence(file);
    const listed = await beforeNative(request => request.root === s.root && (mode === 'enumerated-bucket'
      ? request.op === 'list' && request.path === 'safe-parked'
      : request.op === 'capture' && request.path !== '.'), () => {
      fs.renameSync(location, location + '-parked');
      if (mode === 'junction') junction(s, location, outside);
    }, () => s.mod.list());
    assert.equal(listed.ok, false); assert.equal(listed.code, 'session_lookup_unconfirmed');
    assert.deepEqual(evidence(sentinel), before);
    assert.deepEqual(evidence(path.join(location + '-parked', path.relative(location, file))), original);
  });
  await test('F-15 pre-existing trash junction preserves source and destination', async () => {
    const s = await make('P1-F15-static'), outside = s.mkdir('outside'), sentinel = s.write('outside/' + nativeId + '.jsonl', 'outside bytes');
    const before = evidence(sentinel), source = evidence(s.file); junction(s, s.resolve('data', 'trash-sessions'), outside);
    assert.equal((await s.remove()).ok, false); assert.deepEqual(evidence(sentinel), before); assert.deepEqual(evidence(s.file), source);
  });
  await test('F-15 final writer destination replacement preserves source and outside', async () => {
    const s = await make('P1-F15-writer'), outside = s.mkdir('outside'), sentinel = s.write('outside/' + nativeId + '.jsonl', 'outside bytes');
    const before = evidence(sentinel), source = evidence(s.file), trash = s.resolve('data', 'trash-sessions');
    const result = await beforeMove(() => { fs.renameSync(trash, trash + '-parked'); junction(s, trash, outside); }, () => s.remove());
    assert.equal(result.ok, false); assert.deepEqual(evidence(sentinel), before); assert.deepEqual(evidence(s.file), source);
  });
  await test('F-15 unrelated same-name trash target is never overwritten', async () => {
    const s = await make('P1-trash-conflict'), target = s.write(path.join('data', 'trash-sessions', nativeId + '.jsonl'), 'unrelated trash');
    const before = evidence(target), source = evidence(s.file);
    assert.equal((await s.remove()).ok, false); assert.deepEqual(evidence(target), before); assert.deepEqual(evidence(s.file), source);
  });
  await test('source hardlink is rejected without deleting either name', async () => {
    const s = await make('P1-hardlink'), alias = s.resolve('outside', 'alias.jsonl'); s.mkdir('outside'); fs.linkSync(s.file, alias);
    const before = evidence(alias); assert.equal((await s.remove()).ok, false);
    assert.deepEqual(evidence(alias), before); assert.deepEqual(evidence(s.file), before);
  });
  await test('F-15 data-root junction is independently rejected', async () => {
    const s = await make('P1-data-junction'), outside = s.mkdir('outside'), source = evidence(s.file);
    fs.renameSync(s.data, s.data + '-parked'); junction(s, s.data, outside);
    assert.equal((await s.remove()).ok, false); assert.deepEqual(evidence(s.file), source);
    assert.deepEqual(fs.readdirSync(outside), []);
  });
  await test('F-15 data-root replacement before trash capture cannot create into the replacement', async () => {
    const s = await make('P1-data-preparation-swap'), source = evidence(s.file);
    cp.execFileSync(process.execPath, [__filename, '--f15-data-root-swap', s.project, s.agent, s.data, s.file],
      { encoding: 'utf8', timeout: 60_000 });
    assert.deepEqual(fs.readdirSync(s.data), []); assert.deepEqual(fs.readdirSync(s.data + '-parked'), []);
    assert.deepEqual(evidence(s.file), source);
  });
  await test('metadata failure after successful move is reported as an incomplete deletion', async () => {
    const s = await make('P1-metadata-failure'), before = snapshot(s.file);
    const result = await beforeNative(request => request?.op === 'write' && request.path === 'session-flags.json',
      () => fs.mkdirSync(s.resolve('data', 'session-flags.json')), () => s.remove());
    assert.equal(result.ok, false); assert.equal(result.code, 'delete_metadata_failed'); assert.equal(result.moved, true);
    assert.equal(fs.existsSync(s.file), false); assert.deepEqual(snapshot(s.resolve('data', 'trash-sessions', nativeId + '.jsonl')), before);
  });
  await test('uncertain native move is preserved as unknown and never replayed', async () => {
    const s = await make('P1-move-unknown'), before = evidence(s.file);
    const result = await rejectedWriter(request => request.op === 'move', () => s.remove());
    assert.equal(result.ok, false); assert.equal(result.code, 'secure_files_commit_unknown');
    assert.equal(result.commitState, 'unknown'); assert.equal(Object.hasOwn(result, 'moved'), false);
    assert.deepEqual(result.verification, [{ state: 'unknown', source: { state: 'unchanged' }, destination: { state: 'unchanged' } }]);
    assert.deepEqual(evidence(s.file), before); assert.deepEqual(s.mod._internals.readFlags().deleted, []);
  });
  await test('lost acknowledgement after actual move commit verifies source and destination without replay', async () => {
    const s = await make('P1-move-committed-unknown'), before = snapshot(s.file);
    const result = await lostMoveResponse(() => s.remove());
    assert.equal(result.ok, false); assert.equal(result.code, 'secure_files_commit_unknown'); assert.equal(result.commitState, 'unknown');
    assert.equal(Object.hasOwn(result, 'moved'), false, 'acknowledgement loss remains an uncertain product result');
    assert.equal(fs.existsSync(s.file), false); assert.deepEqual(snapshot(s.resolve('data', 'trash-sessions', nativeId + '.jsonl')), before);
    assert.deepEqual(s.mod._internals.readFlags().deleted, [], 'move verification never fabricates committed metadata');
    assert.equal(result.verification[0].source.state, 'matches_intended_state');
    assert.equal(result.verification[0].destination.state, 'matches_intended_state');
  });
  await test('uncertain archive flags retain read-only verification and never replay', async () => {
    const s = await make('P1-flags-unknown'), before = evidence(s.file);
    const result = await rejectedWriter(request => request.op === 'write' && request.path === 'session-flags.json',
      () => s.mod.setArchived(s.id, true));
    assert.equal(result.ok, false); assert.equal(result.code, 'secure_files_commit_unknown');
    assert.equal(result.commitState, 'unknown'); assert.deepEqual(result.verification, [{ state: 'unchanged' }]);
    assert.deepEqual(evidence(s.file), before); assert.deepEqual(s.mod._internals.readFlags().archived, []);
  });
  await test('uncertain deletion metadata preserves the confirmed move separately', async () => {
    const s = await make('P1-delete-metadata-unknown'), before = snapshot(s.file);
    const result = await rejectedWriter(request => request.op === 'write' && request.path === 'session-flags.json', () => s.remove());
    assert.equal(result.ok, false); assert.equal(result.code, 'secure_files_commit_unknown');
    assert.equal(result.commitState, 'unknown'); assert.equal(result.moved, true);
    assert.deepEqual(result.verification, [{ state: 'unchanged' }]);
    assert.equal(fs.existsSync(s.file), false);
    assert.deepEqual(snapshot(s.resolve('data', 'trash-sessions', nativeId + '.jsonl')), before);
  });
  await test('C-01 final-read candidate replacement fails closed and never enters cache', async () => {
    const s = await make('P1-search-writer'); const { createSessionSearch } = await import('../server/session-search.js');
    const outside = s.mkdir('outside'), sentinel = s.write('outside/native-session.jsonl', nativeBody(s.project, nativeId, 'outside secret marker'));
    const before = evidence(sentinel); let injected = false;
    const secure = s.mod.forSearch.readCappedBatch;
    const search = createSessionSearch({ runtime: s.runtime, sessions: { ...s.mod, forSearch: { ...s.mod.forSearch,
      async readCappedBatch(...args) { if (!injected) { injected = true; fs.renameSync(s.bucket, s.bucket + '-parked'); junction(s, s.bucket, outside); } return secure(...args); },
    } } });
    const first = await search.search('outside secret'); assert.equal(injected, true); assert.equal(first.results.length, 0);
    assert.ok(first.scanned.skipped > 0); assert.deepEqual(evidence(sentinel), before);
    const again = await search.search('outside secret'); assert.equal(again.results.length, 0); assert.deepEqual(evidence(sentinel), before);
  });
  await test('C-01 unresolved candidate after scan is refused rather than cached as authorized', async () => {
    const s = await make('P1-search-missing'); const { createSessionSearch } = await import('../server/session-search.js');
    const owned = s.mod.forSearch.ownedSessions;
    const search = createSessionSearch({ runtime: s.runtime, sessions: { ...s.mod, forSearch: { ...s.mod.forSearch,
      async ownedSessions(...args) { const found = await owned(...args); fs.renameSync(s.root, s.root + '-parked'); return found; },
    } } });
    const result = await search.search('searchable'); assert.equal(result.results.length, 0); assert.ok(result.scanned.skipped > 0);
  });
  await test('C-01 mixed native batch keeps independent successes and never caches failed candidates', async () => {
    const s = await make('P1-search-mixed-batch'); const { createSessionSearch } = await import('../server/session-search.js');
    fs.writeFileSync(s.file, nativeBody(s.project, nativeId, 'stale batch marker'));
    const independent = path.join(s.bucket, 'independent.jsonl');
    fs.writeFileSync(independent, nativeBody(s.project, 'ffeeddcc-bbaa-4988-8776-554433221100', 'independent batch marker'));
    const source = evidence(s.file), good = evidence(independent), batches = [], secure = s.mod.forSearch.readCappedBatch;
    let inject = true, fallback = 0;
    const search = createSessionSearch({ runtime: s.runtime, sessions: { ...s.mod, forSearch: { ...s.mod.forSearch,
      async readCappedBatch(candidates, maxBytes) {
        batches.push({ files: candidates.map(candidate => candidate.file), maxBytes });
        if (inject) {
          inject = false; fs.renameSync(s.file, s.file + '.parked');
          fs.writeFileSync(s.file, nativeBody(s.project, nativeId, 'forbidden replacement batch marker'));
        }
        const reads = await secure(candidates, maxBytes);
        for (const read of reads) if (read) {
          const bytes = Buffer.from(read.text);
          assert.equal(read.bytesRead, bytes.length);
          assert.equal(read.readVersion.sha256, createHash('sha256').update(bytes).digest('hex'));
        }
        return reads;
      },
      async readCapped() { fallback++; throw Error('a failed batch must not re-read paths'); },
    } } });
    const first = await search.search('batch marker');
    assert.equal(first.results.length, 1); assert.equal(first.results[0].id, s.mod._internals.sessionId(independent));
    assert.ok(first.scanned.skipped > 0); assert.equal(fallback, 0); assert.equal(batches.length, 1);
    assert.equal(batches[0].files.length, 2); assert.deepEqual(evidence(independent), good);
    fs.renameSync(s.file, s.file + '.replacement'); fs.renameSync(s.file + '.parked', s.file);
    assert.deepEqual(evidence(s.file), source); batches.length = 0;
    const second = await search.search('batch marker');
    assert.equal(second.results.length, 2); assert.equal(fallback, 0);
    assert.ok(batches.some(batch => batch.maxBytes > 0 && batch.files.includes(s.file)), 'previously failed object requires a fresh body read');
    assert.ok(batches.some(batch => batch.maxBytes > 0 && batch.files.includes(independent)), 'cached parse still requires current actual bytes');
    assert.equal(batches.some(batch => batch.maxBytes === 0), false, 'metadata or zero-byte proof cannot revive cached text');
    assert.deepEqual(evidence(s.file), source); assert.deepEqual(evidence(independent), good);
  });
  await test('active append between scan and read keeps the original authorization instead of dropping the session', async () => {
    // A content change before the read window is legal on the original file;
    // no fresh root, parent chain or leaf may be silently reauthorized.
    const s = await make('P1-stale-retry');
    const { createSessionSearch } = await import('../server/session-search.js');
    let injected = false;
    const secure = s.mod.forSearch.readCappedBatch;
    const search = createSessionSearch({ runtime: s.runtime, sessions: { ...s.mod, forSearch: { ...s.mod.forSearch,
      async readCappedBatch(candidates, maxBytes) {
        if (!injected) {
          injected = true;
          fs.appendFileSync(s.file, JSON.stringify({ type: 'message', id: 'd4e5f6a7', parentId: 'a1b2c3d4', timestamp: stamp,
            message: { role: 'user', content: [{ type: 'text', text: 'live append sentinel' }] } }) + '\n');
        }
        return secure(candidates, maxBytes);
      },
    } } });
    const listed = await s.mod.list();
    assert.equal(listed.sessions.length, 1, 'live session must survive enumeration reads: ' + JSON.stringify(listed.diagnostics));
    const result = await search.search('live append sentinel');
    assert.equal(injected, true);
    assert.equal(result.results.length, 1, 'stale witness must retry instead of skipping the live session: ' + JSON.stringify(result.scanned));
  });
  await test('corrupt flags are unavailable, never an empty archive/delete set', async () => {
    // S-review I-01: a missing flags file is legitimately empty, but a corrupt
    // or unreadable one must not resurrect archived/deleted organization state
    // as if the user had never archived or deleted anything.
    const s = await make('P1-flags-corrupt');
    fs.writeFileSync(s.resolve('data', 'session-flags.json'), '{ truncated json\n');
    assert.equal(s.mod._internals.readFlags(), null, 'corrupt flags are unavailable, not empty');
    const archived = await s.mod.setArchived(s.id, true);
    assert.equal(archived.ok, false, 'mutation must fail closed while flags cannot be proven');
    const removed = await s.remove();
    assert.equal(removed.ok, false, 'delete must fail closed while flags cannot be proven');
    assert.deepEqual(evidence(s.file), evidence(s.file), 'source session survives');
    const listed = await s.mod.list();
    assert.equal(listed.ok, true, 'list remains available with explicit degradation');
    assert.ok(listed.diagnostics.some(d => typeof d.message === 'string' && d.message.includes('归档与删除记录暂时不可用')),
      'list must surface the flags degradation: ' + JSON.stringify(listed.diagnostics));
    const repaired = JSON.stringify({ version: 1, archived: [], deleted: [] });
    fs.writeFileSync(s.resolve('data', 'session-flags.json'), repaired);
    const retry = await s.mod.setArchived(s.id, true);
    assert.equal(retry.ok, true, 'valid flags restore the mutation path: ' + JSON.stringify(retry));
    assert.notEqual(s.mod._internals.readFlags(), null, 'valid flags parse normally');
  });
  await test('hash-less large sessions require actual current bytes before parse reuse', async () => {
    // Metadata can be restored by a same-privilege writer. Parse reuse needs
    // this request's bounded native window and returned-body SHA, including
    // objects above the full-file witness hash budget.
    const s = await make('P1-large-cache');
    const filler = 'y'.repeat(9 * 1024 * 1024);
    fs.appendFileSync(s.file, JSON.stringify({ type: 'message', id: 'e5f6a7b8', parentId: 'a1b2c3d4', timestamp: stamp,
      message: { role: 'user', content: [{ type: 'text', text: filler }] } }) + '\n');
    assert.ok(fs.statSync(s.file).size > 8 * 1024 * 1024, 'fixture must exceed the witness hash budget');
    const { createSessionSearch } = await import('../server/session-search.js');
    const batches = [], secure = s.mod.forSearch.readCappedBatch;
    const search = createSessionSearch({ runtime: s.runtime, sessions: { ...s.mod, forSearch: { ...s.mod.forSearch,
      async readCappedBatch(candidates, maxBytes) {
        batches.push({ files: candidates.map(candidate => candidate.file), maxBytes });
        return secure(candidates, maxBytes);
      },
    } } });
    const first = await search.search('searchable');
    assert.equal(first.scanned.sessions >= 1, true);
    const fullReadsFirst = batches.filter(batch => batch.maxBytes > 0 && batch.files.includes(s.file)).length;
    assert.ok(fullReadsFirst >= 1, 'first search reads the large object body');
    batches.length = 0;
    const second = await search.search('searchable');
    const fullReadsSecond = batches.filter(batch => batch.maxBytes > 0 && batch.files.includes(s.file)).length;
    assert.ok(fullReadsSecond >= 1, 'hash-less large object must be re-read, never served from a metadata-only cache: ' + JSON.stringify(batches));
  });
  await test('history consumes authorized bytes after the old pathname is replaced', async () => {
    let injected = false, replacement;
    const s = await make('P1-history-bytes', { beforeHistory(file) {
      injected = true; fs.renameSync(file, file + '.parked');
      fs.writeFileSync(file, nativeBody(s.project, nativeId, 'replacement must never appear'));
      replacement = evidence(file);
    } });
    const result = await s.mod.history(s.id);
    assert.equal(injected, true); assert.equal(result.ok, true, JSON.stringify(result));
    assert.ok(result.messages.some(message => message.text === 'P1 searchable sentinel'));
    assert.ok(result.messages.every(message => !message.text.includes('replacement must never appear')));
    assert.deepEqual(evidence(s.file), replacement);
  });
  await test('async Runtime reader preserves exact bytes, limits and header ownership', async () => {
    const s = await make('P1-async-history');
    const { readSessionText, readSessionTextAsync } = await import('../server/session-history.js');
    const stat = fs.statSync(s.file), expected = { sessionId: nativeId, cwd: s.project,
      sessionIdentity: { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs } };
    for (const options of [{}, { maxBytes: 32 }, { maxBytes: 32, tail: true }, { maxBytes: 0 }]) {
      assert.deepEqual(await readSessionTextAsync(s.file, { expected, ...options }), readSessionText(s.file, { expected, ...options }));
    }
    assert.equal((await readSessionTextAsync(s.file, { expected: { ...expected, sessionId: 'wrong' } })).ok, false);
  });
  for (const kind of ['replacement', 'header-rewrite']) {
    await test(`async Runtime reader refuses ${kind} during the body read`, async () => {
      const s = await make('P1-async-' + kind), source = snapshot(s.file), originalOpen = fs.promises.open;
      const { readSessionTextAsync } = await import('../server/session-history.js');
      let injected = false, replacement;
      fs.promises.open = async function(...args) {
        const handle = await originalOpen.apply(this, args);
        if (path.resolve(args[0]) !== path.resolve(s.file)) return handle;
        const originalRead = handle.read; let reads = 0;
        handle.read = async function(...readArgs) {
          if (++reads === 2) {
            injected = true;
            if (kind === 'replacement') fs.renameSync(s.file, s.file + '.parked');
            fs.writeFileSync(s.file, nativeBody(s.project, 'other-session', 'replacement private sentinel'));
            replacement = evidence(s.file);
          }
          return originalRead.apply(this, readArgs);
        };
        return handle;
      };
      let result;
      try { result = await readSessionTextAsync(s.file, { expected: { sessionId: nativeId, cwd: s.project }, stable: true }); }
      finally { fs.promises.open = originalOpen; }
      assert.equal(injected, true); assert.equal(result.ok, false); assert.equal(result.code, 'history_unavailable');
      assert.deepEqual(evidence(s.file), replacement);
      if (kind === 'replacement') assert.deepEqual(snapshot(s.file + '.parked'), source);
    });
  }
  await test('Classic unarchive keeps its existing current/running metadata-only behavior', async () => {
    const s = await make('P1-unarchive-active'), source = evidence(s.file);
    assert.equal((await s.mod.setArchived(s.id, true)).ok, true);
    let calls = 0; s.state(async () => { calls++; return { sessionFile: s.file, sessionId: nativeId }; }); s.active(true);
    assert.equal((await s.mod.setArchived(s.id, false)).ok, true);
    assert.equal(calls, 0, 'metadata-only unarchive does not ask the active native writer');
    assert.deepEqual(s.mod._internals.readFlags().archived, []); assert.deepEqual(evidence(s.file), source);
    assert.equal((await s.remove()).ok, false, 'delete still protects the active writer');
  });
  await test('history rejects a candidate after its sessions root is replaced', async () => {
    const s = await make('P1-history-root'), outside = s.mkdir('outside');
    const sentinel = s.write(path.join('outside', path.basename(s.bucket), path.basename(s.file)), nativeBody(s.project, nativeId, 'outside history secret'));
    const before = evidence(sentinel), source = evidence(s.file);
    const { items } = await s.mod.forSearch.ownedSessions(); assert.equal(items.length, 1);
    const parked = s.resolve('sessions-parked'); fs.renameSync(s.root, parked); junction(s, s.root, outside);
    const result = await s.mod.historyTarget(items[0]); assert.equal(result.ok, false);
    assert.deepEqual(evidence(sentinel), before);
    assert.deepEqual(evidence(path.join(parked, path.basename(s.bucket), path.basename(s.file))), source);
  });
  await test('history larger than 4 MB retains a verified header and bounded tail', async () => {
    const s = await make('P1-history-large');
    fs.appendFileSync(s.file, JSON.stringify({ type: 'message', id: 'b2c3d4e5', parentId: 'a1b2c3d4', timestamp: stamp,
      message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(4 * 1024 * 1024 + 1000) }] } }) + '\n');
    fs.appendFileSync(s.file, JSON.stringify({ type: 'message', id: 'c3d4e5f6', parentId: 'b2c3d4e5', timestamp: stamp,
      message: { role: 'user', content: [{ type: 'text', text: 'bounded tail marker' }] } }) + '\n');
    const before = evidence(s.file), result = await s.mod.history(s.id);
    assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.truncated, true);
    assert.deepEqual(result.messages.map(message => message.text), ['bounded tail marker']);
    assert.equal(result.messages[0].userIndex, null); assert.deepEqual(evidence(s.file), before);
    const { readSessionText } = await import('../server/session-history.js');
    const header = { type: 'session', id: nativeId, cwd: s.project };
    for (const changed of [{ ...header, type: 'other' }, { ...header, id: 'other' }, { ...header, cwd: s.fixtureRoot }]) {
      const invalid = readSessionText(s.file, { expected: { sessionId: nativeId, cwd: s.project,
        secureRead: { ok: true, text: 'partial\n', size: before.bytes, truncated: true, header: changed } } });
      assert.equal(invalid.ok, false, 'native bytes still require matching type, session ID and cwd');
    }
  });
  await test('legal historic ID deletes into recoverable exact-byte trash and archives/unarchives', async () => {
    const s = await make('P1-legal', { id: 'a2' }); const source = snapshot(s.file);
    assert.equal((await s.mod.setArchived(s.id, true)).ok, true); assert.equal((await s.mod.setArchived(s.id, false)).ok, true);
    const result = await s.remove(); assert.equal(result.ok, true, JSON.stringify(result));
    const dest = s.resolve('data', 'trash-sessions', 'a2.jsonl'); assert.deepEqual(snapshot(dest), source);
    const record = s.mod._internals.readFlags().deleted; assert.equal(record.length, 1); assert.equal(record[0].trashedAs, 'a2.jsonl');
    fs.renameSync(dest, s.file); assert.deepEqual(snapshot(s.file), source, 'documented manual recovery preserves exact native bytes');
  });
  console.log(`\np1-session-security: ${passed}/${passed + failed} passed, ${failed} failed; fixtures retained in TEMP`);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
