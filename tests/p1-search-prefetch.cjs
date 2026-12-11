'use strict';
// Real native reads in isolated TEMP fixtures. The serial reference keeps the
// same scanner/parser/authorization and removes only transport prefetch.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Socket } = require('node:net');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const timestamp = '2026-12-10T10:00:00.000Z';
const query = 'P1_PREFETCH_BODY_TOKEN';
let passed = 0, failed = 0, assertions = 0;
const check = (actual, expected, message) => { assertions++; assert.equal(actual, expected, message); };
const deep = (actual, expected, message) => { assertions++; assert.deepEqual(actual, expected, message); };
const truth = (actual, message) => { assertions++; assert.ok(actual, message); };

function body(cwd, id, text = query, bytes = 1024) {
  const header = { type: 'session', version: 3, id, timestamp, cwd };
  const message = value => ({ type: 'message', id: 'message', parentId: null, timestamp,
    message: { role: 'user', content: [{ type: 'text', text: value }] } });
  const initial = [header, message(text)].map(JSON.stringify).join('\n') + '\n';
  return [header, message(text + 'x'.repeat(bytes - Buffer.byteLength(initial)))].map(JSON.stringify).join('\n') + '\n';
}

async function main() {
  if (process.platform !== 'win32') {
    console.log('p1-search-prefetch: skipped Windows native qualification; 0 assertions run');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p1-search-prefetch-'));
  const { createSessions } = await import('../server/sessions.js');
  const { createSessionSearch } = await import('../server/session-search.js');
  const secure = await import('../lib/secure-files.js');
  const responses = [];
  function fixture(label, count = 160, text = query) {
    const world = path.join(tmp, label), project = path.join(world, 'project');
    const root = path.join(world, 'agent/sessions');
    const bucket = path.join(root, '--' + project.replace(/[\\/:]/g, '-') + '--');
    const dataDir = path.join(world, 'data');
    for (const directory of [project, bucket, dataDir]) fs.mkdirSync(directory, { recursive: true });
    for (let index = 0; index < count; index++) {
      const file = path.join(bucket, String(index).padStart(4, '0') + '.jsonl');
      fs.writeFileSync(file, body(project, 'native-' + index, text));
      fs.utimesSync(file, 1_700_000_000 + index, 1_700_000_000 + index);
    }
    const runtime = { getCurrentCwd: () => project };
    const sessions = createSessions({ runtime, env: { HOME: world, PI_CODING_AGENT_DIR: path.join(world, 'agent') }, dataDir });
    return { world, project, root, bucket, runtime, sessions };
  }
  async function test(name, action) {
    try { await action(); passed++; console.log('ok ' + name); }
    catch (error) { failed++; console.error('not ok ' + name + ': ' + (error.stack || error)); }
  }
  function observed(f, options = {}) {
    const batches = [];
    const sessions = { forSearch: { ...f.sessions.forSearch, async readCappedBatch(candidates, maxBytes) {
      const rows = await f.sessions.forSearch.readCappedBatch(candidates, maxBytes);
      let bytes = 0;
      for (let index = 0; index < rows.length; index++) if (rows[index]) {
        const returned = Buffer.from(rows[index].text, 'utf8');
        const expected = fs.readFileSync(candidates[index].file).subarray(0, maxBytes);
        check(returned.length, expected.length, 'actual native bytes respect the requested read cap');
        check(digest(returned), digest(expected), 'actual native body digest matches this authorized fixture');
        check(rows[index].readState, 'complete'); check(rows[index].readVersion?.kind, 'ntfs-oplock-v1');
        check(rows[index].readVersion?.sha256, digest(returned), 'native version hashes the returned window');
        check(rows[index].readVersion?.bytes, returned.length); check(rows[index].bytesRead, returned.length);
        check(rows[index].readVersion?.offset, 0); check(rows[index].offset, 0);
        check(rows[index].readVersion?.identity, rows[index].witness.target.identity);
        bytes += returned.length;
      }
      batches.push({ items: candidates.length, maxBytes, bytes });
      return rows;
    } } };
    return { batches, search: createSessionSearch({ runtime: f.runtime, sessions, ...options }) };
  }
  async function sameResponse(f, actual, q = query, options = {}) {
    const serial = createSessionSearch({ runtime: f.runtime, sessions: { forSearch: {
      ...f.sessions.forSearch, readCappedBatch: undefined,
    } }, ...options });
    const expected = await serial.search(q);
    check(digest(JSON.stringify(actual)), digest(JSON.stringify(expected)), 'response SHA equals the serial native-reader response');
    responses.push(digest(JSON.stringify(actual)));
  }

  try {
    const f = fixture('business');
    await test('first native batch stops after the remaining 30 results', async () => {
      const measured = observed(f), value = await measured.search.search(query);
      check(value.results.length, 30); deep(measured.batches.map(batch => batch.items), [30]);
      check(measured.batches[0].bytes, 30 * 1024);
      check(value.scanned.bytes, 30 * 1024); check(value.scanned.skipped, 0); check(value.scanned.truncated, false);
      deep(value.results.map(row => row.sessionId), Array.from({ length: 30 }, (_, index) => 'native-' + (159 - index)), 'newest-first result order');
      truth(value.results.every(row => row.matches.some(match => match.type === 'user' && match.snippet.includes(query))));
      await sameResponse(f, value);
    });
    await test('an absent query resumes bounded 128-candidate batches after the first batch', async () => {
      const measured = observed(f), value = await measured.search.search('P1_NO_MATCH_TOKEN');
      deep(measured.batches.map(batch => batch.items), [30, 128, 2]);
      check(value.results.length, 0); deep(value.scanned, { sessions: 160, bytes: 160 * 1024, skipped: 0, truncated: false });
      await sameResponse(f, value, 'P1_NO_MATCH_TOKEN');
    });
    await test('Runtime results reduce the first native batch to the remaining result allowance', async () => {
      const file = path.join(f.world, 'runtime.jsonl'), text = body(f.project, 'runtime-native');
      fs.writeFileSync(file, text); fs.utimesSync(file, 1_800_000_000, 1_800_000_000);
      const target = { sessionId: 'runtime-native', sessionLocator: file, cwd: f.project, title: 'Runtime fixture',
        locator: { conversationId: 'independent-runtime', nativeSessionId: 'runtime-native' }, createdAt: timestamp };
      const options = { limits: { maxResults: 7 }, runtimeCandidates: async () => [target],
        readRuntimeCandidate: async (candidate, maxBytes) => candidate === target
          ? { ok: true, text: text.slice(0, maxBytes), size: Buffer.byteLength(text), truncated: false } : null };
      const measured = observed(f, options), value = await measured.search.search(query);
      check(value.results.length, 7); check(value.results[0].sessionId, 'runtime-native');
      deep(measured.batches.map(batch => batch.items), [6]); check(measured.batches[0].bytes, 6 * 1024);
      await sameResponse(f, value, query, options);
    });
    await test('remaining request byte budget still limits prefetch and reports truncation', async () => {
      const options = { limits: { maxTotalBytes: 4 * 1024 } }, measured = observed(f, options);
      const value = await measured.search.search('P1_NO_MATCH_TOKEN');
      deep(measured.batches.map(batch => batch.items), [4]); check(measured.batches[0].bytes, 4 * 1024);
      deep(value.scanned, { sessions: 160, bytes: 4 * 1024, skipped: 0, truncated: true });
      await sameResponse(f, value, 'P1_NO_MATCH_TOKEN', options);
    });

    for (const phase of ['before-leaf', 'after-leaf', 'before-parent', 'after-parent', 'before-root', 'after-root']) {
      await test(phase + ' replacement remains fail-closed through real native reads', async () => {
        const w = fixture(phase, 1, 'ORIGINAL_SAFE_TOKEN'), file = path.join(w.bucket, '0000.jsonl');
        const sentinel = path.join(w.world, 'external-sentinel'), sentinelBytes = Buffer.from('EXTERNAL_SENTINEL_EXACT_BYTES');
        const replacement = Buffer.from(body(w.project, 'replacement', 'REPLACEMENT_SECRET_TOKEN'));
        fs.writeFileSync(sentinel, sentinelBytes);
        const originalWrite = Socket.prototype.write; let reads = 0, injected = 0;
        Socket.prototype.write = function(chunk, ...rest) {
          let request; try { request = JSON.parse(String(chunk)).request; } catch {}
          if (request?.op === 'readMany' && request.root === w.root && ++reads === (phase.startsWith('before') ? 1 : 2)) {
            injected++;
            if (phase.endsWith('leaf')) { fs.renameSync(file, file + '.original'); fs.writeFileSync(file, replacement); }
            else {
              const directory = phase.endsWith('parent') ? w.bucket : w.root;
              fs.renameSync(directory, directory + '.original'); fs.mkdirSync(w.bucket, { recursive: true }); fs.writeFileSync(file, replacement);
            }
          }
          return originalWrite.call(this, chunk, ...rest);
        };
        let value;
        try { value = await createSessionSearch({ runtime: w.runtime, sessions: w.sessions }).search('ORIGINAL_SAFE_TOKEN'); }
        finally { Socket.prototype.write = originalWrite; }
        check(injected, 1, 'one deterministic native dispatch attack'); check(value.results.length, 0);
        check(value.scanned.skipped, phase.startsWith('before') ? 0 : 1); check(value.scanned.bytes, 0);
        check(digest(fs.readFileSync(file)), digest(replacement), 'replacement bytes unchanged');
        check(digest(fs.readFileSync(sentinel)), digest(sentinelBytes), 'external sentinel bytes unchanged');
        const expected = phase.startsWith('before')
          ? { ok: false, query: 'ORIGINAL_SAFE_TOKEN', scope: 'active', hasProject: true, results: [],
            scanned: { sessions: 0, bytes: 0, skipped: 0, truncated: false }, code: 'session_lookup_unconfirmed' }
          : { ok: true, query: 'ORIGINAL_SAFE_TOKEN', scope: 'active', hasProject: true, results: [],
            scanned: { sessions: 1, bytes: 0, skipped: 1, truncated: false } };
        check(digest(JSON.stringify(value)), digest(JSON.stringify(expected)), 'exact controlled rejection response SHA');
        responses.push(digest(JSON.stringify(value)));
      });
    }
    console.log(`p1-search-prefetch: ${passed}/${passed + failed} cases, ${assertions} assertions, ${responses.length} response SHA checks, ${failed} failed`);
    if (failed) process.exitCode = 1;
  } finally {
    await secure.closeNativeFiles();
    const resolved = path.resolve(tmp), intended = path.resolve(os.tmpdir()) + path.sep;
    assert.ok(resolved.startsWith(intended) && path.basename(resolved).startsWith('pi-gui-p1-search-prefetch-'));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
