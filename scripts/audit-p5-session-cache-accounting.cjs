'use strict';
// Opt-in supplemental observation only. No latency/CPU/RSS statistics, no
// production edits, and no extra samples added to the formal benchmark.
// Run in an exclusive measurement window, once against each frozen report:
// node scripts/audit-p5-session-cache-accounting.cjs --reference-report <TEMP baseline-30.json> --out <TEMP baseline-cache-accounting.json>
// node scripts/audit-p5-session-cache-accounting.cjs --reference-report <TEMP candidate-30.json> --out <TEMP candidate-cache-accounting.json>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const option = name => { const at = process.argv.indexOf(name); assert.ok(at >= 0 && process.argv[at + 1], name + ' is required'); return process.argv[at + 1]; };
const parseJson = JSON.parse;
const SCALES = [1, 100, 399, 400, 401, 1000];
const FILE_BYTES = 65536;

function tempPath(value, mustExist = true) {
  const temp = path.resolve(os.tmpdir()), absolute = path.resolve(value), relative = path.relative(temp, absolute);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'path must be a child of TEMP');
  // Reject links in every existing component, including the final file. Do
  // not create fixture directories or follow an output-parent junction.
  let current = temp;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (fs.existsSync(current)) assert.equal(fs.lstatSync(current).isSymbolicLink(), false, 'TEMP path cannot contain a link');
    else { assert.equal(current, absolute, 'parent must already exist'); assert.equal(mustExist, false, 'input must exist'); }
  }
  const resolvedParent = fs.realpathSync(mustExist ? absolute : path.dirname(absolute));
  const realRelative = path.relative(fs.realpathSync(temp), resolvedParent);
  assert.ok(!realRelative.startsWith('..') && !path.isAbsolute(realRelative), 'resolved path must remain in TEMP');
  return absolute;
}

// During synchronous factory construction only, keep its cache Map so that
// size and set events can be observed. The original entries/keys/values and
// Map semantics are preserved. A WeakSet distinguishes a cache-record insert
// from LRU delete+set promotion of the very same entry object.
function captureMaps(make) {
  const OriginalMap = global.Map, maps = [];
  class ObservedMap extends OriginalMap {
    constructor(...args) {
      super(...args);
      this.p5Observation = { newRecordSets: 0, promotionSets: 0, replacingSets: 0, records: new WeakSet() };
      maps.push(this);
    }
    set(key, value) {
      const observation = this.p5Observation;
      if (observation) {
        assert.ok(value && typeof value === 'object', 'only object-valued cache Maps are observed');
        if (super.has(key) && super.get(key) !== value) observation.replacingSets++;
        if (observation.records.has(value)) observation.promotionSets++;
        else { observation.records.add(value); observation.newRecordSets++; }
      }
      return super.set(key, value);
    }
  }
  global.Map = ObservedMap;
  try { return { value: make(), maps }; } finally { global.Map = OriginalMap; }
}

const mapSnapshot = map => map ? {
  entries: map.size, newRecordSets: map.p5Observation.newRecordSets,
  promotionSets: map.p5Observation.promotionSets, replacingSets: map.p5Observation.replacingSets,
} : { entries: 0, newRecordSets: 0, promotionSets: 0, replacingSets: 0 };

function accounting({ requested, parsed, before, after, cachePresent, lru, stats }) {
  const ids = [...parsed.keys()];
  assert.ok(ids.length <= requested);
  assert.ok([...parsed.values()].every(count => count === 1), 'one header parse per miss; duplicate parses make this inference ambiguous');
  const misses = ids.length, hits = requested - misses;
  const admitted = after.newRecordSets - before.newRecordSets;
  const promotions = after.promotionSets - before.promotionSets;
  assert.equal(after.replacingSets - before.replacingSets, 0, 'replacement must not be included in capacity eviction');
  if (cachePresent) {
    assert.equal(admitted, misses, 'every inferred miss must be admitted; oversize/unavailable entries invalidate the formula');
    if (lru) assert.equal(promotions, hits, 'observed LRU promotions must agree with inferred hits');
    else assert.equal(promotions, 0, 'baseline FIFO has no promotions');
  } else { assert.equal(hits, 0); assert.equal(admitted, 0); }
  const evictions = cachePresent ? before.entries + admitted - after.entries : 0;
  assert.ok(Number.isSafeInteger(evictions) && evictions >= 0);
  return {
    status: 'inferred', requested, observedHeaderParses: misses,
    observedNewRecordSets: admitted, observedPromotionSets: promotions,
    observedReplacingSets: after.replacingSets - before.replacingSets,
    entriesBefore: before.entries, entriesAfter: after.entries,
    inferredHits: hits, inferredMisses: misses, inferredCapacityEvictions: evictions,
    cachePresent, cache: stats || null,
    formulas: 'misses=one successful canary header parse; hits=requested-misses; capacityEvictions=entriesBefore+newRecordSets-entriesAfter',
  };
}

async function main() {
  assert.equal(process.platform, 'win32', 'Windows native qualification required');
  const referencePath = tempPath(option('--reference-report'));
  const output = tempPath(option('--out'), false);
  assert.equal(fs.existsSync(output), false, 'output must not exist');
  assert.equal(fs.existsSync(output + '.runner.cjs'), false, 'frozen runner must not exist');
  const reference = parseJson(fs.readFileSync(referencePath, 'utf8'));
  assert.equal(reference.format, 'p5-session-performance-v1');
  assert.equal(reference.fileBytes, FILE_BYTES, 'only complete 64KiB benchmark fixtures are supported');
  assert.deepEqual(reference.fixtures.map(f => f.count), SCALES);
  const fixtureRoot = tempPath(reference.fixtureRoot), source = path.resolve(reference.source);
  const verifySources = () => {
    for (const row of reference.sourceFiles) assert.equal(hash(fs.readFileSync(path.join(source, row.file))), row.sha256, 'reference source must remain exact: ' + row.file);
  };
  verifySources();
  const fixtures = SCALES.map(count => {
    const base = path.join(fixtureRoot, 'n-' + count), project = tempPath(path.join(base, 'project'));
    const agent = tempPath(path.join(base, 'agent')), dataDir = tempPath(path.join(base, 'data'));
    const bucket = tempPath(path.join(agent, 'sessions', '--' + project.replace(/[\\/:]/g, '-') + '--'));
    const names = fs.readdirSync(bucket).sort();
    assert.deepEqual(names, Array.from({ length: count }, (_, i) => String(i).padStart(6, '0') + '.jsonl'));
    const files = names.map(name => {
      const file = tempPath(path.join(bucket, name)), bytes = fs.readFileSync(file);
      assert.equal(bytes.length, FILE_BYTES);
      const headerText = bytes.subarray(0, bytes.indexOf(10)).toString('utf8'), header = parseJson(headerText);
      assert.equal(header.type, 'session'); assert.ok(header.version === 2 || header.version === 3);
      assert.equal(header.cwd, project); assert.match(header.id, /^p5-\d{6}$/);
      return { file, sha256: hash(bytes), headerText, id: header.id };
    });
    const fixtureSha256 = hash(files.map(file => file.sha256).join('\n'));
    assert.equal(fixtureSha256, reference.fixtures.find(f => f.count === count).fixtureSha256);
    return { count, project, agent, dataDir, files, fixtureSha256 };
  });
  const load = file => import(pathToFileURL(path.join(source, file)));
  const { createSessions } = await load('server/sessions.js');
  const { createSessionSearch } = await load('server/session-search.js');
  const secure = await load('lib/secure-files.js');
  const records = [];
  try {
    for (const fixture of fixtures) {
      const runtime = { getCurrentCwd: () => fixture.project }, created = performance.now();
      const capturedSessions = captureMaps(() => createSessions({ runtime, env: { HOME: fixtureRoot, PI_CODING_AGENT_DIR: fixture.agent }, dataDir: fixture.dataDir }));
      const sessions = capturedSessions.value, summaryStats = sessions._internals.summaryCacheStats;
      assert.equal(capturedSessions.maps.length, summaryStats ? 1 : 0, 'identify the summary cache unambiguously');
      const summaryMap = capturedSessions.maps[0];
      let active = null, phase = 'summary';
      const canaries = new Map(fixture.files.map(file => [file.headerText, file.id]));
      const filesByPath = new Map(fixture.files.map(file => [file.file, file]));
      const physicalVersions = new Map();
      const verifyRead = (file, read) => {
        assert.ok(active && phase === 'body', 'read observer must belong to this body phase');
        const expected = filesByPath.get(file); assert.ok(expected);
        assert.equal(read.readState, 'complete'); assert.equal(read.truncated, false);
        assert.equal(read.offset, 0); assert.equal(read.bytesRead, FILE_BYTES); assert.equal(read.size, FILE_BYTES);
        assert.equal(hash(Buffer.from(read.text)), expected.sha256, 'fresh returned body is the unchanged complete fixture');
        assert.equal(read.readVersion?.sha256, expected.sha256); assert.equal(read.readVersion?.kind, 'ntfs-oplock-v1');
        assert.equal(read.readVersion.identity, read.witness.target.identity);
        const identity = value => value?.identity;
        const physicalVersion = JSON.stringify([read.readVersion.identity, identity(read.witness.root),
          read.witness.rootChain?.map(identity), read.witness.parents?.map(identity), expected.sha256]);
        if (physicalVersions.has(file)) assert.equal(physicalVersion, physicalVersions.get(file), 'same bytes must also retain the same physical owner chain');
        else physicalVersions.set(file, physicalVersion);
        assert.equal(active.bodyReadIds.has(expected.id), false, 'no duplicate reads in this fixture operation');
        active.bodyReadIds.add(expected.id);
        return read;
      };
      const P = sessions.forSearch;
      const capturedSearch = captureMaps(() => createSessionSearch({ runtime, sessions: { ...sessions, forSearch: {
        ...P,
        async ownedSessions(...args) {
          phase = 'summary';
          try { const result = await P.ownedSessions(...args); assert.equal(result.items.length, fixture.count); return result; }
          finally { phase = 'body'; }
        },
        async readCapped(file, ...args) { return verifyRead(file, await P.readCapped(file, ...args)); },
        async readCappedBatch(group, ...args) {
          const reads = await P.readCappedBatch(group, ...args); assert.equal(reads.length, group.length);
          return reads.map((read, index) => verifyRead(group[index].file, read));
        },
      } } }));
      assert.equal(capturedSearch.maps.length, 1, 'identify the search cache unambiguously');
      const search = capturedSearch.value, searchMap = capturedSearch.maps[0];
      for (const operation of ['list-cold', 'list-warm', 'search-cold', 'search-warm']) {
        active = { summary: new Map(), body: new Map(), bodyReadIds: new Set() }; phase = 'summary';
        const beforeSummary = mapSnapshot(summaryMap), beforeSearch = mapSnapshot(searchMap);
        JSON.parse = function(value, ...args) {
          const result = parseJson.call(this, value, ...args), id = canaries.get(value);
          if (id) active[phase].set(id, (active[phase].get(id) || 0) + 1);
          return result;
        };
        let result;
        try { result = operation.startsWith('list') ? await sessions.list() : await search.search('ABSENT_P5_QUERY'); }
        finally { JSON.parse = parseJson; }
        assert.ok(performance.now() - created < 300000, 'entire factory observation must finish before the earliest 5-minute TTL can expire');
        assert.equal(result.ok, true);
        const referenceRows = reference.records.filter(r => r.count === fixture.count && r.operation === operation);
        assert.equal(referenceRows.length, 30);
        const expectedDigests = new Set(referenceRows.map(r => r.responseSha256)); assert.equal(expectedDigests.size, 1);
        const responseSha256 = hash(JSON.stringify(result)); assert.ok(expectedDigests.has(responseSha256), 'response must match formal benchmark');
        if (operation.startsWith('list')) { assert.equal(result.sessions.length, fixture.count); assert.equal(active.bodyReadIds.size, 0); }
        else {
          assert.equal(result.results.length, 0); assert.equal(result.scanned.sessions, fixture.count);
          assert.equal(active.bodyReadIds.size, Math.min(fixture.count, 48 * 1024 * 1024 / FILE_BYTES));
          assert.equal(result.scanned.bytes, active.bodyReadIds.size * FILE_BYTES);
        }
        assert.ok([...active.body.keys()].every(id => active.bodyReadIds.has(id)), 'only freshly read bodies may count as parse misses');
        const summary = accounting({ requested: fixture.count, parsed: active.summary, before: beforeSummary,
          after: mapSnapshot(summaryMap), cachePresent: !!summaryMap, lru: !!summaryStats, stats: summaryStats?.() });
        const body = operation.startsWith('search') ? accounting({ requested: active.bodyReadIds.size, parsed: active.body,
          before: beforeSearch, after: mapSnapshot(searchMap), cachePresent: true, lru: !!search._cacheStats, stats: search._cacheStats?.() }) : null;
        records.push({ count: fixture.count, operation, supplementalObservations: 1, responseSha256,
          observedCompleteBodyReads: active.bodyReadIds.size, summaryRequestsBasis: 'complete list/inventory count; summary native bytes remain in formal benchmark',
          summary, search: body, noTtlExpiryGuardPassed: true });
        active = null;
      }
      for (const file of fixture.files) assert.equal(hash(fs.readFileSync(file.file)), file.sha256, 'fixture must remain static');
    }
    verifySources();
    const report = { format: 'p5-session-cache-accounting-supplement-v1', source,
      referenceReport: referencePath, referenceReportSha256: hash(fs.readFileSync(referencePath)),
      runnerSha256: hash(fs.readFileSync(__filename)), sourceFiles: reference.sourceFiles,
      fixtures: fixtures.map(({ count, fixtureSha256 }) => ({ count, fixtureSha256 })),
      observationsPerCell: 1, timingStatistics: null, formalBenchmarkSamplesAdded: 0,
      method: {
        observer: 'JSON.parse exact synthetic header canary; transparent factory-only Map subclass observes size, new entry-object sets and same-object promotions. Production source is unchanged.',
        inferred: 'hits=requested-headerParses; misses=headerParses; capacityEvictions=entriesBefore+observedNewRecordSets-entriesAfter. Counts are supplemental inferences, not formal repeated latency measurements.',
        prerequisites: 'Exact formal source/fixture hashes, static complete identical bodies, no TTL expiry, every parse admitted, no replacing set, no duplicates, response digest unchanged; LRU promotions independently agree with inferred hits. Failure aborts instead of emitting ambiguous counts.',
        limits: 'One observation per scale/operation/phase. No p50/p95/p99, CPU/RSS or physical I/O claim. Baseline summary has no cache: its inferred misses mean uncached parse work, not literal cache.get misses. Only this static fixture excludes invalidation/replacement; no general workload eviction-rate claim.',
      }, records };
    fs.copyFileSync(__filename, output + '.runner.cjs', fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ output, sha256: hash(fs.readFileSync(output)), records: records.length, observationsPerCell: 1, formalBenchmarkSamplesAdded: 0 }));
  } finally { JSON.parse = parseJson; await secure.closeNativeFiles(); }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
