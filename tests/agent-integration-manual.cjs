'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { testTemp } = require('./fixtures/test-temp.cjs');

function digest(root) {
  const hash = createHash('sha256');
  for (const name of fs.readdirSync(root).sort()) {
    const file = path.join(root, name);
    hash.update(name + '\0').update(fs.statSync(file).isDirectory() ? digest(file) : fs.readFileSync(file));
  }
  return hash.digest('hex');
}

async function fixture(project) {
  const root = project ? path.dirname(project) : testTemp('pi-manual-preview-');
  const cwd = project || path.join(root, 'repo'), storageRoot = path.join(root, 'private');
  if (!project) fs.mkdirSync(cwd);
  fs.mkdirSync(storageRoot);
  fs.mkdirSync(path.join(cwd, 'src'));
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-c', 'core.autocrlf=false', ...args], { cwd, windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|PI_GUI_)/i.test(k))),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' } });
  git('init', '--quiet', '--template=', '-b', 'main');
  const files = ['src/方案.txt', 'notes.md'];
  const write = (name, data) => fs.writeFileSync(path.join(cwd, name), data);
  write(files[0], 'alpha\r\nbeta\r\ngamma\r\n');
  write(files[1], 'baseline');
  write('large.txt', 'f'.repeat(32769));
  write('binary', Buffer.from([0, 1, 2]));
  write('.env', 'test only');
  git('add', '.');
  git('-c', 'user.name=Preview', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  write(files[1], 'selected staged copy');
  git('add', 'notes.md');
  write(files[1], 'selected working copy');
  write('.gitignore', 'ignored.txt\n');
  write('ignored.txt', 'ignored');
  write('untracked', 'outside');
  const { createAgentIntegrationService: factory } = await import('../server/agent-integration/index.js');
  const { createStorePermissions } = require('../server/subagents/store-permissions.js');
  const options = { cwd, storageRoot, createStorePermissions, ownerId: 'project/workspace/attempt', authorize: () => true };
  return { files, root, cwd, write, storageRoot, options, factory, service: factory(options), git };
}

async function main() {
  await privacy();
  const { files, cwd, write, storageRoot, options, factory, service, git } = await fixture();
  const pass = async call => {
    const r = await call;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.evidence, 'manual_local_text');
    assert.equal(r.projectTests, 'not_run');
    assert.equal(r.appliedToSource, false);
    return r;
  };
  const reject = async (call, code) => {
    const r = await call;
    assert.equal(r.ok, false);
    assert.equal(r.code, code);
  };
  await monotonicRecovery(pass, reject);
  const inspect = name => service.inspect({ files: [name] });
  const before = digest(cwd);
  assert.equal(service.capabilities().manual, true);
  assert.equal(service.capabilities().canExecute, false);
  await reject(service.implement({}), 'p3_r3_unverified');
  await reject(factory({ ...options, authorize: () => Promise.resolve(true) }).inspect({ files }), 'permission_denied');
  await reject(factory({ ...options, storageRoot: cwd }).inspect({ files }), 'invalid_root');
  await reject(factory({ ...options, protectedRoots: [path.join(cwd, 'src')] }).inspect({ files }), 'protected_path');
  await reject(inspect('binary'), 'unsupported_text');
  await reject(inspect('large.txt'), 'material_limit');
  await reject(inspect('.env'), 'sensitive_material');
  await reject(inspect('../outside'), 'unsafe_path');
  await reject(inspect('untracked'), 'untracked_or_unsupported');
  await reject(inspect('ignored.txt'), 'untracked_or_unsupported');
  assert.equal(git('show', ':notes.md').toString(), 'selected staged copy');
  await reject(service.inspect({ files: [...files, files[0]] }), 'path_conflict');
  await reject(service.inspect({ files: new Array(9).fill('notes.md') }), 'selection_required');
  assert.deepEqual(fs.readdirSync(storageRoot), []);
  const baseline = await pass(service.inspect({ files }));
  assert.equal(baseline.files[1].text, 'selected working copy');
  assert.deepEqual(baseline.coverage, { omittedTracked: 3, differentFromIndex: ['notes.md'] });
  const start = { files, baselineId: baseline.baselineId, confirm: true };
  await reject(service.prepare({ ...start, confirm: false }), 'invalid_request');
  let v = await pass(service.prepare(start));
  const key = () => ({ id: v.id, revision: v.revision });
  assert.equal(v.privateGit, true);
  const dir = path.join(storageRoot, fs.readdirSync(storageRoot)[0]);
  const gitAt = (name, ...args) => git('-C', path.join(dir, name), ...args).toString('utf8');
  for (const side of ['left-0', 'right-0']) {
    assert.equal(gitAt(side, 'rev-parse', '--is-inside-work-tree').trim(), 'true');
    assert.equal(gitAt(side, 'remote'), '');
    assert.equal(gitAt(side, 'show', ':0.txt'), baseline.files[0].text);
    assert.equal(gitAt(side, 'show', ':1.txt'), baseline.files[1].text);
  }
  const stale = key();
  const edit = (side, text) => ({ ...key(), side, index: 0, text, confirm: true });
  await reject(service.save({ ...edit('left', 'x'), path: 'notes.md' }), 'invalid_request');
  await reject(service.save({ ...edit('left', 'x'), index: -1 }), 'invalid_request');
  await reject(service.save(edit('left', '\x00')), 'unsupported_text');
  await reject(service.save(edit('left', '啊'.repeat(20000))), 'material_limit');
  v = await pass(service.save(edit('left', 'first\nbeta\ngamma\n')));
  assert.equal(v.left[0].text, 'first\r\nbeta\r\ngamma\r\n');
  assert.equal(v.right[0].text, baseline.files[0].text);
  await reject(service.save({ ...edit('right', 'something'), ...stale }), 'stale_run');
  v = await pass(service.save(edit('right', 'second\nbeta\ngamma\n')));
  assert.deepEqual(v.conflicts[0].lines, [1]);
  const conflictSnapshot = digest(dir);
  const recovered = await pass(factory(options).recover());
  assert.deepEqual(recovered.conflicts, v.conflicts);
  assert.deepEqual(recovered.left, v.left);
  assert.deepEqual(recovered.right, v.right);
  assert.equal(recovered.candidate, null);
  const preview = () => service.preview({ ...key(), comparisonId: v.comparisonId, confirm: true });
  // Independent Git oracle. -p emits the conflict on stdout, leaving the
  // immutable copies untouched. The product never invokes this command.
  assert.throws(() => gitAt('left-1', 'merge-file', '-p', '--diff3', '0.txt', '../base-0/0.txt', '../right-2/0.txt'),
    error => error.status === 1 && /<<<<<<<[\s\S]*first[\s\S]*alpha[\s\S]*second[\s\S]*>>>>>>>/.test(error.stdout));
  await reject(service.preview({ ...key(), comparisonId: v.comparisonId, confirm: true, apply: true }), 'invalid_request');
  await reject(preview(), 'integration_conflict');
  assert.equal(digest(dir), conflictSnapshot);
  assert.equal(digest(cwd), before);
  v = await pass(service.save(edit('right', 'alpha\nsecond\ngamma\n')));
  v = await pass(preview());
  assert.equal(v.candidate.files[0].text, 'first\r\nsecond\r\ngamma\r\n');
  const candidateId = v.candidate.candidateId;
  await reject(service.retest({ ...key(), candidateId, command: 'blocked' }), 'invalid_request');
  assert.equal(gitAt('candidate-' + v.revision, 'show', ':0.txt'), v.left[0].text);
  const isolated = digest(dir);
  const previous = side => factory(options).compare({ ...key(), previous: side });
  await reject(previous('unknown'), 'invalid_request');
  assert.deepEqual((await pass(previous('right'))).edit, { side: 'right', index: 0, text: recovered.right[0].text });
  assert.deepEqual((await pass(previous('left'))).edit, { side: 'left', index: 0, text: baseline.files[0].text });
  const oldFile = path.join(dir, 'right-2', '0.txt');
  fs.writeFileSync(oldFile, 'edited outside');
  await reject(previous('right'), 'tree_changed');
  fs.writeFileSync(oldFile, recovered.right[0].text);
  assert.match(gitAt('candidate-' + v.revision, '-c', 'diff.autoRefreshIndex=false', 'diff', '--no-ext-diff', '--no-textconv'), /\+second/);
  assert.equal(digest(dir), isolated);
  assert.equal(gitAt('left-1', 'show', ':0.txt'), baseline.files[0].text);
  const review = decision => ({ ...key(), candidateId: v.candidate.candidateId, confirm: true, decision });
  const headLock = path.join(cwd, '.git', 'refs', 'heads', 'main.lock');
  const packedLock = path.join(cwd, '.git', 'packed-refs.lock');
  const indexLock = path.join(cwd, '.git', 'index.lock');
  const held = dir + '.busy';
  fs.mkdirSync(held);
  await reject(factory(options).save(review('accepted')), 'resource_busy');
  await reject(factory(options).recover(), 'resource_busy');
  fs.rmdirSync(held);
  for (const lock of [headLock, indexLock, packedLock]) {
    fs.writeFileSync(lock, '');
    await reject(factory(options).recover(), 'git_busy');
    await reject(service.save(review('accepted')), 'git_busy');
    fs.unlinkSync(lock);
  }
  assert.equal(digest(dir), isolated);
  const originalRight = path.join(dir, 'right-3');
  fs.renameSync(originalRight, dir + '-kept');
  fs.cpSync(dir + '-kept', originalRight, { recursive: true });
  await reject(factory(options).recover(), 'tree_changed');
  await reject(service.archive({ ...key(), confirm: true }), 'tree_changed');
  fs.renameSync(originalRight, dir + '-replacement');
  fs.renameSync(dir + '-kept', originalRight);
  assert.equal(digest(dir), isolated);
  const predecessor = path.join(dir, 'state-1.json');
  const prior = fs.readFileSync(predecessor);
  fs.writeFileSync(predecessor, '{}');
  await reject(factory(options).recover(), 'invalid_evidence');
  await reject(service.save(review('accepted')), 'invalid_evidence');
  fs.writeFileSync(predecessor, prior);
  let swapped = false;
  const displaced = held + '-displaced';
  const lostLease = factory({ ...options, authorize() {
    const pending = fs.readdirSync(storageRoot).find(name => name.includes('-unpublished-'));
    if (!swapped && pending && fs.existsSync(path.join(storageRoot, pending, 'state-' + (v.revision + 1) + '.json'))) {
      swapped = true;
      fs.renameSync(held, displaced);
      fs.mkdirSync(held);
      fs.writeFileSync(path.join(held, 'owner'), 'second writer');
    }
    return true;
  } });
  await reject(lostLease.save(review('accepted')), 'recovery_required');
  assert.equal(swapped, true);
  assert.equal(digest(dir), isolated);
  assert.equal(fs.readFileSync(path.join(held, 'owner'), 'utf8'), 'second writer');
  await reject(service.recover(), 'resource_busy');
  fs.unlinkSync(path.join(held, 'owner'));
  fs.rmdirSync(held);
  fs.rmdirSync(displaced);
  await reject(service.save({ ...review('accepted'), command: 'no' }), 'invalid_request');
  await reject(service.save({ ...review('accepted'), candidateId: '0'.repeat(64) }), 'candidate_changed');
  await reject(service.save(review('applied')), 'invalid_request');
  const metadata = path.join(dir, 'right-3', '.git', 'HEAD');
  const head = fs.readFileSync(metadata);
  fs.writeFileSync(metadata, 'ref: refs/heads/moved\n');
  await reject(service.save(review('accepted')), 'tree_changed');
  await reject(service.archive({ ...key(), confirm: true }), 'tree_changed');
  fs.writeFileSync(metadata, head);
  assert.deepEqual((await pass(factory(options).recover())).candidate, v.candidate);
  assert.equal((await pass(service.retest({ ...key(), candidateId }))).retested, true);
  const lateAcceptance = review('accepted');
  v = await pass(service.save(review('changes_requested')));
  await reject(factory(options).save(lateAcceptance), 'stale_run');
  assert.equal((await pass(factory(options).recover())).candidate.decision, 'changes_requested');
  await reject(service.save(review('accepted')), 'candidate_changed');
  v = await pass(service.save(edit('left', 'revised\nbeta\ngamma\n')));
  assert.equal(v.candidate, null);
  const historicalReview = path.join(dir, 'review-5.json');
  const decisionBytes = fs.readFileSync(historicalReview);
  fs.writeFileSync(historicalReview, '{');
  await reject(factory(options).recover(), 'invalid_evidence');
  fs.writeFileSync(historicalReview, decisionBytes);
  await reject(service.retest({ ...key(), candidateId }), 'candidate_changed');
  const trial = order => service.preview({ ...key(), comparisonId: v.comparisonId, order, confirm: true });
  await reject(trial(['left', 'left']), 'invalid_request');
  v = await pass(trial(['right', 'left']));
  assert.equal(gitAt('candidate-' + v.revision, 'show', ':0.txt'), v.right[0].text);
  assert.equal(v.candidate.decision, undefined);
  assert.equal(digest(cwd), before);
  const file = path.join(dir, 'candidate-' + v.revision, '0.txt');
  const saved = fs.readFileSync(file);
  fs.writeFileSync(file, 'tamper');
  await reject(service.retest({ ...key(), candidateId: v.candidate.candidateId }), 'tree_changed');
  fs.writeFileSync(file, saved);
  let changedDuringReview = false;
  const lateTamper = factory({ ...options, authorize() {
    if (!changedDuringReview && fs.readdirSync(storageRoot).some(name =>
      name.includes('-unpublished-') && fs.existsSync(path.join(storageRoot, name, 'state-' + (v.revision + 1) + '.json')))) {
      fs.writeFileSync(file, 'changed during review');
      changedDuringReview = true;
    }
    return true;
  } });
  await reject(lateTamper.save(review('accepted')), 'tree_changed');
  assert.equal(changedDuringReview, true);
  fs.writeFileSync(file, saved);
  assert.deepEqual((await pass(factory(options).recover())).candidate, v.candidate);
  v = await pass(service.save(review('accepted')));
  assert.equal((await pass(factory(options).recover())).candidate.decision, 'accepted');
  assert.equal(digest(cwd), before);
  v = await pass(service.save(edit('left', 'a'.repeat(20000) + '\nbeta\ngamma\n')));
  v = await pass(service.save(edit('right', 'alpha\n' + 'b'.repeat(20000) + '\ngamma\n')));
  await reject(preview(), 'material_limit');
  assert.equal((await pass(service.recover())).revision, v.revision);
  v = await pass(service.save(edit('left', 'small\nbeta\ngamma\n')));
  v = await pass(preview());
  // A concurrent source edit after provisional review creation must neither
  // publish the review nor strand the preceding, fully saved revision.
  let moved = false;
  const racing = factory({ ...options, authorize() {
    const label = 'review-' + (v.revision + 1) + '.json';
    if (!moved && fs.readdirSync(storageRoot).some(name => fs.existsSync(path.join(storageRoot, name, label)))) {
      moved = true;
      write(files[1], 'source moved');
    }
    return true;
  } });
  const priorTree = digest(dir);
  await reject(racing.save(review('accepted')), 'baseline_changed');
  assert.equal(moved, true);
  assert.equal(digest(dir), priorTree);
  await reject(service.save(review('accepted')), 'baseline_changed');
  await reject(service.compare(key()), 'baseline_changed');
  const drift = await pass(service.recover());
  assert.equal(drift.state, 'stale');
  assert.equal(drift.revision, v.revision);
  assert.equal(drift.candidate, undefined);
  write(files[1], baseline.files[1].text);
  assert.deepEqual((await pass(factory(options).recover())).candidate, v.candidate);
  write(files[1], 'source moved');
  await pass(service.archive({ ...key(), confirm: true }));
  assert.equal((await pass(service.recover())).state, 'empty');
  assert.equal(fs.readdirSync(storageRoot).some(name => name.endsWith(v.id)), true);
  await reject(service.prepare(start), 'baseline_changed');
  const hard = path.join(cwd, 'alias');
  fs.linkSync(path.join(cwd, files[0]), hard);
  await reject(service.inspect({ files }), 'unsafe_file');
  fs.unlinkSync(hard);
  git('add', 'notes.md');
  const link = path.join(path.dirname(cwd), 'linked');
  git('worktree', 'add', '-q', '-b', 'child', link);
  await pass(factory({ ...options, cwd: link }).inspect({ files }));
  const ready = await pass(service.inspect({ files }));
  git('pack-refs', '--all');
  const prepared = await pass(service.prepare({ files, baselineId: ready.baselineId, confirm: true }));
  git('-c', 'user.name=Preview', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'new tip');
  assert.equal((await pass(service.recover())).state, 'stale');
  await pass(service.archive({ id: prepared.id, revision: 0, confirm: true }));
  const refreshed = await pass(service.inspect({ files }));
  v = await pass(service.prepare({ files, baselineId: refreshed.baselineId, confirm: true }));
  let allowed = true;
  const revocable = factory({ ...options, authorize: () => allowed });
  allowed = false;
  await reject(revocable.save(edit('left', 'revoked')), 'permission_denied');
  // A failed lock release must prevent another writer from being admitted.
  const lock = path.join(storageRoot, fs.readdirSync(storageRoot).find(n => /^integration-[0-9a-f]{32}$/.test(n)) + '.busy');
  const marker = path.join(lock, 'retained');
  const interrupted = factory({ ...options, authorize() {
    if (fs.existsSync(lock) && !fs.existsSync(marker)) fs.writeFileSync(marker, 'fixture');
    return true;
  } });
  await reject(interrupted.save(edit('left', 'saved')), 'recovery_required');
  await reject(factory(options).recover(), 'resource_busy');
  await reject(service.save(edit('left', 'retry')), 'resource_busy');
  fs.unlinkSync(marker);
  fs.rmdirSync(lock);
  v = await pass(factory(options).recover());
  assert.equal(v.revision, 1);
  assert.equal(v.left[0].text, 'saved');
  await reject(service.compare({ ...key(), previous: 'right' }), 'missing_implementation');
  assert.equal((await pass(service.compare({ ...key(), previous: 'left' }))).edit.text, refreshed.files[0].text);
  const active = fs.readdirSync(storageRoot).find(n => /^integration-[0-9a-f]{32}$/.test(n));
  fs.unlinkSync(path.join(storageRoot, active, 'state-1.json'));
  await reject(service.recover(), 'recovery_required');
  await reject(service.save({ ...edit('left', 'stale'), revision: 0 }), 'recovery_required');
  await repeatedConflicts(pass, reject);
  console.log('Manual integration passed: selection, isolation, edits, conflicts, revision, recovery, candidate, archive and linked Git');
}

async function privacy() {
  const { createStorePermissions } = require('../server/subagents/store-permissions.js');
  const { createAgentMaterial } = require('../server/agent-material/index.js');
  const { cwd, storageRoot, files, service, write, git, factory, options } = await fixture();
  const grantRead = target => {
    if (process.platform === 'win32') execFileSync('icacls.exe', [target, '/grant', '*S-1-5-32-545:(OI)(CI)(RX)'],
      { windowsHide: true, timeout: 10000 });
    else fs.chmodSync(target, 0o755);
  };
  grantRead(storageRoot);
  const sensitive = '{"apiKey":"fixture-only"}';
  write('auth.json', '{}');
  write('example.json', sensitive);
  git('add', 'auth.json', 'example.json');
  const selected = ['auth.json', 'example.json'];
  const shared = await createAgentMaterial({ cwd }).preview({ files: selected });
  assert.deepEqual(shared.excluded.map(item => item.reason), ['sensitive_path', 'secret']);
  const blocked = async call => assert.deepEqual(await call, { ok: false, code: 'sensitive_material' });
  for (const name of selected) {
    await blocked(service.inspect({ files: [name] }));
    await blocked(service.prepare({ files: [name], baselineId: '0'.repeat(64), confirm: true }));
  }
  assert.deepEqual(fs.readdirSync(storageRoot), []);
  const { baselineId } = await service.inspect({ files });
  const start = { files, baselineId, confirm: true };
  const denied = factory({ ...options, authorize: () => !fs.readdirSync(storageRoot).some(n => n.includes('-unpublished-')) });
  assert.deepEqual(await denied.prepare(start), { ok: false, code: 'permission_denied' });
  const pending = fs.readdirSync(storageRoot).find(n => n.includes('-unpublished-'));
  assert.deepEqual(fs.readdirSync(path.join(storageRoot, pending)), []);
  const run = await service.prepare(start);
  assert.equal(run.ok, true);
  const save = { id: run.id, revision: 0, side: 'left', index: 0, confirm: true };
  // The authorization callback can run after initialization. Revoke privacy
  // on the new empty staging directory and require zero payload writes.
  let drifted;
  const drift = factory({ ...options, authorize() {
    const stage = fs.readdirSync(storageRoot).find(n => n.includes('-unpublished-') && n !== pending);
    if (stage && !drifted) {
      drifted = path.join(storageRoot, stage);
      grantRead(drifted);
    }
    return true;
  } });
  const deniedPrivacy = { ok: false, code: 'privacy_unavailable' };
  const attempted = await drift.save({ ...save, text: 'must stay private' });
  assert.equal(attempted.code, deniedPrivacy.code);
  assert.deepEqual(fs.readdirSync(drifted), []);
  assert.equal((await service.recover()).revision, 0);
  await blocked(service.save({ ...save, text: sensitive }));
  const active = path.join(storageRoot, fs.readdirSync(storageRoot).find(name => /^integration-[0-9a-f]{32}$/.test(name)));
  const left = await service.save({ ...save, text: 'changed' });
  assert.equal(left.revision, 1);
  createStorePermissions().check(active, true);
  for (const name of ['state-0.json', 'state-1.json', 'base-0/0.txt', 'left-0/0.txt', 'right-0/0.txt', 'left-1/0.txt', 'left-1/.git/index']) {
    createStorePermissions().check(path.join(active, name), false);
  }
  assert.throws(() => createStorePermissions().check(storageRoot, true));
  // Even a checksum-valid legacy record must pass today's path screen.
  const { store, load } = require('../server/agent-integration/ownership.js');
  const state = path.join(active, 'state-1.json');
  const original = load(state);
  fs.unlinkSync(state);
  store(state, { ...original, files: ['auth.json', files[1]] });
  await blocked(factory(options).recover());
  fs.unlinkSync(state);
  store(state, original);
  assert.equal((await factory(options).recover()).revision, 1);
  if (process.platform === 'win32') {
    const file = path.join(active, 'left-1/.git/index');
    execFileSync('icacls.exe', [file, '/grant', '*S-1-5-32-545:(R)'], { windowsHide: true });
    assert.deepEqual(await service.recover(), deniedPrivacy);
    execFileSync('icacls.exe', [file, '/remove:g', '*S-1-5-32-545'], { windowsHide: true });
    assert.equal((await service.recover()).revision, 1);
  }
  grantRead(active);
  assert.deepEqual(await service.recover(), { ok: false, code: 'privacy_unavailable' });
  assert.deepEqual(await service.save({ ...save, revision: 1, text: 'no' }), { ok: false, code: 'privacy_unavailable' });
  assert.equal(fs.existsSync(path.join(active, 'state-2.json')), false);
  console.log('P4 private ACL, reauthorization and shared material screen passed');
}

async function repeatedConflicts(pass, reject) {
  const { files, cwd, write, service, storageRoot, options, factory, git } = await fixture();
  const lines = Array.from({ length: 104 }, (_, i) => 'base ' + i);
  write(files[0], lines.join('\r\n'));
  const before = digest(cwd);
  const { baselineId } = await pass(service.inspect({ files }));
  let run = await pass(service.prepare({ files, baselineId, confirm: true }));
  const dir = path.join(storageRoot, fs.readdirSync(storageRoot)[0]);
  const key = () => ({ id: run.id, revision: run.revision });
  const save = async (side, text) => {
    run = await pass(service.save({ ...key(), side, index: 0, text, confirm: true }));
  };
  const preview = () => service.preview({ ...key(), comparisonId: run.comparisonId, confirm: true });
  await save('left', lines.map(line => line + ' A').join('\n'));
  await save('right', lines.map(line => line + ' B').join('\n'));
  assert.equal(run.conflicts[0].lines.length, 100);
  assert.equal(run.conflicts[0].totalLines, 104);
  await reject(preview(), 'integration_conflict');
  await save('right', 'different length');
  assert.equal(run.conflicts[0].reason, 'structural_conflict');
  await reject(preview(), 'integration_conflict');
  const { edit } = await pass(factory(options).compare({ ...key(), previous: 'right' }));
  await save(edit.side, edit.text.replace(/\r\n/g, '\n'));
  assert.equal(run.right[0].text, edit.text);
  assert.equal(run.conflicts[0].totalLines, 104);
  await save('left', ['A', ...lines.slice(1)].join('\n'));
  await save('right', [...lines.slice(0, -1), 'B'].join('\n'));
  const merged = git('-C', dir, 'merge-file', '-p', 'left-5/0.txt', 'base-0/0.txt', 'right-6/0.txt');
  run = await pass(preview());
  const candidateId = run.candidate.candidateId;
  const snapshot = digest(dir);
  for (let i = 0; i < 2; i++) {
    const check = await pass(factory(options).retest({ ...key(), candidateId }));
    assert.equal(check.retested, true);
    assert.deepEqual(check.candidate, run.candidate);
    assert.equal(check.candidate.files[0].text, merged.toString('utf8'));
  }
  assert.equal(digest(dir), snapshot);
  assert.equal(digest(cwd), before);
}

async function monotonicRecovery(pass, reject) {
  const { cwd, root, files, storageRoot, options, factory, service } = await fixture();
  const source = digest(cwd);
  const { baselineId } = await pass(service.inspect({ files }));
  const start = { files, baselineId, confirm: true };
  const key = run => ({ id: run.id, revision: run.revision });
  const edit = (run, side, text) => ({ ...key(run), side, index: 0, text, confirm: true });
  const reopen = () => factory(options);
  const prepare = await pass(service.prepare(start));
  const active = path.join(storageRoot, fs.readdirSync(storageRoot)[0]);
  const left = await pass(reopen().save(edit(prepare, 'left', 'first\nbeta\ngamma\n')));
  const both = await pass(reopen().save(edit(left, 'right', 'alpha\nsecond\ngamma\n')));
  const preview = () => reopen().preview({ ...key(both), comparisonId: both.comparisonId, confirm: true });
  const candidate = await pass(preview());
  const decide = decision => ({ ...key(candidate), candidateId: candidate.candidate.candidateId, decision, confirm: true });
  const current = await pass(reopen().save(decide('accepted')));

  const held = path.join(root, 'snapshot');
  fs.mkdirSync(held);
  const move = (from, to, names) => {
    for (const name of names) fs.renameSync(path.join(from, name), path.join(to, name));
  };
  const decision = ['state-4.json', 'review-4.json'];
  const trial = ['state-3.json', 'candidate-3'];
  const latest = digest(active);
  move(active, held, decision);
  const older = digest(active);
  await reject(reopen().recover(), 'recovery_required');
  await reject(reopen().save(decide('changes_requested')), 'recovery_required');
  assert.equal(digest(active), older);
  move(active, held, trial);
  const beforeTrial = digest(active);
  await reject(reopen().recover(), 'recovery_required');
  await reject(preview(), 'recovery_required');
  assert.equal(digest(active), beforeTrial);
  move(held, active, [...trial, ...decision]);
  assert.equal(digest(active), latest);
  assert.deepEqual((await pass(reopen().recover())).candidate, current.candidate);

  // A separate process can publish a valid continuation. A full old snapshot
  // also remains readable after a restart with no independent witness.
  const child = (method, request) => JSON.parse(execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs');
    const { options, method, request } = JSON.parse(fs.readFileSync(0, 'utf8'));
    const { createAgentIntegrationService } = require('./server/agent-integration/index.js');
    const { createStorePermissions } = require('./server/subagents/store-permissions.js');
    createAgentIntegrationService({ ...options, createStorePermissions, authorize: () => true })[method](request)
      .then(result => process.stdout.write(JSON.stringify(result)))`], {
    cwd: path.resolve(__dirname, '..'), input: JSON.stringify({ options, method, request }), encoding: 'utf8',
    windowsHide: true, timeout: 30000,
  }));
  const higher = await pass(child('save', edit(current, 'left', 'revised\nbeta\ngamma\n')));
  assert.equal(higher.revision, current.revision + 1);
  assert.equal((await pass(reopen().recover())).revision, higher.revision);
  move(active, held, ['state-5.json']);
  assert.equal(child('recover').code, 'recovery_required'); // Incomplete snapshot even after restart.
  move(active, held, ['left-5']);
  assert.equal(digest(active), latest);
  await reject(reopen().recover(), 'recovery_required'); // Recovery itself advanced the parent witness.
  await reject(reopen().save(edit(current, 'right', 'old edit')), 'recovery_required');
  const restarted = await pass(child('recover'));
  assert.equal(restarted.revision, current.revision);
  assert.deepEqual(restarted.candidate, current.candidate);
  assert.equal(digest(active), latest);
  move(held, active, ['left-5', 'state-5.json']);
  assert.equal((await pass(reopen().recover())).revision, higher.revision);

  const displaced = path.join(root, 'displaced');
  fs.renameSync(active, displaced);
  await reject(reopen().recover(), 'recovery_required');
  await reject(reopen().prepare(start), 'recovery_required');
  fs.renameSync(displaced, active);
  fs.renameSync(storageRoot, displaced);
  fs.mkdirSync(storageRoot);
  await reject(reopen().recover(), 'recovery_required');
  await reject(reopen().prepare(start), 'recovery_required');
  assert.deepEqual(fs.readdirSync(storageRoot), []);
  fs.rmdirSync(storageRoot);
  fs.renameSync(displaced, storageRoot);
  assert.equal((await pass(reopen().recover())).revision, higher.revision);

  await pass(reopen().archive({ ...key(higher), confirm: true }));
  assert.equal((await pass(reopen().recover())).state, 'empty');
  const archived = active + '-archived-' + higher.id;
  fs.renameSync(archived, active);
  await reject(reopen().recover(), 'recovery_required');
  fs.renameSync(active, archived);
  const next = await pass(reopen().prepare(start));
  assert.equal(next.revision, 0);
  assert.notEqual(next.id, higher.id);
  assert.equal((await pass(reopen().recover())).id, next.id);
  await reject(reopen().save(edit(higher, 'left', 'wrong run')), 'stale_run');
  assert.equal(digest(cwd), source);
  console.log('P4 monotonic recovery, correct snapshot, higher revision, tree reset, archive and process restart passed');
}
module.exports = { fixture, digest };
if (require.main === module) main()
  .then(() => require('./agent-integration-proposals.cjs').main())
  .catch(error => { console.error(error); process.exitCode = 1; });
