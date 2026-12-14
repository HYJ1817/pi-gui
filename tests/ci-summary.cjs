const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
let checks = 0;
const check = (name, action) => { action(); checks++; console.log('ok ' + name); };
async function main() {
  const { createGroupRecord } = await import('../scripts/ci-results.mjs');
  const { summarizeResults, renderSummary, resolveAttempts } = await import('../scripts/summarize-ci-results.mjs');
  const { GROUPS: groups } = await import('../scripts/test-group-plan.mjs');
  const plan = { groups, leaves: groups.map(group => `node tests/${group}.cjs`), byGroup: new Map(groups.map(group => [group, [`node tests/${group}.cjs`]])) };
  const env = { GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', GITHUB_EVENT_NAME: 'pull_request' };
  const identity = { sha: env.GITHUB_SHA, runId: '123', runAttempt: '2', event: 'pull_request' };
  function records() {
    return Object.fromEntries(groups.map((group, index) => {
      const record = createGroupRecord(group, plan, env);
      Object.assign(record, { status: 'passed', completedCount: 1, startedAt: '2026-10-24T00:00:00Z', finishedAt: '2026-10-24T00:00:05Z' });
      Object.assign(record.results[0], { status: 'passed', startedAt: record.startedAt, finishedAt: record.finishedAt, durationMs: 1000 + index, exitCode: 0 });
      return [group, record];
    }));
  }
  const summarize = (input = records()) => summarizeResults(plan, input, identity);
  check('all required groups with exact provenance pass and preserve counts', () => {
    const summary = summarize();
    assert.equal(summary.allPassed, true); assert.equal(summary.dataComplete, true);
    assert.equal(summary.counts.passed, groups.length); assert.equal(summary.unexecuted, 0);
  });
  for (const [name, change] of [
    ['missing group start', { startedAt: null }],
    ['missing group finish', { finishedAt: null }],
    ['invalid group start', { startedAt: 'invalid' }],
    ['invalid group finish', { finishedAt: 'invalid' }],
    ['reversed group timestamps', { finishedAt: '2026-10-23T23:59:59Z' }],
    ['missing completed count', { completedCount: undefined }],
    ['too few completed leaves', { completedCount: 0 }],
    ['too many completed leaves', { completedCount: 2 }],
    ['noninteger completed count', { completedCount: 0.5 }],
    ['string completed count', { completedCount: '1' }],
  ]) {
    check(`${name} cannot certify complete success`, () => {
      const input = records(); Object.assign(input.core, change);
      const summary = summarize(input);
      assert.equal(summary.dataComplete, false);
      assert.equal(summary.allPassed, false);
      assert.equal(summary.groups.find(row => row.group === 'core').valid, false);
      assert.ok(!renderSummary(summary).includes('all required test evidence is complete.'));
    });
  }
  for (const state of ['failed', 'cancelled', 'skipped', 'interrupted', 'running', 'pending']) {
    check(`${state} is never promoted to success`, () => {
      const input = records(); input.core.status = state; input.core.results[0].status = state;
      if (state !== 'passed') input.core.results[0].exitCode = state === 'failed' ? 17 : null;
      if (state === 'running' || state === 'pending') input.core.finishedAt = null;
      input.core.completedCount = state === 'running' || state === 'pending' ? 0 : 1;
      const summary = summarize(input);
      assert.equal(summary.allPassed, false);
      assert.equal(summary.counts[state], 1);
      if (state === 'pending') assert.equal(summary.unexecuted, 1);
      if (state === 'skipped') assert.equal(summary.unexecuted, 0);
    });
  }
  check('missing artifacts and commands are explicit incomplete evidence', () => {
    const input = records(); delete input.native;
    const summary = summarize(input);
    assert.equal(summary.allPassed, false); assert.equal(summary.dataComplete, false);
    assert.equal(summary.unexecuted, 1); assert.equal(summary.groups.find(row => row.group === 'native').status, 'missing');
    input.native = records().native; input.native.results = [];
    assert.equal(summarize(input).allPassed, false);
  });
  check('every required group rejects failure, cancellation, skipping or missing evidence', () => {
    for (const group of groups) {
      for (const state of ['failed', 'cancelled', 'skipped', 'missing']) {
        const input = records();
        if (state === 'missing') delete input[group];
        else { input[group].status = state; input[group].results[0].status = state; }
        assert.equal(summarize(input).allPassed, false, `${group}: ${state}`);
      }
    }
  });
  for (const field of ['sha', 'runId', 'runAttempt', 'event', 'planDigest']) {
    check(`mismatched ${field} cannot prove this execution`, () => {
      const input = records(); input.ui[field] = 'mismatch';
      assert.equal(summarize(input).allPassed, false);
      assert.equal(summarize(input).dataComplete, false);
      assert.equal(summarize(input).counts.passed, groups.length - 1);
      assert.notEqual(summarize(input).groups.find(row => row.group === 'ui').status, 'passed');
    });
  }
  check('lying passed status with a nonzero exit, missing finish, signal or error is rejected', () => {
    for (const change of [{ exitCode: 17 }, { finishedAt: null }, { signal: 'SIGTERM' }, { error: 'EIO' }, { durationMs: null }]) {
      const input = records(); Object.assign(input.core.results[0], change);
      assert.equal(summarize(input).allPassed, false);
    }
  });
  check('slowest commands are sorted by actual duration, unknown time remains unavailable', () => {
    const input = records(); input.core.results[0].durationMs = null;
    const summary = summarize(input);
    assert.equal(summary.slowest[0].group, groups.at(-1));
    assert.equal(summary.timings.testExecutionMs, null);
    assert.equal(summary.timings.runnerTimeMs, null);
    assert.equal(summary.timings.queueWaitMs, null);
    assert.match(renderSummary(summary), /unavailable/);
  });
  check('failure details are structural and never include arbitrary payload or environment', () => {
    const input = records(); input.core.status = 'failed';
    Object.assign(input.core.results[0], { status: 'failed', exitCode: 17, error: 'SECRET_TOKEN_VALUE=do-not-emit' });
    const summary = summarize(input);
    assert.equal(summary.failures[0].exitCode, 17);
    assert.ok(!JSON.stringify(summary).includes('SECRET_TOKEN_VALUE'));
    assert.ok(!renderSummary(summary).includes('SECRET_TOKEN_VALUE'));
  });
  check('legacy evidence is readable but cannot prove run attempt or exact plan', () => {
    const input = records(); input.core.sourceSchemaVersion = 1; input.core.planDigest = null;
    assert.equal(summarize(input).allPassed, false);
  });
  check('duplicate or reordered commands cannot replace canonical coverage', () => {
    const input = records(); input.core.results.push({ ...input.core.results[0] });
    assert.equal(summarize(input).allPassed, false);
  });
  const headSha = 'b'.repeat(40); // PR head differs from the merge SHA in the artifacts.
  function jobs() {
    return groups.flatMap((group, index) => [1, 2, 3].map(attempt => {
      const retried = group === 'core' && attempt > 1;
      return {
        name: `Tests (${group})`, run_id: 123, run_attempt: attempt, head_sha: headSha,
        status: 'completed', conclusion: group === 'core' && !retried ? 'failure' : 'success',
        runner_id: (retried ? 100 : 10) + index,
        started_at: retried ? '2026-10-24T00:01:00Z' : '2026-10-24T00:00:00Z',
        completed_at: retried ? '2026-10-24T00:01:10Z' : '2026-10-24T00:00:10Z',
      };
    }));
  }
  const third = { ...identity, runAttempt: '3' };
  check('only continuously carried successes can complete a partial rerun', () => {
    const attempts = resolveAttempts(groups, jobs(), third, headSha);
    const input = records();
    for (const group of groups) {
      const expected = group === 'core' ? '2' : '1';
      assert.equal(attempts[group], expected);
      input[group].runAttempt = expected;
    }
    assert.equal(summarizeResults(plan, input, third, groups, attempts).allPassed, true);
    assert.equal(summarizeResults(plan, input, third).allPassed, false);
    for (const runAttempt of ['1', '3']) {
      input.core.runAttempt = runAttempt;
      assert.equal(summarizeResults(plan, input, third, groups, attempts).allPassed, false);
    }
    delete input.core;
    assert.equal(summarizeResults(plan, input, third, groups, attempts).allPassed, false);
  });
  check('missing, duplicated, failed, cancelled or foreign Actions jobs cannot authorize reuse', () => {
    for (const change of [{ conclusion: 'failure' }, { conclusion: 'cancelled' }, { status: 'in_progress' },
      { run_id: 999 }, { head_sha: identity.sha }, { runner_id: null }, { completed_at: null }, { run_attempt: 4 }]) {
      const history = jobs();
      Object.assign(history.at(-1), change);
      assert.throws(() => resolveAttempts(groups, history, third, headSha));
    }
    const history = jobs();
    assert.throws(() => resolveAttempts(groups, [...history, history[1]], third, headSha));
    history.splice(2, 1);
    assert.throws(() => resolveAttempts(groups, history, third, headSha));
    const interrupted = jobs();
    interrupted.at(-2).conclusion = 'cancelled';
    assert.throws(() => resolveAttempts(groups, interrupted, third, headSha));
  });
  check('rerun after an unexpanded matrix requires fresh JSON after the gap', () => {
    const history = jobs().filter(job => job.run_attempt !== 2);
    const attempts = resolveAttempts(groups, history, third, headSha);
    const input = records();
    for (const group of groups) {
      assert.equal(attempts[group], '3');
      input[group].runAttempt = '3';
    }
    assert.equal(summarizeResults(plan, input, third, groups, attempts).allPassed, true);
    input.ui.runAttempt = '1';
    assert.equal(summarizeResults(plan, input, third, groups, attempts).allPassed, false);
  });
  check('new execution requires fresh evidence even after an earlier success', () => {
    for (const change of [{ runner_id: 999 }, { started_at: '2026-10-24T00:00:01Z' }, { completed_at: '2026-10-24T00:00:11Z' }]) {
      const history = jobs();
      Object.assign(history.at(-1), change);
      assert.equal(resolveAttempts(groups, history, third, headSha)[groups.at(-1)], '3');
    }
  });
  check('CLI writes parseable JSON and fails closed for a missing artifact', () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-ci-summary-中文 空格-'));
    try {
      fs.mkdirSync(path.join(fixture, 'tests'));
      const names = groups.map(group => `fixture-${group}.cjs`);
      const pkg = { scripts: { test: names.map(name => `node tests/${name}`).join(' && ') } };
      fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify(pkg));
      for (const name of names) fs.writeFileSync(path.join(fixture, 'tests', name), '');
      // The fixture plan is generated by the same public canonical entry;
      // no second hand-maintained test manifest feeds the CLI.
      const { execFileSync } = require('node:child_process');
      const digestAndGroups = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `import {createTestGroupPlan} from ${JSON.stringify(pathToFileURL(path.resolve(__dirname, '../scripts/test-group-plan.mjs')).href)};const p=createTestGroupPlan({packageJson:${JSON.stringify(pkg)}});console.log(JSON.stringify([...p.byGroup]));`], { encoding: 'utf8', windowsHide: true }));
      const fixturePlan = { groups, leaves: names.map(name => `node tests/${name}`), byGroup: new Map(digestAndGroups) };
      for (const group of groups) {
        const record = createGroupRecord(group, fixturePlan, env);
        record.status = 'passed'; record.finishedAt = record.startedAt; record.completedCount = 1;
        Object.assign(record.results[0], { status: 'passed', startedAt: record.startedAt, finishedAt: record.finishedAt, durationMs: 1, exitCode: 0 });
        const dir = path.join(fixture, 'artifacts', 'test-results-' + group);
        fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(record));
      }
      const args = [path.resolve(__dirname, '../scripts/summarize-ci-results.mjs'), '--input', path.join(fixture, 'artifacts'), '--json', 'summary.json', '--summary', 'summary.md', '--require-complete'];
      const options = { cwd: fixture, env: { ...process.env, ...env, SECRET_TEST: 'DO_NOT_RECORD_ME' }, encoding: 'utf8', windowsHide: true };
      assert.equal(spawnSync(process.execPath, args, options).status, 0);
      assert.equal(JSON.parse(fs.readFileSync(path.join(fixture, 'summary.json'))).allPassed, true);
      const coreFile = path.join(fixture, 'artifacts/test-results-core/results.json');
      const coreRecord = JSON.parse(fs.readFileSync(coreFile, 'utf8'));
      for (const change of [
        { startedAt: null }, { finishedAt: null },
        { startedAt: 'invalid' }, { finishedAt: '2000-01-01T00:00:00Z' },
        { completedCount: 0 }, { completedCount: 2 }, { completedCount: '1' },
      ]) {
        fs.writeFileSync(coreFile, JSON.stringify({ ...coreRecord, ...change }));
        assert.equal(spawnSync(process.execPath, args, options).status, 1, JSON.stringify(change));
        const summary = JSON.parse(fs.readFileSync(path.join(fixture, 'summary.json')));
        assert.equal(summary.dataComplete, false);
        assert.equal(summary.allPassed, false);
      }
      fs.writeFileSync(coreFile, JSON.stringify(coreRecord));
      assert.equal(spawnSync(process.execPath, args, options).status, 0);
      assert.equal(spawnSync(process.execPath, [...args, '--group', 'core'], options).status, 1);
      for (const group of groups) {
        const dir = path.join(fixture, 'artifacts', `test-results-${group}-attempt-1`);
        fs.mkdirSync(dir);
        const file = path.join(fixture, 'artifacts', `test-results-${group}`, 'results.json');
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ ...record, runAttempt: '1' }));
        fs.renameSync(path.dirname(file), `${path.dirname(file)}-attempt-2`);
      }
      const actionArgs = [...args, '--actions'];
      const fixtureJobs = jobs().filter(job => job.run_attempt <= 2).map((job, index) => ({ ...job, id: index + 1 }));
      fs.writeFileSync(path.join(fixture, 'mock.cjs'), `
        global.fetch = async url => {
          if (url !== 'https://api.github.com/repos/owner/repo/actions/runs/123/jobs?filter=all&per_page=100') throw Error();
          return { ok: true, json: async () => (${JSON.stringify({ total_count: fixtureJobs.length, jobs: fixtureJobs })}) };
        };
      `);
      const actionOptions = { ...options, env: { ...options.env, GITHUB_REPOSITORY: 'owner/repo',
        CI_HEAD_SHA: headSha, GITHUB_TOKEN: 'fixture', NODE_OPTIONS: '--require=./mock.cjs' } };
      const runGate = () => spawnSync(process.execPath, actionArgs, actionOptions).status;
      assert.equal(runGate(), 1, 'carried shard claiming an extra attempt is invalid');
      for (const group of groups.slice(1)) {
        fs.rmSync(path.join(fixture, 'artifacts', `test-results-${group}-attempt-2`), { recursive: true });
      }
      assert.equal(runGate(), 0, 'failed shard replaced, remaining successes verified');
      const rerun = JSON.parse(fs.readFileSync(path.join(fixture, 'summary.json')));
      assert.deepEqual(rerun.groups.map(row => row.runAttempt), groups.map(group => group === 'core' ? '2' : '1'));
      fs.rmSync(path.join(fixture, 'artifacts/test-results-core-attempt-2'), { recursive: true });
      assert.equal(runGate(), 1, 'missing retry cannot fall back to a stale success');
      actionOptions.env.GITHUB_RUN_ATTEMPT = '1';
      assert.equal(runGate(), 0);
      assert.equal(spawnSync(process.execPath, args, actionOptions).status, 0, 'offline review of versioned artifacts');
      const legacy = path.join(fixture, 'artifacts/test-results-core');
      fs.mkdirSync(legacy);
      assert.equal(spawnSync(process.execPath, args, actionOptions).status, 1, 'ambiguous offline evidence');
      fs.rmdirSync(legacy);
      fs.mkdirSync(path.join(fixture, 'artifacts/test-results-unknown-attempt-1'));
      assert.equal(runGate(), 1);
      fs.rmdirSync(path.join(fixture, 'artifacts/test-results-unknown-attempt-1'));
      fs.unlinkSync(path.join(fixture, 'artifacts/test-results-native-attempt-1/results.json'));
      assert.equal(runGate(), 1);
      assert.equal(JSON.parse(fs.readFileSync(path.join(fixture, 'summary.json'))).allPassed, false);
      assert.ok(!fs.readFileSync(path.join(fixture, 'summary.md'), 'utf8').includes('DO_NOT_RECORD_ME'));
    } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
  });
  console.log(`ci-summary: ${checks}/${checks} passed`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
