'use strict';
// Offline production-factory measurements. Fixtures and output stay in TEMP.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { pathToFileURL } = require('node:url');
const { performance } = require('node:perf_hooks');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const tick = () => new Promise(resolve => setImmediate(resolve));
const round = value => Math.round(value * 1000) / 1000;
const argument = (name, fallback) => { const index = process.argv.indexOf(name); return index < 0 ? fallback : process.argv[index + 1]; };
const source = path.resolve(argument('--source', path.join(__dirname, '..')));
const samples = Number(argument('--samples', '30'));
const scales = argument('--scales', '1,100,399,400,401,1000').split(',').map(Number);
const temp = path.resolve(os.tmpdir());
function insideTemp(value) {
  const absolute = path.resolve(value), relative = path.relative(temp, absolute);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'output/fixture must be within TEMP');
  let current = absolute;
  while (!fs.existsSync(current)) current = path.dirname(current);
  assert.equal(fs.lstatSync(current).isSymbolicLink(), false, 'TEMP parent cannot be a link');
  const realRelative = path.relative(fs.realpathSync(temp), fs.realpathSync(current));
  assert.ok(!realRelative.startsWith('..') && !path.isAbsolute(realRelative), 'resolved parent must stay in TEMP');
  return absolute;
}
const root = insideTemp(argument('--fixture-root', fs.mkdtempSync(path.join(temp, 'pi-gui-p5-session-fixtures-'))));
const output = insideTemp(argument('--out', path.join(root, 'measurement-' + crypto.randomUUID() + '.json')));
assert.ok(Number.isSafeInteger(samples) && samples > 0 && samples <= 1000);
assert.ok(scales.every(count => Number.isSafeInteger(count) && count > 0 && count <= 1000));
assert.ok(!fs.existsSync(output), 'output is exclusive and must not already exist');
const FILE_BYTES = Number(argument('--file-bytes', '65536')), STAMP = '2026-12-01T00:00:00.000Z';
assert.ok(Number.isSafeInteger(FILE_BYTES) && FILE_BYTES >= 1024 && FILE_BYTES <= 16 * 1024 * 1024);
assert.ok(FILE_BYTES <= 65536 || scales.every(count => count <= 10), 'large-file control requires an explicit small scale');
let active = null, phase = 'other', starts = 0;
const helpers = new Set(), originalSpawn = cp.spawn;

// Observe negotiated raw-v1 frames. bytesRead is the successful native window,
// not OS/device traffic. Failed internal attempts and native writer hashes are
// not exposed by this protocol. Wire bytes include metadata and raw bodies.
cp.spawn = function(command, ...args) {
  const child = originalSpawn.call(this, command, ...args);
  if (!/(?:^|[\\/])powershell\.exe$/i.test(command)) return child;
  starts++; helpers.add(child.pid); child.once('exit', () => helpers.delete(child.pid));
  let buffered = Buffer.alloc(0), rawLeft = 0;
  child.stdout.on('data', chunk => {
    if (active) active.nativeWireBytes += chunk.length;
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length) {
      if (rawLeft) { const used = Math.min(rawLeft, buffered.length); rawLeft -= used; buffered = buffered.subarray(used); if (rawLeft) return; }
      const end = buffered.indexOf(10); if (end < 0) return;
      const frame = JSON.parse(buffered.subarray(0, end).toString('utf8'));
      buffered = buffered.subarray(end + 1); rawLeft = frame.rawByteCount || 0;
      if (!active || frame.response?.ok !== true) continue;
      const rows = Array.isArray(frame.response.value) ? frame.response.value : [frame.response.value];
      for (const row of rows) if (Number.isSafeInteger(row?.bytesRead)) {
        active.nativeReadBytes += row.bytesRead; active.nativeWindows++;
        active[phase + 'ReadBytes'] += row.bytesRead;
        if (row.header) active.nativeHeaderBytes += Buffer.from(row.header, 'base64').length;
      }
    }
  });
  return child;
};
syncBuiltinESMExports();

// Local Windows CPU/RSS observer, without dependencies. Probes are outside the
// wall-clock interval. Exited helpers are counted as a CPU coverage gap.
const observerCode = String.raw`
import ctypes,json,sys
from ctypes import wintypes as w
k=ctypes.WinDLL('kernel32',use_last_error=True);p=ctypes.WinDLL('psapi',use_last_error=True)
k.OpenProcess.argtypes=[w.DWORD,w.BOOL,w.DWORD];k.OpenProcess.restype=w.HANDLE
k.CloseHandle.argtypes=[w.HANDLE]
class Mem(ctypes.Structure):
 _fields_=[('cb',w.DWORD),('PageFaultCount',w.DWORD),('PeakWorkingSetSize',ctypes.c_size_t),('WorkingSetSize',ctypes.c_size_t),('QuotaPeakPagedPoolUsage',ctypes.c_size_t),('QuotaPagedPoolUsage',ctypes.c_size_t),('QuotaPeakNonPagedPoolUsage',ctypes.c_size_t),('QuotaNonPagedPoolUsage',ctypes.c_size_t),('PagefileUsage',ctypes.c_size_t),('PeakPagefileUsage',ctypes.c_size_t)]
k.GetProcessTimes.argtypes=[w.HANDLE]+[ctypes.POINTER(w.FILETIME)]*4
p.GetProcessMemoryInfo.argtypes=[w.HANDLE,ctypes.POINTER(Mem),w.DWORD]
for line in sys.stdin:
 rows=[]
 for pid in json.loads(line):
  h=k.OpenProcess(0x1000|0x10,False,pid)
  if not h:continue
  a,b,c,d=w.FILETIME(),w.FILETIME(),w.FILETIME(),w.FILETIME();m=Mem();m.cb=ctypes.sizeof(m)
  if k.GetProcessTimes(h,ctypes.byref(a),ctypes.byref(b),ctypes.byref(c),ctypes.byref(d)) and p.GetProcessMemoryInfo(h,ctypes.byref(m),m.cb):
   rows.append({'pid':pid,'cpuMs':(((c.dwHighDateTime<<32)|c.dwLowDateTime)+((d.dwHighDateTime<<32)|d.dwLowDateTime))/10000,'rss':m.WorkingSetSize})
  k.CloseHandle(h)
 print(json.dumps(rows),flush=True)
`;
let observer, pendingProbe;
function probe() { return new Promise(resolve => { pendingProbe = resolve; observer.stdin.write(JSON.stringify([...helpers]) + '\n'); }); }
function startObserver() {
  observer = originalSpawn('python', ['-u', '-c', observerCode], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  let text = '';
  observer.stdout.on('data', bytes => { text += bytes; const end = text.indexOf('\n'); if (end >= 0) { const result = JSON.parse(text.slice(0, end)); text = text.slice(end + 1); const done = pendingProbe; pendingProbe = null; done(result); } });
}
function fixture(count) {
  const label = 'n-' + count + (FILE_BYTES === 65536 ? '' : '-b-' + FILE_BYTES);
  const project = path.join(root, label, 'project'), agent = path.join(root, label, 'agent');
  const dataDir = path.join(root, label, 'data'), bucket = path.join(agent, 'sessions', '--' + project.replace(/[\\/:]/g, '-') + '--');
  for (const folder of [project, dataDir, bucket]) fs.mkdirSync(folder, { recursive: true });
  const hashes = [];
  for (let index = 0; index < count; index++) {
    const label = String(index).padStart(6, '0'), header = { type: 'session', version: index % 2 ? 2 : 3, id: 'p5-' + label, cwd: project, timestamp: STAMP };
    const message = (id, parentId, role, text) => ({ type: 'message', id, parentId, timestamp: STAMP, message: { role, content: [{ type: 'text', text }] } });
    const entries = [header, message('user', null, 'user', 'Synthetic ' + label), message('discarded', 'user', 'assistant', 'DISCARDED_' + label),
      message('active', 'user', 'assistant', 'ACTIVE_' + label + ' '), { type: 'session_info', id: 'info', parentId: 'active', timestamp: STAMP, name: 'Synthetic ' + label }];
    const serialize = () => entries.map(row => JSON.stringify(row)).join('\n') + '\n';
    entries[3].message.content[0].text += 'x'.repeat(FILE_BYTES - Buffer.byteLength(serialize()));
    const body = serialize(), file = path.join(bucket, label + '.jsonl');
    assert.equal(Buffer.byteLength(body), FILE_BYTES);
    if (fs.existsSync(file)) assert.equal(digest(fs.readFileSync(file)), digest(body), 'existing fixture must match exactly');
    else { fs.writeFileSync(file, body, { flag: 'wx' }); fs.utimesSync(file, 1700000000 + index, 1700000000 + index); }
    hashes.push(digest(body));
  }
  return { count, project, agent, dataDir, fixtureSha256: digest(hashes.join('\n')) };
}
async function main() {
  assert.equal(process.platform, 'win32', 'Windows native qualification required'); startObserver();
  const load = file => import(pathToFileURL(path.join(source, file)));
  const { createSessions } = await load('server/sessions.js');
  const { createSessionSearch } = await load('server/session-search.js');
  const secure = await load('lib/secure-files.js');
  const journal = output + '.samples.jsonl', runner = output + '.runner.cjs';
  fs.writeFileSync(journal, '', { flag: 'wx' }); fs.copyFileSync(__filename, runner, fs.constants.COPYFILE_EXCL);
  const records = [], fixtures = scales.map(fixture), semantic = new Map();
  const factory = f => {
    const runtime = { getCurrentCwd: () => f.project };
    const sessions = createSessions({ runtime, env: { HOME: root, PI_CODING_AGENT_DIR: f.agent }, dataDir: f.dataDir });
    const owned = sessions.forSearch.ownedSessions;
    // The frozen baseline has no stats interface. Its factory creates exactly
    // one Map (the FIFO); retain that Map only for read-only size observation.
    let cacheMap, search; const OriginalMap = global.Map;
    global.Map = class extends OriginalMap { constructor(...args) { super(...args); cacheMap = this; } };
    try {
      search = createSessionSearch({ runtime, sessions: { ...sessions, forSearch: { ...sessions.forSearch,
        async ownedSessions(...args) { phase = 'summary'; try { return await owned(...args); } finally { phase = 'body'; } },
      } } });
    } finally { global.Map = OriginalMap; }
    return { sessions, search, cacheStats: () => ({
      search: search._cacheStats?.() || { entries: cacheMap.size, bytes: null, maxEntries: 400, accounting: 'baseline FIFO; byte charge unavailable' },
      summary: sessions._internals.summaryCacheStats?.() || { entries: 0, bytes: 0, accounting: 'baseline has no summary cache' },
    }) };
  };
  try {
    const warmupStart = performance.now(), warmupStarts = starts; await factory(fixtures[0]).sessions.list();
    const warmup = { wallMs: round(performance.now() - warmupStart), helperStarts: starts - warmupStarts };
    for (const f of fixtures) {
      for (let sample = 0; sample < samples; sample++) {
        const instance = factory(f);
        for (const operation of ['list-cold', 'list-warm', 'search-cold', 'search-warm']) {
          await tick();
          const beforeHelpers = await probe(), beforeCpu = process.cpuUsage(), beforeRss = process.memoryUsage().rss, startedHelpers = starts;
          const row = { count: f.count, fileBytes: FILE_BYTES, operation, sample, nativeReadBytes: 0, nativeWindows: 0, nativeHeaderBytes: 0,
            nativeWireBytes: 0, summaryReadBytes: 0, bodyReadBytes: 0, otherReadBytes: 0 };
          active = row; phase = operation.startsWith('list') ? 'summary' : 'body';
          const started = performance.now(); let firstYield = null, last = started, maxLoop = 0;
          const firstYieldProbe = setImmediate(() => { firstYield = performance.now() - started; });
          const loopProbe = setInterval(() => { const now = performance.now(); maxLoop = Math.max(maxLoop, now - last - 10); last = now; }, 10);
          const result = operation.startsWith('list') ? await instance.sessions.list() : await instance.search.search('ABSENT_P5_QUERY');
          const ended = performance.now(), cpu = process.cpuUsage(beforeCpu), afterRss = process.memoryUsage().rss;
          clearImmediate(firstYieldProbe); clearInterval(loopProbe); active = null;
          const afterHelpers = await probe();
          assert.equal(result.ok, true, JSON.stringify(result));
          if (operation.startsWith('list')) assert.equal(result.sessions.length, f.count);
          else { assert.equal(result.results.length, 0); assert.equal(result.scanned.sessions, f.count); assert.equal(result.scanned.bytes, Math.min(f.count * Math.min(FILE_BYTES, 8 * 1024 * 1024), 48 * 1024 * 1024)); }
          const summaryBytes = f.count * (Math.min(FILE_BYTES, 4 * 1024 * 1024) + (FILE_BYTES > 4 * 1024 * 1024 ? 512 * 1024 : 0));
          assert.equal(row.summaryReadBytes, summaryBytes, 'actual native summary/tail windows match the fixture');
          assert.equal(row.bodyReadBytes, result.scanned?.bytes || 0, 'actual native body reads stay separate from summaries');
          assert.equal(row.nativeReadBytes, row.summaryReadBytes + row.bodyReadBytes);
          assert.equal(row.nativeHeaderBytes, FILE_BYTES > 4 * 1024 * 1024 ? f.count * 65536 : 0);
          assert.ok(row.nativeWireBytes > row.nativeReadBytes, 'raw frame wire bytes include metadata');
          const responseSha256 = digest(JSON.stringify(result)), key = f.count + ':' + operation.split('-')[0];
          if (semantic.has(key)) assert.equal(responseSha256, semantic.get(key), 'cold/warm responses agree byte-for-byte'); else semantic.set(key, responseSha256);
          const prior = new Map(beforeHelpers.map(value => [value.pid, value.cpuMs]));
          const missing = beforeHelpers.filter(value => !afterHelpers.some(after => after.pid === value.pid));
          Object.assign(row, { wallMs: round(ended - started), firstYieldMs: round(firstYield ?? ended - started), maxLoopMs: round(Math.max(0, maxLoop, ended - last - 10)),
            nodeCpuMs: round((cpu.user + cpu.system) / 1000), nodeRssBefore: beforeRss, nodeRssAfter: afterRss,
            helperCpuMs: round(afterHelpers.reduce((sum, value) => sum + value.cpuMs - (prior.get(value.pid) || 0), 0)), helperCpuCoverageMissing: missing.length,
            helperRssAfter: afterHelpers.reduce((sum, value) => sum + value.rss, 0), helperStarts: starts - startedHelpers,
            responseSha256, scanned: result.scanned || null, cache: instance.cacheStats() }); records.push(row);
          fs.appendFileSync(journal, JSON.stringify(row) + '\n');
        }
        if ((sample + 1) % 5 === 0) console.log(JSON.stringify({ count: f.count, samples: sample + 1, total: samples }));
      }
      const control = factory(f), activeResult = await control.search.search('ACTIVE_000000'), discarded = await control.search.search('DISCARDED_000000');
      assert.equal(discarded.results.length, 0);
      assert.equal(activeResult.results.length, FILE_BYTES <= 8 * 1024 * 1024 && f.count * FILE_BYTES <= 48 * 1024 * 1024 ? 1 : 0);
    }
    const summaries = [];
    for (const count of scales) for (const operation of ['list-cold', 'list-warm', 'search-cold', 'search-warm']) {
      const rows = records.filter(row => row.count === count && row.operation === operation), ordered = rows.map(row => row.wallMs).sort((a, b) => a - b);
      const at = quantile => ordered[Math.ceil(ordered.length * quantile) - 1];
      summaries.push({ count, operation, samples: rows.length, minMs: ordered[0], p50Ms: at(0.5), p95Ms: rows.length >= 20 ? at(0.95) : null,
        p99Ms: null, p99Status: 'insufficient samples for a useful P99 estimate', maxMs: ordered.at(-1),
        maxLoopMs: Math.max(...rows.map(row => row.maxLoopMs)), nativeReadBytes: [...new Set(rows.map(row => row.nativeReadBytes))],
        helperStarts: rows.reduce((sum, row) => sum + row.helperStarts, 0) });
    }
    const files = ['server/sessions.js', 'server/session-search.js', 'server/session-history.js', 'lib/session-jsonl.js', 'lib/secure-files.js', 'lib/secure-files-transport.js', 'server/secure-files-native.ps1', 'lib/assets.js', 'lib/session-derived-cache.js'];
    const report = { format: 'p5-session-performance-v1', source, runner, runnerSha256: digest(fs.readFileSync(__filename)),
      journal, journalSha256: digest(fs.readFileSync(journal)),
      sourceFiles: files.filter(file => fs.existsSync(path.join(source, file))).map(file => ({ file, sha256: digest(fs.readFileSync(path.join(source, file))) })),
      environment: { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0].model, memory: os.totalmem() },
      fixtureRoot: root, fileBytes: FILE_BYTES, fixtures: fixtures.map(({ count, fixtureSha256 }) => ({ count, fixtureSha256 })), warmup,
      definitions: { cold: 'Fresh JS factory; compiled native helpers, Node modules/JIT and OS page cache reused. Search cold follows two lists in the same factory.',
        nativeReadBytes: 'Sum of successful native bytesRead windows: summary + tail + body; same bytes as authorized returned windows. Additional native header reads are reported separately as nativeHeaderBytes and excluded from this sum. Not OS physical disk reads.',
        nativeHeaderBytes: 'Additional header bytes returned by same-handle native header reads, separate from bytesRead windows. These can overlap the body contents and are not added to nativeReadBytes.',
        nativeWireBytes: 'Observed helper stdout bytes including JSON metadata, base64 headers and raw body frames.',
        cache: 'Actual entries and conservative UTF-16/container bytes retained, from read-only internal stats; not V8 heap size. Baseline FIFO entries observed from its factory Map; byte charge unavailable. Larger cache saves parsing only; native reads remain required.',
        gaps: 'Failed/internal reads and writer-grade full-content hash reads are not visible. This fixture is static and flags absent. Node and helper CPU are separate; exited helpers leave an explicit gap. RSS is sampled before/after, not peak.',
        loop: 'One first-yield setImmediate plus a 10ms interval. maxLoopMs is the largest interval gap minus 10ms, including GC and scheduling; no busy polling. Observer work remains in Node CPU. Not renderer input latency.' }, summaries, records };
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ output, sha256: digest(fs.readFileSync(output)), samples: records.length, summaries }));
  } finally { await secure.closeNativeFiles(); observer.stdin.end(); }
}
main().catch(error => { console.error(error.stack || error); observer?.kill(); process.exitCode = 1; });
