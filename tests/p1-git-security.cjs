'use strict';
// Real Git and NTFS fixtures. Every source and sentinel is below this TEMP root.
const { assert, fs, os, path, fixture, inside, snapshot: snapshotBytes } = require('./audit-p0/support.cjs');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const helperInjections = new Set();
const launchChild = cp.spawn;
function helperRequest(line) {
  try {
    const frame = JSON.parse(line);
    const request = frame.request || frame;
    return request && typeof request.root === 'string' && typeof request.op === 'string' ? { frame, request } : null;
  } catch { return null; }
}
function fireHelper(phase, request) {
  for (const hook of helperInjections) {
    if (!hook.count && hook.phase === phase && path.resolve(request.root) === path.resolve(hook.at) && hook.predicate(request)) {
      hook.count++;
      hook.operation(request);
    }
  }
}
// Observe the real stdio protocol so fault injections still reach a reused
// asynchronous helper. No request is replaced or fulfilled by the test.
cp.spawn = function(command, args, options) {
  const child = launchChild.call(this, command, args, options);
  if (!args?.includes('-EncodedCommand') || !child.stdin || !child.stdout) return child;
  const pending = new Map();
  const write = child.stdin.write;
  let input = '', output = Buffer.alloc(0), rawRemaining = 0, rawResponse = null;
  child.stdin.write = function(chunk, ...rest) {
    input += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
    let end;
    while ((end = input.indexOf('\n')) >= 0) {
      const parsed = helperRequest(input.slice(0, end)); input = input.slice(end + 1);
      if (parsed) { pending.set(String(parsed.frame.id || ''), parsed.request); fireHelper('before', parsed.request); }
    }
    return write.call(this, chunk, ...rest);
  };
  const emit = child.stdout.emit;
  child.stdout.emit = function(event, chunk, ...rest) {
    let disconnect = null;
    const completed = response => {
      const id = String(response.id || ''), request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if ((response.response || response).ok) {
        fireHelper('after', request);
        if (disconnect) { fireHelper('disconnect', request); child.kill(); }
      }
    };
    if (event === 'data') {
      disconnect = [...helperInjections].find(hook => !hook.count && hook.phase === 'disconnect'
        && [...pending.values()].some(request => path.resolve(request.root) === path.resolve(hook.at) && hook.predicate(request)));
      output = Buffer.concat([output, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      while (output.length) {
        // Observe the complete real response without decoding raw read bodies
        // as UTF-8/JSON. Binary bytes can contain LF or no final newline.
        if (rawRemaining) {
          const count = Math.min(rawRemaining, output.length);
          rawRemaining -= count; output = output.subarray(count);
          if (rawRemaining) break;
          completed(rawResponse); rawResponse = null;
          continue;
        }
        const end = output.indexOf(0x0a);
        if (end < 0) break;
        const line = output.subarray(0, end).toString('utf8'); output = output.subarray(end + 1);
        let response;
        try { response = JSON.parse(line); } catch { continue; }
        if (response.format === 'raw-v1' && Number.isSafeInteger(response.rawByteCount) && response.rawByteCount > 0) {
          rawRemaining = response.rawByteCount; rawResponse = response;
        } else completed(response);
      }
    }
    if (disconnect) return true; // Lose the real response after the native operation completed.
    return emit.call(this, event, chunk, ...rest);
  };
  return child;
};
syncBuiltinESMExports();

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
    const helperHook = { phase: 'before', at, predicate: request => ['remove', 'mutate', 'write'].includes(request.op), operation: () => { if (!fired) { fired++; operation(); } }, count: 0 };
    helperInjections.add(helperHook);
    syncBuiltinESMExports();
    return { fired: () => fired, restore() { helperInjections.delete(helperHook); cp.spawn = originalSpawn; cp.spawnSync = originalSpawnSync; fs.unlinkSync = originalUnlink; syncBuiltinESMExports(); } };
  }
  function injectAfterHelper(at, predicate, operation) {
    const originalSpawnSync = cp.spawnSync;
    let fired = 0;
    cp.spawnSync = function(command, args, options) {
      const result = originalSpawnSync.call(this, command, args, options);
      let request = null;
      if (!fired && options?.input) {
        try {
          request = JSON.parse(String(options.input).trim().split(/\r?\n/).at(-1));
        } catch { /* not a helper request */ }
      }
      if (request && path.resolve(request.root) === path.resolve(at) && predicate(request)) { fired++; operation(request); }
      return result;
    };
    const helperHook = { phase: 'after', at, predicate, operation: request => { if (!fired) { fired++; operation(request); } }, count: 0 };
    helperInjections.add(helperHook);
    syncBuiltinESMExports();
    return { fired: () => fired, restore() { helperInjections.delete(helperHook); cp.spawnSync = originalSpawnSync; syncBuiltinESMExports(); } };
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
    for (const mib of [6, 7, 8]) await test(`tracked ${mib} MiB binary restore separates raw bytes from the protocol envelope`, async () => {
      const at = repo('binary-budget-' + mib), file = path.join(at, 'large.bin');
      const original = Buffer.alloc(mib * 1024 * 1024, 83);
      original[0] = 0; original[Math.floor(original.length / 2)] = 173; original[original.length - 1] = 255;
      fs.writeFileSync(file, original); git(at, ['add', '--', 'large.bin']); commitFixture(at, 'large binary');
      const expected = snapshotBytes(file), indexEntry = git(at, ['ls-files', '-s', '--', 'large.bin']);
      fs.writeFileSync(file, 'dirty sentinel\n');
      const result = await gitRestore(at, 'large.bin');
      assert.equal(result.ok, true, JSON.stringify(result));
      const actual = fs.readFileSync(file);
      assert.equal(actual.length, original.length, 'returned working-tree byte count must match the raw budget');
      assert.deepEqual(snapshotBytes(file), expected, 'restored content SHA256 and byte length must match the committed blob');
      assert.deepEqual(actual, original, 'Base64 and JSON framing must preserve every restored byte');
      assert.equal(git(at, ['ls-files', '-s', '--', 'large.bin']), indexEntry, 'restore must preserve the staged blob identity');
      assert.equal(git(at, ['status', '--porcelain']), '', 'large file index stat refresh must converge immediately');
    });
    await test('tracked binary over the 8 MiB native raw budget returns an explicit refusal before writing', async () => {
      const at = repo('binary-budget-over'), file = path.join(at, 'large.bin');
      const original = Buffer.alloc(8 * 1024 * 1024 + 1, 83); original[0] = 0;
      fs.writeFileSync(file, original); git(at, ['add', '--', 'large.bin']); commitFixture(at, 'over-budget binary');
      fs.writeFileSync(file, 'over-budget dirty sentinel\n');
      const before = snapshot(file), index = path.join(at, '.git', 'index'), indexBefore = fs.readFileSync(index);
      const result = await gitRestore(at, 'large.bin');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.code, 'git_blob_budget', 'unsupported raw capacity must be a recognizable capability refusal');
      assert.deepEqual(snapshot(file), before, 'capacity refusal must preserve source bytes and object identity');
      assert.deepEqual(fs.readFileSync(index), indexBefore, 'capacity refusal must preserve index bytes');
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
      const helperHook = { phase: 'before', at: path.join(at, '.git'), predicate: request => request.op === 'mutate', operation: () => { if (!fired) { fired++; operation(); } }, count: 0 };
      helperInjections.add(helperHook);
      syncBuiltinESMExports();
      let result; try { result = await gitRestore(at, 'bucket/a.txt'); }
      finally { helperInjections.delete(helperHook); cp.spawnSync = originalSpawnSync; syncBuiltinESMExports(); }
      assert.equal(fired, 1, 'the stat-refresh writer boundary must be reached');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.deepEqual(result.publication, { worktree: 'committed', index: 'refused' });
      assert.equal(result.partial, true, 'the confirmed worktree commit must remain explicit');
      /* The authorized worktree publication stands (real Git shape), the
       * replacement index object is never overwritten: its bytes are still
       * the pre-restore index, and `git status` converges content-clean. */
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\n');
      assert.deepEqual(fs.readFileSync(index), indexBefore, 'the replacement object must survive the refused write');
      assert.equal(git(at, ['status', '--porcelain']), '', 'worktree, HEAD and index content must agree after the partial publication');
    });
    for (const stage of ['worktree', 'index', 'remove', 'batch']) await test(`${stage} response loss preserves unknown commit evidence without replay`, async () => {
      const at = stage === 'batch' ? nestedParentFixture('unknown-' + stage) : repo('unknown-' + stage);
      const file = path.join(at, 'bucket', stage === 'remove' ? 'new.txt' : 'a.txt');
      fs.writeFileSync(file, 'dirty sentinel\n');
      if (stage === 'batch') fs.writeFileSync(path.join(at, 'bucket', 'other.txt'), 'other dirty\n');
      const index = path.join(at, '.git', 'index'), indexBefore = fs.readFileSync(index);
      const mutationRoot = stage === 'index' ? path.join(at, '.git') : at;
      let worktreeWrites = 0, indexWrites = 0;
      const observer = { phase: 'before', at, predicate: request => {
        if (['mutate', 'remove'].includes(request.op)) worktreeWrites++;
        return false;
      }, operation() {}, count: 0 };
      const indexObserver = { phase: 'before', at: path.join(at, '.git'), predicate: request => {
        if (request.op === 'mutate') indexWrites++;
        return false;
      }, operation() {}, count: 0 };
      const disconnect = { phase: 'disconnect', at: mutationRoot,
        predicate: request => request.op === (stage === 'remove' ? 'remove' : 'mutate'), operation() {}, count: 0 };
      helperInjections.add(observer); helperInjections.add(indexObserver); helperInjections.add(disconnect);
      let result;
      try { result = stage === 'batch' ? await restoreAllGit(at, { planned: true })
        : await gitRestore(at, 'bucket/' + path.basename(file), { deleteUntracked: stage === 'remove' }); }
      finally { helperInjections.delete(observer); helperInjections.delete(indexObserver); helperInjections.delete(disconnect); }
      assert.equal(disconnect.count, 1, 'the real native writer must have returned before communication loss');
      const failure = stage === 'batch' ? result.skipped.find(item => item.path === 'bucket/a.txt') : result;
      assert.ok(failure, JSON.stringify(result));
      assert.equal(failure.code, 'secure_files_commit_unknown', JSON.stringify(result));
      assert.equal(failure.commitState, 'unknown');
      assert.deepEqual(failure.verification, [{ state: 'matches_intended_state' }], 'unknown commits require read-only state evidence');
      assert.deepEqual(failure.publication, { worktree: stage === 'index' ? 'committed' : 'unknown', index: stage === 'index' ? 'unknown' : 'not_started' });
      assert.equal(Boolean(failure.partial), stage === 'index');
      assert.equal(worktreeWrites, stage === 'batch' ? 2 : 1, 'an uncertain writer must never be replayed');
      assert.equal(indexWrites, stage === 'worktree' || stage === 'remove' ? 0 : 1, 'only confirmed worktree writes may advance to index publication');
      if (stage === 'remove') assert.equal(fs.existsSync(file), false, 'the committed removal remains visible after response loss');
      else assert.equal(fs.readFileSync(file, 'utf8'), 'original\n', 'the authorized native write actually committed');
      if (stage === 'worktree' || stage === 'remove') assert.deepEqual(fs.readFileSync(index), indexBefore, 'no later index mutation may follow an unconfirmed worktree result');
      if (stage === 'index') assert.equal(git(at, ['status', '--porcelain']), '', 'the committed stat refresh remains Git-compatible');
      if (stage === 'batch') {
        assert.deepEqual(result.restored.map(item => item.path), ['bucket/other.txt']);
        assert.equal(fs.readFileSync(path.join(at, 'bucket', 'other.txt'), 'utf8'), 'other original\n');
      }
      assert.equal(fs.existsSync(path.join(at, '.git', 'index.lock')), false, 'native termination must release the transaction lock');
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
    await test('missing parent replaced by an ordinary file before preparation is refused', async () => {
      const at = nestedParentFixture('missing-parent-file-before-prepare');
      fs.rmSync(path.join(at, 'bucket'), { recursive: true, force: true });
      const index = path.join(at, '.git', 'index'), indexBefore = fs.readFileSync(index);
      const parent = path.join(at, 'bucket');
      let sentinelBefore;
      const hook = injectAfterHelper(at, request => request.op === 'capture' && request.path === 'bucket/nested/a.txt', () => {
        fs.writeFileSync(parent, 'external parent sentinel\n');
        sentinelBefore = snapshot(parent);
      });
      let result; try { result = await gitRestore(at, 'bucket/nested/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1, 'parent race must land after the initial missing-target witness');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.match(result.code || '', /secure_files_(?:stale|type_refused|refused)|git_restore_parent_/);
      assert.deepEqual(snapshot(parent), sentinelBefore, 'ordinary parent sentinel must survive');
      assert.deepEqual(fs.readFileSync(index), indexBefore, 'refusal must not publish an index update');
    });
    await test('batch restore recreates a shared missing parent chain using only this batch witnesses', async () => {
      const at = nestedParentFixture('missing-parent-batch-restore');
      fs.rmSync(path.join(at, 'bucket'), { recursive: true, force: true });
      const result = await restoreAllGit(at, { planned: true });
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.skipped.length, 0, JSON.stringify(result));
      assert.deepEqual(result.restored.map(item => item.path), ['bucket/a.txt', 'bucket/nested/a.txt', 'bucket/other.txt']);
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'a.txt'), 'utf8'), 'original\n');
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'nested', 'a.txt'), 'utf8'), 'nested original\n');
      assert.equal(fs.readFileSync(path.join(at, 'bucket', 'other.txt'), 'utf8'), 'other original\n');
      assert.equal(git(at, ['status', '--porcelain']), '');
    });
    await test('missing tracked target created during parent preparation is refused without touching sentinel or index', async () => {
      const at = nestedParentFixture('missing-parent-leaf-race');
      fs.rmSync(path.join(at, 'bucket'), { recursive: true, force: true });
      const index = path.join(at, '.git', 'index'), indexBefore = fs.readFileSync(index);
      const target = path.join(at, 'bucket', 'nested', 'a.txt'); let sentinelBefore;
      const hook = injectAfterHelper(at, request => request.op === 'ensureDir', () => {
        fs.writeFileSync(target, 'external sentinel\n');
        sentinelBefore = snapshot(target);
      });
      let result; try { result = await gitRestore(at, 'bucket/nested/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1, 'race must run after ensureDir commits and before target capture');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.code, 'git_restore_target_appeared');
      assert.deepEqual(snapshot(target), sentinelBefore);
      assert.deepEqual(fs.readFileSync(index), indexBefore, 'refusal must not publish an index update');
    });
    await test('ordinary parent replacement after ensureDir is refused and leaves sentinel and index unchanged', async () => {
      const at = nestedParentFixture('missing-parent-ordinary-replacement');
      fs.rmSync(path.join(at, 'bucket'), { recursive: true, force: true });
      const index = path.join(at, '.git', 'index'), indexBefore = fs.readFileSync(index);
      const target = path.join(at, 'bucket', 'nested', 'a.txt'); let sentinelBefore;
      const hook = injectAfterHelper(at, request => request.op === 'ensureDir', () => {
        fs.renameSync(path.join(at, 'bucket', 'nested'), path.join(at, 'bucket', 'nested.parked'));
        fs.mkdirSync(path.join(at, 'bucket', 'nested'));
        fs.writeFileSync(target, 'external sentinel\n');
        sentinelBefore = snapshot(target);
      });
      let result; try { result = await gitRestore(at, 'bucket/nested/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1, 'race must run after ensureDir commits and before target capture');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.code, 'git_restore_parent_stale');
      assert.deepEqual(snapshot(target), sentinelBefore);
      assert.equal(fs.existsSync(path.join(at, 'bucket', 'nested.parked', 'a.txt')), false);
      assert.deepEqual(fs.readFileSync(index), indexBefore, 'refusal must not publish an index update');
    });
    await test('workspace replacement after ensureDir is refused without changing replacement or original index', async () => {
      const at = nestedParentFixture('missing-parent-workspace-replacement');
      fs.rmSync(path.join(at, 'bucket'), { recursive: true, force: true });
      const parked = at + '.parked', originalIndex = path.join(parked, '.git', 'index');
      const originalIndexBefore = fs.readFileSync(path.join(at, '.git', 'index'));
      const target = path.join(at, 'bucket', 'nested', 'a.txt'); let sentinelBefore;
      const hook = injectAfterHelper(at, request => request.op === 'ensureDir', () => {
        fs.renameSync(at, parked);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, 'replacement workspace sentinel\n');
        sentinelBefore = snapshot(target);
      });
      let result; try { result = await gitRestore(at, 'bucket/nested/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1, 'workspace swap must occur after parent creation and before target recapture');
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.match(result.code || '', /^(?:secure_files_[a-z_]+|git_restore_[a-z_]+)$/,
        'workspace replacement must produce a recognizable fail-closed refusal: ' + JSON.stringify(result));
      assert.deepEqual(snapshot(target), sentinelBefore);
      assert.deepEqual(fs.readFileSync(originalIndex), originalIndexBefore, 'original Git index must remain unchanged');
      assert.deepEqual(git(parked, ['status', '--porcelain']), ' D bucket/a.txt\n D bucket/nested/a.txt\n D bucket/other.txt\n');
    });
    await test('same-name file created at the final missing-target writer is refused', async () => {
      const at = nestedParentFixture('missing-parent-final-writer-race');
      const target = path.join(at, 'bucket', 'nested', 'a.txt'); fs.rmSync(target);
      const index = path.join(at, '.git', 'index'), indexBefore = fs.readFileSync(index);
      let sentinelBefore;
      const hook = injectWriter(at, () => {
        fs.writeFileSync(target, 'final writer sentinel\n');
        sentinelBefore = snapshot(target);
      });
      let result; try { result = await gitRestore(at, 'bucket/nested/a.txt'); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1);
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.ok(['secure_files_stale', 'secure_files_exists'].includes(result.code), JSON.stringify(result));
      assert.deepEqual(snapshot(target), sentinelBefore, 'create-only writer must preserve the new file object and bytes');
      assert.deepEqual(fs.readFileSync(index), indexBefore, 'failed worktree publication must leave index bytes unchanged');
    });
    await test('batch restore refuses a later tracked target created after preflight', async () => {
      const at = repo('batch-missing-target-race');
      fs.writeFileSync(path.join(at, 'alpha.txt'), 'alpha original\n');
      fs.writeFileSync(path.join(at, 'z-later.txt'), 'later original\n');
      git(at, ['add', '--', 'alpha.txt', 'z-later.txt']); commitFixture(at, 'batch missing leaves');
      fs.rmSync(path.join(at, 'alpha.txt')); fs.rmSync(path.join(at, 'z-later.txt'));
      const later = path.join(at, 'z-later.txt'), index = path.join(at, '.git', 'index');
      let indexAfterFirst, sentinelBefore;
      const hook = injectAfterHelper(path.join(at, '.git'), request => request.op === 'mutate', () => {
        indexAfterFirst = fs.readFileSync(index);
        fs.writeFileSync(later, 'batch external sentinel\n');
        sentinelBefore = snapshot(later);
      });
      let result; try { result = await restoreAllGit(at, { planned: true }); } finally { hook.restore(); }
      assert.equal(hook.fired(), 1, 'the later target must be created after the first item has committed its index refresh');
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(result.restored.map(item => item.path), ['alpha.txt']);
      assert.deepEqual(result.skipped.map(item => item.path), ['z-later.txt']);
      assert.match(result.skipped[0].reason, /git_restore_target_appeared|secure_files_(?:stale|exists)/);
      assert.deepEqual(snapshot(later), sentinelBefore, 'batch refusal must preserve the other process file');
      assert.ok(Buffer.isBuffer(indexAfterFirst), 'first item index refresh must have committed before injection');
      assert.deepEqual(fs.readFileSync(index), indexAfterFirst, 'later refusal must not alter index bytes after the first authorized refresh');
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
