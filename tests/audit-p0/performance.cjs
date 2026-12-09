'use strict';
// Opt-in P0 observation. No canonical registration/product changes.
// node tests/audit-p0/performance.cjs [--out <sanitized-evidence.json>]
const { assert, fs, os, path, fixture, inside } = require('./support.cjs');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const REPO = path.resolve(__dirname, '../..');
const HISTORICAL = 'e4aaa456accf4e6fc77aa5b107511729e4668b92';
const FILE_BYTES = 64 * 1024;
const STAMP = '2026-12-01T00:00:00.000Z';
const SOURCES = ['server/sessions.js', 'server/session-search.js', 'server/session-history.js', 'server/pi-compat.js'];
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const round = value => Math.round(value * 1000) / 1000;
let checks = 0;
function eq(actual, expected, label) { assert.deepEqual(actual, expected, label); checks++; }
function ok(condition, label) { assert.ok(condition, label); checks++; }
const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function sourceEvidence() {
  const files = SOURCES.map(file => ({ file, sha256: digest(fs.readFileSync(path.join(REPO, file))) }));
  let sameAsHistorical = null;
  try { sameAsHistorical = git('diff', HISTORICAL, 'HEAD', '--', ...SOURCES) === ''; } catch { /* explicit unknown */ }
  return { sha: git('rev-parse', 'HEAD'), historicalSha: HISTORICAL, sameModulesAsHistorical: sameAsHistorical, files,
    runnerSha256: digest(fs.readFileSync(__filename)), supportSha256: digest(fs.readFileSync(path.join(__dirname, 'support.cjs'))) };
}

function upstreamEvidence() {
  const roots = [process.env.PI_GUI_AUDIT_UPSTREAM_DIR,
    ...['@earendil-works', '@mariozechner'].map(scope => process.env.APPDATA &&
      path.join(process.env.APPDATA, 'npm/node_modules', scope, 'pi-coding-agent'))].filter(Boolean);
  for (const root of roots) {
    const sourceFile = path.join(root, 'dist/core/session-manager.js');
    const typesFile = path.join(root, 'dist/core/session-manager.d.ts');
    if (!fs.existsSync(sourceFile) || !fs.existsSync(typesFile)) continue;
    const source = fs.readFileSync(sourceFile, 'utf8');
    const types = fs.readFileSync(typesFile, 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const anchors = ['function migrateV1ToV2(', 'function migrateV2ToV3(', 'function buildSessionPath(',
      '    _buildIndex() {', '    appendMessage(message) {', '    getBranch(fromId) {'];
    const lines = source.split('\n');
    const locations = Object.fromEntries(anchors.map(text => [text.trim(), lines.findIndex(line => line.includes(text)) + 1]));
    ok(Object.values(locations).every(line => line > 0), 'upstream semantic anchors found');
    ok(types.includes('parentId: string | null;') && types.includes('message: AgentMessage;'), 'upstream nested/tree declarations');
    const extract = name => {
      const start = source.indexOf('function ' + name + '(');
      const end = source.indexOf('\n}', start);
      ok(start >= 0 && end > start, 'pure upstream function available: ' + name);
      return source.slice(start, end + 2);
    };
    // Evaluate inspected pure functions only. SessionManager.open() could migrate
    // and rewrite a v2 file; no Pi process/session/config is opened here.
    const context = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
    const branch = new vm.Script(extract('buildEntryIndex') + '\n' + extract('buildSessionPath') + '\nbuildSessionPath')
      .runInContext(context, { timeout: 1000 });
    const migrate = new vm.Script(extract('migrateV2ToV3') + '\nmigrateV2ToV3').runInContext(context, { timeout: 1000 });
    const entries = [{ id: 'root', parentId: null }, { id: 'discarded', parentId: 'root' },
      { id: 'active', parentId: 'root' }, { id: 'info', parentId: 'active' }];
    eq(Array.from(branch(entries), entry => entry.id), ['root', 'active', 'info'], 'upstream excludes discarded sibling');
    const v2 = [{ type: 'session', version: 2 }, { type: 'message', id: 'x', parentId: null,
      message: { role: 'assistant', content: [{ type: 'text', text: 'synthetic' }] } }];
    const before = JSON.stringify(v2[1]);
    migrate(v2);
    eq(v2[0].version, 3, 'upstream migration advances version');
    eq(JSON.stringify(v2[1]), before, 'upstream migration preserves ordinary nested/tree message');
    return { status: 'verified-installed-read-only', package: pkg.name, version: pkg.version,
      file: 'dist/core/session-manager.js', sha256: digest(source), typesSha256: digest(types), locations,
      method: 'Read installed JS/declarations; execute inspected pure branch/migration functions in vm. No Pi process/session/config/credential/user-session read.' };
  }
  return { status: 'unavailable', gap: 'Installed upstream unavailable. Repository controls run; external v2/v3 semantic verification remains unverified.' };
}

function nativeFile({ index, cwd, version, bytes = FILE_BYTES }) {
  const token = String(index).padStart(6, '0');
  const header = { type: 'session', version, id: 'p0-v' + version + '-' + token, timestamp: STAMP, cwd };
  const user = text => ({ role: 'user', content: [{ type: 'text', text }], timestamp: Date.parse(STAMP) });
  const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }], api: 'openai-completions',
    provider: 'audit-fixture', model: 'audit-fixture', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
      totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop', timestamp: Date.parse(STAMP) });
  const msg = (id, parentId, message) => ({ type: 'message', id, parentId, timestamp: STAMP, message });
  const entries = [msg('00000001', null, user('Synthetic session ' + token)),
    msg('00000002', '00000001', assistant('BEGIN_SESSION_' + token + ' ' + 'a'.repeat(12000))),
    msg('00000003', '00000002', user('Continue synthetic example')),
    msg('00000004', '00000003', assistant('DISCARDED_SESSION_' + token + ' ' + 'd'.repeat(8000))),
    // A new sibling selects another branch; subsequent entries follow it.
    msg('00000005', '00000003', assistant('MID_SESSION_' + token + ' ' + 'm'.repeat(16000))),
    msg('00000006', '00000005', user('Finish synthetic example')),
    msg('00000007', '00000006', assistant('TAIL_SESSION_' + token + ' ')),
    { type: 'session_info', id: '00000008', parentId: '00000007', timestamp: STAMP, name: 'Synthetic session ' + token }];
  const serialize = () => [header, ...entries].map(entry => JSON.stringify(entry)).join('\n') + '\n';
  const remaining = bytes - Buffer.byteLength(serialize());
  ok(remaining >= 0, 'fixture can hold genuine structured messages');
  entries[6].message.content[0].text += 'z'.repeat(remaining);
  const text = serialize();
  eq(Buffer.byteLength(text), bytes, 'fixture exact recorded size');
  return { text, entries, version, token };
}

// Count bytes returned by fs.readSync, never add readFileSync on top.
function ioObserver(root) {
  const original = Object.fromEntries(['openSync', 'closeSync', 'readSync', 'statSync'].map(name => [name, fs[name]]));
  const fds = new Map();
  let phase = 'idle', record = null;
  const isSession = file => typeof file === 'string' && inside(root, file) && file.endsWith('.jsonl');
  fs.openSync = function (file, ...args) {
    const fd = original.openSync.call(this, file, ...args);
    if (isSession(file)) fds.set(fd, file);
    return fd;
  };
  fs.closeSync = function (fd, ...args) {
    try { return original.closeSync.call(this, fd, ...args); } finally { fds.delete(fd); }
  };
  fs.readSync = function (fd, ...args) {
    const n = original.readSync.call(this, fd, ...args);
    if (record && fds.has(fd)) {
      const key = phase === 'summary' ? 'summary' : phase === 'body' ? 'body' : 'other';
      record[key + 'Bytes'] += n;
      record[key + 'Reads']++;
    }
    return n;
  };
  fs.statSync = function (file, ...args) {
    if (record && phase === 'search' && isSession(file)) record.bodyLookups++;
    return original.statSync.call(this, file, ...args);
  };
  return {
    withPhase(name, action) { const before = phase; phase = name; try { return action(); } finally { phase = before; } },
    start(name) {
      record = { summaryBytes: 0, summaryReads: 0, bodyBytes: 0, bodyReads: 0, otherBytes: 0, otherReads: 0,
        bodyLookups: 0, bodyMisses: 0, evictions: 0 };
      phase = name;
      return record;
    },
    miss() { if (record) record.bodyMisses++; },
    eviction() { if (record) record.evictions++; },
    finish() { phase = 'idle'; const result = record; record = null; return result; },
    restore() { Object.assign(fs, original); },
  };
}

function observedInstances(createSessions, createSessionSearch, data, observer, limits) {
  const runtime = { getCurrentCwd: () => data.project };
  const sessions = createSessions({ runtime, env: { HOME: data.root, PI_CODING_AGENT_DIR: data.agent }, dataDir: data.data });
  const P = sessions.forSearch;
  const owned = P.ownedSessions, read = P.readCapped;
  const fifo = new Map();
  P.ownedSessions = (...args) => observer.withPhase('summary', () => owned(...args));
  P.readCapped = (file, cap) => {
    observer.miss();
    const result = observer.withPhase('body', () => read(file, cap));
    if (result) {
      fifo.set(file, true);
      while (fifo.size > (limits?.maxCacheEntries ?? 400)) { fifo.delete(fifo.keys().next().value); observer.eviction(); }
    }
    return result;
  };
  const search = createSessionSearch({ runtime, sessions, ...(limits ? { limits } : {}) });
  return { sessions, search, cacheEntries: () => fifo.size };
}

async function measure(label, observer, phase, action) {
  await new Promise(resolve => setImmediate(resolve));
  const io = observer.start(phase);
  const start = performance.now();
  let complete = false, ticks = 0, firstYieldMs = null, lastTick = start, maxGap = 0;
  let resolveFirst;
  const first = new Promise(resolve => { resolveFirst = resolve; });
  function tick() {
    const now = performance.now();
    if (firstYieldMs === null) { firstYieldMs = now - start; resolveFirst(); }
    if (!complete) { ticks++; maxGap = Math.max(maxGap, now - lastTick); lastTick = now; setImmediate(tick); }
  }
  setImmediate(tick);
  const promise = action();
  const initialSynchronousMs = performance.now() - start;
  const result = await promise;
  const end = performance.now();
  maxGap = Math.max(maxGap, end - lastTick);
  complete = true;
  observer.finish();
  await first;
  return { sample: { label, elapsedMs: round(end - start), initialSynchronousMs: round(initialSynchronousMs),
    firstYieldMs: round(firstYieldMs), maxObservedBlockingMs: round(maxGap), probeTicksDuringOperation: ticks,
    ...io, bodyHits: io.bodyLookups - io.bodyMisses,
    ...(result.scanned ? { reportedScanned: result.scanned, results: result.results.length } : { listed: result.sessions.length }) }, result };
}

async function semanticControls(createSessions, createSessionSearch, nativeHistoryLines, observer) {
  const reports = [];
  for (const version of [2, 3]) {
    const f = fixture('perf-control-v' + version);
    const data = { root: f.root, project: f.mkdir('project'), agent: f.mkdir('agent'), data: f.mkdir('data') };
    const filename = path.join(data.agent, 'sessions', '--' + data.project.replace(/[\\/:]/g, '-') + '--', 'control.jsonl');
    const native = nativeFile({ index: version, cwd: data.project, version });
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, native.text);
    const active = nativeHistoryLines(native.text, false).slice(1).map(line => JSON.parse(line).id);
    eq(active, ['00000001', '00000002', '00000003', '00000005', '00000006', '00000007', '00000008'], 'active parent chain v' + version);
    const { search } = observedInstances(createSessions, createSessionSearch, data, observer);
    for (const prefix of ['BEGIN', 'MID', 'TAIL']) {
      const result = await search.search(prefix + '_SESSION_' + native.token);
      eq(result.results.length, 1, 'active body searchable v' + version + ' ' + prefix);
      eq(result.results[0].matches[0].messageId, prefix === 'BEGIN' ? '00000002' : prefix === 'MID' ? '00000005' : '00000007', 'active navigation target');
    }
    eq((await search.search('DISCARDED_SESSION_' + native.token)).results.length, 0, 'discarded fork excluded v' + version);
    eq((await search.search('MISSING_SENTINEL')).results.length, 0, 'absent control v' + version);
    const capped = observedInstances(createSessions, createSessionSearch, data, observer, { maxSessionBytes: 16 * 1024 }).search;
    const truncated = await capped.search('BEGIN_SESSION_' + native.token);
    eq(truncated.scanned.truncated, true, 'small read-cap reported v' + version);
    eq(truncated.results.length, 0, 'prefix cannot prove persisted tip v' + version);
    reports.push({ version, bytes: FILE_BYTES, activeEntryIds: active, discardedForkExcluded: true,
      firstMiddleTailBodyHits: true, missingControl: true, truncatedPrefix: { capBytes: 16 * 1024, noBodyHit: true } });
  }
  return reports;
}

(async () => {
  const args = process.argv.slice(2);
  ok(args.length === 0 || args.length === 2 && args[0] === '--out', 'supported standalone arguments');
  // Validate the destination before measuring: a bad --out must fail fast,
  // not after minutes of benchmarking. Explicit --out destinations are
  // confined to TEMP or this repository's audit-evidence archive; anywhere
  // else is rejected. The final path must not be a reparse point, and only
  // the authorized repo archive may be refreshed in place (overwritten);
  // TEMP outputs are one-shot.
  const explicitOutput = args.length ? path.resolve(args[1]) : null;
  let outputMayExist = false;
  if (explicitOutput) {
    const evidenceRoot = path.join(REPO, 'docs', 'audit-evidence');
    const inTemp = inside(os.tmpdir(), explicitOutput);
    const inArchive = inside(evidenceRoot, explicitOutput);
    assert.ok(inTemp || inArchive, '--out must be inside TEMP or docs/audit-evidence');
    assert.ok(fs.existsSync(path.dirname(explicitOutput)), '--out parent directory must already exist');
    assert.equal(fs.lstatSync(path.dirname(explicitOutput)).isSymbolicLink(), false, '--out parent must be ordinary directory');
    const realParent = fs.realpathSync(path.dirname(explicitOutput));
    if (inArchive) {
      assert.ok(inside(fs.realpathSync(evidenceRoot), realParent), '--out archive parent must physically resolve inside the evidence archive');
    } else {
      assert.ok(inside(fs.realpathSync(os.tmpdir()), realParent), '--out TEMP parent must physically resolve inside TEMP');
    }
    let preexisting = null;
    try { preexisting = fs.lstatSync(explicitOutput); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (preexisting) {
      assert.equal(preexisting.isSymbolicLink(), false, '--out must never be a symlink');
      assert.ok(inArchive, '--out may overwrite only inside the authorized evidence archive');
      outputMayExist = true;
    }
  }
  const source = sourceEvidence();
  const upstream = upstreamEvidence();
  const { createSessions } = await import('../../server/sessions.js');
  const { createSessionSearch, LIMITS } = await import('../../server/session-search.js');
  const { nativeHistoryLines } = await import('../../server/session-history.js');
  const f = fixture('performance');
  const observer = ioObserver(f.root);
  const report = { schemaVersion: 1, capturedAt: new Date().toISOString(), source, upstream,
    environment: { node: process.version, platform: process.platform, arch: process.arch, osRelease: os.release(),
      cpuModel: os.cpus()[0]?.model || 'unknown', logicalCpus: os.cpus().length, totalMemoryBytes: os.totalmem(),
      storage: 'unique os.tmpdir fixture; storage model and competing host load uncontrolled' },
    method: { sampleCountPerState: 3, percentiles: 'not estimated: actual ordered samples only',
      cacheState: 'cold application = new factory/cache instance; repeated = same instance after cold search; OS cache not flushed and fixture generation warms it',
      timing: 'performance.now with setImmediate probe; initial synchronous call and first callback delay; max observed main-thread callback gap includes synchronous scan and scheduling/GC',
      bytes: 'actual fs.readSync return values only, scoped to fixture JSONL file descriptors; summary and body phases disjoint; metadata syscalls/OS physical disk bytes not counted',
      cache: 'hits = parsed stat lookups minus readCapped calls; misses = readCapped calls; FIFO eviction is observer mirror of source insertion policy on valid unchanged files, not exported product telemetry',
      productionLimitsUnchanged: { ...LIMITS }, fixtureBytes: FILE_BYTES, network: false },
    controls: [], datasets: [] };
  try {
    // Calibrate with a real short read. Counting returned bytes must not count
    // the larger requested buffer or count the same read at two levels.
    const calibration = f.write('calibration.jsonl', 'x'.repeat(17));
    const tally = observer.start('body');
    const fd = fs.openSync(calibration, 'r');
    try { eq(fs.readSync(fd, Buffer.alloc(32), 0, 32, 0), 17, 'calibration short read'); } finally { fs.closeSync(fd); }
    observer.finish();
    eq(tally.bodyBytes, 17, 'calibration counts returned bytes once');
    eq(tally.bodyReads, 1, 'calibration counts one low-level read');
    report.controls = await semanticControls(createSessions, createSessionSearch, nativeHistoryLines, observer);
    for (const count of [399, 400, 401, 1000]) {
      const base = f.mkdir('n' + count);
      const data = { root: base, project: path.join(base, 'project'), agent: path.join(base, 'agent'), data: path.join(base, 'data') };
      for (const dir of [data.project, data.agent, data.data]) fs.mkdirSync(dir, { recursive: true });
      const bucket = path.join(data.agent, 'sessions', '--' + data.project.replace(/[\\/:]/g, '-') + '--');
      fs.mkdirSync(bucket, { recursive: true });
      const fixtureHash = crypto.createHash('sha256');
      for (let index = 0; index < count; index++) {
        const native = nativeFile({ index, cwd: data.project, version: index % 2 ? 2 : 3 });
        const file = path.join(bucket, 'session-' + native.token + '.jsonl');
        fs.writeFileSync(file, native.text);
        // Distinct stable mtime gives a deterministic scan order: index 0 first.
        const time = new Date(Date.parse(STAMP) + (count - index) * 1000);
        fs.utimesSync(file, time, time);
        // Sanitize random TEMP cwd before hashing fixture structure.
        fixtureHash.update(native.text.replaceAll(data.project.replaceAll('\\', '\\\\'), '<fixture-project>'));
      }
      const dataset = { sessions: count, fileBytes: FILE_BYTES, totalFixtureBytes: count * FILE_BYTES,
        versions: { v2: Math.floor(count / 2), v3: Math.ceil(count / 2) },
        normalizedFixtureSha256: fixtureHash.digest('hex'), samples: [] };
      const listInstances = observedInstances(createSessions, createSessionSearch, data, observer);
      for (let trial = 1; trial <= 3; trial++) {
        const { sample, result } = await measure('list-' + trial, observer, 'summary', () => listInstances.sessions.list());
        eq(result.sessions.length, count, 'list contains every candidate');
        eq(sample.summaryBytes, count * FILE_BYTES, 'list actual summary bytes');
        eq(sample.otherBytes, 0, 'no unclassified JSONL reads');
        dataset.samples.push(sample);
      }
      const visited = Math.min(count, Math.ceil(LIMITS.maxTotalBytes / FILE_BYTES));
      for (let trial = 1; trial <= 3; trial++) {
        const instance = observedInstances(createSessions, createSessionSearch, data, observer);
        for (const state of ['application-cold', 'repeated']) {
          const { sample, result } = await measure(state + '-' + trial, observer, 'search', () => instance.search.search('MISSING_SENTINEL'));
          eq(result.results.length, 0, 'full-scan no-match query');
          eq(sample.summaryBytes, count * FILE_BYTES, 'search preceding summary reads');
          eq(sample.bodyLookups, visited, 'actual body candidates obey total budget');
          eq(sample.bodyMisses, state === 'application-cold' || visited > LIMITS.maxCacheEntries ? visited : 0, 'observed body cache misses');
          eq(sample.bodyBytes, sample.bodyMisses * FILE_BYTES, 'actual body I/O equals observed misses');
          eq(sample.otherBytes, 0, 'no unclassified JSONL reads');
          eq(result.scanned.bytes, visited * FILE_BYTES, 'reported bytes are logical scanned-body budget');
          eq(result.scanned.truncated, visited < count, 'total budget truncation explicit');
          sample.cacheEntriesAfter = instance.cacheEntries();
          dataset.samples.push(sample);
        }
      }
      for (const [position, index] of [['first-candidate', 0], ['middle-candidate', Math.floor(count / 2)], ['tail-candidate', count - 1]]) {
        const instance = observedInstances(createSessions, createSessionSearch, data, observer);
        const token = String(index).padStart(6, '0');
        const { sample, result } = await measure(position, observer, 'search', () => instance.search.search('TAIL_SESSION_' + token));
        eq(result.results.length, index < visited ? 1 : 0, 'candidate positional control respects total budget');
        if (index < visited) eq(result.results[0].matches[0].messageId, '00000007', 'candidate control targets active tail message');
        sample.targetCandidateOrdinal = index + 1;
        sample.expectedHitWithinBudget = index < visited;
        dataset.samples.push(sample);
      }
      report.datasets.push(dataset);
      console.log(JSON.stringify({ sessions: count, listMs: dataset.samples.filter(s => s.label.startsWith('list-')).map(s => s.elapsedMs),
        coldSearchMs: dataset.samples.filter(s => s.label.startsWith('application-cold')).map(s => s.elapsedMs),
        repeatedSearchMs: dataset.samples.filter(s => s.label.startsWith('repeated')).map(s => s.elapsedMs),
        bodyCandidatesVisited: visited, status: 'observed' }));
    }
    report.checks = { passed: checks, failed: 0, skipped: 0 };
    report.unmeasured = ['cold physical disk', 'HTTP/SSE transport', 'frontend debounce/layout/paint', 'Electron packaged E2E',
      'startup cold/hot', 'new-session model availability', 'provider model-list loading', 'model switch',
      'history switch/recovery', 'multi-session interaction', 'p95/p99', 'controlled host-load comparison'];
  } finally { observer.restore(); }
  const output = explicitOutput || f.resolve('performance-results.json');
  if (!explicitOutput) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
  }
  // Exclusive create for fresh destinations closes the check-then-write window;
  // the repo archive refresh is the single sanctioned plain overwrite.
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', flag: outputMayExist ? 'w' : 'wx' });
  console.log(JSON.stringify({ passed: checks, failed: 0, skipped: 0, result: path.basename(output),
    sourceSha: source.sha, runnerSha256: source.runnerSha256, upstreamStatus: upstream.status }));
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
