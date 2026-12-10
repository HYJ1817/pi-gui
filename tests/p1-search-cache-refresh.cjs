'use strict';
// Exercise the real native proof and body readers; all mutations are TEMP-only.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const timestamp = '2026-12-10T10:00:00.000Z';
const oldToken = 'P1_CACHE_OLD_TOKEN', newToken = 'P1_CACHE_NEW_TOKEN';
let passed = 0, failed = 0, assertions = 0;
const check = (actual, expected, message) => { assertions++; assert.equal(actual, expected, message); };
const truth = (value, message) => { assertions++; assert.ok(value, message); };

async function main() {
  const source = process.env.P1_SEARCH_CACHE_SOURCE || path.resolve(__dirname, '..');
  const load = file => import(pathToFileURL(path.join(source, file)));
  const { createSessions } = await load('server/sessions.js');
  const { createSessionSearch } = await load('server/session-search.js');
  let secure; try { secure = await load('lib/secure-files.js'); } catch {}
  const baseline = process.env.P1_SEARCH_CACHE_BASELINE === '1';
  if (!baseline && process.platform !== 'win32') {
    console.log('p1-search-cache-refresh: skipped Windows native qualification; 0 assertions run');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p1-cache-refresh-'));
  const message = (id, parentId, text) => JSON.stringify({ type: 'message', id, parentId, timestamp,
    message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n';
  function fixture(label) {
    const world = path.join(tmp, label), project = path.join(world, 'project'), agent = path.join(world, 'agent');
    const root = path.join(agent, 'sessions'), bucket = path.join(root, '--' + project.replace(/[\\/:]/g, '-') + '--');
    const file = path.join(bucket, 'native.jsonl'), sentinel = path.join(world, 'external-sentinel');
    for (const directory of [project, bucket, path.join(world, 'data')]) fs.mkdirSync(directory, { recursive: true });
    const original = JSON.stringify({ type: 'session', version: 3, id: 'cache-fixture', timestamp, cwd: project }) + '\n'
      + message('old-message', null, oldToken);
    fs.writeFileSync(file, original); fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
    const sentinelBytes = Buffer.from('CACHE_REFRESH_EXTERNAL_SENTINEL_EXACT_BYTES'); fs.writeFileSync(sentinel, sentinelBytes);
    const runtime = { getCurrentCwd: () => project };
    const sessions = createSessions({ runtime, env: { HOME: world, PI_CODING_AGENT_DIR: agent }, dataDir: path.join(world, 'data') });
    return { world, project, root, bucket, file, sentinel, sentinelBytes, original, runtime, sessions };
  }
  async function test(name, action) {
    try { await action(); passed++; console.log('ok ' + name); }
    catch (error) { failed++; console.error('not ok ' + name + ': ' + (error.stack || error)); }
  }
  async function run(label, { serial = false, rewrite = false, replace = null, cap = null } = {}) {
    const f = fixture(label), reads = [], proofs = [];
    let armed = false, injected = 0, fallbackReplaced = 0;
    const replacement = f.original.replace(oldToken, 'REPLACEMENT_SECRET');
    const observe = (row, maxBytes) => {
      if (!row) return;
      const bytes = Buffer.from(row.text, 'utf8');
      reads.push({ maxBytes, bytes: bytes.length, sha256: digest(bytes), witness: row.witness });
      if (maxBytes === 0) proofs.push(row.witness);
    };
    const realRead = f.sessions.forSearch.readCapped;
    const afterInventory = inventory => {
      if (armed) {
        armed = false; injected++;
        if (rewrite) { fs.writeFileSync(f.file, f.original.replace(oldToken, newToken)); fs.utimesSync(f.file, 1_700_000_000, 1_700_000_000); }
        else fs.appendFileSync(f.file, message('new-message', 'old-message', newToken + (cap ? 'x'.repeat(cap * 2) : '')));
      }
      return inventory;
    };
    const api = { ...f.sessions.forSearch,
      ownedSessions: baseline ? (...args) => afterInventory(f.sessions.forSearch.ownedSessions(...args))
        : async (...args) => afterInventory(await f.sessions.forSearch.ownedSessions(...args)),
      async readCapped(...args) {
        if (replace && injected && args[1] > 0 && !fallbackReplaced) {
          fallbackReplaced++;
          if (replace === 'leaf') fs.renameSync(f.file, f.file + '.authorized');
          else { fs.renameSync(f.root, f.root + '.authorized'); fs.mkdirSync(f.bucket, { recursive: true }); }
          fs.writeFileSync(f.file, replacement);
        }
        const row = await realRead(...args); observe(row, args[1]); return row;
      },
      readCappedBatch: serial ? undefined : async (candidates, maxBytes) => {
        const rows = await f.sessions.forSearch.readCappedBatch(candidates, maxBytes);
        for (const row of rows) observe(row, maxBytes);
        return rows;
      },
    };
    if (baseline) api.readCapped = (...args) => { const row = realRead(...args); observe(row, args[1]); return row; };
    const search = createSessionSearch({ runtime: f.runtime, sessions: { forSearch: api },
      ...(cap ? { limits: { maxSessionBytes: cap, maxTotalBytes: cap } } : {}) });
    const warm = await search.search(oldToken); check(warm.results.length, 1, 'warm cache contains the original body');
    reads.length = 0; armed = true;
    const actual = await search.search(newToken);
    check(injected, 1, 'exactly one mutation follows the real inventory read');
    const current = fs.readFileSync(f.file);
    if (replace) {
      check(fallbackReplaced, 1, 'the changed proof caused a real body-read fallback');
      check(actual.results.length, 0); check(actual.scanned.skipped, 1); check(actual.scanned.bytes, 0);
      check(digest(current), digest(Buffer.from(replacement)), 'replacement exact bytes unchanged');
    } else if (cap) {
      check(actual.results.length, 0, 'a truncated v3 prefix is not indexed as a complete branch');
      check(actual.scanned.bytes, cap); check(actual.scanned.truncated, true); check(actual.scanned.skipped, 0);
    } else {
      check(actual.results.length, 1, 'new body is searchable after the cached proof refreshed its witness');
      truth(actual.results[0].matches.some(match => match.type === 'user' && match.snippet.includes(newToken)));
      check(actual.scanned.bytes, current.length); check(actual.scanned.truncated, false); check(actual.scanned.skipped, 0);
    }
    check(digest(fs.readFileSync(f.sentinel)), digest(f.sentinelBytes), 'external sentinel exact bytes unchanged');
    if (!baseline) {
      check(proofs.length, 1, 'one real zero-body native cache proof');
      if (!replace) {
        check(proofs[0].target.contentHash, digest(current), 'refreshed proof hashes the exact current object');
        const bodyRead = reads.find(row => row.maxBytes > 0);
        truth(bodyRead, 'changed proof triggers a real native body read');
        check(bodyRead.bytes, Math.min(current.length, cap || 8 * 1024 * 1024));
        check(bodyRead.sha256, digest(current.subarray(0, bodyRead.bytes)), 'returned body bytes have the current content SHA');
      }
    }
    const reference = createSessionSearch({ runtime: f.runtime, sessions: f.sessions,
      ...(cap ? { limits: { maxSessionBytes: cap, maxTotalBytes: cap } } : {}) });
    const later = await search.search(replace ? 'REPLACEMENT_SECRET' : newToken);
    const expected = await reference.search(replace ? 'REPLACEMENT_SECRET' : newToken);
    check(digest(JSON.stringify(later)), digest(JSON.stringify(expected)), 'subsequent request and fresh-reader complete response SHAs agree');
    if (!cap) check(later.results.length, 1, 'later request recovers through its own authorization');
  }
  try {
    await test('cached append refresh reads the new body and exact bytes', () => run('append'));
    if (baseline) await test('refreshed body retains the pre-P1 per-session and total byte cap', () => run('cap', { cap: 1024 }));
    else {
      await test('same-size metadata-restored rewrite refreshes the content-bound cache', () => run('rewrite', { rewrite: true }));
      await test('serial cache proof also reads the new body after append', () => run('serial', { serial: true }));
      await test('leaf replacement before refreshed body fallback remains refused', () => run('leaf', { replace: 'leaf' }));
      await test('root replacement before refreshed body fallback remains refused', () => run('root', { replace: 'root' }));
      await test('refreshed body obeys the original per-session and total byte cap', () => run('cap', { cap: 1024 }));
    }
    console.log(`p1-search-cache-refresh: ${passed}/${passed + failed} cases, ${assertions} assertions, ${failed} failed`);
    if (failed) process.exitCode = 1;
  } finally {
    await secure?.closeNativeFiles?.();
    const resolved = path.resolve(tmp), intended = path.resolve(os.tmpdir()) + path.sep;
    assert.ok(resolved.startsWith(intended) && path.basename(resolved).startsWith('pi-gui-p1-cache-refresh-'));
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
