'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { deflateSync } = require('node:zlib');
const { testTemp } = require('./fixtures/test-temp.cjs');

async function world() {
  const { createAgentMaterial } = await import('../server/agent-material/index.js');
  const parent = testTemp('pi-agent-material-');
  const cwd = path.join(parent, 'project');
  fs.mkdirSync(cwd);
  const file = name => path.join(cwd, name);
  function put(name, text) {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), text);
  }
  return { parent, cwd, file, put, ...createAgentMaterial({ cwd }) };
}

// Assemble local loose objects and a private fixture index without git commit,
// signing, user config, network or a repository hook. Git itself reads the bytes.
async function repo() {
  const w = await world();
  const { runGit } = await import('../lib/git.js');
  const { put, cwd, file } = w;
  function object(type, body) {
    const bytes = Buffer.concat([Buffer.from(type + ' ' + Buffer.byteLength(body) + '\0'), Buffer.from(body)]);
    const oid = createHash('sha1').update(bytes).digest('hex');
    put('.git/objects/' + oid.slice(0, 2) + '/' + oid.slice(2), deflateSync(bytes));
    return oid;
  }
  function tree(items) {
    const entries = [];
    for (const name of Object.keys(items).sort()) {
      const value = items[name];
      const mode = value.mode || '100644';
      const oid = mode === '40000' ? tree(value.files) : object('blob', value.text ?? value);
      entries.push(Buffer.from(mode + ' ' + name + '\0'), Buffer.from(oid, 'hex'));
    }
    return object('tree', Buffer.concat(entries));
  }
  const files = { 'review.md': 'before\n', 'delete.md': 'removed\n', 'private.md': 'password=hidden-value\n',
    'else.md': 'unselected-old', 'SPEC.md': '# Old\nSelected old spec\nPrivate unselected line\n',
    'linked': { mode: '120000', text: 'else.md' }, 'binary': Buffer.from([0, 1]),
    specs: { mode: '40000', files: { '例子.md': '# 标题\n旧内容\n' } } };
  const treeId = tree(files);
  const author = 'Fixture <local@example.invalid> 1700000000 +0000';
  const commit = message => object('commit', 'tree ' + treeId + '\nauthor ' + author + '\ncommitter ' + author + '\n\n' + message + '\n');
  const head = commit('Review fixture');
  put('.git/HEAD', 'ref: refs/heads/main\n');
  put('.git/refs/heads/main', head + '\n');
  put('.git/config', '[core]\nrepositoryformatversion = 0\nbare = false\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: file('no-config'), GIT_ALLOW_PROTOCOL: '' });
  async function stage(body = 'staged\n') {
    const oid = tree({ ...files, 'review.md': body });
    const result = await runGit(cwd, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'read-tree', oid], { env });
    assert(result.ok, 'fixture index setup');
  }
  await stage();
  put('review.md', 'working\n');
  put('new.txt', '新文件');
  put('else.md', 'unselected-new');
  put('private.md', 'safe now');
  put('SPEC.md', 'changed');
  put('.gitignore', 'ignored.txt\n');
  put('ignored.txt', 'not for review');
  return { ...w, head, stage, commit };
}

test('exact Specs lines, fixed selection, stable digest, no ambient text, verify rebuilds', async () => {
  const w = await world();
  w.put('SPEC.md', 'unselected one\r\nline 2\r\nline 3\r\nunselected four');
  w.put('specs/文档.markdown', '# Intro\nsecond');
  w.put('src/a.txt', 'hello\n');
  const selection = { files: ['src/a.txt'], sections: [
    { path: 'SPEC.md', startLine: 2, endLine: 3 }, { path: 'specs/文档.markdown', startLine: 2, endLine: 2 },
  ] };
  const result = await w.preview(selection);
  assert.equal(result.included.length, 3);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.excluded, []);
  assert.match(result.text, /line 2\r\nline 3\r\n/);
  assert.match(result.text, /second/);
  assert.doesNotMatch(result.text, /unselected|Intro/);
  assert.equal(result.text.includes(w.cwd), false);
  assert.deepEqual(await w.verify(selection, result.digest), result);
  const other = await world();
  for (const name of ['SPEC.md', 'specs/文档.markdown', 'src/a.txt']) other.put(name, fs.readFileSync(w.file(name)));
  await assert.rejects(other.verify(selection, result.digest), { code: 'material_changed' });
  w.put('src/a.txt', 'changed\n');
  await assert.rejects(w.verify(selection, result.digest), { code: 'material_changed' });
});

test('reject selection injection and invalid Specs ranges, never accept client preview text', async () => {
  const w = await world();
  w.put('SPEC.md', 'A\nB\n');
  const section = { path: 'SPEC.md', startLine: 1, endLine: 1 };
  for (const bad of [{}, { files: 'file' }, { files: ['a', 'A'] }, { files: Array(25).fill('a') },
    { sections: [{ ...section, text: 'forged' }] }, { sections: [section, section] },
    { files: ['SPEC.md'], sections: [section] }, { patch: true }, { files: ['a'], patch: 'yes' },
    { files: ['a'], cwd: w.parent }, { files: ['a'], text: 'forged' }, { sections: [{ ...section, startLine: 0 }] }]) {
    await assert.rejects(w.preview(bad), { code: 'invalid_selection' });
  }
  for (const commit of ['HEAD~1', '--all', 'refs/heads/main', 'abc', 'HEAD:SPEC.md']) {
    await assert.rejects(w.preview({ commit }), { code: 'invalid_commit' });
  }
  const r = await w.preview({ sections: [{ ...section, path: 'README.md' }, { ...section, endLine: 3 }] });
  assert.deepEqual(r.excluded.map(x => x.reason), ['not_spec', 'section_range']);
  assert.equal(r.text, '');
  await assert.rejects(w.verify({ files: ['SPEC.md'] }, 'invalid'), { code: 'invalid_digest' });
  await assert.rejects(w.preview({ files: ['SPEC.md'], patch: true }), { code: 'git_unavailable' });
});

test('private paths, sibling escapes, aliases, URLs, binary, invalid UTF-8 and secret values never appear in projection', async () => {
  const w = await world();
  const files = ['../a', 'C:/a', '/a', 'a\\b', 'nul.txt', 'file:stream', 'x/.git/config', '.env.production',
    '.ssh/id_rsa', '.pi/settings.json', '.npmrc', 'auth.json', 'auth.pem', 'secrets.yml', 'node_modules/x',
    'credentials.json', 'docs/a~1.txt', 'https://example.invalid', 'binary.txt', 'bad.txt', 'secret-in-text.md', 'raw.md'];
  w.put('binary.txt', Buffer.from([65, 0, 66]));
  w.put('bad.txt', Buffer.from([0xff]));
  w.put('secret-in-text.md', 'private');
  w.put('raw.md', 'apiKey: "sk-fixture-value"');
  const r = await w.preview({ files });
  assert.equal(r.text, '');
  assert.equal(r.excluded.length, files.length);
  assert(!JSON.stringify(r).includes('sk-fixture'));
  assert(!JSON.stringify(r).includes('.env'));
  assert.equal(r.excluded.filter(x => x.reason === 'binary').length, 2);
  await assert.rejects(w.verify({ files }, r.digest), { code: 'material_incomplete' });
  for (const value of ['Bearer example-token', '-----BEGIN RSA PRIVATE KEY-----', 'github_pat_test', 'sk-testfixture',
    'https://user:pass@example.invalid', 'AWS_SECRET_ACCESS_KEY=do-not-copy', '{"password":"value"}']) {
    w.put('example.md', value);
    const blocked = await w.preview({ files: ['example.md'] });
    assert.equal(blocked.excluded[0]?.reason, 'secret');
    assert.equal(blocked.text, '');
  }
});

test('directory link, hard link, nested repo and missing path are excluded without exposing contents', async () => {
  const w = await world();
  w.put('other/file', 'outside-selection');
  fs.symlinkSync(w.file('other'), w.file('alias'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.linkSync(w.file('other/file'), w.file('hard'));
  w.put('nested/.git', 'gitdir: bad');
  w.put('nested/file', 'private');
  const r = await w.preview({ files: ['alias/file', 'hard', 'nested/file', 'missing'] });
  assert.equal(r.text, '');
  assert.deepEqual(r.excluded.map(x => x.reason), ['link', 'link', 'unsafe_path', 'missing']);
});

test('bytes are bounded without returning partial UTF-8 or silently dropping requested files', async () => {
  const w = await world();
  w.put('big.md', Buffer.alloc(262145, 65));
  w.put('a.md', '中'.repeat(50000));
  w.put('b.md', '文'.repeat(50000));
  const selection = { files: ['big.md', 'a.md', 'b.md'] };
  const result = await w.preview(selection);
  assert(result.truncated);
  assert.deepEqual(result.excluded.map(x => x.index), [0, 2]);
  assert.deepEqual(result.included.map(x => x.path), ['a.md']);
  assert(Buffer.byteLength(result.text) <= 262144);
  await assert.rejects(w.verify(selection, result.digest), { code: 'material_incomplete' });
});

test('commit snapshot and commit-only preview are bounded; no other files, author data or current bytes', async () => {
  const w = await repo();
  const selection = { commit: w.head, files: ['review.md'], sections: [{ path: 'specs/例子.md', startLine: 2, endLine: 2 }] };
  const r = await w.preview(selection);
  assert.deepEqual(r.excluded, []);
  assert.match(r.text, /Review fixture/);
  assert.match(r.text, /before/);
  assert.match(r.text, /旧内容/);
  assert.doesNotMatch(r.text, /working|staged|unselected|local@example|标题/);
  assert.deepEqual(await w.verify(selection, r.digest), r);
  assert.equal((await w.preview({ commit: 'HEAD' })).included.length, 1);
  const bad = await w.preview({ commit: w.commit('token=do-not-transfer') });
  assert.equal(bad.text, '');
  assert.equal(bad.excluded[0].reason, 'secret');
  const blocked = await w.preview({ commit: w.head, files: ['linked', 'binary', 'private.md'] });
  assert.deepEqual(blocked.excluded.map(x => x.reason), ['link', 'binary', 'secret']);
});

test('selected patch distinguishes staged, working, untracked and deletion, verifies HEAD and index, no helper execution', async () => {
  const w = await repo();
  w.put('.gitattributes', '*.md filter=deny diff=deny\n');
  fs.appendFileSync(w.file('.git/config'), '[filter "deny"]\nclean = echo touched > invoked\n[diff "deny"]\ntextconv = echo touched > invoked\n[core]\nfsmonitor = echo touched > invoked\n');
  const selection = { files: ['review.md', 'new.txt', 'delete.md'], patch: true };
  const index = fs.readFileSync(w.file('.git/index'));
  const result = await w.preview(selection);
  assert.deepEqual(result.excluded, []);
  assert.deepEqual(result.included.filter(x => x.kind === 'patch').map(x => x.version), ['staged', 'working', 'untracked', 'working']);
  assert.match(result.text, /-before\n\+staged\n/);
  assert.match(result.text, /-staged\n\+working\n/);
  assert.match(result.text, /deleted file mode/);
  assert.match(result.text, /\+新文件\n\\ No newline at end of file/);
  assert.doesNotMatch(result.text, /unselected|hidden-value/);
  assert.equal(fs.existsSync(w.file('invoked')), false);
  assert.deepEqual(fs.readFileSync(w.file('.git/index')), index);
  assert.deepEqual(await w.verify(selection, result.digest), result);
  await w.stage('different\n');
  await assert.rejects(w.verify(selection, result.digest), { code: 'material_changed' });
  const updated = await w.preview(selection);
  w.put('.git/refs/heads/main', w.commit('new HEAD') + '\n');
  await assert.rejects(w.verify(selection, updated.digest), { code: 'material_changed' });
});

test('ignored files, secrets removed by a patch, missing objects and invalid repository pointers fail closed', async () => {
  const w = await repo();
  const selection = { files: ['ignored.txt', 'private.md'], patch: true };
  const r = await w.preview(selection);
  assert.equal(r.text, '');
  assert.deepEqual(r.excluded.map(x => x.reason), ['ignored', 'secret']);
  await assert.rejects(w.preview({ commit: '0'.repeat(40) }), { code: 'git_unavailable' });
  w.put('.git/objects/info/alternates', 'external\n');
  await assert.rejects(w.preview(selection), { code: 'git_scope' });
  const other = await world();
  other.put('.git', 'gitdir: //other-host/test');
  await assert.rejects(other.preview(selection), { code: 'git_scope' });
});

test('faults during checked reads and workspace replacement never deliver stale content', async t => {
  const w = await world();
  const selection = { files: ['doc.md'] };
  w.put('doc.md', 'same');
  const result = await w.preview(selection);
  const open = fs.promises.open;
  const hook = t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args);
    if (args[0] === w.file('doc.md')) w.put('doc.md', 'changed-longer');
    return handle;
  });
  await assert.rejects(w.preview(selection), { code: 'material_changed' });
  hook.mock.restore();
  fs.renameSync(w.cwd, path.join(w.parent, 'old'));
  w.put('doc.md', 'same');
  await assert.rejects(w.verify(selection, result.digest), { code: 'workspace_changed' });
});

test('linked worktree requires reciprocal registration and uses its own staged bytes', async () => {
  const w = await repo();
  const { createAgentMaterial } = await import('../server/agent-material/index.js');
  const cwd = path.join(w.parent, 'linked');
  const admin = w.file('.git/worktrees/linked');
  const marker = path.join(cwd, '.git');
  fs.mkdirSync(cwd);
  fs.writeFileSync(marker, 'gitdir: ' + admin.replaceAll('\\', '/') + '\n');
  w.put('.git/worktrees/linked/gitdir', marker.replaceAll('\\', '/') + '\n');
  w.put('.git/worktrees/linked/commondir', '../..\n');
  w.put('.git/worktrees/linked/HEAD', w.head + '\n');
  fs.copyFileSync(w.file('.git/index'), path.join(admin, 'index'));
  fs.writeFileSync(path.join(cwd, 'review.md'), 'linked workspace\n');
  await w.stage('primary only\n');
  const material = createAgentMaterial({ cwd });
  const selection = { files: ['review.md'], commit: 'HEAD', patch: true };
  const r = await material.preview(selection);
  assert.deepEqual(r.excluded, []);
  assert.match(r.text, /-before\n\+staged/);
  assert.match(r.text, /-staged\n\+linked workspace/);
  assert.doesNotMatch(r.text, /primary only/);
  w.put('.git/worktrees/linked/gitdir', w.file('.git') + '\n');
  await assert.rejects(material.verify(selection, r.digest), { code: 'git_scope' });
});

test('missing Git blob, repository include and configuration drift fail without leaking stderr or object contents', async () => {
  const w = await repo();
  const selection = { commit: 'HEAD', files: ['review.md'] };
  const r = await w.preview(selection);
  const config = fs.readFileSync(w.file('.git/config'));
  fs.appendFileSync(w.file('.git/config'), '[include]\npath = ../not-authorized\n');
  await assert.rejects(w.verify(selection, r.digest), { code: 'git_scope' });
  w.put('.git/config', config);
  const oid = createHash('sha1').update('blob 7\0before\n').digest('hex');
  fs.unlinkSync(w.file('.git/objects/' + oid.slice(0, 2) + '/' + oid.slice(2)));
  const missing = await w.preview(selection);
  assert.equal(missing.excluded[0].reason, 'git_unavailable');
  assert(!JSON.stringify(missing).includes(oid));
  await assert.rejects(w.verify(selection, r.digest), { code: 'material_changed' });
});

test('selected file and Specs fingerprints bind the full source and file identity, not just visible lines', async () => {
  const w = await world();
  const selection = { sections: [{ path: 'SPEC.md', startLine: 2, endLine: 2 }] };
  w.put('SPEC.md', 'old\nunchanged\n');
  const r = await w.preview(selection);
  w.put('SPEC.md', 'new\nunchanged\n');
  assert.equal((await w.preview(selection)).text, r.text);
  await assert.rejects(w.verify(selection, r.digest), { code: 'material_changed' });
  const newer = await w.preview(selection);
  fs.renameSync(w.file('SPEC.md'), w.file('prior.md'));
  w.put('SPEC.md', 'new\nunchanged\n');
  await assert.rejects(w.verify(selection, newer.digest), { code: 'material_changed' });
});

test('exception and short read from an opened file return a closed exclusion and release the handle', async t => {
  const w = await world();
  w.put('data.md', 'review');
  const open = fs.promises.open;
  let closed = 0;
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args);
    if (args[0] !== w.file('data.md')) return handle;
    const close = handle.close.bind(handle);
    handle.close = async () => { closed++; return close(); };
    handle.read = async () => {
      if (!closed) throw Error('private-diagnostics');
      return { bytesRead: 0 };
    };
    return handle;
  });
  for (let i = 0; i < 2; i++) {
    const r = await w.preview({ files: ['data.md'] });
    assert.equal(r.text, '');
    assert.deepEqual(r.excluded, [{ index: 0, kind: 'file', reason: 'material_unavailable' }]);
    assert.equal(closed, i + 1);
  }
});

test('typed excerpts are scoped and screened and cannot stand in for files', async () => {
  const a = await world(), b = await world();
  const selection = { note: 'First line\n第二行' };
  const snapshot = await a.preview(selection);
  assert.equal(snapshot.included[0].kind, 'note');
  assert.equal(snapshot.included[0].bytes, Buffer.byteLength(selection.note));
  assert.deepEqual(await a.verify(selection, snapshot.digest), snapshot);
  await assert.rejects(b.verify(selection, snapshot.digest), { code: 'material_changed' });
  await assert.rejects(a.verify({ note: 'edited' }, snapshot.digest), { code: 'material_changed' });
  await assert.rejects(a.preview({ note: 'Bearer example-token' }), { code: 'secret' });
  for (const data of [{ ...selection, files: ['a'] }, { ...selection, text: 'forged' }, { note: ' ' }, { note: 'a'.repeat(32001) }]) {
    await assert.rejects(a.preview(data), { code: 'invalid_selection' });
  }
});
