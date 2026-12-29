// Optional NTFS measurement. No Pi process, account, remote service or user session.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');

async function main() {
  assert.equal(process.platform, 'win32', 'Requires the Windows secure-files backend');
  const { createSessions } = await import('../server/sessions.js');
  const { createSessionSearch } = await import('../server/session-search.js');
  const tmp = testTemp('pi-scale-disk-', { evidence: true });
  console.log(tmp);
  const report = { node: process.version,
    source: createHash('sha256').update(fs.readFileSync(path.join(__dirname, '../server/sessions.js'))).digest('hex'), samples: [] };
  const cwd = path.join(tmp, 'proj'), agent = path.join(tmp, 'agent'), data = path.join(tmp, 'data');
  const bucket = path.join(agent, 'sessions', '--' + cwd.replace(/[\\/:]/g, '-') + '--');
  for (const folder of [cwd, bucket, data]) fs.mkdirSync(folder, { recursive: true });
  const runtime = { getCurrentCwd: () => cwd };
  const archived = [];
  let i = 0;
  for (const count of [100, 500, 2000]) {
    for (; i < count; i++) {
      const id = 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(i).padStart(12, '0');
      if (i % 10 === 0) archived.push(id);
      const timestamp = new Date(1735689600000 + i * 1000).toISOString();
      const header = { type: 'session', version: 3, id, timestamp, cwd };
      const lines = [JSON.stringify(header)];
      for (let step = 0; step < 12; step++) {
        const content = step === 11 && i < 2 ? 'scale-needle' : '会话 ' + i + ' / message ' + step;
        lines.push(JSON.stringify({ type: 'message', id: 'm' + step, parentId: step ? 'm' + (step - 1) : null,
          timestamp, message: { role: 'user', content, timestamp: Date.parse(timestamp) + step } }));
      }
      fs.writeFileSync(path.join(bucket, timestamp.replace(/[:.]/g, '-') + '_' + id + '.jsonl'), lines.join('\n') + '\n');
    }
    fs.writeFileSync(path.join(data, 'session-flags.json'), JSON.stringify({ version: 1, archived, deleted: [] }));
    const sessions = createSessions({ runtime, env: { HOME: tmp, PI_CODING_AGENT_DIR: agent },
      dataDir: data, getProjects: () => [{ path: cwd }] });
    const search = createSessionSearch({ runtime, sessions });
    const sample = { count, list: [], search: [] };
    report.samples.push(sample);
    // Count header parses, including on the first scan. No instrumented product code.
    const parse = JSON.parse;
    for (let pass = 0; pass < 3; pass++) {
      let parses = 0;
      JSON.parse = function (text, ...args) {
        if (typeof text === 'string' && text.startsWith('{"type":"session","version":3,"id":"aaaaaaaa-')) parses++;
        return parse.call(this, text, ...args);
      };
      let list;
      const start = performance.now();
      try { list = await sessions.list(cwd); } finally { JSON.parse = parse; }
      const ms = Math.round(performance.now() - start);
      if (!list.ok) {
        console.error({ count, pass, ms, parses, code: list.code });
        const secure = await import('../lib/secure-files.js');
        const rootWitness = await secure.capture(sessions.root, '.');
        const witness = await secure.capture(sessions.root, path.basename(bucket), { rootWitness });
        const inventory = await secure.list(sessions.root, path.basename(bucket), { witness, rootWitness });
        console.error({ complete: inventory.complete, entries: inventory.entries.length });
      }
      assert.equal(list.ok, true, list.code);
      assert.equal(list.sessions.length, count);
      assert.equal(list.sessions.filter(s => s.archived).length, count / 10);
      assert.ok(list.sessions.every(s => s.messageCount === 12 && !s.file && !s.cwd));
      if (!pass) assert.equal(parses, count);
      sample.list.push({ ms, parses, cache: sessions._internals.summaryCacheStats() });
      console.log(count, 'list', pass, ms, parses);
    }
    for (const scope of ['archived', 'all', 'all']) {
      const start = performance.now();
      const result = await search.search('scale-needle', scope, cwd);
      const ms = Math.round(performance.now() - start);
      assert.equal(result.ok, true, result.code);
      assert.equal(result.results.length, scope === 'archived' ? 1 : 2);
      assert.equal(result.scanned.sessions, scope === 'archived' ? count / 10 : count);
      assert.equal(result.scanned.skipped, 0);
      sample.search.push({ scope, ms, scanned: result.scanned, cache: search._cacheStats() });
      console.log(count, scope, ms);
    }
    fs.writeFileSync(path.join(tmp, 'report.json'), JSON.stringify(report, null, 2));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
