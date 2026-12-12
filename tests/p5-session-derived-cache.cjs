'use strict';
// Derived facts never replace this request's authorized bytes. No real Pi/model.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const tick = () => new Promise(resolve => setImmediate(resolve));
let passed = 0, failed = 0, assertions = 0;
const check = (actual, expected, why) => { assertions++; assert.deepEqual(actual, expected, why); };
const truth = (actual, why) => { assertions++; assert.ok(actual, why); };
async function test(name, action) {
  try { await action(); passed++; console.log('ok ' + name); }
  catch (error) { failed++; console.error('not ok ' + name + ': ' + error.stack); }
}

async function main() {
  const source = process.env.P5_SESSION_SOURCE || path.resolve(__dirname, '..');
  const load = file => import(pathToFileURL(path.join(source, file)));
  const { createSessionSearch } = await load('server/session-search.js');
  const cwd = path.join(os.tmpdir(), 'p5-derived-unit-project');
  function world(count = 1, limits = {}) {
    const info = (type, identity) => ({ type, identity, name: identity });
    const root = path.dirname(cwd), rootInfo = info('dir', 'root');
    const rootWitness = { version: 1, path: '.', root: rootInfo, parents: [], target: rootInfo };
    const texts = [], candidates = [], reads = [], inventory = [];
    const state = { unknown: false, afterInventory: null, afterBatch: null, current: cwd, archived: false, title: '' };
    for (let index = 0; index < count; index++) {
      const id = 'p5-derived-' + index;
      texts.push(JSON.stringify({ type: 'session', version: 3, id, cwd }) + '\n'
        + JSON.stringify({ type: 'message', id: 'message', parentId: null, message: { role: 'user', content: 'CURRENT_TOKEN' } }) + '\n');
      const witness = { version: 1, path: index + '.jsonl', root: rootInfo, parents: [info('dir', 'bucket')],
        target: { ...info('file', 'leaf-' + index), size: Buffer.byteLength(texts[index]), lastWrite: 1, links: 1 } };
      candidates.push({ id: 'item-' + index, sessionId: id, cwd, root, rootWitness, witness,
        file: path.join(cwd, index + '.jsonl'), title: '', updatedAt: 1, archived: false });
    }
    const read = (candidate, cap) => {
      const index = candidates.indexOf(candidate), bytes = Buffer.from(texts[index]).subarray(0, cap);
      reads.push(candidate.id);
      return { text: bytes.toString('utf8'), witness: candidate.witness, size: Buffer.byteLength(texts[index]),
        offset: 0, bytesRead: bytes.length, truncated: Buffer.byteLength(texts[index]) > cap,
        readState: state.unknown ? 'unknown' : 'complete', readVersion: { kind: 'ntfs-oplock-v1',
          identity: candidate.witness.target.identity, size: Buffer.byteLength(texts[index]), offset: 0,
          bytes: bytes.length, sha256: digest(bytes) } };
    };
    const api = {
      normCwd: value => value,
      async ownedSessions(requested) { inventory.push(requested); state.afterInventory?.();
        return { cwd: requested, items: requested === cwd ? candidates.map(item => Object.assign(item, { title: state.title, archived: state.archived })) : [], skipped: 0 }; },
      async readCapped(file, cap) { return read(candidates.find(item => item.file === file), cap); },
      async readCappedBatch(group, cap) { const result = group.map(candidate => read(candidate, cap)); state.afterBatch?.(); return result; },
    };
    const search = createSessionSearch({ runtime: { getCurrentCwd: () => state.current }, sessions: { forSearch: api }, limits });
    return { search, api, state, reads, inventory, texts, candidates };
  }
  async function countFrames(action) {
    const original = JSON.parse; let count = 0;
    JSON.parse = function(value, ...args) { if (typeof value === 'string' && value.startsWith('{"type":"session","version":3,"id":"p5-')) count++;
      return original.call(this, value, ...args); };
    try { const result = await action(); return { count, result }; } finally { JSON.parse = original; }
  }

  await test('derived cache has a byte budget, true LRU, replacement accounting and clear', async () => {
    const { createSessionDerivedCache } = await load('lib/session-derived-cache.js');
    const cache = createSessionDerivedCache({ maxBytes: 5000 });
    cache.set('a', { text: 'a'.repeat(900) }); cache.set('b', { text: 'b'.repeat(900) });
    truth(cache.bytes <= 5000); check(cache.size, 2);
    truth(cache.get('a')); cache.set('c', { text: 'c'.repeat(900) });
    check(cache.get('b'), undefined, 'touching a makes b the oldest'); truth(cache.get('a')); truth(cache.get('c'));
    cache.set('a', { text: 'small' }); const smaller = cache.bytes;
    cache.set('a', { text: 'large'.repeat(10000) }); check(cache.get('a'), undefined, 'oversize replacement removes the old value');
    truth(cache.bytes < smaller); check(cache.size, 1); cache.delete('c'); check(cache.bytes, 0);
    cache.set('z', { text: 'last' }); cache.clear(); check(cache.size, 0); check(cache.bytes, 0);
  });
  await test('TTL expires facts without extending lifetime on hits and entry cap bounds tiny records', async () => {
    const { createSessionDerivedCache } = await load('lib/session-derived-cache.js'); let now = 0;
    const cache = createSessionDerivedCache({ maxBytes: 5000, maxEntries: 2, ttlMs: 100, now: () => now });
    cache.set('a', 'tiny'); cache.set('b', 'tiny'); now = 99; truth(cache.get('a'));
    cache.set('c', 'tiny'); check(cache.get('b'), undefined); check(cache.size, 2);
    now = 100; check(cache.get('a'), undefined, 'hits do not renew TTL'); truth(cache.get('c'));
    now = 200; check(cache.size, 0); check(cache.bytes, 0, 'access prunes expired facts');
  });
  await test('401 small sessions reuse derived facts while every body is freshly read', async () => {
    const f = world(401), cold = await countFrames(() => f.search.search('ABSENT_TOKEN'));
    check(cold.count, 401); check(f.reads.length, 401);
    const warm = await countFrames(() => f.search.search('ABSENT_TOKEN'));
    check(warm.count, 0, 'byte budget retains small records beyond the old 400-item FIFO cliff');
    check(f.reads.length, 802, 'cache hits still authorize/read all current bodies'); check(warm.result, cold.result);
    const stats = f.search._cacheStats(); check(stats.entries, 401); truth(stats.bytes > 0 && stats.bytes <= stats.maxBytes);
    f.search.clearCache(); const cleared = await countFrames(() => f.search.search('ABSENT_TOKEN'));
    check(cleared.count, 401); check(f.reads.length, 1203);
  });
  await test('small byte budgets evict parsed content without changing read or response semantics', async () => {
    const f = world(8, { maxCacheBytes: 1024 });
    const cold = await f.search.search('ABSENT_TOKEN'), warm = await countFrames(() => f.search.search('ABSENT_TOKEN'));
    truth(warm.count > 0); check(warm.result, cold); check(f.reads.length, 16);
  });
  await test('fresh SHA defeats equal-size metadata; unknown invalidates; titles and flags stay live', async () => {
    const f = world(), first = await f.search.search('CURRENT_TOKEN'); check(first.results.length, 1);
    f.texts[0] = f.texts[0].replace('CURRENT_TOKEN', 'CHANGED_TOKEN');
    const changed = await countFrames(() => f.search.search('CHANGED_TOKEN'));
    check(changed.count, 1); check(changed.result.results[0].matches[0].snippet, 'CHANGED_TOKEN');
    f.state.unknown = true; const unknown = await f.search.search('CHANGED_TOKEN'); check(unknown.results.length, 0); check(unknown.scanned.bytes, 0);
    f.state.unknown = false; const recovered = await countFrames(() => f.search.search('CHANGED_TOKEN')); check(recovered.count, 1);
    f.state.title = 'TITLE_CURRENT'; const title = await countFrames(() => f.search.search('TITLE_CURRENT'));
    check(title.count, 0); check(title.result.results[0].title, 'TITLE_CURRENT');
    f.state.archived = true; check((await f.search.search('CHANGED_TOKEN')).results.length, 0);
    check((await f.search.search('CHANGED_TOKEN', 'archived')).results.length, 1);
  });
  await test('incomplete and changed-owner bytes cannot inherit a previously cached body', async () => {
    const f = world(); await f.search.search('CURRENT_TOKEN'); f.texts[0] += '{"type":';
    const partial = await f.search.search('CURRENT_TOKEN'); check(partial.results.length, 0); check(partial.scanned.skipped, 1);
    f.texts[0] = f.texts[0].slice(0, -8); const recovered = await countFrames(() => f.search.search('CURRENT_TOKEN')); check(recovered.count, 1);
    f.texts[0] = f.texts[0].replace('p5-derived-0', 'p5-derived-X');
    const wrong = await f.search.search('CURRENT_TOKEN'); check(wrong.results.length, 0); check(wrong.scanned.skipped, 1);
  });
  await test('fresh appends rebuild the selected v2/v3 branch and discard cached siblings', async () => {
    for (const version of [2, 3]) {
      const f = world(); f.texts[0] = f.texts[0].replace('"version":3', '"version":' + version);
      const message = (id, parentId, text) => JSON.stringify({ type: 'message', id, parentId, message: { role: 'assistant', content: text } }) + '\n';
      f.texts[0] += message('discarded', 'message', 'DISCARDED_BRANCH') + message('active', 'message', 'ACTIVE_BRANCH');
      check((await f.search.search('DISCARDED_BRANCH')).results.length, 0); check((await f.search.search('ACTIVE_BRANCH')).results.length, 1);
      f.texts[0] += message('new', 'message', 'APPENDED_BRANCH');
      check((await f.search.search('ACTIVE_BRANCH')).results.length, 0); check((await f.search.search('APPENDED_BRANCH')).results.length, 1);
      check(f.reads.length, 4, 'appends re-read current bytes on both session versions');
    }
  });
  await test('preaborted and inventory-aborted searches stop before future body reads', async () => {
    const f = world(), controller = new AbortController(); controller.abort();
    const before = await f.search.search('CURRENT_TOKEN', 'active', null, { signal: controller.signal });
    check(before.code, 'search_aborted'); check(f.inventory.length, 0); check(f.reads.length, 0);
    const next = new AbortController(); f.state.afterInventory = () => next.abort();
    const during = await f.search.search('CURRENT_TOKEN', 'active', null, { signal: next.signal });
    check(during.code, 'search_aborted'); check(f.inventory.length, 1); check(f.reads.length, 0);
  });
  await test('cooperative cancellation stops after an in-flight batch without scheduling another', async () => {
    const f = world(300), controller = new AbortController(); f.state.afterBatch = () => controller.abort();
    const result = await f.search.search('ABSENT_TOKEN', 'active', null, { signal: controller.signal });
    check(result.code, 'search_aborted'); check(f.reads.length, 30, 'only the bounded first batch may complete');
    const after = await f.search.search('ABSENT_TOKEN'); check(after.ok, true); check(after.scanned.sessions, 300);
  });
  await test('workspace switches keep A-B-A independent and reject an in-flight context change', async () => {
    const f = world(); const first = await f.search.search('CURRENT_TOKEN');
    f.state.current = cwd + '-other'; const other = await f.search.search('CURRENT_TOKEN'); check(other.results.length, 0);
    f.state.current = cwd; check(await f.search.search('CURRENT_TOKEN'), first);
    f.state.afterBatch = () => { f.state.current = cwd + '-other'; };
    check((await f.search.search('CURRENT_TOKEN')).code, 'stale_workspace');
  });
  await test('HTTP req.aborted and unfinished res.close cancel; completed responses remove listeners', async () => {
    for (const event of ['aborted', 'close', 'complete']) {
      const f = world(300), req = Object.assign(new EventEmitter(), { method: 'GET' });
      const res = Object.assign(new EventEmitter(), { writableEnded: false, destroyed: false, writeHead() {},
        end(value) { this.body = JSON.parse(value); this.writableEnded = true; this.emit('close'); } });
      f.state.afterInventory = () => { if (event === 'aborted') req.emit('aborted'); else if (event === 'close') { res.destroyed = true; res.emit('close'); } };
      await f.search.handle(req, res, new URL('http://localhost/api/sessions/search?q=ABSENT_TOKEN'));
      check(f.reads.length, event === 'complete' ? 300 : 0);
      check(req.listenerCount('aborted'), 0); check(res.listenerCount('close'), 0);
      if (event === 'complete') check(res.body.ok, true);
    }
  });

  if (process.env.P5_SESSION_UNIT_ONLY !== '1' && process.platform === 'win32') {
    const secure = await load('lib/secure-files.js'), { createSessions } = await load('server/sessions.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p5-derived-'));
    try {
      const project = path.join(tmp, 'project'), agent = path.join(tmp, 'agent'), data = path.join(tmp, 'data');
      const bucket = path.join(agent, 'sessions', '--' + project.replace(/[\\/:]/g, '-') + '--'), file = path.join(bucket, 'native.jsonl');
      for (const folder of [project, bucket, data]) fs.mkdirSync(folder, { recursive: true });
      let revision = 1, titleCalls = 0;
      const sessions = createSessions({ runtime: { getCurrentCwd: () => project }, env: { PI_CODING_AGENT_DIR: agent }, dataDir: data,
        titles: { resolve(args) { titleCalls++; return { title: args.fallback + revision, source: 'fallback', revision }; } } });
      const original = JSON.stringify({ type: 'session', version: 3, id: 'p5-summary', cwd: project }) + '\n'
        + JSON.stringify({ type: 'message', id: 'user', parentId: null, message: { role: 'user', content: 'SUMMARY_OLD' } }) + '\n';
      fs.writeFileSync(file, original); fs.utimesSync(file, 1700000000, 1700000000);
      await test('real summary reads reuse pure facts while title revisions and restored-mtime rewrites stay fresh', async () => {
        const first = await countFrames(() => sessions.forSearch.ownedSessions(project)); check(first.count, 1); check(first.result.items[0].title, 'SUMMARY_OLD1');
        revision = 2; const warm = await countFrames(() => sessions.forSearch.ownedSessions(project));
        check(warm.count, 0); check(warm.result.items[0].title, 'SUMMARY_OLD2'); check(warm.result.items[0].titleRevision, 2); check(titleCalls, 2);
        fs.writeFileSync(file, original.replace('SUMMARY_OLD', 'SUMMARY_NEW')); fs.utimesSync(file, 1700000000, 1700000000);
        const changed = await countFrames(() => sessions.forSearch.ownedSessions(project)); check(changed.count, 1); check(changed.result.items[0].title, 'SUMMARY_NEW2');
        check(changed.result.items[0].updatedAt, warm.result.items[0].updatedAt);
        fs.writeFileSync(path.join(data, 'session-flags.json'), JSON.stringify({ version: 1, archived: ['p5-summary'], deleted: [] }));
        const archived = await sessions.forSearch.ownedSessions(project); check(archived.items[0].archived, true);
      });
      await test('incomplete summary facts never enter cache and recover on fresh bytes', async () => {
        fs.writeFileSync(file, original + '{"type":');
        const first = await countFrames(() => sessions.forSearch.ownedSessions(project));
        const repeated = await countFrames(() => sessions.forSearch.ownedSessions(project));
        check(first.count, 1); check(repeated.count, 1); check(repeated.result.items[0].incompleteTail, true);
        fs.writeFileSync(file, original); const recovered = await countFrames(() => sessions.forSearch.ownedSessions(project));
        check(recovered.count, 1); check(recovered.result.items[0].incompleteTail, false);
      });
      await test('summary cancellation stops ordered parsing during bounded prefetch and recovers', async () => {
        for (let index = 0; index < 256; index++) fs.writeFileSync(path.join(bucket, index + '.jsonl'), original);
        const controller = new AbortController(); let armed = true;
        const cancellable = createSessions({ runtime: { getCurrentCwd: () => project }, env: { PI_CODING_AGENT_DIR: agent }, dataDir: data,
          titles: { resolve() { if (armed) controller.abort(); return { title: 'Synthetic', source: 'fallback' }; } } });
        const cancelled = await countFrames(async () => {
          try { await cancellable.forSearch.ownedSessions(project, { signal: controller.signal }); return 'unexpected success'; }
          catch (error) { return error.name; }
        });
        check(cancelled.result, 'AbortError'); check(cancelled.count, 1, 'no later derived summaries are parsed after cancellation');
        armed = false; const recovered = await cancellable.forSearch.ownedSessions(project);
        check(recovered.items.length, 257); check(recovered.readUnavailable, false);
      });
    } finally { await secure.closeNativeFiles(); fs.rmSync(tmp, { recursive: true, force: true }); }
  } else console.log('native summary cases skipped; unit-only/non-Windows; skipped cases excluded');
  await tick(); console.log(`p5-session-derived-cache: ${passed}/${passed + failed} cases, ${assertions} assertions, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
