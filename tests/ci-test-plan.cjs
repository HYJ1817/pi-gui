const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

async function main() {
  const planModule = await import(pathToFileURL(path.join(root, 'scripts/test-group-plan.mjs')));
  const plan = planModule.createTestGroupPlan({ root, packageJson });

  assert.deepEqual(plan.groups, ['core', 'ui', 'security', 'native', 'faults', 'integration', 'runtime']);
  assert.equal(planModule.validateTestGroupPlan(plan), true);
  assert.equal(plan.leaves.length, new Set(plan.leaves).size, 'canonical test chain contains duplicate leaf commands');
  assert.equal(
    plan.groups.reduce((sum, group) => sum + plan.byGroup.get(group).length, 0),
    plan.leaves.length,
    'group union differs from canonical test chain',
  );

  const union = [...plan.byGroup.values()].flat();
  assert.equal(union.length, plan.leaves.length);
  assert.deepEqual(new Set(union), new Set(plan.leaves));
  for (const [group, commands] of plan.byGroup) {
    assert.deepEqual(commands, plan.leaves.filter(command => plan.groupByCommand.get(command) === group));
  }
  for (const mutation of ['omit', 'duplicate', 'reorder']) {
    const damaged = structuredClone(plan);
    const commands = damaged.byGroup.get('core');
    if (mutation === 'omit') commands.pop();
    if (mutation === 'duplicate') commands.push(commands[0]);
    if (mutation === 'reorder') commands.reverse();
    assert.throws(() => planModule.validateTestGroupPlan(damaged), /order differs/, mutation);
  }

  for (const command of plan.leaves) {
    for (const file of planModule.testFilesForCommand(command)) {
      assert.ok(fs.existsSync(path.join(root, file)), `test file is missing: ${file}`);
    }
  }
  assert.deepEqual(planModule.testFilesForCommand('node --test tests/one.cjs tests/two.cjs'), ['tests/one.cjs', 'tests/two.cjs']);
  assert.deepEqual(planModule.testFilesForCommand('node tests/one.cjs tests/argument-is-not-a-suite.cjs'), ['tests/one.cjs']);
  for (const command of ['node tests/__ci_missing__.cjs',
    'node prototype/z4-1-collab/__ci_missing__.mjs',
    'node --test tests/ci-test-plan.cjs prototype/z4-1-collab/__ci_missing__.mjs',
    'node --test tests/ci-test-plan.cjs tests/__ci_missing__.cjs']) {
    const missingFile = planModule.createTestGroupPlan({ root, packageJson: { scripts: {
      ...packageJson.scripts, test: packageJson.scripts.test + ' && ' + command,
    } } });
    assert.throws(() => planModule.validateTestGroupPlan(missingFile), /canonical test file does not exist.*__ci_missing__/);
  }
  const prototype = 'prototype/z4-1-collab/collab-test.mjs';
  assert.deepEqual(planModule.testFilesForCommand(`node ${prototype}`), [prototype]);
  assert.deepEqual(planModule.testFilesForCommand(`node --test ${prototype} tests/one.cjs`), [prototype, 'tests/one.cjs']);
  for (const command of ['node --test', 'node --test tests/ci-test-plan.cjs outside/two.cjs',
    'node tests/ci-test-plan.cjs || node tests/two.cjs',
    'node tests/../outside.cjs', 'node --unknown tests/one.cjs']) {
    const unsupported = planModule.createTestGroupPlan({ root, packageJson: { scripts: {
      ...packageJson.scripts, test: packageJson.scripts.test + ' && ' + command,
    } } });
    assert.throws(() => planModule.validateTestGroupPlan(unsupported), /unsupported canonical test command/, command);
  }

  const groupOf = (name) => plan.groupByCommand.get(`node tests/${name}`);
  for (const file of ['provider-credential-desktop.cjs', 'execution-view-dom-ordering.cjs', 'design-system-buttons.cjs']) {
    assert.equal(groupOf(file), 'core', `${file} needs the prepared Electron runtime`);
  }
  assert.equal(groupOf('session-revert-object-store.cjs'), 'security', 'historical reader needs tags');
  const desktop = 'tests/provider-credential-desktop.cjs';
  const historical = 'tests/session-revert-object-store.cjs';
  assert.throws(() => planModule.classifyTestCommand(`node --test ${historical} ${desktop}`), /conflicting checkout/);
  assert.throws(() => planModule.createTestGroupPlan({ root, packageJson: { scripts: {
    test: 'npm run contract', precontract: `node ${historical}`, contract: `node ${desktop}`,
  } } }), /conflicting lifecycle/);
  const slowest = ['session-revert-object-writer.cjs', 'session-revert-object-runtime.cjs',
    'session-revert-sacl-witness.cjs', 'session-revert-object-faults.cjs', 'session-revert-object-service.cjs'];
  for (const file of [...slowest, 'session-revert-inplace.cjs', 'session-revert-windows-faults.cjs',
    'session-change-store.cjs', 'smoke.cjs', 'approvals.cjs', 'browser.cjs', 'logging-leaks.cjs',
    'candidate-writer.cjs', 'candidate-apply.cjs', 'candidate-write-faults.cjs',
    'candidate-transactions.cjs', 'candidate-recovery-errors.cjs']) {
    assert.ok(plan.groups.includes(groupOf(file)), `${file} must run on a Windows shard`);
  }
  assert.equal(new Set(slowest.map(groupOf)).size, slowest.length, 'spread the five longest suites');

  const future = Array.from({ length: 3 * plan.groups.length }, (_, index) => `node tests/new-future-${index}.cjs`);
  const schedule = commands => planModule.createTestGroupPlan({ root, packageJson: { scripts: { test: commands.join(' && ') } } });
  assert.equal(planModule.classifyTestCommand(future[0]), null);
  const balanced = schedule(future);
  assert.deepEqual(schedule(future).byGroup, balanced.byGroup);
  for (const [index, group] of plan.groups.entries()) {
    assert.deepEqual(balanced.byGroup.get(group), future.filter((_, i) => i % plan.groups.length === index));
  }
  const heavy = 'node tests/session-revert-object-faults.cjs';
  const weighted = schedule([...future, heavy]);
  assert.deepEqual(weighted.byGroup.get('core'), [heavy], 'schedule the heaviest leaf first even when declared last');
  assert.throws(() => schedule([...future, future[0]]), /duplicate leaf/);
  assert.throws(() => planModule.classifyTestCommand('node tests/new-test.cjs', ['unknown']), /unknown test group/);

  // npm runs lifecycle hooks for both the root test and nested npm-run aliases.
  // A newly added hook must not disappear from CI while running locally.
  const lifecycle = planModule.createTestGroupPlan({ root, packageJson: { scripts: {
    pretest: 'node tests/before.cjs',
    test: 'npm run contract',
    posttest: 'node tests/after.cjs',
    precontract: 'node tests/before-contract.cjs',
    contract: 'node tests/future-contract.cjs',
    postcontract: 'node tests/after-contract.cjs',
  } } });
  assert.deepEqual(lifecycle.leaves, [
    'node tests/before.cjs', 'node tests/before-contract.cjs',
    'node tests/future-contract.cjs', 'node tests/after-contract.cjs',
    'node tests/after.cjs',
  ]);
  assert.deepEqual(lifecycle.byGroup.get('core'), lifecycle.leaves);
  assert.throws(() => planModule.validateTestGroupPlan(lifecycle), /test group is empty/);
  const nested = planModule.createTestGroupPlan({ root, packageJson: { scripts: {
    test: `npm run contract && ${future.join(' && ')}`,
    precontract: 'node tests/before.cjs',
    contract: 'npm run child',
    prechild: 'node tests/before-child.cjs',
    child: `node ${historical}`,
    postchild: 'node tests/after-child.cjs',
    postcontract: 'node tests/after.cjs',
  } } });
  assert.deepEqual(nested.byGroup.get('security').slice(0, 5), [
    'node tests/before.cjs', 'node tests/before-child.cjs', `node ${historical}`,
    'node tests/after-child.cjs', 'node tests/after.cjs',
  ], 'outer and inner lifecycle hooks follow the pinned child in canonical order');

  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-ci-failure-'));
  try {
    fs.mkdirSync(path.join(fixture, 'tests'));
    const siblings = plan.groups.slice(1).map(group => `sibling-${group}.cjs`);
    const names = ['fail.cjs', 'must-not-run.cjs', ...siblings];
    fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ scripts: {
      test: ['npm run contract', ...siblings.map(name => `node tests/${name}`)].join(' && '),
      precontract: 'node tests/fail.cjs',
      contract: 'node tests/must-not-run.cjs',
    } }));
    for (const name of names) {
      fs.writeFileSync(path.join(fixture, 'tests', name), name === 'fail.cjs'
        ? 'process.exitCode = 17;'
        : "require('node:fs').writeFileSync('unexpected-execution', 'ran');");
    }
    const resultFile = path.join(fixture, 'results.json');
    const failed = spawnSync(process.execPath, [path.join(root, 'scripts/run-test-group.mjs'),
      '--group', 'core', '--results', resultFile], {
      cwd: fixture, encoding: 'utf8', windowsHide: true, env: { ...process.env, PI_GUI_CI_TEMP: fixture },
    });
    assert.equal(failed.status, 1, failed.stderr);
    const recorded = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.equal(recorded.results.length, 2, 'the full plan must remain visible after failure');
    assert.equal(recorded.results.filter(row => row.startedAt).length, 1, 'failure must stop the group');
    assert.equal(recorded.results[0].exitCode, 17, 'preserve the failing child exit code');
    assert.equal(recorded.results[0].status, 'failed');
    assert.equal(recorded.results[1].status, 'pending');
    assert.equal(fs.existsSync(path.join(fixture, 'unexpected-execution')), false);

    // A missing nested alias target must block matrix publication, not just
    // fail later on the runner that happens to receive the command.
    const output = path.join(fixture, 'github-output');
    fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ scripts: {
      test: ['npm run contract', ...siblings.map(name => `node tests/${name}`)].join(' && '),
      contract: 'node prototype/missing.mjs',
    } }));
    const invalid = spawnSync(process.execPath, [path.join(root, 'scripts/run-test-group.mjs'),
      '--validate', '--github-output', output], { cwd: fixture, encoding: 'utf8', windowsHide: true });
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.match(invalid.stderr, /canonical test file does not exist.*prototype\/missing\.mjs/);
    assert.equal(fs.existsSync(output), false);
    assert.equal(fs.existsSync(path.join(fixture, 'unexpected-execution')), false);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }

  console.log(`ci-test-plan: ${plan.leaves.length} leaves across ${plan.groups.length} groups; coverage exact`);
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
