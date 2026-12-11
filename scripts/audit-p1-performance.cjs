'use strict';
// Opt-in P1 benchmark: node scripts/audit-p1-performance.cjs --out <evidence.json>
// Historical sources and all fixture writes stay in TEMP. No Pi or network.
const assert = require('node:assert/strict'), cp = require('node:child_process');
const crypto = require('node:crypto'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { pathToFileURL } = require('node:url'), { syncBuiltinESMExports } = require('node:module');
const { Socket } = require('node:net'), { performance } = require('node:perf_hooks');
const REPO = path.resolve(__dirname, '..'), SIZE = 64 * 1024, SCALES = [1, 100, 400, 1000];
const BASE = 'c14356aefa8f0fa921620144dc28dc708aa0354a', P1 = '9481bb65a83c6eee5be2c76e7d5801d7769d6a84';
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const round = value => Math.round(value * 1000) / 1000, delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function fixtureText(cwd, index) {
  const id = String(index).padStart(16, '0'), timestamp = '2026-12-10T10:00:00.000Z';
  const header = { type: 'session', version: 3, id, timestamp, cwd };
  const line = text => ({ type: 'message', id: 'message', parentId: null, timestamp, message: { role: 'user', content: [{ type: 'text', text }] } });
  const base = [header, line('P1BENCHMARKTOKEN')].map(JSON.stringify).join('\n') + '\n';
  const body = [header, line('P1BENCHMARKTOKEN' + 'x'.repeat(SIZE - Buffer.byteLength(base)))].map(JSON.stringify).join('\n') + '\n';
  assert.equal(Buffer.byteLength(body), SIZE); return { id, body };
}
function observeHelpers() {
  const original = { spawn: cp.spawn, spawnSync: cp.spawnSync, write: Socket.prototype.write }; let current = null;
  const helper = command => /(?:^|[\\/])powershell\.exe$/i.test(command);
  const operation = request => { if (current && request?.op) current.nativeOperations[request.op] = (current.nativeOperations[request.op] || 0) + 1; };
  cp.spawn = function(command, ...args) { if (current && helper(command)) current.asyncStarts++; return original.spawn.call(this, command, ...args); };
  cp.spawnSync = function(command, args, options) {
    if (current && helper(command)) { current.syncStarts++; try { operation(JSON.parse(String(options?.input).split('\n')[1])); } catch {} }
    return original.spawnSync.call(this, command, args, options);
  };
  Socket.prototype.write = function(chunk, ...args) {
    if (current && (typeof chunk === 'string' || Buffer.isBuffer(chunk)) && String(chunk).startsWith('{')) {
      try { const frame = JSON.parse(String(chunk)); operation(frame.request || frame); } catch {}
    }
    return original.write.call(this, chunk, ...args);
  };
  syncBuiltinESMExports();
  return { begin() { current = { syncStarts: 0, asyncStarts: 0, nativeOperations: {} }; }, end() { const result = current; current = null; return result; },
    restore() { cp.spawn = original.spawn; cp.spawnSync = original.spawnSync; Socket.prototype.write = original.write; syncBuiltinESMExports(); } };
}
async function measure(label, observer, action) {
  await delay(20); let last = performance.now(), maxGap = 0, ticks = 0;
  const timer = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; ticks++; }, 10);
  observer.begin();
  try {
    const start = performance.now(), pending = action(), initialSyncMs = performance.now() - start;
    const value = await pending, elapsedMs = performance.now() - start, helpers = observer.end();
    await delay(15);
    return { value, sample: { label, elapsedMs: round(elapsedMs), initialSyncMs: round(initialSyncMs), eventLoopMaxGapMs: round(maxGap), timerTicks: ticks, ...helpers } };
  } finally { observer.end(); clearInterval(timer); }
}
function nativeProfile(source, root) {
  const file = path.join(source, 'server', 'secure-files-native.ps1'); if (!fs.existsSync(file)) return { supported: false };
  const helper = fs.readFileSync(file, 'utf8'), marker = "'@", end = helper.indexOf(marker, helper.indexOf('Add-Type '));
  assert.ok(end > 0, 'known C# compilation boundary');
  const compile = helper.slice(0, end + marker.length), request = JSON.stringify({ version: 1, op: 'capture', root, path: '.' }).replace(/'/g, "''");
  const code = "$watch=[Diagnostics.Stopwatch]::StartNew();\n" + compile
    + "\n$compiled=$watch.Elapsed.TotalMilliseconds;$times=@();for($i=0;$i -lt 3;$i++){$op=[Diagnostics.Stopwatch]::StartNew();$value=[SecureFilesNative]::Run('" + request
    + "');$times += $op.Elapsed.TotalMilliseconds;if(-not ($value | ConvertFrom-Json).ok){throw 'profile refused'}};"
    + "[Console]::Out.WriteLine((@{compileMs=$compiled;nativeCaptureMs=$times}|ConvertTo-Json -Compress))";
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = '[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);& ([ScriptBlock]::Create([Console]::In.ReadToEnd()))';
  const start = performance.now(), output = cp.execFileSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
    { input: code, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
  const result = JSON.parse(output.trim()); return { supported: true, totalProcessMs: round(performance.now() - start), compileMs: round(result.compileMs), nativeCaptureMs: result.nativeCaptureMs.map(round) };
}
async function worker(source, fixtures) {
  const observer = observeHelpers(); let secure;
  try {
    const load = file => import(pathToFileURL(path.join(source, file)).href);
    const { createSessions } = await load('server/sessions.js'), { createSessionSearch } = await load('server/session-search.js');
    try { secure = await load('lib/secure-files.js'); } catch {}
    const samples = [], strict = path.basename(source) !== 'p1-original';
    for (const count of SCALES) {
      const dir = path.join(fixtures, String(count)), project = path.join(dir, 'project'), runtime = { getCurrentCwd: () => project };
      const sessions = createSessions({ runtime, env: { HOME: dir, PI_CODING_AGENT_DIR: path.join(dir, 'agent') }, dataDir: path.join(dir, 'data'), getProjects: () => [{ path: project }] });
      const search = createSessionSearch({ runtime, sessions });
      const listed = await measure(`${count}:list-cold`, observer, () => sessions.list());
      if (strict) assert.equal(listed.value.sessions.length, count);
      console.log(path.basename(source) + ' ' + count + ' list: ' + round(listed.sample.elapsedMs) + 'ms; returned ' + listed.value.sessions.length);
      samples.push({ ...listed.sample, listed: listed.value.sessions.length, expectedListed: count, semanticPass: listed.value.sessions.length === count, diagnostics: listed.value.diagnostics?.length || 0 });
      // An absent query forces the same total scan budget across source states.
      const listWarm = await measure(`${count}:list-warm`, observer, () => sessions.list());
      if (strict) assert.equal(listWarm.value.sessions.length, count);
      samples.push({ ...listWarm.sample, listed: listWarm.value.sessions.length, expectedListed: count, semanticPass: listWarm.value.sessions.length === count });
      await delay(31000); // Exceed the current 30-second compiled helper idle lease.
      const scan = await measure(`${count}:search-full-cold`, observer, () => search.search('P1ABSENTMARKER'));
      assert.equal(scan.value.results.length, 0); if (strict) assert.equal(scan.value.scanned.sessions, count);
      if (strict) { assert.equal(scan.value.scanned.bytes, Math.min(count * SIZE, 48 * 1024 * 1024)); assert.equal(scan.value.scanned.skipped, 0); }
      if (strict) assert.equal(scan.value.scanned.truncated, count * SIZE > 48 * 1024 * 1024);
      samples.push({ ...scan.sample, results: 0, scanned: scan.value.scanned });
      const scanWarm = await measure(`${count}:search-full-warm`, observer, () => search.search('P1ABSENTMARKER'));
      if (strict) { assert.equal(scanWarm.value.scanned.bytes, Math.min(count * SIZE, 48 * 1024 * 1024)); assert.equal(scanWarm.value.results.length, 0); assert.equal(scanWarm.value.scanned.skipped, 0); }
      samples.push({ ...scanWarm.sample, results: scanWarm.value.results.length, scanned: scanWarm.value.scanned });
      const hit = await measure(`${count}:search-hit-warm`, observer, () => search.search('P1BENCHMARKTOKEN'));
      if (strict) assert.equal(hit.value.results.length, Math.min(count, 30)); assert.ok(hit.value.results.every(row => row.matches.some(match => match.type === 'user')));
      samples.push({ ...hit.sample, results: hit.value.results.length, expectedResults: Math.min(count, 30), semanticPass: hit.value.results.length === Math.min(count, 30), scanned: hit.value.scanned }); await delay(31000);
    }
    observer.restore(); return { node: process.version, platform: process.platform, fixtureBytes: SIZE, sampleCountPerCell: 1, coldDefinition: 'Helper idle-retired before cold list/search; application parse cache empty before cold search. OS filesystem cache not reset.', samples, profile: nativeProfile(source, path.join(fixtures, '1/project')) };
  } finally { observer.restore(); await secure?.closeNativeFiles?.(); }
}
async function main() {
  if (process.argv[2] === '--worker') { fs.writeFileSync(process.argv[5], JSON.stringify(await worker(process.argv[3], process.argv[4]), null, 2)); return; }
  assert.equal(process.platform, 'win32'); const index = process.argv.indexOf('--out'); assert.ok(index >= 0 && process.argv[index + 1], '--out required');
  const output = path.resolve(process.argv[index + 1]), temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p1-performance-'));
  const tracked = ['lib', 'server', 'public', 'package.json'];
  try {
    const fixtures = path.join(temp, 'fixtures');
    for (const count of SCALES) {
      const dir = path.join(fixtures, String(count)), project = path.join(dir, 'project');
      const bucket = path.join(dir, 'agent/sessions', '--' + project.replace(/[\\/:]/g, '-') + '--');
      fs.mkdirSync(bucket, { recursive: true }); fs.mkdirSync(project); fs.mkdirSync(path.join(dir, 'data'));
      for (let n = 1; n <= count; n++) { const { id, body } = fixtureText(project, n); fs.writeFileSync(path.join(bucket, `2026-12-10T10-00-00-000Z_${id}.jsonl`), body); }
    }
    const states = [{ label: 'pre-p1', sha: BASE }, { label: 'p1-original', sha: P1 }, { label: 'p1-fixed', sha: 'working-tree' }], results = [];
    for (const state of states) {
      const source = path.join(temp, state.label); fs.mkdirSync(source);
      if (state.sha === 'working-tree') for (const name of tracked) fs.cpSync(path.join(REPO, name), path.join(source, name), { recursive: true });
      else { const archive = path.join(temp, state.label + '.tar'); fs.writeFileSync(archive, cp.execFileSync('git', ['archive', state.sha, ...tracked], { cwd: REPO, maxBuffer: 128 * 1024 * 1024 })); cp.execFileSync('tar.exe', ['-xf', archive, '-C', source]); }
      const resultFile = path.join(temp, state.label + '.json'); console.log('Measuring ' + state.label);
      cp.execFileSync(process.execPath, [__filename, '--worker', source, fixtures, resultFile], { stdio: 'inherit', timeout: 30 * 60 * 1000 });
      const files = ['server/sessions.js', 'server/session-search.js', 'server/session-history.js', 'lib/session-jsonl.js', 'lib/secure-files.js', 'lib/secure-files-transport.js', 'server/secure-files-native.ps1'];
      results.push({ ...state, sources: files.filter(file => fs.existsSync(path.join(source, file))).map(file => ({ file, sha256: digest(fs.readFileSync(path.join(source, file))) })), ...JSON.parse(fs.readFileSync(resultFile, 'utf8')) });
      fs.writeFileSync(output, JSON.stringify({ recordedAt: new Date().toISOString(), sameFixture: true, runnerSha256: digest(fs.readFileSync(__filename)), scales: SCALES, results }, null, 2));
    }
    console.log('P1 performance evidence: ' + output);
  } finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
