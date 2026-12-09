'use strict';
// Opt-in observations of known unsafe behavior. A reproduced result is NOT a
// safety acceptance. Every filesystem object, including each "outside" victim,
// stays below one unique TEMP fixture; junction evidence is deliberately kept.
const { Readable } = require('node:stream');
const { execFileSync } = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { assert, fs, path, fixture, inside, snapshot, deferred } = require('./support.cjs');

const nativeId = '00112233-4455-4677-8899-aabbccddeeff';
const timestamp = '2026-12-01T12:00:00.000Z';
const encodeCwd = cwd => '--' + cwd.replace(/[\\/:]/g, '-') + '--';

function observations() {
  let count = 0;
  return {
    ok(value, message) { count++; assert.ok(value, message); },
    equal(actual, expected, message) { count++; assert.deepEqual(actual, expected, message); },
    different(actual, expected, message) { count++; assert.notDeepEqual(actual, expected, message); },
    result(f, evidence, limitation) {
      return { status: 'reproduced', checks: count, evidence: { fixtureRoot: f.root, ...evidence },
        ...(limitation ? { limitation } : {}) };
    },
  };
}

function within(f, target) {
  assert.ok(inside(f.root, target), 'all probe paths must be below this unique TEMP root');
  return target;
}

function junction(f, location, target) {
  within(f, location); within(f, target);
  assert.ok(inside(f.root, fs.realpathSync(path.dirname(location))));
  assert.ok(inside(f.root, fs.realpathSync(target)));
  fs.symlinkSync(target, location, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(fs.lstatSync(location).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(location), fs.realpathSync(target));
}

function session(f, bucket, cwd, id = nativeId, name = 'native-session.jsonl') {
  const file = within(f, path.join(bucket, name));
  fs.mkdirSync(bucket, { recursive: true });
  // Same native v3 nested shape as tests/session-scoped-mutations.cjs. The
  // malicious header-id case keeps a harmless filename, as imported JSONL can.
  const lines = [
    { type: 'session', version: 3, id, timestamp, cwd },
    { type: 'message', id: 'a1b2c3d4', parentId: null, timestamp,
      message: { role: 'user', content: [{ type: 'text', text: 'P0 synthetic session' }], timestamp: Date.parse(timestamp) } },
  ];
  fs.writeFileSync(file, lines.map(value => JSON.stringify(value)).join('\n') + '\n');
  return file;
}

async function sessions(f, options = {}) {
  const { createSessions } = await import('../../server/sessions.js');
  const project = f.mkdir('project'), agent = f.mkdir('agent'), data = f.mkdir('data');
  const root = f.mkdir('agent', 'sessions'), bucket = path.join(root, encodeCwd(project));
  const file = options.externalBucket ? session(f, f.mkdir('outside'), project) : session(f, bucket, project, options.id);
  if (options.externalBucket) junction(f, bucket, path.dirname(file));
  const runtime = { getCurrentCwd: () => project, getWorkspaceGeneration: () => 1 };
  const rpc = {
    request: async command => { assert.equal(command.type, 'get_state'); return options.state ? options.state() : {}; },
    providerSessionEpoch: () => 1, providerSessionChanging: () => false,
    getState: () => ({ state: 'ready', bridgeRun: 1, piRunning: false }),
  };
  const mod = createSessions({ runtime, rpc, env: { HOME: f.root, PI_CODING_AGENT_DIR: agent },
    dataDir: data, getProjects: () => [{ path: project }] });
  return { project, agent, data, root, bucket, file, mod,
    id: mod._internals.sessionId(options.externalBucket ? path.join(bucket, path.basename(file)) : file) };
}

// Real production HTTP handlers, driven with a Node Readable request rather
// than a second router, auth implementation, listening socket, or framework.
async function call(handler, method, route, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = method; req.url = route; req.headers = {};
  let code, text = '', ended = false;
  const res = {
    writeHead(value) { code = value; return this; },
    end(value) { text += value || ''; ended = true; },
  };
  await handler(req, res, new URL(route, 'http://127.0.0.1'));
  assert.equal(ended, true, 'production handler must complete its response');
  return { status: code, body: JSON.parse(text) };
}

const safeSessionResponse = response => ({ status: response.status, ok: response.body.ok,
  ...(response.body.code ? { code: response.body.code } : {}) });
const deletionFlags = state => state.mod._internals.readFlags().deleted;

async function f01() {
  const f = fixture('F-01'), c = observations();
  const { gitRestore, gitStatus } = await import('../../lib/git.js');
  const project = f.mkdir('project'), parent = f.mkdir('project', 'bucket'), outside = f.mkdir('outside');
  const source = f.write(path.join('project', 'bucket', 'victim.txt'), 'authorized untracked source\n');
  const victim = f.write(path.join('outside', 'victim.txt'), 'outside sentinel must survive\n');
  const parked = f.resolve('project', 'bucket-parked'), rel = 'bucket/victim.txt';
  // Git is real, but its config, object database and index are fixture-owned.
  // A tracked sibling makes --untracked-files=normal expose the exact file.
  const gitConfig = f.write('empty-gitconfig', '');
  const git = args => execFileSync('git', ['-C', project, ...args], { windowsHide: true, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: gitConfig } });
  git(['init', '--quiet']);
  f.write(path.join('project', 'bucket', 'tracked.txt'), 'tracked sibling\n');
  git(['add', '--', 'bucket/tracked.txt']);
  git(['-c', 'user.name=P0 fixture', '-c', 'user.email=p0@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--quiet', '-m', 'fixture']);
  const status = await gitStatus(project);
  c.equal(status.ok, true, 'real production Git status succeeds');
  c.equal(status.files.find(value => value.path === rel)?.untracked, true, 'exact file is untracked');
  const before = { source: snapshot(source), outside: snapshot(victim) };
  const noConsent = await gitRestore(project, rel);
  c.equal(noConsent.needsConfirm, true, 'ordinary delete permission gate is active');
  c.equal(snapshot(source), before.source, 'no-consent call preserves source');
  const originalUnlink = fs.unlinkSync;
  let swaps = 0;
  fs.unlinkSync = function(location, ...args) {
    if (path.resolve(location) === path.resolve(source)) {
      swaps++;
      assert.equal(swaps, 1, 'exact final source writer hook fires once');
      within(f, parent); within(f, parked);
      fs.renameSync(parent, parked);
      junction(f, parent, outside);
    }
    return originalUnlink.call(this, location, ...args);
  };
  syncBuiltinESMExports();
  let response;
  try { response = await gitRestore(project, rel, { deleteUntracked: true }); }
  finally { fs.unlinkSync = originalUnlink; syncBuiltinESMExports(); }
  const after = { source: snapshot(path.join(parked, 'victim.txt')), outside: snapshot(victim), logicalSource: snapshot(source) };
  c.equal(swaps, 1, 'final writer injection was reached');
  c.equal(response.ok, true, 'Git restore reports success');
  c.equal(response.action, 'deleted-untracked', 'reported action is delete');
  c.equal(after.source, before.source, 'authorized source survives in parked parent');
  c.equal(after.outside.exists, false, 'outside sentinel is actually deleted');
  return c.result(f, { before, after, response: { ok: response.ok, action: response.action }, finalWriterSwaps: swaps },
    'Deterministic injection immediately before the actual fs.unlinkSync; proves the writer window, not a measured organic race rate. Batch restore shares applyRestore but is not executed here.');
}

async function f02() {
  const f = fixture('F-02'), c = observations();
  const unsafeId = '../../outside/p0-victim';
  const s = await sessions(f, { id: unsafeId });
  const target = f.write(path.join('outside', 'p0-victim.jsonl'), 'outside pre-existing sentinel\n');
  const trash = path.join(s.data, 'trash-sessions');
  const before = { source: snapshot(s.file), outside: snapshot(target) };
  const scoped = await call(s.mod.handle, 'POST', '/api/sessions/project-delete',
    { id: s.id, project: s.project, sessionId: unsafeId });
  c.equal(scoped.status, 400, 'scoped route rejects malicious native session id');
  c.equal(scoped.body.code, 'invalid_request', 'scoped rejection is input validation');
  c.equal(snapshot(s.file), before.source, 'scoped rejection preserves source');
  c.equal(snapshot(target), before.outside, 'scoped rejection preserves outside sentinel');
  const response = await call(s.mod.handle, 'POST', '/api/sessions/delete', { id: s.id });
  const after = { source: snapshot(s.file), outside: snapshot(target), intendedTrash: snapshot(path.join(trash, 'p0-victim.jsonl')) };
  const flags = deletionFlags(s);
  c.equal(response.status, 200, 'ordinary route completes');
  c.equal(response.body.ok, true, 'ordinary route reports deletion success');
  c.equal(after.source.exists, false, 'source was moved');
  c.equal(after.outside, before.source, 'outside sentinel was replaced with session bytes');
  c.different(after.outside.sha256, before.outside.sha256, 'outside original content was lost');
  c.equal(inside(trash, target), false, 'destination escapes intended trash directory');
  c.equal(flags.length, 1, 'deletion metadata was recorded');
  c.equal(flags[0].trashedAs, unsafeId + '.jsonl', 'unsafe destination is retained in deletion metadata');
  return c.result(f, { before, after, scopedResponse: safeSessionResponse(scoped), response: safeSessionResponse(response),
    destinationOutsideTrash: true, deletionRecordTraverses: true },
    'Native header contains an intentionally malformed ID while its filename is harmless; ordinary and scoped route reachability are tested separately.');
}

async function f03() {
  const f = fixture('F-03'), c = observations();
  const s = await sessions(f);
  const outside = f.mkdir('outside'), outsideBucket = f.mkdir('outside', path.basename(s.bucket));
  const victim = f.write(path.join('outside', path.basename(s.bucket), path.basename(s.file)), 'outside ordinary non-session victim\n');
  const parked = f.resolve('sessions-parked');
  const dest = f.resolve('data', 'trash-sessions', nativeId + '.jsonl');
  const before = { source: snapshot(s.file), outside: snapshot(victim), target: snapshot(dest) };
  const originalRename = fs.renameSync;
  let swaps = 0;
  fs.renameSync = function(from, to, ...args) {
    if (path.resolve(from) === path.resolve(s.file)) {
      swaps++;
      assert.equal(swaps, 1, 'only exact native-file final writer is intercepted');
      assert.equal(path.resolve(to), path.resolve(dest));
      within(f, s.root); within(f, parked);
      originalRename.call(fs, s.root, parked);
      junction(f, s.root, outside);
    }
    return originalRename.call(this, from, to, ...args);
  };
  syncBuiltinESMExports();
  let response;
  try {
    response = await call(s.mod.handle, 'POST', '/api/sessions/project-delete',
      { id: s.id, project: s.project, sessionId: nativeId });
  } finally { fs.renameSync = originalRename; syncBuiltinESMExports(); }
  const after = { source: snapshot(path.join(parked, path.basename(s.bucket), path.basename(s.file))),
    outside: snapshot(victim), target: snapshot(dest) };
  c.equal(swaps, 1, 'final writer was reached after scoped witness checks');
  c.equal(response.status, 200, 'scoped route completes');
  c.equal(response.body.ok, true, 'scoped route reports deletion success');
  c.equal(after.source, before.source, 'authorized session survives unchanged in parked root');
  c.equal(after.outside.exists, false, 'outside ordinary file is removed');
  c.equal(after.target, before.outside, 'trash contains ordinary outside victim bytes');
  c.different(after.target.sha256, before.source.sha256, 'trashed content is not the authorized session');
  c.equal(deletionFlags(s).length, 1, 'metadata records success for the original session');
  return c.result(f, { before, after, response: safeSessionResponse(response), finalWriterSwaps: swaps,
    outsideBucketRemains: fs.statSync(outsideBucket).isDirectory() },
    'Injection is immediately before actual fs.renameSync, after all scoped witnesses. Await-time replacement has realpath/inode rechecks and is not established by this final-writer probe; no organic race frequency is claimed.');
}

async function f04() {
  const f = fixture('F-04'), c = observations();
  const s = await sessions(f, { externalBucket: true });
  const before = snapshot(s.file);
  const response = await call(s.mod.handle, 'GET', '/api/sessions');
  const visible = response.body.sessions.find(value => value.sessionId === nativeId);
  const after = snapshot(s.file);
  c.equal(response.status, 200, 'list route completes');
  c.equal(response.body.ok, true, 'list reports success');
  c.ok(visible, 'external session appears in sidebar list');
  c.equal(visible.id, s.id, 'listed opaque id resolves through junction path');
  c.equal(visible.title, 'P0 synthetic session', 'external summary text was consumed');
  c.equal(visible.messageCount, 1, 'external nested message was summarized');
  c.equal(inside(s.root, fs.realpathSync(s.bucket)), false, 'bucket resolves beyond configured sessions root');
  c.equal(after, before, 'read-only list preserves outside source bytes');
  return c.result(f, { before: { outside: before }, after: { outside: after },
    response: { status: response.status, ok: response.body.ok, sessionCount: response.body.sessions.length },
    externalSummaryVisible: true, bucketOutsideSessions: true });
}

async function f05() {
  const f = fixture('F-05'), c = observations();
  const { createProjectConfig } = await import('../../server/project-config.js');
  const project = f.mkdir('project'), outside = f.mkdir('outside');
  const externalConfig = f.write(path.join('outside', 'config.json'), JSON.stringify({ version: 2, instructions: 'outside configuration fixture' }) + '\n');
  const generated = f.resolve('outside', 'instructions.generated.md');
  junction(f, f.resolve('project', '.pi-gui'), outside);
  const mod = createProjectConfig({ runtime: { getCurrentCwd: () => project }, env: {} });
  const before = { outsideConfig: snapshot(externalConfig), outsideGenerated: snapshot(generated) };
  const read = await call(mod.handle, 'GET', '/api/project-config');
  c.equal(read.body.ok, true, 'read reports success');
  c.equal(read.body.config.instructions, 'outside configuration fixture', 'read consumes outside config');
  c.equal(snapshot(externalConfig), before.outsideConfig, 'GET preserves bytes');
  const write = await call(mod.handle, 'PUT', '/api/project-config', { instructions: 'new generated fixture instruction' });
  const written = { outsideConfig: snapshot(externalConfig), outsideGenerated: snapshot(generated) };
  c.equal(write.status, 200, 'write route completes');
  c.equal(write.body.ok, true, 'write reports success');
  c.different(written.outsideConfig.sha256, before.outsideConfig.sha256, 'outside config is modified');
  c.equal(JSON.parse(fs.readFileSync(externalConfig, 'utf8')).instructions, 'new generated fixture instruction', 'outside config contains requested value');
  c.equal(written.outsideGenerated.exists, true, 'generated file is created outside project');
  c.equal(fs.readFileSync(generated, 'utf8'), 'new generated fixture instruction', 'outside generated file contains requested text');
  const clear = await call(mod.handle, 'PUT', '/api/project-config', { instructions: '' });
  const after = { outsideConfig: snapshot(externalConfig), outsideGenerated: snapshot(generated) };
  c.equal(clear.body.ok, true, 'clear reports success');
  c.equal(after.outsideGenerated.exists, false, 'clearing instructions deletes outside generated file');
  c.equal(JSON.parse(fs.readFileSync(externalConfig, 'utf8')).instructions, '', 'outside config is updated again');
  c.equal(inside(project, fs.realpathSync(path.dirname(mod.configPath()))), false, 'config destination is outside project');
  return c.result(f, { before, written, after, externalRead: true,
    responses: { read: safeSessionResponse(read), write: safeSessionResponse(write), clear: safeSessionResponse(clear) } },
    'Classic production config handler performs read/write/generated-create/generated-delete. Runtime scoped store uses the same read/write helpers, but its authority wrapper is not exercised by this probe.');
}

async function f14() {
  const f = fixture('F-14'), c = observations(), reached = deferred(), release = deferred();
  const s = await sessions(f, { state: async () => { reached.resolve(); await release.promise; return {}; } });
  const outside = f.mkdir('outside');
  const victim = f.write(path.join('outside', path.basename(s.file)), 'outside ordinary victim in await window\n');
  const parked = f.resolve('bucket-parked'), dest = f.resolve('data', 'trash-sessions', nativeId + '.jsonl');
  const before = { source: snapshot(s.file), outside: snapshot(victim), target: snapshot(dest) };
  const flight = call(s.mod.handle, 'POST', '/api/sessions/delete', { id: s.id });
  let response;
  try {
    await Promise.race([reached.promise, flight.then(() => assert.fail('must reach get_state gate before deletion'))]);
    c.equal(snapshot(s.file), before.source, 'target resolution completed without moving source');
    within(f, s.bucket); within(f, parked);
    fs.renameSync(s.bucket, parked);
    junction(f, s.bucket, outside);
    release.resolve();
    response = await flight;
  } finally { release.resolve(); await flight; }
  const after = { source: snapshot(path.join(parked, path.basename(s.file))), outside: snapshot(victim), target: snapshot(dest) };
  c.equal(response.status, 200, 'ordinary route completes');
  c.equal(response.body.ok, true, 'ordinary route reports deletion success');
  c.equal(after.source, before.source, 'original session remains in parked bucket');
  c.equal(after.outside.exists, false, 'outside ordinary file was removed');
  c.equal(after.target, before.outside, 'trash contains outside victim bytes');
  c.different(after.target.sha256, before.source.sha256, 'trashed file is not original session');
  c.equal(deletionFlags(s)[0]?.sessionId, nativeId, 'outside victim is recorded as original native session');
  return c.result(f, { before, after, response: safeSessionResponse(response), awaitGateReached: true,
    deletionRecordNamesOriginalSession: true }, 'A deferred RPC get_state gate controls the real await boundary; no sleeps or final-writer monkeypatches are used.');
}

async function f15() {
  const f = fixture('F-15'), c = observations();
  const s = await sessions(f), outside = f.mkdir('outside');
  const trash = f.resolve('data', 'trash-sessions'), target = f.resolve('outside', nativeId + '.jsonl');
  junction(f, trash, outside);
  const before = { source: snapshot(s.file), outsideTarget: snapshot(target) };
  const response = await call(s.mod.handle, 'POST', '/api/sessions/delete', { id: s.id });
  const after = { source: snapshot(s.file), outsideTarget: snapshot(target) };
  c.equal(response.status, 200, 'ordinary route completes');
  c.equal(response.body.ok, true, 'ordinary route reports deletion success');
  c.equal(after.source.exists, false, 'authorized source was removed');
  c.equal(after.outsideTarget, before.source, 'session bytes were written outside data root');
  c.equal(inside(s.data, fs.realpathSync(trash)), false, 'trash resolves outside controlled data root');
  c.equal(deletionFlags(s)[0]?.trashedAs, nativeId + '.jsonl', 'flags record success despite redirected destination');
  return c.result(f, { before, after, response: safeSessionResponse(response), destinationOutsideDataRoot: true },
    'Pre-existing destination junction needs no race or malformed native ID; this case exercises ordinary deletion.');
}

module.exports = { cases: { 'F-01': f01, 'F-02': f02, 'F-03': f03, 'F-04': f04, 'F-05': f05, 'F-14': f14, 'F-15': f15 } };
