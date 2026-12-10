'use strict';
// Real Git and NTFS fixtures. Every source and sentinel is below this TEMP root.
const { assert, fs, os, path, fixture, inside, snapshot: snapshotBytes } = require('./audit-p0/support.cjs');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

(async () => {
  const { gitRestore, restoreAllGit } = await import('../lib/git.js');
  const { root } = fixture('P1-Git');
  let passed = 0, failed = 0;
  const isolatedGitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'empty.config') };
  const git = (cwd, args) => cp.execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8', windowsHide: true, env: isolatedGitEnv,
  });
  const gitResult = (cwd, args) => cp.spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8', windowsHide: true, env: isolatedGitEnv,
  });
  fs.writeFileSync(path.join(root, 'empty.config'), '');
  function repo(name, format = 'sha1') {
    const at = path.join(root, name); fs.mkdirSync(at);
    git(at, ['init', '--quiet', '--object-format=' + format]);
    git(at, ['config', 'core.autocrlf', 'false']);
    fs.mkdirSync(path.join(at, 'bucket'));
    fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'original\n');
    git(at, ['add', '--', 'bucket/a.txt']);
    git(at, ['-c', 'user.name=P1 fixture', '-c', 'user.email=p1@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture']);
    return at;
  }
  function commitFixture(at, message) {
    git(at, ['-c', 'user.name=P1 fixture', '-c', 'user.email=p1@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', message]);
  }
  function resolveUndoFixture(name) {
    const at = repo(name);
    fs.writeFileSync(path.join(at, 'conflict.txt'), 'base\n'); git(at, ['add', '--', 'conflict.txt']); commitFixture(at, 'conflict base');
    const main = git(at, ['branch', '--show-current']).trim() || 'master';
    git(at, ['checkout', '--quiet', '-b', 'resolve-undo-side']);
    fs.writeFileSync(path.join(at, 'conflict.txt'), 'side\n'); git(at, ['add', '--', 'conflict.txt']); commitFixture(at, 'conflict side');
    git(at, ['checkout', '--quiet', main]);
    fs.writeFileSync(path.join(at, 'conflict.txt'), 'main\n'); git(at, ['add', '--', 'conflict.txt']); commitFixture(at, 'conflict main');
    const merge = gitResult(at, ['-c', 'user.name=P1 fixture', '-c', 'user.email=p1@example.invalid', '-c', 'commit.gpgsign=false', 'merge', '--no-edit', 'resolve-undo-side']);
    assert.equal(merge.status, 1, 'fixture must create a real merge conflict: ' + merge.stderr);
    assert.ok(git(at, ['ls-files', '-u']).includes('conflict.txt'), 'fixture must leave conflict stages in the index');
    fs.writeFileSync(path.join(at, 'conflict.txt'), 'resolved\n'); git(at, ['add', '--', 'conflict.txt']);
    const resolveUndo = git(at, ['ls-files', '--resolve-undo']);
    assert.ok(resolveUndo.includes('conflict.txt'), 'fixture must contain resolve-undo user state');
    return { at, resolveUndo };
  }
  function nestedParentFixture(name) {
    const at = repo(name);
    fs.mkdirSync(path.join(at, 'bucket', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(at, 'bucket', 'nested', 'a.txt'), 'nested original\n');
    fs.writeFileSync(path.join(at, 'bucket', 'other.txt'), 'other original\n');
    git(at, ['add', '--', 'bucket/nested/a.txt', 'bucket/other.txt']); commitFixture(at, 'nested parent');
    return at;
  }
  function snapshot(file) { const stat = fs.statSync(file, { bigint: true }); return { ...snapshotBytes(file), dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs }; }
  function injectWriter(at, operation) {
    const originalSpawn = cp.spawn, originalSpawnSync = cp.spawnSync, originalUnlink = fs.unlinkSync;
    let fired = 0;
    const match = (command, args, options) => {
      if (command === 'git' && path.resolve(options?.cwd || '.') === path.resolve(at)
        && args.some(a => a === 'restore' || a === 'checkout')) return true;
      if (!options?.input) return false;
      try {
        const request = JSON.parse(String(options.input).trim().split('\n').at(-1));
        return path.resolve(request.root) === path.resolve(at) && ['remove', 'mutate', 'write'].includes(request.op);
      } catch { return false; }
    };
    const fire = (command, args, options) => { if (!fired && match(command, args, options)) { fired++; operation(); } };
    cp.spawn = function(command, args, options) { fire(command, args, options); return originalSpawn.call(this, command, args, options); };
    cp.spawnSync = function(command, args, options) { fire(command, args, options); return originalSpawnSync.call(this, command, args, options); };
    // Retain the P0 unlink boundary so the identical safety assertion also
    // reaches the historical F-01 writer when exercised at the P0 commit.
    fs.unlinkSync = function(file, ...args) {
      if (!fired && typeof file === 'string' && inside(at, file)) { fired++; operation(); }
      return originalUnlink.call(this, file, ...args);
    };
    syncBuiltinESMExports();
    return { fired: () => fired, restore() { cp.spawn = originalSpawn; cp.spawnSync = originalSpawnSync; fs.unlinkSync = originalUnlink; syncBuiltinESMExports(); } };
  }
  async function test(name, fn) { try { await fn(); passed++; console.log('ok ' + name); } catch (error) { failed++; console.error('not ok ' + name + ': ' + error.stack); } }
  try {
    await test('tracked restore parent replacement preserves external sentinel and source', async () => {
      const at = repo('tracked-parent');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'dirty\n');
      const outside = path.join(root, 'tracked-outside'); fs.mkdirSync(outside);
      const victim = path.join(outside, 'a.txt'); fs.writeFileSync(victim, 'sentinel\n');
      const before = snapshot(victim), source = snapshot(path.join(at, 'bucket', 'a.txt'));
      const hook = injectWriter(at, () => { fs.renameSync(path.join(at, 'bucket'), path.join(at, 'parked')); fs.symlinkSync(outside, path.join(at, 'bucket'), process.platform === 'win32' ? 'junction' : 'dir'); });
      let result; try { result = await gitRestore(at, 'bucket/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1, 'actual writer boundary must be reached');
      assert.deepEqual(snapshot(victim), before, 'external bytes and object identity must survive');
      assert.deepEqual(snapshot(path.join(at, 'parked', 'a.txt')), source, 'authorized dirty source must survive rejection');
      assert.equal(result.ok, false, JSON.stringify(result));
    });
    await test('untracked restore rejects stale parent at native writer', async () => {
      const at = repo('untracked-parent');
      fs.writeFileSync(path.join(at, 'bucket', 'new.txt'), 'authorized\n');
      const outside = path.join(root, 'untracked-outside'); fs.mkdirSync(outside);
      const victim = path.join(outside, 'new.txt'); fs.writeFileSync(victim, 'sentinel\n');
      const before = snapshot(victim), source = snapshot(path.join(at, 'bucket', 'new.txt'));
      const hook = injectWriter(at, () => { fs.renameSync(path.join(at, 'bucket'), path.join(at, 'parked')); fs.symlinkSync(outside, path.join(at, 'bucket'), process.platform === 'win32' ? 'junction' : 'dir'); });
      let result; try { result = await gitRestore(at, 'bucket/new.txt', { deleteUntracked: true }); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1);
      assert.deepEqual(snapshot(victim), before);
      assert.deepEqual(snapshot(path.join(at, 'parked', 'new.txt')), source);
      assert.equal(result.ok, false, JSON.stringify(result));
    });
    await test('tracked binary restore retains exact bytes and index', async () => {
      const at = repo('binary');
      const original = Buffer.from([0, 255, 1, 254, 13, 10, 0]);
      fs.writeFileSync(path.join(at, 'binary.dat'), original); git(at, ['add', '--', 'binary.dat']);
      git(at, ['-c', 'user.name=P1 fixture', '-c', 'user.email=p1@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'binary']);
      fs.writeFileSync(path.join(at, 'binary.dat'), Buffer.from([4, 3, 2, 1]));
      const result = await gitRestore(at, 'binary.dat');
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(fs.readFileSync(path.join(at, 'binary.dat')), original);
      /* Real git checkout refreshes the index stat cache after writing the
       * worktree object, so byte-identical index files are the wrong oracle.
       * What must hold: bytes exact, status clean, entry identity unchanged. */
      assert.equal(git(at, ['status', '--porcelain']), '', 'binary restore must leave a clean status');
      assert.equal(git(at, ['ls-files', '-s', '--', 'binary.dat']).trim().split(/\s+/)[1], git(at, ['rev-parse', 'HEAD:binary.dat']).trim());
    });
    await test('batch preserves collision and continues with separately authorized safe item', async () => {
      const at = repo('batch');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'dirty\n');
      fs.writeFileSync(path.join(at, 'bucket', 'new.txt'), 'new\n');
      const result = await restoreAllGit(at, { planned: true });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.restored.length, 1);
      assert.equal(result.kept.length, 1);
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\n');
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'new.txt'), 'utf8'), 'new\n');
    });
    await test('tracked restore rejects source index replacement before final writer', async () => {
      const at = repo('source-index');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'dirty\n');
      const before = snapshot(path.join(at, 'bucket', 'a.txt'));
      const hook = injectWriter(at, () => {
        const index = path.join(at, '.git', 'index');
        fs.renameSync(index, index + '.parked');
        fs.copyFileSync(index + '.parked', index);
      });
      let result; try { result = await gitRestore(at, 'bucket/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1);
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.deepEqual(snapshot(path.join(at, 'bucket', 'a.txt')), before);
    });
    await test('index replacement at the stat-refresh writer leaves an explainable partial publication', async () => {
      /* The documented inter-phase window: an index object replaced after the
       * worktree publication committed but before the index write executes.
       * The worktree write is authorized content mirroring real Git's
       * non-atomic shape; the stat refresh must refuse and must not overwrite
       * the replacement object. This hook fires only for the index mutation
       * (whose root is the git directory), never for the worktree writer. */
      const at = repo('inter-phase');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'dirty\n');
      const index = path.join(at, '.git', 'index');
      const indexBefore = fs.readFileSync(index);
      const originalSpawnSync = cp.spawnSync;
      let fired = 0;
      const operation = () => { fs.renameSync(index, index + '.parked'); fs.copyFileSync(index + '.parked', index); };
      cp.spawnSync = function(command, args, options) {
        if (!fired && options?.input) {
          try {
            const request = JSON.parse(String(options.input).trim().split('\n').at(-1));
            if (request.op === 'mutate' && path.resolve(request.root) === path.resolve(path.join(at, '.git'))) { fired++; operation(); }
          } catch { /* not a helper request */ }
        }
        return originalSpawnSync.call(this, command, args, options);
      };
      syncBuiltinESMExports();
      let result; try { result = await gitRestore(at, 'bucket/a.txt'); }
      finally { cp.spawnSync = originalSpawnSync; syncBuiltinESMExports(); }
      assert.equal(fired, 1, 'the stat-refresh writer boundary must be reached');
      assert.equal(result.ok, false, JSON.stringify(result));
      /* The authorized worktree publication stands (real Git shape), the
       * replacement index object is never overwritten: its bytes are still
       * the pre-restore index, and `git status` converges content-clean. */
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\n');
      assert.deepEqual(fs.readFileSync(index), indexBefore, 'the replacement object must survive the refused write');
      assert.equal(git(at, ['status', '--porcelain']), '', 'worktree, HEAD and index content must agree after the partial publication');
    });
    await test('untracked restore refuses a same-name replacement and preserves both objects', async () => {
      const at = repo('untracked-name');
      const source = path.join(at, 'bucket', 'new.txt'); fs.writeFileSync(source, 'authorized\n');
      const before = snapshot(source);
      const hook = injectWriter(at, () => { fs.renameSync(source, source + '.parked'); fs.writeFileSync(source, 'replacement\n'); });
      let result; try { result = await gitRestore(at, 'bucket/new.txt', { deleteUntracked: true }); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1);
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.deepEqual(snapshot(source + '.parked'), before);
      assert.equal(fs.readFileSync(source, 'utf8'), 'replacement\n');
    });
    await test('tracked restore refuses a replaced workspace root', async () => {
      const at = repo('tracked-root');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'dirty\n');
      const outside = path.join(root, 'root-outside'); fs.mkdirSync(path.join(outside, 'bucket'), { recursive: true });
      const victim = path.join(outside, 'bucket', 'a.txt'); fs.writeFileSync(victim, 'sentinel\n');
      const before = snapshot(victim), source = snapshot(path.join(at, 'bucket', 'a.txt'));
      const hook = injectWriter(at, () => { fs.renameSync(at, at + '.parked'); fs.symlinkSync(outside, at, process.platform === 'win32' ? 'junction' : 'dir'); });
      let result; try { result = await gitRestore(at, 'bucket/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1);
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.deepEqual(snapshot(victim), before);
      assert.deepEqual(snapshot(path.join(at + '.parked', 'bucket', 'a.txt')), source);
    });
    await test('tracked restore refuses a hardlink introduced at the final writer', async () => {
      const at = repo('tracked-hardlink');
      const source = path.join(at, 'bucket', 'a.txt'); fs.writeFileSync(source, 'dirty\n');
      const victim = path.join(root, 'hardlink-victim.txt'); fs.writeFileSync(victim, 'sentinel\n');
      const before = snapshot(victim), authorized = snapshot(source);
      const hook = injectWriter(at, () => { fs.renameSync(source, source + '.parked'); fs.linkSync(victim, source); });
      let result; try { result = await gitRestore(at, 'bucket/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1);
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.deepEqual(snapshot(victim), before);
      assert.deepEqual(snapshot(source + '.parked'), authorized);
    });
    await test('batch reports a changed later item and keeps completed work without rollback', async () => {
      const at = repo('batch-replacement');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'dirty\n');
      const later = path.join(at, 'z-new.txt'); fs.writeFileSync(later, 'authorized new\n');
      const before = snapshot(later);
      const hook = injectWriter(at, () => { fs.renameSync(later, later + '.parked'); fs.writeFileSync(later, 'replacement\n'); });
      let result; try { result = await restoreAllGit(at, { planned: true, deleteUntracked: true }); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(result.restored.map(item => item.path), ['bucket/a.txt']);
      assert.deepEqual(result.skipped.map(item => item.path), ['z-new.txt']);
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\n');
      assert.equal(fs.readFileSync(later, 'utf8'), 'replacement\n');
      assert.deepEqual(snapshot(later + '.parked'), before);
    });
    await test('index lock conflict refuses without overwriting lock or source', async () => {
      const at = repo('index-lock');
      const source = path.join(at, 'bucket', 'a.txt'); fs.writeFileSync(source, 'dirty\n');
      const lock = path.join(at, '.git', 'index.lock'); fs.writeFileSync(lock, 'unrelated lock\n');
      const before = snapshot(source), lockBefore = snapshot(lock);
      const result = await gitRestore(at, 'bucket/a.txt');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.deepEqual(snapshot(source), before);
      assert.deepEqual(snapshot(lock), lockBefore);
    });
    for (const version of [2, 3, 4]) await test(`unstage index v${version} interoperates with real Git and preserves unrelated staging`, async () => {
      const at = repo('index-v' + version);
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'staged\n');
      fs.writeFileSync(path.join(at, 'unrelated.txt'), 'keep staged\n');
      const longName = 'long-' + 'x'.repeat(150) + '.txt'; fs.writeFileSync(path.join(at, longName), 'keep long staged\n');
      git(at, ['add', '--', 'bucket/a.txt', 'unrelated.txt', longName]);
      if (version === 3) git(at, ['update-index', '--skip-worktree', '--', 'unrelated.txt']);
      git(at, ['update-index', '--index-version=' + version]);
      const indexVersion = fs.readFileSync(path.join(at, '.git', 'index')).readUInt32BE(4);
      assert.equal(indexVersion, version, 'fixture must exercise the named on-disk index version');
      const result = await gitRestore(at, 'bucket/a.txt', { unstage: true });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.action, 'unstaged-restored');
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\n');
      assert.deepEqual(git(at, ['diff', '--cached', '--name-only']).trim().split('\n'), [longName, 'unrelated.txt']);
      assert.equal(fs.readFileSync(path.join(at, '.git', 'index')).readUInt32BE(4), indexVersion, 'unstage must preserve the source index version');
      assert.equal(fs.existsSync(path.join(at, '.git', 'index.lock')), false);
    });
    await test('unstage preserves resolve-undo user state like real Git', async () => {
      const { at, resolveUndo } = resolveUndoFixture('resolve-undo-preserved');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'staged\n'); git(at, ['add', '--', 'bucket/a.txt']);
      const result = await gitRestore(at, 'bucket/a.txt', { unstage: true });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(git(at, ['ls-files', '--resolve-undo']), resolveUndo);
      assert.ok(fs.readFileSync(path.join(at, '.git', 'index')).includes(Buffer.from('REUC')), 'rewritten index must retain the REUC extension bytes');
    });
    await test('tracked restore recreates a missing parent chain and keeps the pathspec strict', async () => {
      const at = nestedParentFixture('missing-parent-restore');
      fs.rmSync(path.join(at, 'bucket'), { recursive: true, force: true });
      const result = await gitRestore(at, 'bucket/nested/a.txt');
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.action, 'restored-deleted');
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'nested', 'a.txt'), 'utf8'), 'nested original\n');
      assert.equal(fs.existsSync(path.join(at, 'bucket', 'other.txt')), false, 'restore must stay strictly inside the requested path');
      assert.deepEqual(git(at, ['status', '--porcelain']).replace(/\r?\n$/, '').split('\n'), [' D bucket/a.txt', ' D bucket/other.txt']);
      const sibling = await gitRestore(at, 'bucket/other.txt');
      assert.equal(sibling.ok, true, JSON.stringify(sibling));
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'other.txt'), 'utf8'), 'other original\n');
      assert.equal(git(at, ['status', '--porcelain']), ' D bucket/a.txt\n', 'restoring a sibling must not restore the unrelated top-level tracked file');
      const topLevel = await gitRestore(at, 'bucket/a.txt');
      assert.equal(topLevel.ok, true, JSON.stringify(topLevel));
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\n');
      assert.equal(git(at, ['status', '--porcelain']), '');
    });
    await test('tracked restore with a missing leaf still refuses a reparse parent before creating anything', async () => {
      const at = nestedParentFixture('missing-parent-reparse');
      const outside = path.join(root, 'missing-parent-outside'); fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'sentinel.txt'), 'sentinel\n');
      fs.rmSync(path.join(at, 'bucket'), { recursive: true, force: true });
      fs.symlinkSync(outside, path.join(at, 'bucket'), process.platform === 'win32' ? 'junction' : 'dir');
      const before = snapshot(path.join(outside, 'sentinel.txt')), index = snapshot(path.join(at, '.git', 'index'));
      const result = await gitRestore(at, 'bucket/nested/a.txt');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(fs.existsSync(path.join(outside, 'nested', 'a.txt')), false, 'restore must never write through the reparse parent');
      assert.deepEqual(snapshot(path.join(outside, 'sentinel.txt')), before);
      assert.deepEqual(snapshot(path.join(at, '.git', 'index')), index);
    });
    await test('concurrent parent replacement after ensureDir leaves only the empty authorized chain', async () => {
      const at = nestedParentFixture('missing-parent-concurrent');
      const outside = path.join(root, 'missing-parent-race-outside'); fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'sentinel.txt'), 'sentinel\n');
      fs.rmSync(path.join(at, 'bucket'), { recursive: true, force: true });
      const before = snapshot(path.join(outside, 'sentinel.txt')), index = snapshot(path.join(at, '.git', 'index'));
      const hook = injectWriter(at, () => {
        fs.renameSync(path.join(at, 'bucket'), path.join(at, 'bucket.parked'));
        fs.symlinkSync(outside, path.join(at, 'bucket'), process.platform === 'win32' ? 'junction' : 'dir');
      });
      let result; try { result = await gitRestore(at, 'bucket/nested/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1, 'final mutation boundary must be reached');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(fs.existsSync(path.join(outside, 'nested', 'a.txt')), false, 'final writer must never cross the replacement');
      assert.equal(fs.existsSync(path.join(at, 'bucket.parked', 'nested', 'a.txt')), false, 'refusal must not leave a restored leaf behind');
      assert.deepEqual(snapshot(path.join(outside, 'sentinel.txt')), before);
      assert.deepEqual(snapshot(path.join(at, '.git', 'index')), index);
    });
    await test('SHA256 objects and index interoperate with real Git', async () => {
      const at = repo('sha256', 'sha256');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'staged\n'); git(at, ['add', '--', 'bucket/a.txt']);
      git(at, ['update-index', '--index-version=4']);
      const result = await gitRestore(at, 'bucket/a.txt', { unstage: true });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\n');
      assert.equal(fs.readFileSync(path.join(at, '.git', 'index')).readUInt32BE(4), 4);
      assert.equal(git(at, ['status', '--porcelain']), '');
      assert.equal(git(at, ['rev-parse', '--show-object-format']).trim(), 'sha256');
    });
    await test('linked worktree validates reciprocal pointers and restores normally', async () => {
      const main = repo('worktree-main'), at = path.join(root, 'worktree-normal');
      git(main, ['worktree', 'add', '--quiet', '--detach', at, 'HEAD']);
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'staged\n'); git(at, ['add', '--', 'bucket/a.txt']);
      const result = await gitRestore(at, 'bucket/a.txt', { unstage: true });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\n');
      assert.equal(git(at, ['status', '--porcelain']), '');
    });
    for (const pointer of ['.git', 'gitdir', 'commondir']) await test(`linked worktree refuses final writer ${pointer} replacement`, async () => {
      const main = repo('pointer-main-' + pointer), at = path.join(root, 'pointer-worktree-' + pointer);
      git(main, ['worktree', 'add', '--quiet', '--detach', at, 'HEAD']);
      const source = path.join(at, 'bucket', 'a.txt'); fs.writeFileSync(source, 'staged\n'); git(at, ['add', '--', 'bucket/a.txt']);
      const admin = git(at, ['rev-parse', '--absolute-git-dir']).trim();
      const changed = pointer === '.git' ? path.join(at, '.git') : path.join(admin, pointer);
      const before = snapshot(source), index = snapshot(path.join(admin, 'index'));
      const hook = injectWriter(at, () => { fs.renameSync(changed, changed + '.parked'); fs.copyFileSync(changed + '.parked', changed); });
      let result; try { result = await gitRestore(at, 'bucket/a.txt', { unstage: true }); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1);
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.deepEqual(snapshot(source), before);
      assert.deepEqual(snapshot(path.join(admin, 'index')), index);
    });
    await test('forged gitfile cannot authorize an unrelated index root', async () => {
      const at = repo('forged-root'), outside = repo('forged-outside');
      fs.renameSync(path.join(at, '.git'), path.join(at, '.git.parked'));
      fs.writeFileSync(path.join(at, '.git'), 'gitdir: ' + path.join(outside, '.git') + '\n');
      const source = path.join(at, 'bucket', 'a.txt'); fs.writeFileSync(source, 'staged\n'); git(at, ['add', '--', 'bucket/a.txt']);
      const before = snapshot(source), index = snapshot(path.join(outside, '.git', 'index'));
      const result = await gitRestore(at, 'bucket/a.txt', { unstage: true });
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.deepEqual(snapshot(source), before);
      assert.deepEqual(snapshot(path.join(outside, '.git', 'index')), index);
    });
    await test('split index refuses without changing source or index', async () => {
      const at = repo('split-index');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'dirty\n'); git(at, ['update-index', '--split-index']);
      const before = snapshot(path.join(at, 'bucket', 'a.txt')), index = snapshot(path.join(at, '.git', 'index'));
      const result = await gitRestore(at, 'bucket/a.txt');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.code, 'git_index_extension_unsupported');
      assert.deepEqual(snapshot(path.join(at, 'bucket', 'a.txt')), before);
      assert.deepEqual(snapshot(path.join(at, '.git', 'index')), index);
    });
    await test('external checkout filter is refused without executing it', async () => {
      const at = repo('filter');
      fs.writeFileSync(path.join(at, '.gitattributes'), 'bucket/a.txt filter=p1\n'); git(at, ['add', '--', '.gitattributes']);
      git(at, ['config', 'filter.p1.smudge', 'this-command-must-never-be-started']);
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'dirty\n');
      const before = snapshot(path.join(at, 'bucket', 'a.txt'));
      const result = await gitRestore(at, 'bucket/a.txt');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.code, 'git_checkout_conversion_unsupported');
      assert.deepEqual(snapshot(path.join(at, 'bucket', 'a.txt')), before);
    });
    await test('spaces Chinese and glob metacharacters retain literal restore scope', async () => {
      const at = repo('literal-path');
      const target = "bucket/中文 space [1];$'.txt", sibling = "bucket/中文 space 1;$'.txt";
      fs.writeFileSync(path.join(at, target), 'literal original\n'); fs.writeFileSync(path.join(at, sibling), 'sibling original\n');
      git(at, ['add', '--', target, sibling]);
      git(at, ['-c', 'user.name=P1 fixture', '-c', 'user.email=p1@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'literal']);
      fs.writeFileSync(path.join(at, target), 'literal dirty\n'); fs.writeFileSync(path.join(at, sibling), 'sibling dirty\n');
      const siblingBefore = snapshot(path.join(at, sibling));
      const result = await gitRestore(at, target);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(fs.readFileSync(path.join(at, target), 'utf8'), 'literal original\n');
      assert.deepEqual(snapshot(path.join(at, sibling)), siblingBefore);
      fs.writeFileSync(path.join(at, target), 'literal staged\n'); git(at, ['add', '--', ':(literal)' + target]);
      const staged = await gitRestore(at, target, { unstage: true });
      assert.equal(staged.ok, true, JSON.stringify(staged));
      assert.equal(fs.readFileSync(path.join(at, target), 'utf8'), 'literal original\n');
      assert.deepEqual(snapshot(path.join(at, sibling)), siblingBefore);
    });
    for (const [label, attr, bytes, autocrlf = 'true', coreEol = null] of [
      ['eol-crlf', 'text eol=crlf', Buffer.from('one\ntwo\n')],
      ['eol-lf', 'text eol=lf', Buffer.from('one\ntwo\n')],
      ['binary-unset', '-text', Buffer.from('one\ntwo\n')],
      ['auto-binary', 'text=auto', Buffer.from([1, 2, 3, 10, 4, 5])],
      ['mixed-crlf', '', Buffer.from('one\r\ntwo\n')],
      ['legacy-crlf-native', 'crlf', Buffer.from('one\ntwo\n'), 'false', 'native'],
      ['legacy-crlf-core-eol-lf', 'crlf', Buffer.from('one\ntwo\n'), 'false', 'lf'],
      ['legacy-crlf-input', 'crlf=input', Buffer.from('one\ntwo\n'), 'false', 'native'],
      ['legacy-crlf-binary', 'crlf', Buffer.from([1, 2, 3, 10, 4, 5]), 'false', 'native'],
      ['legacy-negative-crlf', '-crlf', Buffer.from('one\ntwo\n'), 'false', 'native'],
      ['legacy-explicit-text-overrides', 'crlf=input text', Buffer.from('one\ntwo\n'), 'false', 'native'],
    ]) await test(`checkout conversion ${label} matches real Git bytes`, async () => {
      const at = repo('conversion-' + label);
      if (attr) fs.writeFileSync(path.join(at, '.gitattributes'), 'bucket/a.txt ' + attr + '\n');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), bytes); git(at, ['add', '--', '.']);
      git(at, ['-c', 'user.name=P1 fixture', '-c', 'user.email=p1@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'conversion']);
      git(at, ['config', 'core.autocrlf', autocrlf]);
      if (coreEol) git(at, ['config', 'core.eol', coreEol]);
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'reference dirty\n'); git(at, ['restore', '--', 'bucket/a.txt']);
      const expected = fs.readFileSync(path.join(at, 'bucket', 'a.txt'));
      assert.equal(git(at, ['status', '--porcelain']), '', label + ' oracle must itself be clean before comparing');
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'secure dirty\n');
      const result = await gitRestore(at, 'bucket/a.txt');
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(fs.readFileSync(path.join(at, 'bucket', 'a.txt')), expected);
      assert.equal(git(at, ['status', '--porcelain']), '', label + ' restore must refresh the index stat cache, not only bytes');
    });
    await test('core.autocrlf true preserves normal Windows checkout bytes', async () => {
      const at = repo('autocrlf'); git(at, ['config', 'core.autocrlf', 'true']);
      fs.writeFileSync(path.join(at, 'bucket', 'a.txt'), 'dirty\n');
      const result = await gitRestore(at, 'bucket/a.txt');
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\r\n');
      assert.equal(git(at, ['status', '--porcelain']), '', 'autocrlf restore must leave a clean status');
    });
    await test('autocrlf true refreshes an LF-staged stat cache after CRLF checkout bytes', async () => {
      /* F-review I-01: when the cached stat size is the LF length and checkout
       * converts to CRLF, git treats a size mismatch as dirty without any
       * content comparison. The restore must publish the post-write stat. */
      const at = repo('autocrlf-lf-cache'); git(at, ['config', 'core.autocrlf', 'true']);
      const file = path.join(at, 'bucket', 'a.txt');
      // Rewrite the worktree as LF and re-add without changing the committed
      // bytes, so the index caches the LF length while HEAD stores LF.
      fs.writeFileSync(file, 'original\n');
      git(at, ['add', '--', 'bucket/a.txt']);
      const cachedLF = Number((/size: (\d+)/.exec(git(at, ['ls-files', '--debug', '--', 'bucket/a.txt'])) || [])[1]);
      assert.equal(cachedLF, Buffer.byteLength('original\n'), 'fixture must cache LF byte length');
      fs.writeFileSync(file, 'dirty\n');
      const result = await gitRestore(at, 'bucket/a.txt');
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(fs.readFileSync(file, 'utf8'), 'original\r\n');
      assert.equal(git(at, ['status', '--porcelain']), '', 'status must be clean immediately after restore');
      const refresh = gitResult(at, ['update-index', '--refresh']);
      assert.equal(refresh.status, 0, 'refresh must not report needs update: ' + refresh.stdout + refresh.stderr);
      assert.equal(git(at, ['status', '--porcelain']), '', 'status must remain clean after refresh');
      const size = Number((/size: (\d+)/.exec(git(at, ['ls-files', '--debug', '--', 'bucket/a.txt'])) || [])[1]);
      assert.equal(size, Buffer.byteLength('original\r\n'), 'index stat cache must hold the CRLF worktree length');
    });
    await test('autocrlf true restores a deleted file with a refreshed stat cache', async () => {
      const at = repo('autocrlf-deleted'); git(at, ['config', 'core.autocrlf', 'true']);
      const file = path.join(at, 'bucket', 'a.txt');
      fs.writeFileSync(file, 'original\n');
      git(at, ['add', '--', 'bucket/a.txt']);
      fs.rmSync(file);
      const result = await gitRestore(at, 'bucket/a.txt');
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.action, 'restored-deleted');
      assert.equal(fs.readFileSync(file, 'utf8'), 'original\r\n');
      assert.equal(git(at, ['status', '--porcelain']), '', 'restored deletion must be clean, not phantom-modified');
    });
  } finally {
    assert.ok(inside(os.tmpdir(), root));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
  console.log(`p1-git-security: ${passed}/${passed + failed} cases passed; ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
