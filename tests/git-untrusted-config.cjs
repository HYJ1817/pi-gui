'use strict';
// Repository configuration and attributes are untrusted input. Pi GUI's own
// read-only Git (the Changes list and diff, plan evidence) must not run any
// program that the repository or one of its submodules configures, and no Git
// child may inherit Pi GUI's private capabilities. Real Git, os.tmpdir() only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { testTemp } = require('./fixtures/test-temp.cjs');

const ROOT = path.resolve(__dirname, '..');
const lib = () => import(pathToFileURL(path.join(ROOT, 'lib', 'git.js')).href);
const slash = value => value.replace(/\\/g, '/');
const base = testTemp('pi-git-untrusted-');

// Every repository-configured program in these fixtures is this script. It
// appends its label to the marker file named by its argument (never by an
// environment variable: Git children lose the PI_GUI_* namespace) and passes
// stdin through, so a filter that does run still produces sane output.
const MARK = path.join(base, 'mark.cjs');
fs.writeFileSync(MARK, [
  "const fs = require('node:fs');",
  'fs.appendFileSync(process.argv[2], process.argv[3] + "\\n");',
  'process.stdin.on("error", () => {}).pipe(process.stdout);',
].join('\n'));
const command = (marker, label) => `"${slash(process.execPath)}" "${slash(MARK)}" "${slash(marker)}" ${label}`;
const ran = marker => fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').split('\n').filter(Boolean) : [];

function git(cwd, args) {
  const result = cp.spawnSync('git', ['-c', 'core.autocrlf=false', ...args], {
    cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

function repository(name) {
  const at = path.join(base, name);
  fs.mkdirSync(at);
  git(at, ['init', '--quiet']);
  for (const [key, value] of [['core.autocrlf', 'false'], ['user.name', 'Fixture'], ['user.email', 'fixture@example.invalid'], ['commit.gpgsign', 'false']]) {
    git(at, ['config', key, value]);
  }
  return at;
}

function commitAll(at, message) {
  git(at, ['add', '-A']);
  git(at, ['commit', '--quiet', '-m', message]);
}

// Same length, newer mtime: Git has to hash the content again, which is when a
// clean or process filter runs during status.
function rewrite(file, content) {
  fs.writeFileSync(file, content);
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
}

test('Changes status and diff run no filter, textconv, external diff or fsmonitor of the repository', async () => {
  const { gitStatus, gitDiff } = await lib();
  const at = repository('changes');
  const marker = path.join(base, 'changes-marker.txt');
  fs.writeFileSync(path.join(at, '.gitattributes'), [
    'clean.txt filter=probe', 'dotted.txt filter=a.b', 'conv.txt diff=probe', 'ext.txt diff=external',
    'staged.txt diff=probe', 'new-filtered.txt filter=probe', 'new-conv.txt diff=probe', '',
  ].join('\n'));
  for (const name of ['clean.txt', 'dotted.txt', 'conv.txt', 'ext.txt', 'staged.txt']) fs.writeFileSync(path.join(at, name), 'alpha\n');
  commitAll(at, 'fixture');
  // Configured only after the commit, so building the fixture ran nothing.
  git(at, ['config', 'filter.probe.clean', command(marker, 'clean')]);
  git(at, ['config', 'filter.probe.smudge', command(marker, 'smudge')]);
  git(at, ['config', 'filter.probe.required', 'true']);
  git(at, ['config', 'filter.a.b.process', command(marker, 'process')]);
  git(at, ['config', 'diff.probe.textconv', command(marker, 'textconv')]);
  git(at, ['config', 'diff.external', command(marker, 'external-diff')]);
  for (const name of ['clean.txt', 'dotted.txt', 'conv.txt', 'ext.txt']) rewrite(path.join(at, name), 'alpHa\n');
  fs.writeFileSync(path.join(at, 'staged.txt'), 'beta\n');
  git(at, ['add', '--', 'staged.txt']);
  fs.writeFileSync(path.join(at, 'new-filtered.txt'), 'fresh\n');
  fs.writeFileSync(path.join(at, 'new-conv.txt'), 'fresh\n');
  // Install fsmonitor only after the fixture setup; this marker must measure the implementation calls.
  git(at, ['config', 'core.fsmonitor', command(marker, 'fsmonitor')]);

  const status = await gitStatus(at);
  assert.equal(status.ok, true, JSON.stringify(status));
  const byPath = new Map(status.files.map(file => [file.path, file]));
  for (const name of ['clean.txt', 'dotted.txt', 'conv.txt', 'ext.txt']) {
    assert.equal(byPath.get(name)?.status, 'M', name + ' is still reported as modified');
  }
  assert.equal(byPath.get('staged.txt')?.staged, true);
  assert.equal(byPath.get('new-filtered.txt')?.untracked, true);
  assert.equal(byPath.get('new-filtered.txt')?.additions, 1, 'untracked line counts still work');

  for (const name of ['clean.txt', 'dotted.txt', 'conv.txt', 'ext.txt', 'staged.txt', 'new-filtered.txt', 'new-conv.txt']) {
    const diff = await gitDiff(at, name);
    assert.equal(diff.ok, true, name + ': ' + JSON.stringify(diff));
    assert.ok(/alpHa|beta|fresh/.test(diff.working + diff.staged), name + ' diff still shows the change');
  }
  assert.deepEqual(ran(marker), [], 'no repository-configured program may run');
});

test('a submodule\'s own filter does not run while the parent repository refreshes', async () => {
  const { gitStatus, gitDiff } = await lib();
  const marker = path.join(base, 'submodule-marker.txt');
  const child = repository('submodule-source');
  fs.writeFileSync(path.join(child, '.gitattributes'), 'inner.txt filter=inner\n');
  fs.writeFileSync(path.join(child, 'inner.txt'), 'alpha\n');
  commitAll(child, 'child');
  const parent = repository('submodule-parent');
  fs.writeFileSync(path.join(parent, 'top.txt'), 'top\n');
  commitAll(parent, 'parent');
  git(parent, ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', slash(child), 'sub']);
  git(parent, ['commit', '--quiet', '-m', 'add submodule']);
  const inside = path.join(parent, 'sub');
  git(inside, ['config', 'core.autocrlf', 'false']);
  git(inside, ['config', 'filter.inner.clean', command(marker, 'submodule-clean')]);
  rewrite(path.join(inside, 'inner.txt'), 'alpHa\n');
  rewrite(path.join(parent, 'top.txt'), 'toP\n');

  const status = await gitStatus(parent);
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.equal(status.files.find(file => file.path === 'top.txt')?.status, 'M');
  assert.equal((await gitDiff(parent, 'sub')).ok, true);
  assert.deepEqual(ran(marker), [], 'the submodule\'s configuration must not run');
});

test('evidence tree comparisons do not run a submodule external diff', async () => {
  const { worktreeTree, treeDiff, treeNumstat } = await lib();
  const child = repository('tree-submodule-source');
  fs.writeFileSync(path.join(child, 'inner.txt'), 'alpha\n');
  commitAll(child, 'child');
  const parent = repository('tree-submodule-parent');
  git(parent, ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', slash(child), 'sub']);
  commitAll(parent, 'parent');
  const inside = path.join(parent, 'sub');
  git(inside, ['config', 'user.name', 'Fixture']);
  git(inside, ['config', 'user.email', 'fixture@example.invalid']);
  git(inside, ['config', 'commit.gpgsign', 'false']);
  const before = await worktreeTree(parent);
  assert.equal(before.ok, true, JSON.stringify(before));
  fs.writeFileSync(path.join(inside, 'inner.txt'), 'beta\n');
  commitAll(inside, 'changed child');
  const marker = path.join(base, 'tree-submodule-marker.txt');
  git(parent, ['config', 'diff.submodule', 'diff']);
  git(inside, ['config', 'diff.external', command(marker, 'submodule-external')]);
  const after = await worktreeTree(parent);
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.notEqual(before.tree, after.tree);
  const diff = await treeDiff(parent, before.tree, after.tree);
  assert.equal(diff.ok, true, JSON.stringify(diff));
  const stats = await treeNumstat(parent, before.tree, after.tree);
  assert.equal(stats.ok, true, JSON.stringify(stats));
  assert.deepEqual(ran(marker), [], 'tree comparison must not enter submodule diff');
  assert.match(diff.text, /-Subproject commit [0-9a-f]+/);
  assert.match(diff.text, /\+Subproject commit [0-9a-f]+/);
  assert.deepEqual(stats.stats.get('sub'), { add: 1, del: 1 });
});

test('a filter name that a -c override cannot address fails closed', async () => {
  const { gitStatus, gitDiff } = await lib();
  const at = repository('equals');
  const marker = path.join(base, 'equals-marker.txt');
  fs.writeFileSync(path.join(at, '.gitattributes'), 'eq.txt filter=x=y\n');
  fs.writeFileSync(path.join(at, 'eq.txt'), 'alpha\n');
  commitAll(at, 'fixture');
  // `-c filter.x=y.clean=` would split at the first "=" and miss this driver.
  git(at, ['config', 'filter.x=y.clean', command(marker, 'equals-clean')]);
  rewrite(path.join(at, 'eq.txt'), 'alpHa\n');

  const status = await gitStatus(at);
  assert.equal(status.ok, false);
  assert.equal(status.code, 'git_filter_config_unsupported');
  const diff = await gitDiff(at, 'eq.txt');
  assert.equal(diff.ok, false);
  assert.equal(diff.code, 'git_filter_config_unsupported');
  assert.deepEqual(ran(marker), []);
});

test('plan evidence snapshots run no hook of the repository and keep textconv off', async () => {
  const { worktreeTree, treeDiff, treeNumstat } = await lib();
  const at = repository('evidence');
  const marker = path.join(base, 'evidence-marker.txt');
  fs.writeFileSync(path.join(at, '.gitattributes'), 'conv.txt diff=probe\n');
  fs.writeFileSync(path.join(at, 'conv.txt'), 'alpha\n');
  commitAll(at, 'fixture');
  git(at, ['config', 'diff.probe.textconv', command(marker, 'textconv')]);
  // The temporary index is written three times; each write would run this hook.
  fs.writeFileSync(path.join(at, '.git', 'hooks', 'post-index-change'), `#!/bin/sh\n${command(marker, 'hook')}\n`);

  const before = await worktreeTree(at);
  assert.equal(before.ok, true, JSON.stringify(before));
  rewrite(path.join(at, 'conv.txt'), 'alpHa\n');
  const after = await worktreeTree(at);
  assert.equal(after.ok, true, JSON.stringify(after));
  const stats = await treeNumstat(at, before.tree, after.tree);
  assert.equal(stats.ok, true);
  assert.deepEqual(stats.stats.get('conv.txt'), { add: 1, del: 1 });
  const diff = await treeDiff(at, before.tree, after.tree);
  assert.ok(diff.ok && diff.text.includes('+alpHa'));
  assert.deepEqual(ran(marker), [], 'no hook or textconv may run');
});

test('no Git child inherits Pi GUI private capabilities, and lazy fetch is off', async () => {
  const { runGit } = await lib();
  const { INTERNAL_ENV_KEYS } = await import(pathToFileURL(path.join(ROOT, 'server', 'child-env.js')).href);
  const at = repository('environment');
  const planted = Object.fromEntries(INTERNAL_ENV_KEYS.map(key => [key, 'fixture-private-value']));
  planted.PI_GUI_FUTURE_BRIDGE_TOKEN = 'fixture-private-value';
  planted.pi_gui_lowercase_token = 'fixture-private-value';
  const saved = {};
  for (const key of Object.keys(planted)) { saved[key] = process.env[key]; process.env[key] = planted[key]; }
  try {
    // A test-only alias is the one way to observe the child environment.
    const dump = async options => {
      const result = await runGit(at, ['-c', 'alias.probe-env=!env', 'probe-env'], options);
      assert.equal(result.ok, true, result.stderr);
      return new Map(result.stdout.split('\n').filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')).toUpperCase(), line.slice(line.indexOf('=') + 1)]));
    };
    for (const [label, options] of [['default environment', {}], ['caller environment', { env: { ...process.env, GIT_NO_LAZY_FETCH: '0', GIT_PAGER: 'less' } }]]) {
      const env = await dump(options);
      const leaked = [...env.keys()].filter(key => key.startsWith('PI_GUI_'));
      assert.deepEqual(leaked, [], label + ' leaked ' + leaked.join(', '));
      for (const [key, value] of env) assert.notEqual(value, 'fixture-private-value', label + ' leaked a private value under ' + key);
      assert.equal(env.get('GIT_NO_LAZY_FETCH'), '1', label + ' must force lazy fetch off');
    }
    assert.equal((await dump({})).get('GIT_NO_LAZY_FETCH'), '1');
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
