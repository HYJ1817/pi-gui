'use strict';
// Deterministic business-level scheduling test. Native object safety and real
// byte/hash qualification remain in secure-files and p1-session-budget.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { syncBuiltinESMExports } = require('node:module');
const tick = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  if (process.platform !== 'win32') {
    console.log('p1-summary-prefetch: Windows native transport path unavailable');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-summary-prefetch-'));
  const project = path.join(tmp, 'project'), agent = path.join(tmp, 'agent');
  const bodies = Array.from({ length: 257 }, (_, index) => Buffer.from([
    JSON.stringify({ type: 'session', version: 3, id: 'same-native-id', cwd: project, timestamp: '2026-12-10T10:00:00Z' }),
    JSON.stringify({ type: 'session_info', name: `name-${index}` }),
  ].join('\n') + '\n'));
  const names = bodies.map((_, index) => `${String(index).padStart(4, '0')}.jsonl`);
  const originalSpawn = cp.spawn;
  let phase, active = 0, peak = 0, pendingFirst = null, readCalls = 0, retryWitness = null;
  const groups = [], titleCalls = [];
  const info = (name, type, size = 0) => ({ name, type, identity: `${type}:${name}`, size,
    lastWrite: '134097480000000000', links: 1 });
  const witness = (root, relative, readOnly = false) => {
    const name = relative.split('/').pop(), index = names.indexOf(name);
    const directory = info(path.basename(root), 'dir');
    return { version: 1, path: relative, root: directory, rootChain: [directory], parents: [],
      ...(readOnly ? { authorization: 'read' } : {}),
      target: index >= 0 ? { ...info(name, 'file', bodies[index].length),
        ...(!readOnly ? { contentHash: crypto.createHash('sha256').update(bodies[index]).digest('hex') } : {}) }
        : info(name, name === 'session-flags.json' ? 'missing' : 'dir') };
  };
  const expandedWitness = (value, scopes) => value?.scopeIndex === undefined ? value : {
    version: value.version, path: value.path, ...scopes[value.scopeIndex], target: value.target,
    ...(value.authorization ? { authorization: value.authorization } : {}),
  };
  cp.spawn = (command, ...args) => {
    if (!/(?:^|[\\/])powershell\.exe$/i.test(command)) return originalSpawn(command, ...args);
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
    const respond = (frame, value, raw = false) => {
      const response = { version: 1, id: frame.id, response: { ok: true, value } };
      let body = Buffer.alloc(0);
      if (raw) {
        let offset = 0;
        const rows = Array.isArray(value) ? value : [value], bytes = [];
        for (const row of rows) if (!row.failed) {
          const buffer = row.bytes; delete row.bytes;
          row.rawOffset = offset; row.rawLength = buffer.length; offset += buffer.length; bytes.push(buffer);
        }
        response.format = 'raw-v1'; response.rawByteCount = offset; body = Buffer.concat(bytes);
      }
      child.stdout.write(Buffer.concat([Buffer.from(JSON.stringify(response) + '\n'), body]));
    };
    const read = (request, relative, max = request.maxBytes, offset = request.offset) => {
      assert.equal(request.readOnly, true, 'summary reads use the pure-read contract');
      const index = names.indexOf(relative.split('/').pop()), original = bodies[index];
      assert.ok(original, 'only enumerated fixture files can be read');
      const start = offset === -1 ? Math.max(0, original.length - max) : Math.min(offset || 0, original.length);
      const bytes = original.subarray(start, start + max);
      const readWitness = witness(request.root, relative, true);
      return { path: relative, witness: readWitness, bytes, bytesRead: bytes.length,
        truncated: original.length > max, offset: start, readState: 'complete',
        readVersion: { kind: 'ntfs-oplock-v1', identity: readWitness.target.identity, size: original.length,
          offset: start, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') } };
    };
    child.stdin = new Writable({ write(chunk, encoding, done) {
      // The real wrapper sends the verified helper source before JSON frames.
      if (!String(chunk).startsWith('{')) { done(); return; }
      const frame = JSON.parse(String(chunk)), request = frame.request;
      queueMicrotask(() => {
        if (request.op === 'capture') respond(frame, witness(request.root, request.path, request.readOnly));
        else if (request.op === 'list') respond(frame, { complete: true, witness: witness(request.root, request.path), entries: names.map(name => ({
          name, type: 'file', witness: witness(request.root, `${request.path}/${name}`, true),
        })) });
        else if (request.op === 'read') {
          readCalls++;
          assert.deepEqual(expandedWitness(request.witness, frame.witnessScopes), retryWitness,
            'a changed window retries the original leaf authorization');
          respond(frame, read(request, request.path), true);
        }
        else if (request.op === 'readMany') {
          const ordinal = groups.length;
          groups.push(request.items.map(item => item.path)); active++; peak = Math.max(peak, active);
          const reply = () => {
            active--;
            if (phase === 'transport-failure' && ordinal === 1) { child.emit('close', 7); return; }
            const rows = request.items.map((item, index) => {
              if (phase === 'stale' && ordinal === 1 && index === 0) {
                retryWitness = expandedWitness(item.witness, frame.witnessScopes);
                return { path: item.path, failed: true, code: 'secure_files_read_changed' };
              }
              const row = read(request, item.path);
              // A later invalid batch must not publish even its valid rows.
              if (ordinal === 1 && index === 1) {
                if (phase === 'missing-proof') delete row.readVersion;
                if (phase === 'bad-proof') row.readVersion.sha256 = '0'.repeat(64);
              }
              return row;
            });
            assert.ok(rows.reduce((total, row) => total + (row.bytes?.length || 0), 0) <= 8 * 1024 * 1024);
            respond(frame, rows, true);
          };
          if (ordinal === 0) pendingFirst = reply; else reply();
        } else throw Error(`unexpected native operation ${request.op}`);
      }); done();
    } });
    return child;
  };
  syncBuiltinESMExports();
  const secure = await import('../lib/secure-files.js');
  try {
    const { createSessions } = await import('../server/sessions.js');
    const sessions = createSessions({ runtime: { getCurrentCwd: () => project }, dataDir: path.join(tmp, 'data'),
      env: { PI_CODING_AGENT_DIR: agent }, titles: { resolve(args) {
        titleCalls.push(args.nativeName); return { title: args.nativeName, source: 'manual' };
      } } });
    for (phase of ['success', 'transport-failure', 'stale', 'missing-proof', 'bad-proof', 'recovery']) {
      groups.length = 0; titleCalls.length = 0; peak = 0; readCalls = 0; pendingFirst = null; retryWitness = null;
      const pending = sessions.forSearch.ownedSessions(project);
      try {
        for (let turns = 0; !pendingFirst && turns < 20; turns++) await tick();
        await tick();
        assert.equal(groups.length, 2, 'two batches may prefetch; a third waits for ordered consumption');
        assert.equal(peak, 2); assert.equal(titleCalls.length, 0, 'later bytes cannot update titles before the first batch');
      } finally { pendingFirst?.(); }
      const result = await pending;
      const refusedBatch = ['transport-failure', 'missing-proof', 'bad-proof'].includes(phase);
      const expected = refusedBatch ? [...names.slice(0, 128), names[256]] : names;
      assert.deepEqual(result.items.map(item => path.basename(item.file)), expected);
      assert.deepEqual(titleCalls, expected.map(name => `name-${names.indexOf(name)}`));
      assert.equal(result.skipped, refusedBatch ? 128 : 0);
      assert.equal(result.readUnavailable, refusedBatch, 'an unconfirmed batch remains distinguishable from absence');
      assert.equal(groups.length, 3); assert.ok(groups.every(group => group.length <= 128));
      assert.equal(readCalls, phase === 'stale' ? 1 : 0);
      assert.equal(active, 0);
      console.log(`ok ${phase}: ${result.items.length} exact ordered summaries; bounded two batches; no unverified fallback`);
    }
    console.log('p1-summary-prefetch: 6/6 cases, 0 failed');
  } finally {
    await secure.closeNativeFiles(); cp.spawn = originalSpawn; syncBuiltinESMExports();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
