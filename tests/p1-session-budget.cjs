'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MiB = 1024 * 1024;
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const makeLines = (size, id, cwd) => {
  const timestamp = '2026-12-10T10:00:00.000Z';
  const header = JSON.stringify({ type: 'session', version: 3, id, timestamp, cwd });
  const start = 'P1STARTTOKEN|';
  const middle = '|P1MIDTOKEN|';
  const end = '|pad-end';
  const tail = JSON.stringify({ type: 'message', id: 'tail', parentId: 'pad', timestamp,
    message: { role: 'user', content: [{ type: 'text', text: 'P1TAILTOKEN' }] } });
  const padLine = text => JSON.stringify({ type: 'message', id: 'pad', parentId: null, timestamp,
    message: { role: 'user', content: [{ type: 'text', text }] } });
  const fixed = Buffer.byteLength(header) + 1 + Buffer.byteLength(padLine(start + middle + end)) + 1 + Buffer.byteLength(tail) + 1;
  const fill = size - fixed;
  assert.ok(fill >= 0, `fixture target too small: ${size}`);
  const left = Math.floor(fill / 2), right = fill - left;
  const pad = padLine(`${start}${'x'.repeat(left)}${middle}${'y'.repeat(right)}${end}`);
  const body = `${header}\n${pad}\n${tail}\n`;
  assert.equal(Buffer.byteLength(body), size, `fixture byte size for ${id}`);
  return body;
};

async function main() {
  if (process.platform !== 'win32') {
    console.log('p1-session-budget: Windows NTFS qualification required; other platforms remain unqualified');
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p1-session-budget-'));
  try {
    const project = path.join(tmp, 'project');
    const agent = path.join(tmp, 'agent');
    const root = path.join(agent, 'sessions');
    const bucket = path.join(root, '--' + project.replace(/[\\/:]/g, '-') + '--');
    const data = path.join(tmp, 'data');
    fs.mkdirSync(bucket, { recursive: true });
    fs.mkdirSync(project, { recursive: true });

    const specs = [
      { bytes: 4 * MiB, id: '0000000000000004' },
      { bytes: 6 * MiB, id: '0000000000000006' },
      { bytes: 7 * MiB, id: '0000000000000007' },
      { bytes: 8 * MiB, id: '0000000000000008' },
      { bytes: 8 * MiB + 64 * 1024, id: '0000000000000009' },
    ];
    const files = new Map();
    for (const spec of specs) {
      const file = path.join(bucket, `2026-12-10T10-00-00-000Z_${spec.id}.jsonl`);
      fs.writeFileSync(file, makeLines(spec.bytes, spec.id, project), 'utf8');
      files.set(spec.id, file);
    }

    const { createSessions } = await import('../server/sessions.js');
    const { createSessionSearch } = await import('../server/session-search.js');
    const { readSessionMessages } = await import('../server/session-history.js');
    const secure = await import('../lib/secure-files.js');
    const runtime = { getCurrentCwd: () => project };
    const historyReads = new Map();
    const sessions = createSessions({ runtime, env: { HOME: tmp, PI_CODING_AGENT_DIR: agent }, dataDir: data,
      getProjects: () => [{ path: project }],
      readHistory: (file, expected) => {
        const bytes = Buffer.from(expected.secureRead.text, 'utf8');
        historyReads.set(file, { bytes, digest: digest(bytes), truncated: expected.secureRead.truncated });
        return readSessionMessages(file, { expected, nativeBranch: true });
      } });
    const firstSearchReads = [];
    const measuredSessions = { ...sessions, forSearch: { ...sessions.forSearch,
      async readCappedBatch(candidates, maxBytes) {
        const rows = await sessions.forSearch.readCappedBatch(candidates, maxBytes);
        for (let i = 0; i < rows.length; i++) if (rows[i]) {
          const bytes = Buffer.from(rows[i].text, 'utf8');
          firstSearchReads.push({ file: candidates[i].file, bytes, digest: digest(bytes), size: rows[i].size,
            truncated: rows[i].truncated });
        }
        return rows;
      } } };
    const measuredSearch = createSessionSearch({ runtime, sessions: measuredSessions });

    for (const query of ['P1STARTTOKEN', 'P1MIDTOKEN', 'P1TAILTOKEN']) {
      const result = await measuredSearch.search(query);
      const expectedIds = specs.slice(0, 4).map(spec => spec.id);
      assert.deepEqual(new Set(result.results.map(item => item.sessionId)), new Set(expectedIds), `${query} hits all complete <=8MiB sessions`);
      assert.ok(result.results.every(item => item.matches.some(match => match.type === 'user')));
      assert.equal(result.scanned.truncated, true, 'only the >8MiB session is reported truncated');
    }

    const exact8 = firstSearchReads.find(row => row.file === files.get('0000000000000008') && row.size === 8 * MiB);
    assert.ok(exact8, '8MiB raw session was read by search');
    assert.equal(exact8.bytes.length, 8 * MiB);
    assert.equal(exact8.digest, digest(fs.readFileSync(files.get('0000000000000008'))));

    const allCandidates = await sessions.forSearch.ownedSessions(project);
    const batchCandidates = [
      allCandidates.items.find(item => item.sessionId === '0000000000000004'),
      allCandidates.items.find(item => item.sessionId === '0000000000000006'),
    ];
    assert.ok(batchCandidates.every(Boolean));
    const rootWitness = batchCandidates[0].rootWitness;
    const batch = await secure.readMany(root, batchCandidates.map(item => ({
      path: path.relative(root, item.file).split(path.sep).join('/'), witness: item.witness,
    })), { rootWitness, maxBytes: 4 * MiB });
    assert.equal(batch.length, 2);
    assert.equal(batch.reduce((sum, row) => sum + row.bytes.length, 0), 8 * MiB, 'two-file raw batch stays exactly within 8MiB');
    for (let i = 0; i < batch.length; i++) {
      const expected = fs.readFileSync(batchCandidates[i].file).subarray(0, 4 * MiB);
      assert.equal(batch[i].bytes.length, 4 * MiB);
      assert.equal(digest(batch[i].bytes), digest(expected));
      assert.equal(batch[i].truncated, batchCandidates[i].witness.target.size > 4 * MiB);
    }

    for (const spec of specs) {
      const file = files.get(spec.id);
      const id = sessions._internals.sessionId(file);
      const history = await sessions.history(id, project);
      assert.equal(history.ok, true, `${spec.bytes} byte history can be displayed`);
      assert.equal(history.truncated, spec.bytes > 4 * MiB);
      assert.ok(history.messages.some(message => message.role === 'user' && message.text.includes('P1TAILTOKEN')),
        `${spec.bytes} byte history preserves the complete tail message`);
      const measured = historyReads.get(file);
      assert.ok(measured);
      const original = fs.readFileSync(file);
      const suffix = original.subarray(Math.max(0, original.length - 4 * MiB));
      assert.equal(measured.bytes.length, suffix.length);
      assert.equal(measured.digest, digest(suffix), `${spec.bytes} byte history transfer hash matches the authorized suffix`);
    }

    const overLimit = await measuredSearch.search('P1TAILTOKEN');
    assert.equal(overLimit.scanned.truncated, true);
    assert.ok(overLimit.scanned.bytes <= 48 * MiB);
    assert.equal(overLimit.results.some(item => item.sessionId === '0000000000000009'), false,
      'over-8MiB v3 body is not treated as complete or searchable');

    let failReads = true;
    let attempts = 0;
    const flakySessions = { ...sessions, forSearch: { ...sessions.forSearch,
      async readCappedBatch(candidates, maxBytes) {
        attempts++;
        if (failReads) return candidates.map(() => null);
        return sessions.forSearch.readCappedBatch(candidates, maxBytes);
      } } };
    const flakySearch = createSessionSearch({ runtime, sessions: flakySessions });
    const failed = await flakySearch.search('P1MIDTOKEN');
    assert.equal(failed.results.length, 0);
    assert.ok(failed.scanned.skipped > 0, 'read transport failure is explicit as skipped work');
    const failedAttempts = attempts;
    failReads = false;
    const recovered = await flakySearch.search('P1MIDTOKEN');
    assert.ok(attempts > failedAttempts, 'later request retries through the secure reader');
    assert.equal(new Set(recovered.results.map(item => item.sessionId)).size, 4);
    assert.equal(recovered.scanned.truncated, true);

    console.log(`p1-session-budget: ${specs.length} session sizes, 3 search positions, 5 histories, 8MiB batch, cache recovery passed`);
  } finally {
    await secureClose();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

let closeNative;
async function secureClose() {
  if (!closeNative) {
    try { closeNative = (await import('../lib/secure-files.js')).closeNativeFiles; } catch {}
  }
  await closeNative?.();
}

main().catch(async error => {
  console.error(error.stack || error);
  process.exitCode = 1;
  await secureClose();
});
