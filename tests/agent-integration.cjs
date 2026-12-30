'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');

const text = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const write = (dir, file, bytes) => fs.writeFileSync(path.join(dir, file), bytes);
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
  cwd, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024,
  env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:GIT_|PI_GUI_)/i.test(k))),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' },
}).trim();

function digest(dir) {
  const hash = createHash('sha256');
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    hash.update(name + '\0');
    hash.update(fs.statSync(file).isDirectory() ? digest(file) : fs.readFileSync(file));
  }
  return hash.digest('hex');
}

let createService, count = 0;
async function ok(promise) {
  const result = await promise;
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.evidence, 'offline_git_fixture');
  assert.equal(result.appliedToSource, false);
  assert.equal(result.projectTests, 'not_run');
  return result;
}
async function denied(promise, code) {
  const result = await promise;
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, code);
}
async function check(title, test) {
  await test();
  console.log('ok ' + ++count + ' ' + title);
}

const files = [
  { path: 'main.txt', layer: 'worktree' }, { path: '暂存.txt', layer: 'index' },
  { path: 'old.txt', layer: 'head' }, { path: 'new.txt', layer: 'worktree' },
  { path: 'blob.bin', layer: 'worktree' }, { path: 'added.txt', layer: 'absent' },
];
const confirm = true;
function fixture() {
  const root = testTemp('pi-agent-integration-');
  const cwd = path.join(root, 'repo'), storageRoot = path.join(root, 'integration');
  fs.mkdirSync(cwd);
  fs.mkdirSync(storageRoot);
  git(cwd, 'init', '-q', '--template=', '-b', 'main');
  git(cwd, 'config', 'core.autocrlf', 'false');
  write(cwd, 'main.txt', 'one\ntwo\nthree\n');
  write(cwd, '暂存.txt', 'initial');
  write(cwd, 'old.txt', 'original');
  write(cwd, '.gitignore', 'ignored.txt\n');
  write(cwd, 'blob.bin', Buffer.from([0, 2, 4, 255]));
  git(cwd, 'add', '.');
  const commit = () => git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    'commit', '--allow-empty', '-qm', 'temporary base');
  commit();
  write(cwd, '暂存.txt', 'staged');
  git(cwd, 'add', '暂存.txt');
  write(cwd, '暂存.txt', 'later');
  write(cwd, 'main.txt', 'one\ntwo\ncurrent\n');
  write(cwd, 'old.txt', 'unselected');
  write(cwd, 'new.txt', 'selected');
  write(cwd, 'other.txt', 'omit');
  write(cwd, 'ignored.txt', 'ignored');
  write(cwd, '.env', 'synthetic');
  const paths = {};
  const state = { idle: true, allowed: true, work: () => {} };
  const { createStorePermissions } = require('../server/subagents/store-permissions.js');
  const options = { cwd, storageRoot, createStorePermissions, ownerId: 'attempt1', fixtureRoot: root,
    authors: { left: 'worker_a', right: 'worker_b' },
    authorize: () => state.allowed, confirmIdle: () => state.idle,
    implementFixture: task => {
      paths[task.side] = task.cwd;
      return state.work(task);
    } };
  const service = createService(options);
  async function prepare() {
    const { baselineId } = await ok(service.inspect({ files }));
    return (await ok(service.prepare({ files, baselineId, confirm }))).id;
  }
  const implement = (id, side) => service.implement({ id, side, confirm });
  return { cwd, root, storageRoot, state, paths, options, service, prepare, implement, commit };
}

(async () => {
  ({ createAgentIntegrationService: createService } = await import('../server/agent-integration/index.js'));
  await check('production closed, request cannot enable fixture mode or supply a command', async () => {
    const service = createService();
    assert.equal(service.capabilities().qualified, false);
    assert.equal(service.capabilities().canApply, false);
    assert.equal(service.capabilities().canMerge, false);
    for (const key of Object.keys(service).filter(k => k !== 'capabilities')) {
      await denied(service[key]({ fixtureRoot: 'x', command: 'unknown' }), 'p3_r3_unverified');
    }
    const { options, service: fixtureService, state } = fixture();
    await denied(fixtureService.inspect({ files, cwd: 'x' }), 'invalid_request');
    await denied(fixtureService.inspect({ files: [{ path: '../x', layer: 'head' }] }), 'unsafe_path');
    await denied(fixtureService.inspect({ files: [{ path: '.env', layer: 'worktree' }] }), 'sensitive_material');
    await denied(fixtureService.inspect({ files: [{ path: 'ignored.txt', layer: 'worktree' }] }), 'ignored_material');
    await denied(fixtureService.prepare({ files, baselineId: 'x', confirm: false }), 'invalid_request');
    await denied(createService({ ...options, authorize: async () => true }).inspect({ files }), 'permission_denied');
    await denied(createService({ ...options, storageRoot: options.cwd }).inspect({ files }), 'invalid_root');
    state.allowed = false;
    await denied(fixtureService.recover(), 'permission_denied');
  });

  await check('P4.1 + P4.4 real Git trees, selected layers, ordered trial, restart, retest, source including .git unchanged', async () => {
    const { cwd, service, options, state, paths, implement, storageRoot } = fixture();
    const before = digest(cwd);
    const { baselineId, baseline } = await ok(service.inspect({ files }));
    assert.equal(baseline.commit, git(cwd, 'rev-parse', 'HEAD'));
    assert.equal(baseline.selected[3].untracked, true);
    assert.equal(baseline.selected[4].material.binary, true);
    assert.equal(baseline.ignoredCount, 1);
    assert.deepEqual(baseline.excluded, ['.env', '.gitignore', 'other.txt']);
    const { id } = await ok(service.prepare({ files, baselineId, confirm }));
    const unstarted = await ok(service.compare({ id }));
    assert.deepEqual(unstarted.implementations.map(item => item.resultId), [null, null]);
    await denied(service.prepare({ files, baselineId, confirm }), 'resource_reserved');
    await denied(createService({ ...options, ownerId: 'another' }).recover({ id }), 'owner_mismatch');
    let release, entered;
    const waiting = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    state.work = async ({ cwd: dir, side }) => {
      assert.equal(text(dir, 'main.txt'), 'one\ntwo\ncurrent\n');
      assert.equal(text(dir, '暂存.txt'), 'staged');
      assert.equal(text(dir, 'old.txt'), 'original');
      assert.equal(text(dir, 'new.txt'), 'selected');
      assert.deepEqual(fs.readFileSync(path.join(dir, 'blob.bin')), Buffer.from([0, 2, 4, 255]));
      assert.deepEqual(fs.readdirSync(dir).sort(), ['.git', 'blob.bin', 'main.txt', 'new.txt', 'old.txt', '暂存.txt']);
      assert.equal(git(dir, 'show', ':暂存.txt'), 'staged');
      assert.equal(git(dir, 'remote'), '');
      if (side === 'left') {
        entered();
        await waiting;
        write(dir, 'main.txt', 'LEFT\ntwo\ncurrent\n');
        write(dir, 'added.txt', 'added');
      } else {
        write(dir, 'main.txt', 'one\nRIGHT\ncurrent\n');
        fs.unlinkSync(path.join(dir, 'old.txt'));
      }
    };
    const left = implement(id, 'left');
    await Promise.race([started, left.then(result => assert.fail(JSON.stringify(result)))]);
    await denied(service.compare({ id }), 'resource_busy');
    await denied(implement(id, 'left'), 'resource_busy');
    await ok(implement(id, 'right'));
    release();
    await ok(left);
    assert.notEqual(paths.left, paths.right);
    await denied(implement(id, 'left'), 'already_implemented');
    const comparison = await ok(service.compare({ id }));
    assert.deepEqual(comparison.overlaps, ['main.txt']);
    assert.deepEqual(comparison.conflicts, []);
    assert.equal(comparison.implementations[0].changes[0].added, 'LEFT\ntwo\ncurrent\n');
    assert.equal(comparison.implementations[1].changes[1].kind, 'deleted');
    assert.equal(comparison.implementations[0].authorId, 'worker_a');
    const { comparisonId } = comparison;
    const request = { id, comparisonId, order: ['left', 'right'], confirm };
    await denied(service.preview({ ...request, comparisonId: 'wrong' }), 'comparison_changed');
    const candidate = await ok(service.preview(request));
    const { candidateId } = candidate;
    const root = path.join(path.dirname(paths.left), candidateId);
    assert.equal(text(path.join(root, '0'), 'main.txt'), 'LEFT\ntwo\ncurrent\n');
    assert.equal(text(path.join(root, '1'), 'main.txt'), 'LEFT\nRIGHT\ncurrent\n');
    assert.equal(fs.existsSync(path.join(root, '1', 'old.txt')), false);
    assert.equal(text(path.join(root, '1'), 'added.txt'), 'added');
    const restarted = createService(options);
    const recovered = await ok(restarted.recover());
    assert.equal(recovered.id, id);
    assert.deepEqual(recovered.candidates, [candidateId]);
    const tested = await ok(restarted.retest({ id, candidateId }));
    assert.equal(tested.verification, 'material_only');
    assert.deepEqual(tested.steps, candidate.steps);
    write(path.join(root, '1'), 'added.txt', 'tamper');
    await denied(restarted.retest({ id, candidateId }), 'candidate_changed');
    await denied(restarted.recover({ id }), 'candidate_changed');
    await denied(service.archive({ id, comparisonId, confirm }), 'candidate_changed');
    write(path.join(root, '1'), 'added.txt', 'added');
    state.idle = false;
    await denied(service.archive({ id, comparisonId, confirm }), 'cleanup_pending');
    state.idle = true;
    assert.equal((await ok(service.archive({ id, comparisonId, confirm }))).filesRetained, true);
    assert.equal(fs.readdirSync(storageRoot).some(name => name.endsWith('.archived-' + id)), true);
    await denied(restarted.recover({ id }), 'run_missing');
    assert.equal(digest(cwd), before);
  });

  await check('P4.2 same-line conflict, restart preserves both implementations without trial or merge', async () => {
    const { prepare, implement, state, service, paths, options, cwd } = fixture();
    const before = digest(cwd);
    const id = await prepare();
    state.work = task => write(task.cwd, 'main.txt', 'one\n' + task.side + '\ncurrent\n');
    await Promise.all(['left', 'right'].map(side => ok(implement(id, side))));
    const { comparisonId, conflicts } = await ok(service.compare({ id }));
    assert.deepEqual(conflicts, [{ path: 'main.txt', reason: 'line_conflict', lines: [2] }]);
    await denied(service.preview({ id, comparisonId, order: ['right', 'left'], confirm }), 'integration_conflict');
    const recovered = await ok(createService(options).recover({ id }));
    assert.deepEqual(recovered.conflicts, conflicts);
    assert.deepEqual(recovered.candidates, []);
    assert.equal(recovered.comparisonId, comparisonId);
    for (const side of ['left', 'right']) assert.equal(text(paths[side], 'main.txt'), 'one\n' + side + '\ncurrent\n');
    assert.equal(digest(cwd), before);
    write(paths.left, 'main.txt', 'changed after receipt');
    await denied(service.compare({ id }), 'result_changed');
  });

  await check('P4.3 replaced worktree, swapped Git identity and missing receipt never qualify', async () => {
    const { service, options, paths, prepare, implement, state } = fixture();
    const id = await prepare();
    state.work = ({ cwd }) => write(cwd, 'main.txt', 'evidence');
    await ok(implement(id, 'left'));
    const left = paths.left, saved = left + '-retained';
    fs.renameSync(left, saved);
    fs.cpSync(saved, left, { recursive: true });
    await denied(createService(options).recover({ id }), 'tree_changed');
    fs.renameSync(left, left + '-copy');
    fs.renameSync(saved, left);
    const head = path.join(left, '.git', 'HEAD');
    const initial = fs.readFileSync(head);
    fs.writeFileSync(head, 'ref: refs/heads/changed\n');
    await denied(service.compare({ id }), 'tree_changed');
    fs.writeFileSync(head, initial);
    fs.unlinkSync(path.join(path.dirname(left), 'left.result.json'));
    await denied(service.recover({ id }), 'unowned_changes');
    assert.equal(text(left, 'main.txt'), 'evidence');
  });

  await check('P4.3 common Git held across sibling worktrees, unrelated ref move and branch drift block recovery', async () => {
    const { cwd, options, service, root, prepare, commit } = fixture();
    const sibling = path.join(root, 'sibling');
    git(cwd, 'worktree', 'add', '-q', '-b', 'sibling', sibling);
    const siblingApi = createService({ ...options, cwd: sibling, ownerId: 'attempt2' });
    const scope = [{ path: 'main.txt', layer: 'worktree' }];
    const { baselineId } = await ok(siblingApi.inspect({ files: scope }));
    const id = await prepare();
    await denied(siblingApi.prepare({ files: scope, baselineId, confirm }), 'resource_reserved');
    await denied(siblingApi.recover({ id }), 'owner_mismatch');
    const lock = path.join(cwd, '.git', 'refs', 'heads', 'main.lock');
    fs.writeFileSync(lock, 'reserved', { flag: 'wx' });
    await denied(service.recover({ id }), 'git_busy');
    assert.equal(fs.readFileSync(lock, 'utf8'), 'reserved');
    fs.unlinkSync(lock);
    git(sibling, 'branch', 'competing');
    await denied(createService(options).recover({ id }), 'baseline_changed');
    git(sibling, 'branch', '-D', 'competing');
    await ok(service.recover({ id }));
    commit();
    await denied(createService(options).recover({ id }), 'baseline_changed');
    const fresh = await ok(service.inspect({ files }));
    await denied(service.prepare({ files, baselineId: fresh.baselineId, confirm }), 'resource_reserved');
  });

  await check('P4.3 unknown worker cleanup persists across restart, no automatic retry or reassignment', async () => {
    const { prepare, state, options, service, implement, paths } = fixture();
    const id = await prepare();
    state.work = task => {
      write(task.cwd, 'main.txt', 'retain me');
      state.idle = false;
    };
    await denied(implement(id, 'left'), 'cleanup_pending');
    state.idle = true;
    await denied(createService(options).recover({ id }), 'resource_busy');
    await denied(implement(id, 'left'), 'resource_busy');
    await denied(service.archive({ id, comparisonId: 'x', confirm }), 'resource_busy');
    assert.equal(text(paths.left, 'main.txt'), 'retain me');
  });

  await check('chosen bytes and authorization rechecked, unsafe material and unowned output refused', async () => {
    const { cwd, root, prepare, service, options, state, implement } = fixture();
    const { baselineId } = await ok(service.inspect({ files }));
    write(cwd, 'new.txt', 'replacement');
    await denied(service.prepare({ files, baselineId, confirm }), 'baseline_changed');
    const link = path.join(cwd, 'linked.txt');
    fs.linkSync(path.join(cwd, 'new.txt'), link);
    await denied(service.inspect({ files }), 'unsafe_file');
    fs.unlinkSync(link);
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    write(outside, 'note.txt', 'outside');
    fs.symlinkSync(outside, path.join(cwd, 'escape'), 'junction');
    await denied(service.inspect({ files: [{ path: 'escape/note.txt', layer: 'worktree' }] }), 'directory_changed');
    const id = await prepare();
    state.work = ({ cwd }) => write(cwd, 'extra.txt', 'unowned');
    await denied(implement(id, 'left'), 'undeclared_output');
    await denied(createService(options).recover({ id }), 'resource_busy');
    assert.equal(text(outside, 'note.txt'), 'outside');
  });
  await check('ref moves and permission revocation during a read invalidate evidence before admission', async () => {
    const { cwd, options, storageRoot } = fixture();
    let moved = false;
    const service = createService({ ...options, authorize: ({ phase }) => {
      if (phase === 'refs_read' && !moved) {
        moved = true;
        git(cwd, 'branch', 'moved-during-read');
      }
      return true;
    } });
    await denied(service.inspect({ files }), 'baseline_changed');
    assert.equal(moved, true);
    const revoked = createService({ ...options, authorize: ({ phase }) => phase !== 'refs_read' });
    await denied(revoked.inspect({ files }), 'permission_denied');
    assert.deepEqual(fs.readdirSync(storageRoot), []);
  });
  console.log('Agent integration: ' + count + ' scenarios passed (offline Git fixtures)');
})().catch(error => { console.error(error); process.exitCode = 1; });
