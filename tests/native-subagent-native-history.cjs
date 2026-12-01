/* Offline, native Pi v3 JSONL fixtures; every write is under os.tmpdir().
 * Shape/leaf semantics checked against Pi session-manager.js/.d.ts:
 * SessionHeader, SessionEntryBase, appendMessage/appendCustomMessageEntry,
 * _appendEntry/_persist/_buildIndex. Tests never import or launch installed Pi.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

let readSubagentNativeHistory, activePath, createSessions, createSubagentAuthority;
test.before(async () => {
  ({ readSubagentNativeHistory } = await import('../server/subagents/native-history.js'));
  ({ activePath } = await import('../server/session-edit-target.js'));
  ({ createSessions } = await import('../server/sessions.js'));
  ({ createSubagentAuthority } = await import('../server/subagents/authority.js'));
});

const time = '2026-11-30T10:00:00.000Z';
const secret = 'PRIVATE_NATIVE_PAYLOAD_do-not-log';
const sessionId = 'native-history-fixture';
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex');
const entry = (id, parentId, type, extra = {}) => ({ type, id, parentId, timestamp: time, ...extra });
function tree() {
  return [
    entry('aa000001', null, 'message', { message: { role: 'user', content: [{ type: 'text', text: 'work' }], timestamp: 1796032800000 } }),
    entry('aa000002', 'aa000001', 'message', { message: { role: 'assistant', api: 'fixture-api', provider: 'fixture', model: 'fixture-model',
      content: [{ type: 'toolCall', id: 'call-1', name: 'gui_subagent_spawn', arguments: { task: secret } }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'toolUse', timestamp: 1796032800001 } }),
    entry('aa000003', 'aa000002', 'custom_message', { customType: 'pi-gui-subagent-delivery', display: false,
      content: JSON.stringify({ deliveryId: 'delivery-history-1', digest: digest(secret), summary: secret }) }),
  ];
}
function fixture(t, { entries = tree(), header = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-subagent-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd);
  const file = path.join(root, `2026-11-30T10-00-00-000Z_${sessionId}.jsonl`);
  const nativeHeader = { type: 'session', version: 3, id: sessionId, timestamp: time, cwd, ...header };
  const text = [nativeHeader, ...entries].map(value => JSON.stringify(value)).join('\n') + '\n';
  fs.writeFileSync(file, text);
  const stat = fs.statSync(file);
  const target = { sessionId, cwd, sessionLocator: file,
    sessionIdentity: { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs } };
  return { root, cwd, file, target, nativeHeader, entries, text,
    read: () => readSubagentNativeHistory(file, target) };
}
function rejects(read, privateValues = []) {
  assert.throws(read, error => {
    assert.equal(error.code, 'native_history_unavailable');
    assert.equal(error.message, 'Native subagent history unavailable.');
    assert.deepEqual(Object.keys(error), ['code']);
    assert.equal(Object.hasOwn(error, 'cause'), false);
    for (const value of [secret, ...privateValues]) {
      assert.equal(JSON.stringify(error).includes(value), false);
      assert.equal(error.message.includes(value), false);
      assert.equal(error.stack.includes(value), false);
    }
    return true;
  });
}
function atBodyRead(action, read) {
  const original = fs.readSync;
  let reads = 0;
  fs.readSync = function (...args) {
    // readSessionText proves header, reads body, then proves header again.
    if (++reads === 2) action();
    return original.apply(this, args);
  };
  try { return read(); }
  finally { fs.readSync = original; }
}

test('real nested native shape is preserved exactly and reads never rewrite the file', t => {
  const f = fixture(t, { header: { parentSession: 'PRIVATE_PARENT_SESSION_PATH' } });
  const before = fs.readFileSync(f.file);
  const result = f.read();
  assert.deepEqual(Object.keys(result).sort(), ['entries', 'identity', 'leafId']);
  assert.deepEqual(result.entries, f.entries);
  assert.equal(result.leafId, 'aa000003');
  assert.match(result.identity, /^[a-f0-9]{64}$/);
  assert.equal(result.identity.includes(f.root), false);
  assert.equal(result.identity.includes(secret), false);
  assert.equal(JSON.stringify(result).includes('PRIVATE_PARENT_SESSION_PATH'), false);
  assert.equal(result.entries[1].message.content[0].arguments.task, secret);
  assert.deepEqual(activePath(result.entries, result.leafId), f.entries);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.equal(f.read().identity, result.identity);
});

test('backend scanner target without a pinned identity uses the same strict reader', t => {
  const f = fixture(t);
  const sessions = createSessions({ runtime: { getCurrentCwd: () => f.cwd },
    homeDir: f.root, env: { PI_CODING_AGENT_DIR: path.join(f.root, 'agent') }, extraSessionRoots: [f.root] });
  const target = sessions.resolveByUuid(sessionId);
  assert.equal(target.file, f.file);
  assert.equal(target.sessionIdentity, undefined);
  assert.deepEqual(readSubagentNativeHistory(target.file, target), f.read());
});

test('header-only native file has an independently persisted null leaf', t => {
  const f = fixture(t, { entries: [] });
  f.target.leafId = 'forged-live-leaf';
  const result = f.read();
  assert.deepEqual(result.entries, []);
  assert.equal(result.leafId, null);
});

test('metadata and custom_message entries participate in the native persisted leaf', t => {
  const entries = tree();
  const extras = [
    ['thinking_level_change', { thinkingLevel: 'high' }],
    ['model_change', { provider: 'fixture', modelId: 'model' }],
    ['usage', { kind: 'cache_warm', provider: 'fixture', model: 'model', usage: entries[1].message.usage }],
    ['custom', { customType: 'fixture-state', data: { private: secret } }],
    ['context_edit', { targetId: 'aa000001', replacement: { content: 'replacement' } }],
    ['compaction', { summary: 'compact', firstKeptEntryId: 'aa000001', tokensBefore: 10 }],
    ['branch_summary', { fromId: 'aa000002', summary: 'other branch' }],
    ['label', { targetId: 'aa000001', label: 'bookmark' }],
    ['session_info', { name: 'private session name' }],
  ];
  for (const [type, extra] of extras) {
    const id = `bb${entries.length.toString(16).padStart(6, '0')}`;
    entries.push(entry(id, entries.at(-1).id, type, extra));
  }
  const f = fixture(t, { entries });
  const result = f.read();
  assert.deepEqual(result.entries, entries);
  assert.equal(result.leafId, entries.at(-1).id);
});

test('sibling/root branches are valid; the LAST appended entry wins over supplied leafs', t => {
  const entries = tree();
  entries.push(entry('bb000001', 'aa000001', 'message', { message: { role: 'user', content: 'new branch', timestamp: 1796032800002 } }));
  entries.push(entry('bb000002', null, 'session_info', { name: 'root branch' }));
  const f = fixture(t, { entries });
  f.target.leafId = 'aa000003';
  f.target.leaf = 'aa000003';
  const result = f.read();
  assert.equal(result.leafId, 'bb000002');
  assert.equal(result.entries.length, 5);
  assert.deepEqual(activePath(result.entries, result.leafId), [entries.at(-1)]);
});

for (const [name, header] of [
  ['foreign session ID', { id: 'foreign-native-session' }],
  ['foreign cwd', { cwd: path.resolve(os.tmpdir(), 'foreign-native-cwd') }],
  ['relative cwd', { cwd: 'workspace' }],
  ['wrong header type', { type: 'message' }],
  ['missing version', { version: undefined }],
  ['legacy version', { version: 2 }],
  ['unknown version', { version: 4 }],
  ['missing timestamp', { timestamp: undefined }],
  ['invalid timestamp', { timestamp: secret }],
  ['missing session ID', { id: undefined }],
]) {
  test(`rejects ${name} without leaking header content`, t => {
    const f = fixture(t, { header });
    rejects(f.read, [f.root, f.file]);
  });
}

for (const [name, change] of [
  ['bad JSON', text => text + `{"private":"${secret}"\n`],
  ['incomplete final JSON', text => text + '{"type":"message"'],
  ['missing final LF despite valid JSON', text => text.slice(0, -1)],
  ['interior empty line', text => text.replace('\n', '\n\n')],
  ['extra session header', (text, f) => text + JSON.stringify(f.nativeHeader) + '\n'],
  ['non-object record', text => text + '[1,2,3]\n'],
  ['null header', () => 'null\n'],
  ['invalid header JSON', () => `{PRIVATE_HEADER_${secret}\n`],
  ['empty file', () => ''],
]) {
  test(`rejects ${name} rather than returning a partial history`, t => {
    const f = fixture(t);
    fs.writeFileSync(f.file, change(f.text, f));
    rejects(f.read, [f.root, f.file]);
  });
}

for (const [name, change] of [
  ['duplicate node', rows => rows.push({ ...rows[0] })],
  ['duplicate off-branch node', rows => rows.push(entry('aa000001', 'aa000002', 'custom', { customType: 'fixture' }))],
  ['missing node ID', rows => delete rows[1].id],
  ['invalid node ID', rows => rows[1].id = '../private'],
  ['missing parentId', rows => delete rows[1].parentId],
  ['unknown parentId', rows => rows[1].parentId = 'unknown-parent'],
  ['non-string parentId', rows => rows[1].parentId = 17],
  ['self parent', rows => rows[1].parentId = rows[1].id],
  ['forward parent/cycle', rows => rows[0].parentId = rows[2].id],
  ['orphan off-branch node', rows => rows.splice(1, 0, entry('cc000001', 'missing-parent', 'custom', { customType: 'fixture' }))],
  ['top-level fake message', rows => { const row = rows[1]; Object.assign(row, row.message); delete row.message; }],
  ['invalid entry timestamp', rows => rows[2].timestamp = null],
]) {
  test(`rejects ${name} across the complete tree`, t => {
    const entries = tree(); change(entries);
    const f = fixture(t, { entries });
    rejects(f.read, [f.root]);
  });
}

test('oversized file is unavailable, never a bounded prefix presented as durable', t => {
  const f = fixture(t);
  const huge = entry('dd000001', 'aa000003', 'custom', { customType: 'large', data: 'x'.repeat(4 * 1024 * 1024) });
  fs.appendFileSync(f.file, JSON.stringify(huge) + '\n');
  rejects(f.read, [f.root]);
});

test('CRLF JSONL remains a full native snapshot', t => {
  const f = fixture(t);
  fs.writeFileSync(f.file, f.text.replaceAll('\n', '\r\n'));
  assert.deepEqual(f.read().entries, f.entries);
});

test('safe failure for unbound, malformed or relative backend targets', t => {
  const f = fixture(t);
  for (const [locator, target] of [
    [f.file, null], [f.file, {}], [path.basename(f.file), f.target],
    [f.file, { ...f.target, cwd: 'relative' }],
    [f.file, { ...f.target, sessionId: '../path' }],
    [f.file, { ...f.target, file: path.join(f.root, 'other.jsonl') }],
    [f.file, { ...f.target, sessionLocator: path.join(f.root, 'other.jsonl') }],
    [f.file, { ...f.target, sessionIdentity: {} }],
    [f.file, { ...f.target, sessionIdentity: { ...f.target.sessionIdentity, ino: 'wrong' } }],
    [f.file, { ...f.target, sessionIdentity: { ...f.target.sessionIdentity, dev: NaN } }],
    [f.root, { ...f.target, sessionLocator: f.root }],
    [path.join(f.root, 'missing.jsonl'), { ...f.target, sessionLocator: null }],
  ]) rejects(() => readSubagentNativeHistory(locator, target), [f.root]);
});

test('a pinned Registry target rejects a replacement file with the identical header/body', t => {
  const f = fixture(t);
  fs.renameSync(f.file, f.file + '.original');
  fs.writeFileSync(f.file, f.text);
  assert.notEqual(fs.statSync(f.file).ino, f.target.sessionIdentity.ino);
  rejects(f.read, [f.root]);
});

test('independently measured inode identity changes even if header/body are identical', t => {
  const f = fixture(t);
  delete f.target.sessionIdentity;
  const first = f.read();
  fs.renameSync(f.file, f.file + '.original');
  fs.writeFileSync(f.file, f.text);
  const second = f.read();
  assert.deepEqual(first.entries, second.entries);
  assert.notEqual(first.identity, second.identity);
});

test('a header rewrite changes identity while normal appends retain identity', t => {
  const f = fixture(t);
  const first = f.read();
  const added = entry('ee000001', 'aa000003', 'session_info', { name: 'renamed' });
  fs.appendFileSync(f.file, JSON.stringify(added) + '\n');
  const appended = f.read();
  assert.equal(appended.identity, first.identity);
  assert.equal(appended.leafId, added.id);
  fs.writeFileSync(f.file, f.text.replace(time, '2026-11-30T10:00:01.000Z'));
  const rewritten = f.read();
  assert.notEqual(rewritten.identity, first.identity);
});

test('all independent file identity fields are honored, not just a supplied native ID', t => {
  const f = fixture(t);
  for (const field of ['dev', 'ino', 'birthtimeMs']) {
    // NTFS inode numbers can exceed MAX_SAFE_INTEGER: +1 may round back to
    // the same Number and accidentally turn this into a no-op fixture.
    const changed = f.target.sessionIdentity[field] === 0 ? 1 : 0;
    const target = { ...f.target, sessionIdentity: { ...f.target.sessionIdentity, [field]: changed } };
    rejects(() => readSubagentNativeHistory(f.file, target), [f.root]);
  }
});

test('native append racing the body read fails stable proof instead of acknowledging its prefix', t => {
  const f = fixture(t);
  rejects(() => atBodyRead(() => fs.appendFileSync(f.file,
    JSON.stringify(entry('ff000001', 'aa000003', 'session_info', { name: 'appended' })) + '\n'), f.read), [f.root]);
  assert.equal(f.read().leafId, 'ff000001');
});

test('same-inode native header rewrite racing the body read fails closed', t => {
  const f = fixture(t);
  rejects(() => atBodyRead(() => fs.writeFileSync(f.file, f.text.replace(sessionId, 'foreign-native-session')), f.read), [f.root]);
});

test('named file replacement while its old fd is being read fails closed', t => {
  const f = fixture(t);
  rejects(() => atBodyRead(() => {
    fs.renameSync(f.file, f.file + '.original'); fs.writeFileSync(f.file, f.text);
  }, f.read), [f.root]);
});

test('scanner proof is pinned before open, rejecting an intervening replacement', t => {
  const f = fixture(t);
  delete f.target.sessionIdentity;
  const original = fs.openSync;
  fs.openSync = function (file, ...args) {
    if (file === f.file) {
      fs.openSync = original;
      fs.renameSync(f.file, f.file + '.original'); fs.writeFileSync(f.file, f.text);
    }
    return original.call(this, file, ...args);
  };
  try { rejects(f.read, [f.root]); }
  finally { fs.openSync = original; }
});

test('short body read fails closed and closes the descriptor', t => {
  const f = fixture(t);
  const read = fs.readSync, close = fs.closeSync;
  let reads = 0, closed = 0;
  fs.readSync = function (...args) { const n = read.apply(this, args); return ++reads === 2 ? n - 1 : n; };
  fs.closeSync = function (...args) { closed++; return close.apply(this, args); };
  try { rejects(f.read, [f.root]); }
  finally { fs.readSync = read; fs.closeSync = close; }
  assert.equal(closed, 1);
});

test('real linked parent directory cannot redirect a scanner/Registry locator', t => {
  const f = fixture(t);
  const linked = path.join(f.root, 'linked-workspace');
  fs.symlinkSync(f.cwd, linked, process.platform === 'win32' ? 'junction' : 'dir');
  const source = path.join(f.cwd, 'native.jsonl');
  fs.writeFileSync(source, f.text);
  const locator = path.join(linked, 'native.jsonl');
  rejects(() => readSubagentNativeHistory(locator, { sessionId, cwd: f.cwd }), [f.root]);
});

test('real final-component symlink is rejected without reading its content', t => {
  const f = fixture(t);
  const link = path.join(f.root, 'linked.jsonl');
  try { fs.symlinkSync(f.file, link, 'file'); }
  catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) {
      t.skip('Windows file-symlink privilege unavailable; real directory junction covered separately.'); return;
    }
    throw error;
  }
  rejects(() => readSubagentNativeHistory(link, { sessionId, cwd: f.cwd }), [f.root]);
});

test('Authority records exact durable custom_message and keeps a live-only branch switch unknown', async t => {
  const f = fixture(t);
  let live = { entries: f.entries, leafId: 'aa000003' }, acknowledgements = 0;
  const scope = Object.freeze({ sessionId });
  const authority = createSubagentAuthority({ captureScope: () => scope, validateScope: value => value === scope,
    readState: async () => ({ sessionId }), readEntries: async () => live,
    readPersistedEntries: () => f.read(), resolveActivePath: activePath });
  await authority.verifyHello(sessionId);
  const receipt = { deliveryId: 'delivery-history-1', digest: digest(secret), contentDigest: digest('outbox content') };
  assert.deepEqual(await authority.reconcileDelivery(scope, sessionId, receipt, async (_, value) => {
    acknowledgements++;
    assert.equal(value.proof.sourceIdentity, f.read().identity);
    assert.equal(value.proof.leafId, 'aa000003');
    assert.equal(JSON.stringify(value).includes(f.root), false);
    assert.equal(JSON.stringify(value).includes(secret), false);
    return true;
  }), { state: 'recorded' });
  live = { entries: f.entries, leafId: 'aa000002' };
  f.target.leafId = 'aa000002'; // Caller cannot make this the durable leaf.
  assert.deepEqual(await authority.reconcileDelivery(scope, sessionId, receipt, async () => {
    acknowledgements++; return true;
  }), { state: 'unknown' });
  assert.equal(acknowledgements, 1);
});
