'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { test, after } = require('node:test');
const widget = 'a'.repeat(64);
const otherWidget = 'b'.repeat(64);
const conflict = { code: 'widget_state_conflict' };
const invalid = { code: 'widget_state_invalid' };
const quota = { code: 'widget_state_quota' };
const ready = Promise.all([import('../server/html-widget-store.js'), import('../lib/secure-files.js'),
  fs.mkdtemp(path.join(os.tmpdir(), 'pi-html-widget-store-'))]);
let sequence = 0;

async function fixture(files) {
  const [module, secure, temp] = await ready;
  const dataDir = path.join(temp, String(++sequence));
  await fs.mkdir(dataDir);
  return { ...module, secure, dataDir,
    store: module.createHtmlWidgetStore({ dataDir, ...(files ? { files } : {}) }) };
}
async function ledgerFile(dataDir) {
  const names = await fs.readdir(dataDir);
  assert.equal(names.length, 1);
  assert.match(names[0], /^[a-f0-9]{64}$/);
  const directory = path.join(dataDir, names[0]);
  const files = await fs.readdir(directory);
  assert.equal(files.length, 1);
  assert.match(files[0], /^[a-f0-9]{64}\.json$/);
  return path.join(directory, files[0]);
}
const native = (name, fn) => test(name, { skip: process.platform !== 'win32' && 'native writer requires Windows NTFS' }, fn);

// Only quota stress uses this injected public-API transport. Core persistence,
// CAS, recovery and adversarial path tests below use the actual native writer.
function memoryFiles() {
  let bytes, generation = 0, directory = false;
  const calls = [];
  const witness = name => ({ path: name, root: { type: 'dir', identity: 'root' },
    parents: name.includes('/') && directory ? [{ type: 'dir', identity: 'directory' }] : [],
    target: name === '.' ? { type: 'dir', identity: 'root' }
      : { type: bytes ? 'file' : 'missing', size: bytes?.length || 0, identity: String(generation) } });
  const files = { calls,
    async capture(_root, name) { calls.push(['capture', name]); return witness(name); },
    async read(_root, name, options) {
      calls.push(['read', name]);
      assert.equal(options.witness.target.identity, String(generation));
      return { bytes: Buffer.from(bytes), witness: witness(name), truncated: false };
    },
    async ensureDir(_root, name, options) {
      calls.push(['ensureDir', name]);assert.ok(options.rootWitness);
      directory = true;
      return { witness: { path: name, root: { type: 'dir', identity: 'root' }, parents: [],
        target: { name, type: 'dir', identity: 'directory' } } };
    },
    async write(_root, name, value, options) {
      calls.push(['write', name]);
      assert.ok(options.rootWitness);
      assert.equal(options.expected.target.identity, String(generation));
      bytes = Buffer.from(value);generation++;
    },
  };
  return files;
}

native('missing reads and empty changes are detached defaults without creating files', async () => {
  const { store, dataDir } = await fixture();
  const first = await store.read('session', widget);
  assert.deepEqual(first, { state: {}, revision: 0 });
  first.state.mutated = true;
  assert.deepEqual(await store.read('session', widget), { state: {}, revision: 0 });
  assert.deepEqual(await store.change('session', widget, '1', { expectedRevision: 0, patch: {} }),
    { state: {}, revision: 0 });
  assert.deepEqual(await fs.readdir(dataDir), []);
});

native('real writer creates, shallow merges, replaces, and preserves revisions for equal JSON', async () => {
  const { store, dataDir } = await fixture();
  const first = await store.change('session', widget, '1', { expectedRevision: 0, value: { n: 1, nested: { a: 1, b: 2 } } });
  assert.equal(first.revision, 1);first.state.n = 999;
  assert.deepEqual(await store.change('session', widget, '1', { expectedRevision: 1, patch: { nested: { b: 3 } } }),
    { state: { n: 1, nested: { b: 3 } }, revision: 2 });
  const file = await ledgerFile(dataDir), before = await fs.readFile(file);
  assert.equal((await store.change('session', widget, '1', { expectedRevision: 2, value: { nested: { b: 3 }, n: 1 } })).revision, 2);
  assert.deepEqual(await fs.readFile(file), before);
  assert.deepEqual(await store.change('session', widget, '1', { expectedRevision: 2, value: {} }), { state: {}, revision: 3 });
});

native('sessions, widgets and schema versions stay independent across restart', async () => {
  const { store, dataDir, createHtmlWidgetStore } = await fixture();
  for (const [session, id, schema, n] of [['A', widget, '1', 1], ['B', widget, '1', 2],
    ['A', otherWidget, '1', 3], ['A', widget, '2', 4]]) {
    await store.change(session, id, schema, { expectedRevision: 0, value: { n } });
  }
  const restarted = createHtmlWidgetStore({ dataDir });
  for (const [session, id, schema, n] of [['A', widget, '1', 1], ['B', widget, '1', 2],
    ['A', otherWidget, '1', 3], ['A', widget, '2', 4]]) {
    assert.deepEqual(await restarted.read(session, id, schema), { state: { n }, revision: 1 });
  }
  assert.deepEqual(await restarted.read('A', widget, '3'), { state: {}, revision: 0 });
  assert.equal((await restarted.change('A', widget, '1', { expectedRevision: 1, patch: { restarted: true } })).revision, 2);
  assert.equal((await restarted.change('A', widget, ' schema 1 ', { expectedRevision: 0, value: { printable: true } })).revision, 1);
});

native('CAS is mandatory, stale no-ops conflict, and failure leaves disk unchanged', async () => {
  const { store, dataDir } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { count: 1 } });
  const file = await ledgerFile(dataDir), before = await fs.readFile(file);
  for (const expectedRevision of [0, 2]) {
    await assert.rejects(store.change('A', widget, '1', { expectedRevision, patch: { count: 1 } }), conflict);
  }
  for (const expectedRevision of [undefined, -1, 0.5, '1', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(store.change('A', widget, '1', { expectedRevision, patch: {} }), invalid);
  }
  assert.deepEqual(await fs.readFile(file), before);
  assert.equal((await store.change('A', widget, '1', { expectedRevision: 1, patch: { count: 2 } })).revision, 2);
});

native('concurrent calls on one store produce exactly one successful CAS', async () => {
  const { store } = await fixture();
  const result = await Promise.allSettled([1, 2, 3].map(n => store.change('A', widget, '1', { expectedRevision: 0, value: { n } })));
  assert.equal(result.filter(row => row.status === 'fulfilled').length, 1);
  for (const row of result.filter(row => row.status === 'rejected')) assert.equal(row.reason.code, conflict.code);
  assert.deepEqual(await store.read('A', widget), { state: { n: 1 }, revision: 1 });
});

native('two stores preserve the original read witness and never retry a losing write', async () => {
  const { store, dataDir, secure, createHtmlWidgetStore } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } });
  let writes = 0;
  const racing = createHtmlWidgetStore({ dataDir, files: { ...secure, async write(...args) {
    writes++;
    await store.change('A', widget, '1', { expectedRevision: 1, value: { n: 2 } });
    return secure.write(...args);
  } } });
  await assert.rejects(racing.change('A', widget, '1', { expectedRevision: 1, value: { n: 3 } }), conflict);
  assert.equal(writes, 1);
  assert.deepEqual(await store.read('A', widget), { state: { n: 2 }, revision: 2 });
});

native('simultaneous native writers never both commit the same expected revision', async () => {
  const { store, dataDir, secure, createHtmlWidgetStore } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { n: 0 } });
  let arrived = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const files = { ...secure, async write(...args) {
    if (++arrived === 2) release();
    await gate;return secure.write(...args);
  } };
  const left = createHtmlWidgetStore({ dataDir, files }), right = createHtmlWidgetStore({ dataDir, files });
  const result = await Promise.allSettled([left.change('A', widget, '1', { expectedRevision: 1, value: { n: 1 } }),
    right.change('A', widget, '1', { expectedRevision: 1, value: { n: 2 } })]);
  const fulfilled = result.filter(row => row.status === 'fulfilled');
  assert.equal(fulfilled.length, 1);
  const error = result.find(row => row.status === 'rejected').reason;
  assert.equal(error.code, conflict.code, JSON.stringify(error.detail));
  assert.deepEqual(await store.read('A', widget), fulfilled[0].value);
});

native('first publication cannot overwrite a file created after its missing-file capture', async () => {
  const { store, dataDir, secure, createHtmlWidgetStore } = await fixture();
  let writes = 0;
  const racing = createHtmlWidgetStore({ dataDir, files: { ...secure, async write(...args) {
    writes++;
    await store.change('A', widget, '1', { expectedRevision: 0, value: { winner: true } });
    return secure.write(...args);
  } } });
  await assert.rejects(racing.change('A', widget, '1', { expectedRevision: 0, value: { loser: true } }), conflict);
  assert.equal(writes, 1);
  assert.deepEqual(await store.read('A', widget), { state: { winner: true }, revision: 1 });
});

native('a racing initial directory creation reports conflict without retry or overwrite', async () => {
  const { store, dataDir, secure, createHtmlWidgetStore } = await fixture();
  let ensures = 0;
  const racing = createHtmlWidgetStore({ dataDir, files: { ...secure, async ensureDir(...args) {
    ensures++;
    await store.change('A', widget, '1', { expectedRevision: 0, value: { winner: true } });
    return secure.ensureDir(...args);
  } } });
  await assert.rejects(racing.change('A', widget, '1', { expectedRevision: 0, value: { loser: true } }), conflict);
  assert.equal(ensures, 1);
  assert.deepEqual(await store.read('A', widget), { state: { winner: true }, revision: 1 });
});

native('another process can win between read and write without being overwritten', async () => {
  const { store, dataDir, secure, createHtmlWidgetStore } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { owner: 'initial' } });
  let writes = 0;
  const racing = createHtmlWidgetStore({ dataDir, files: { ...secure, async write(...args) {
    writes++;
    const script = `import {createHtmlWidgetStore} from ${JSON.stringify(pathToFileURL(path.resolve(__dirname, '../server/html-widget-store.js')).href)};
      import {closeNativeFiles} from ${JSON.stringify(pathToFileURL(path.resolve(__dirname, '../lib/secure-files.js')).href)};
      try { await createHtmlWidgetStore({dataDir:process.argv[1]}).change('A','a'.repeat(64),'1',
        {expectedRevision:1,value:{owner:'child'}}); } finally { await closeNativeFiles(); }`;
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', script, dataDir],
        { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';child.stderr.on('data', bytes => { stderr += bytes; });
      child.once('error', reject);child.once('exit', code => code === 0 ? resolve() : reject(new Error(stderr || `child exit ${code}`)));
    });
    return secure.write(...args);
  } } });
  await assert.rejects(racing.change('A', widget, '1', { expectedRevision: 1, value: { owner: 'parent' } }), conflict);
  assert.equal(writes, 1);
  assert.deepEqual(await store.read('A', widget), { state: { owner: 'child' }, revision: 2 });
});

test('identities and updates are bounded and validated before transport access', async () => {
  const files = memoryFiles(), { store } = await fixture(files);
  for (const args of [['', widget, '1'], ['a'.repeat(513), widget, '1'], ['x\0y', widget, '1'],
    ['A', 'A'.repeat(64), '1'], ['A', 'a'.repeat(63), '1'], ['A', widget + '\n', '1'], ['A', '../bad', '1'],
    ['A', widget, ''], ['A', widget, 'x'.repeat(65)], ['A', widget, 'x\ny'], ['A', widget, '1\n']]) {
    await assert.rejects(store.read(...args), invalid);
  }
  for (const update of [{ patch: {} }, { expectedRevision: 0 }, { expectedRevision: 0, patch: {}, value: {} },
    { expectedRevision: 0, value: [] }, { expectedRevision: 0, patch: null }, { expectedRevision: 0, value: {}, extra: true }]) {
    await assert.rejects(store.change('A', widget, '1', update), invalid);
  }
  assert.deepEqual(files.calls, []);
});

test('JSON validation rejects prototype keys, nonfinite values, cycles, getters and lossy values', async () => {
  const files = memoryFiles(), { store } = await fixture(files);
  let called = 0;
  const accessor = {};Object.defineProperty(accessor, 'x', { enumerable: true, get() { called++;return 1; } });
  const cycle = {};cycle.self = cycle;
  const hidden = {};Object.defineProperty(hidden, 'x', { value: 1 });
  const symbol = { [Symbol('key')]: 1 };
  const updateGetter = { expectedRevision: 0 };Object.defineProperty(updateGetter, 'value', { enumerable: true, get() { called++;return {}; } });
  for (const value of [JSON.parse('{"nested":{"__proto__":{"pwned":true}}}'),
    { nested: [{ constructor: 1 }] }, { nested: { prototype: 1 } }, { n: Infinity }, { n: -Infinity }, { n: NaN },
    { n: undefined }, { n: 1n }, { n() {} }, { n: Symbol('value') }, { n: new Date() },
    { n: new Map() }, { n: new Array(2) }, cycle, accessor, hidden, symbol, Object.create({ inherited: true })]) {
    await assert.rejects(store.change('A', widget, '1', { expectedRevision: 0, value }), invalid);
  }
  await assert.rejects(store.change('A', widget, '1', updateGetter), invalid);
  assert.equal(called, 0);assert.deepEqual(files.calls, []);
});

test('depth and UTF8 budgets include JSON syntax, keys, escapes and merged results', async () => {
  const files = memoryFiles(), { store, HTML_WIDGET_STORE_LIMITS: limits } = await fixture(files);
  let deep = {};for (let n = 0; n <= limits.depth; n++) deep = { nested: deep };
  await assert.rejects(store.change('A', widget, '1', { expectedRevision: 0, value: deep }), invalid);
  for (const value of [{ text: '界'.repeat(22000) }, { text: '\0'.repeat(11000) }, { ['k'.repeat(limits.stateBytes)]: 1 }]) {
    await assert.rejects(store.change('A', widget, '1', { expectedRevision: 0, value }), quota);
  }
  const exact = { text: 'a'.repeat(limits.stateBytes - Buffer.byteLength(JSON.stringify({ text: '' }))) };
  assert.equal(Buffer.byteLength(JSON.stringify(exact)), limits.stateBytes);
  await store.change('A', widget, '1', { expectedRevision: 0, value: exact });
  const writes = files.calls.filter(([op]) => op === 'write').length;
  await assert.rejects(store.change('A', widget, '1', { expectedRevision: 1, patch: { extra: true } }), quota);
  assert.equal(files.calls.filter(([op]) => op === 'write').length, writes);
  assert.deepEqual(await store.read('A', widget), { state: exact, revision: 1 });
});

native('input snapshot is detached before the first await', async () => {
  const { store } = await fixture();
  const value = { nested: { n: 1 }, list: [true, null, '中文'] };
  const pending = store.change('A', widget, '1', { expectedRevision: 0, value });
  value.nested.n = 2;value.list.push('later');
  assert.deepEqual(await pending, { state: { nested: { n: 1 }, list: [true, null, '中文'] }, revision: 1 });
});

native('only server hashes become paths even for opaque punctuation and traversal-like session IDs', async () => {
  const { store, dataDir } = await fixture();
  const sessionId = '../../outside/C:\private\sentinel';
  await store.change(sessionId, widget, '../schema:1', { expectedRevision: 0, value: { safe: true } });
  const file = await ledgerFile(dataDir), text = await fs.readFile(file, 'utf8');
  assert.equal(text.includes(sessionId), false);assert.equal(text.includes(widget), false);
  assert.equal(text.includes('../schema:1'), false);
  assert.deepEqual(await store.read(sessionId, widget, '../schema:1'), { state: { safe: true }, revision: 1 });
});

native('validation failures on existing data do not change any stored bytes', async () => {
  const { store, dataDir } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { retained: true } });
  const file = await ledgerFile(dataDir), before = await fs.readFile(file);
  await assert.rejects(store.change('A', widget, '1', { expectedRevision: 1, patch: { nested: { prototype: 2 } } }), invalid);
  await assert.rejects(store.change('A', widget, '1', { expectedRevision: 1, value: { large: 'x'.repeat(65536) } }), quota);
  assert.deepEqual(await fs.readFile(file), before);
});

native('native read and write errors propagate, including unknown commit status, without retries', async () => {
  const { store, secure, dataDir, createHtmlWidgetStore } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { retained: true } });
  const file = await ledgerFile(dataDir), before = await fs.readFile(file);
  for (const method of ['read', 'write']) {
    const error = Object.assign(new Error('injected'), { code: method === 'write' ? 'secure_files_commit_unknown' : 'EACCES' });
    let calls = 0;
    const failing = createHtmlWidgetStore({ dataDir, files: { ...secure, async [method]() { calls++;throw error; } } });
    await assert.rejects(failing.change('A', widget, '1', { expectedRevision: 1, patch: { rejected: true } }), actual => actual === error);
    assert.equal(calls, 1);assert.deepEqual(await fs.readFile(file), before);
  }
});

native('an unknown response after publication stays an error and restart recovers the committed revision', async () => {
  const { store, secure, dataDir, createHtmlWidgetStore } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } });
  const error = Object.assign(new Error('lost response'), { code: 'secure_files_commit_unknown', commitState: 'unknown' });
  let writes = 0;
  const uncertain = createHtmlWidgetStore({ dataDir, files: { ...secure, async write(...args) {
    writes++;await secure.write(...args);throw error;
  } } });
  await assert.rejects(uncertain.change('A', widget, '1', { expectedRevision: 1, value: { n: 2 } }), actual => actual === error);
  assert.equal(writes, 1);
  assert.deepEqual(await uncertain.read('A', widget), { state: { n: 2 }, revision: 2 });
  assert.deepEqual(await createHtmlWidgetStore({ dataDir }).read('A', widget), { state: { n: 2 }, revision: 2 });
});

test('native conflict mapping preserves causes and leaves other errors untouched', async () => {
  const transport = memoryFiles();
  const { dataDir, createHtmlWidgetStore } = await fixture(transport);
  const errors = [
    Object.assign(new Error('stale'), { code: 'secure_files_stale' }),
    Object.assign(new Error('sharing'), { code: 'secure_files_refused', detail: { stage: 'relative_open', status: 'c0000043' } }),
    Object.assign(new Error('transaction'), { code: 'secure_files_refused', detail: { stage: 'relative_open', status: 'c0190001' } }),
  ];
  for (const error of errors) {
    let calls = 0;
    const store = createHtmlWidgetStore({ dataDir, files: { ...transport, async write() { calls++;throw error; } } });
    await assert.rejects(store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } }),
      actual => actual.code === conflict.code && actual.cause === error);
    assert.equal(calls, 1);
  }
  for (const error of [
    Object.assign(new Error('denied'), { code: 'secure_files_refused', detail: { stage: 'relative_open', status: 'c0000022' } }),
    Object.assign(new Error('unknown'), { code: 'secure_files_commit_unknown', detail: { status: 'c0190001' } }),
  ]) {
    const store = createHtmlWidgetStore({ dataDir, files: { ...transport, async write() { throw error; } } });
    await assert.rejects(store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } }), actual => actual === error);
  }
});

native('partial reads are rejected before a writer is called', async () => {
  const { store, secure, dataDir, createHtmlWidgetStore } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } });
  let writes = 0;
  const failing = createHtmlWidgetStore({ dataDir, files: { ...secure,
    async read(...args) { const result = await secure.read(...args);return { ...result, bytes: result.bytes.subarray(1) }; },
    async write() { writes++; },
  } });
  await assert.rejects(failing.change('A', widget, '1', { expectedRevision: 1, patch: { n: 2 } }), { code: 'widget_state_storage_corrupt' });
  assert.equal(writes, 0);
});

native('corrupt or oversized existing files fail closed without resetting state', async () => {
  const { store, dataDir, createHtmlWidgetStore, HTML_WIDGET_STORE_LIMITS: limits } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } });
  const file = await ledgerFile(dataDir);
  for (const bad of [Buffer.from('{broken'), Buffer.from('{"version":1,"entries":[],"entries":[]}\n'),
    Buffer.from([0xff, 0xfe]), Buffer.alloc(limits.totalBytes + 1, 0x20)]) {
    await fs.writeFile(file, bad);
    const restarted = createHtmlWidgetStore({ dataDir });
    await assert.rejects(restarted.read('A', widget), { code: 'widget_state_storage_corrupt' });
    await assert.rejects(restarted.change('A', widget, '1', { expectedRevision: 0, patch: { n: 2 } }), { code: 'widget_state_storage_corrupt' });
    assert.deepEqual(await fs.readFile(file), bad);
  }
});

test('per-session and total record quotas survive new store instances without evicting data', async () => {
  const files = memoryFiles(), { store, dataDir, createHtmlWidgetStore, HTML_WIDGET_STORE_LIMITS: limits } = await fixture(files);
  for (let session = 0; session < limits.totalCount / limits.sessionCount; session++) {
    for (let schema = 0; schema < limits.sessionCount; schema++) {
      await store.change(String(session), widget, String(schema), { expectedRevision: 0, value: { n: schema } });
    }
    await assert.rejects(store.change(String(session), otherWidget, '1', { expectedRevision: 0, value: { n: 1 } }), quota);
  }
  const restarted = createHtmlWidgetStore({ dataDir, files });
  const writes = files.calls.filter(([op]) => op === 'write').length;
  await assert.rejects(restarted.change('new-session', widget, '1', { expectedRevision: 0, value: { n: 1 } }), quota);
  assert.equal(files.calls.filter(([op]) => op === 'write').length, writes);
  assert.deepEqual(await restarted.read('0', widget, '0'), { state: { n: 0 }, revision: 1 });
  assert.equal((await restarted.change('0', widget, '0', { expectedRevision: 1, patch: { n: -1 } })).revision, 2);
});

native('real writer enforces the session cap and CAS prevents racing quota admission', async () => {
  const { store, dataDir, secure, createHtmlWidgetStore, HTML_WIDGET_STORE_LIMITS: limits } = await fixture();
  for (let schema = 0; schema < limits.sessionCount - 1; schema++) {
    await store.change('A', widget, String(schema), { expectedRevision: 0, value: { n: schema } });
  }
  let writes = 0;
  const racing = createHtmlWidgetStore({ dataDir, files: { ...secure, async write(...args) {
    writes++;
    await store.change('A', otherWidget, 'winner', { expectedRevision: 0, value: { n: 'winner' } });
    return secure.write(...args);
  } } });
  await assert.rejects(racing.change('A', otherWidget, 'loser', { expectedRevision: 0, value: { n: 'loser' } }), conflict);
  assert.equal(writes, 1);
  const file = await ledgerFile(dataDir), before = await fs.readFile(file);
  const restarted = createHtmlWidgetStore({ dataDir });
  await assert.rejects(restarted.change('A', otherWidget, 'overflow', { expectedRevision: 0, value: { n: 1 } }), quota);
  assert.deepEqual(await fs.readFile(file), before);
  assert.deepEqual(await restarted.read('A', widget, '0'), { state: { n: 0 }, revision: 1 });
  assert.deepEqual(await restarted.read('A', otherWidget, 'winner'), { state: { n: 'winner' }, revision: 1 });
  assert.deepEqual(await restarted.read('A', otherWidget, 'loser'), { state: {}, revision: 0 });
});

test('session and total byte quotas reject overflow while preserving earlier data', async () => {
  const files = memoryFiles(), { store, dataDir, createHtmlWidgetStore } = await fixture(files);
  const state = { text: 'x'.repeat(65000) };
  for (let session = 0; session < 4; session++) {
    for (let schema = 0; schema < 16; schema++) {
      await store.change(String(session), widget, String(schema), { expectedRevision: 0, value: state });
    }
  }
  const restarted = createHtmlWidgetStore({ dataDir, files });
  const writes = files.calls.filter(([op]) => op === 'write').length;
  await assert.rejects(restarted.change('0', widget, 'overflow', { expectedRevision: 0, value: state }), quota);
  await assert.rejects(restarted.change('new-session', widget, 'overflow', { expectedRevision: 0, value: state }), quota);
  assert.equal(files.calls.filter(([op]) => op === 'write').length, writes);
  assert.deepEqual(await restarted.read('0', widget, '0'), { state, revision: 1 });
});

native('missing dataDir is never created by the store', async () => {
  const { dataDir, createHtmlWidgetStore } = await fixture();
  const absent = path.join(dataDir, 'absent'), store = createHtmlWidgetStore({ dataDir: absent });
  await assert.rejects(store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } }));
  await assert.rejects(fs.stat(absent), { code: 'ENOENT' });
});

native('root replacement and a file hardlink are refused by the native boundary', async () => {
  const { store, dataDir, createHtmlWidgetStore } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } });
  const file = await ledgerFile(dataDir);
  await fs.link(file, path.join(dataDir, 'hardlink'));
  const before = await fs.readFile(file);
  await assert.rejects(store.change('A', widget, '1', { expectedRevision: 1, patch: { n: 2 } }));
  assert.deepEqual(await fs.readFile(file), before);
  await fs.unlink(path.join(dataDir, 'hardlink'));
  await fs.rename(dataDir, dataDir + '-parked');await fs.mkdir(dataDir);
  await assert.rejects(store.change('A', widget, '1', { expectedRevision: 1, patch: { n: 2 } }));
  assert.deepEqual(await fs.readdir(dataDir), []);
  assert.deepEqual(await createHtmlWidgetStore({ dataDir: dataDir + '-parked' }).read('A', widget), { state: { n: 1 }, revision: 1 });
});

native('a parent directory replaced after the read cannot acquire the old write authorization', async () => {
  const { store, secure, dataDir, createHtmlWidgetStore } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } });
  const file = await ledgerFile(dataDir), directory = path.dirname(file), before = await fs.readFile(file);
  let writes = 0;
  const racing = createHtmlWidgetStore({ dataDir, files: { ...secure, async write(...args) {
    writes++;await fs.rename(directory, directory + '-parked');await fs.mkdir(directory);
    await fs.writeFile(file, before);
    return secure.write(...args);
  } } });
  await assert.rejects(racing.change('A', widget, '1', { expectedRevision: 1, patch: { n: 2 } }), conflict);
  assert.equal(writes, 1);
  assert.deepEqual(await fs.readFile(file), before);
  assert.deepEqual(await fs.readFile(path.join(directory + '-parked', path.basename(file))), before);
});

native('a junction at the storage directory cannot redirect writes outside the authorized root', async () => {
  const { store, dataDir } = await fixture();
  await store.change('A', widget, '1', { expectedRevision: 0, value: { n: 1 } });
  const file = await ledgerFile(dataDir), directory = path.dirname(file);
  const external = (await fixture()).dataDir, outsideFile = path.join(external, path.basename(file));
  const sentinel = Buffer.from('external fixture must remain untouched');
  await fs.writeFile(outsideFile, sentinel);
  await fs.rename(directory, directory + '-parked');
  await fs.symlink(external, directory, 'junction');
  await assert.rejects(store.read('A', widget));
  await assert.rejects(store.change('A', widget, '1', { expectedRevision: 1, patch: { n: 2 } }));
  assert.deepEqual(await fs.readFile(outsideFile), sentinel);
});

test('the pending-operation budget rejects excess calls and releases capacity after settlement', async () => {
  const files = memoryFiles(), capture = files.capture;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  files.capture = async (...args) => { await gate;return capture(...args); };
  const { store, HTML_WIDGET_STORE_LIMITS: limits } = await fixture(files);
  const pending = Array.from({ length: limits.queued }, () => store.read('A', widget));
  await assert.rejects(store.read('A', widget), { code: 'widget_state_busy' });
  release();
  await Promise.all(pending);
  assert.deepEqual(await store.read('A', widget), { state: {}, revision: 0 });
});

after(async () => {
  const [, secure, temp] = await ready;
  await secure.closeNativeFiles();
  const resolved = path.resolve(temp);
  assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
  assert.ok(path.basename(resolved).startsWith('pi-html-widget-store-'));
  await fs.rm(resolved, { recursive: true, force: true });
});
