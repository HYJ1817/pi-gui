'use strict';
// Only --check-driver belongs to the offline suite. Each integration run owns
// its profile, backend and Pi workspace. --layout reuses a completed fixture.
function canReleaseFixture(active) {
  if (!active || active.spawnFailed) return true;
  const { child, familyGone } = active;
  return familyGone === true && (child.exitCode != null || child.signalCode != null);
}

function phaseCounts(phase) {
  // A crash may leave a checkpoint predating the observer's finally block.
  const checks = phase.checks || [];
  const passed = checks.filter(item => item.pass === true).length;
  const failed = Math.max(checks.length - passed, phase.failed || 0, phase.completed && passed ? 0 : 1);
  return { passed, failed };
}

// The parent can fail while witnessing or checking the process family, even
// after the observer has persisted its checks. Count those once, never as a
// completed phase or as evidence that the process family has gone away.
function recordInterruptedPhase(report, active) {
  if (!active?.pending) return;
  let checkpoint;
  try {
    checkpoint = active.readCheckpoint();
  } catch {
    checkpoint = { failure: { code: 'observer_unreadable' } };
  }
  const result = {
    ...checkpoint,
    phase: active.pending,
    completed: false,
    processCleanup: { confirmed: false, observed: active.observed.length, residual: null },
  };
  report.phases.push(Object.assign(result, phaseCounts(result)));
  active.pending = null;
}

async function run(piBin, options = {}) {
  const s = require('./fixtures/html-widget-full-client-support.cjs');
  const layout = options.layoutWorld !== undefined;
  const local = layout || options.local;
  if (local ? process.env.PI_GUI_WIDGET_FULL_CLIENT !== '1' : !s.authorized()) {
    console.log('SKIP full-client: explicit opt-in/model authorization required');
    return 0;
  }
  const fs = require('node:fs'),
    path = require('node:path'),
    { spawn } = require('node:child_process');
  const h = require('./fixtures/visual-replies-support.cjs');
  const helper = require('./fixtures/visual-replies-functional-support.cjs');
  const world = layout ? h.validateWorld(options.layoutWorld) : h.createWorld({ manualCleanup: true });
  const tag = new Date().toISOString().replace(/[:.]/g, '-');
  const phases = layout ? ['layout-' + tag] : local ? ['local-exercise', 'local-history'] : ['exercise', 'restart'];
  const output = path.join(h.ROOT, '.shots/generative-ui/full-client-' + (layout ? phases[0] : tag));
  if (layout) {
    // Never replace another live run's settings or reuse a partial fixture.
    for (const dir of [
      'agent',
      'evidence',
      'profile',
      'data',
      'runtime',
      'logs',
      'home',
      'appdata',
      'localappdata',
      'tmp',
      'project-a',
      'project-b',
    ]) {
      if (!fs.lstatSync(path.join(world, dir)).isDirectory()) throw Error('invalid_fixture_directory');
    }
    const restart = path.join(world, 'evidence/full-client-restart.json');
    if (!fs.lstatSync(path.join(world, 'full-client-checkpoint.json')).isFile() || !fs.lstatSync(restart).isFile())
      throw Error('completed_fixture_required');
    const prior = JSON.parse(fs.readFileSync(restart, 'utf8'));
    if (
      prior.phase !== 'restart' ||
      !prior.completed ||
      prior.failed ||
      !prior.quitObserved ||
      !prior.cleanup?.confirmed
    )
      throw Error('completed_fixture_required');
  }
  fs.mkdirSync(output, { recursive: true });
  const report = {
    schemaVersion: 1,
    completed: false,
    qualification: 'production-source-electron-real-backend-real-pi-external-model',
    startedAt: new Date().toISOString(),
    world,
    evidence: output,
    phases: [],
    passed: 0,
    failed: 0,
    skipped: 0,
    faultScope: [
      'public-Pi-tool_call-hook-delays-one-list-12s-for-busy-submit',
      'widget-authored-explicit-crash-button',
    ],
    unverified: [
      'packaged-installer',
      'other-platforms',
      'native-network-isolation-reviewed-separately',
      ...(local
        ? ['external-paid-model-in-this-cohort']
        : ['fault-pagination-compaction-qualified-in-separate-local-protocol-cohort']),
    ],
  };
  report.invocation = {
    entry: 'node tests/html-widget-full-client.cjs',
    args: [piBin, ...(layout ? ['--layout', world] : local ? ['--local'] : [])],
    environment: {
      PI_GUI_WIDGET_FULL_CLIENT: '1',
      ...(local ? {} : { PI_GUI_WIDGET_AUTHORIZE_MODEL_CALLS: '1' }),
      ELECTRON_OVERRIDE_DIST_PATH: process.env.ELECTRON_OVERRIDE_DIST_PATH || null,
    },
  };
  const save = () => h.saveJson(path.join(output, 'report.json'), report);
  // Keep a single cleanup path, including a partially completed model setup.
  const lock = path.join(world, 'full-client.lock');
  const credentialFiles = ['settings', 'models', 'auth'].map(name => path.join(world, 'agent', name + '.json'));
  let selected,
    active,
    ownsConfiguration = false;
  console.log('Full client fixture: ' + world);
  console.log('Full client evidence: ' + output);
  fs.writeFileSync(lock, tag, { flag: 'wx' });
  try {
    if (credentialFiles.some(file => fs.lstatSync(file, { throwIfNoEntry: false })))
      throw Error('fixture_configuration_exists');
    ownsConfiguration = true;
    if (!layout) h.prepareProjects(world);
    selected = local
      ? await require('./fixtures/html-widget-full-client-local.cjs').prepare(world, piBin)
      : await s.prepare(world, piBin);
    if (layout) {
      report.qualification = 'stored-external-widget-production-electron-layout-zero-inference';
      report.faultScope = [];
    } else if (local) {
      report.qualification = 'production-source-electron-real-backend-real-pi-local-model-protocol';
      report.faultScope = [
        'loopback-model-hold-and-503',
        'CDP-main-renderer-offline-no-request-replacement',
        'official-public-SessionManager-history-fixture',
        'owned-Pi-settings-keepRecentTokens256-reserveTokens512-manual-compaction',
      ];
    }
    const executable = require('electron');
    report.sourceStart = {
      head: h.git(h.ROOT, 'rev-parse', 'HEAD'),
      dirty: Boolean(h.git(h.ROOT, 'status', '--porcelain')),
      hashes: s.hashes(),
    };
    report.driverHashes = Object.fromEntries(
      [
        __filename,
        ...['support', 'electron', 'local'].map(name =>
          path.join(__dirname, 'fixtures/html-widget-full-client-' + name + '.cjs')
        ),
      ].map(p => [path.relative(h.ROOT, p), h.digest(p)])
    );
    report.model = selected.identity;
    report.runtime = {
      executable,
      sha256: h.digest(executable),
      electronVersion: require('electron/package.json').version,
    };
    save();
    for (const phase of phases) {
      const child = spawn(
        executable,
        [
          path.join(__dirname, 'fixtures/html-widget-full-client-electron.cjs'),
          '--user-data-dir=' + path.join(world, 'profile'),
          '--disable-background-networking',
        ],
        {
          cwd: world,
          env: { ...selected.env, PORT: String(await h.freePort()), PI_GUI_FULL_CLIENT_PHASE: phase },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      let exit;
      const file = path.join(world, 'evidence/full-client-' + phase + '.json');
      active = {
        child,
        original: null,
        familyGone: false,
        pending: phase,
        observed: [],
        readCheckpoint: () => fs.existsSync(file)
          ? JSON.parse(fs.readFileSync(file, 'utf8'))
          : { phase, completed: false, failed: 1, failure: { code: 'observer_missing' } },
      };
      child.once('exit', (code, signal) => {
        exit = { code, signal };
      });
      child.once('error', () => {
        active.spawnFailed = child.pid == null;
        exit = { code: null, signal: 'spawn-error' };
      });
      const counters = { stdoutBytes: 0, stderrBytes: 0 };
      child.stdout.on('data', data => {
        counters.stdoutBytes += data.length;
        for (const line of String(data).split(/\r?\n/))
          if (/^(PASS|FAIL|STAGE) [a-z0-9-]+$/.test(line)) console.log(line);
      });
      child.stderr.on('data', data => {
        counters.stderrBytes += data.length;
      });
      active.original = h.processTable(world).find(p => p.pid === child.pid && p.marker);
      let witnessed = false;
      const end = Date.now() + 18 * 60 * 1000;
      while (!exit && Date.now() < end) {
        if (!witnessed && fs.existsSync(path.join(world, 'full-client-ready-' + phase))) {
          active.observed = active.original ? h.processFamily(h.processTable(world), active.original) : [];
          witnessed = true;
          fs.writeFileSync(path.join(world, 'full-client-witness-' + phase), String(active.observed.length), { flag: 'wx' });
        }
        await h.sleep(150);
      }
      if (!exit) {
        report.forcedCleanup = h.terminateOwned(child, active.original, world);
        await helper.waitForExit(child, 5000);
      }
      const { observed } = active;
      const value = active.readCheckpoint();
      let residual = observed;
      for (let i = 0; i < 6; i++) {
        const current = h.processTable(world);
        residual = observed.filter(p => current.some(q => h.sameProcess(p, q)));
        if (!residual.length) break;
        await h.sleep(250);
      }
      const result = {
        ...value,
        exit: exit || null,
        ...counters,
        processCleanup: {
          confirmed: observed.length >= 2 && !residual.length,
          observed: observed.length,
          residual: residual.length,
        },
      };
      active.familyGone = result.processCleanup.confirmed;
      result.completed = Boolean(
        result.completed &&
          !report.forcedCleanup &&
          exit?.code === 0 &&
          exit?.signal === null &&
          result.quitObserved &&
          result.processCleanup.confirmed
      );
      Object.assign(result, phaseCounts(result));
      if (result.failed) result.completed = false;
      report.phases.push(result);
      active.pending = null;
      save();
      if (!result.completed) throw Error('full_client_phase_failed');
      if (phase === 'local-exercise')
        report.syntheticHistory = await require('./fixtures/html-widget-full-client-local.cjs').appendLongHistory(
          world,
          piBin
        );
    }
    if (layout && selected.requests.length) throw Error('unexpected_layout_model_request');
    report.completed = true;
  } catch (error) {
    report.failure = {
      code: /^[a-z][a-z0-9_-]{1,100}$/.test(error.message || '') ? error.message : 'full_client_runner_failed',
      name: error.name,
    };
    report.failed++;
  } finally {
    if (active?.child.exitCode === null && active.child.signalCode === null) {
      try {
        report.forcedCleanup = h.terminateOwned(active.child, active.original, world);
        await helper.waitForExit(active.child, 5000);
      } catch {}
      report.completed = false;
    }
    recordInterruptedPhase(report, active);
    if (selected?.close) {
      report.modelRequests = selected.requests;
      await selected.close();
    }
    // Never permit a later --layout to reuse a profile if we could not verify
    // exit of this instance and its observed family, even on setup failure.
    const release = canReleaseFixture(active);
    report.fixtureLockRetained = !release;
    for (const file of ownsConfiguration && release ? credentialFiles : []) {
      if (!h.inside(world, file)) throw Error('credential_cleanup_scope');
      try {
        fs.unlinkSync(file);
      } catch (error) {
        if (error.code !== 'ENOENT') report.credentialCleanupFailed = true;
      }
    }
    report.privacy = {
      selectedProviderOnly: true,
      rawRpcSaved: false,
      rawStderrSaved: false,
      modelConfigurationPrinted: false,
      userDataWritten: false,
      credentialFilesRemoved: ownsConfiguration && credentialFiles.every(file => !fs.existsSync(file)),
    };
    for (const key of selected?.keys || []) delete selected.env[key];
    if (release) fs.unlinkSync(lock);
    report.sourceEnd = { head: h.git(h.ROOT, 'rev-parse', 'HEAD'), hashes: s.hashes() };
    report.driverHashesEnd = Object.fromEntries(
      Object.keys(report.driverHashes || {}).map(name => [name, h.digest(path.join(h.ROOT, name))])
    );
    report.driverStable = JSON.stringify(report.driverHashes) === JSON.stringify(report.driverHashesEnd);
    report.sourceStable =
      JSON.stringify(report.sourceStart?.hashes) === JSON.stringify(report.sourceEnd.hashes) &&
      report.sourceStart?.head === report.sourceEnd.head;
    report.passed = report.phases.reduce((sum, item) => sum + (item.passed || 0), 0);
    report.failed = Math.max(
      report.failed,
      report.phases.reduce((sum, item) => sum + (item.failed || 0), 0)
    );
    report.endedAt = new Date().toISOString();
    report.finalQualification =
      report.completed &&
      !report.failed &&
      report.sourceStable &&
      report.driverStable &&
      !report.fixtureLockRetained &&
      report.privacy.credentialFilesRemoved &&
      !report.credentialCleanupFailed;
    for (const phase of report.phases)
      for (const shot of phase.shots || []) {
        if (path.basename(shot.file) !== shot.file || !shot.file.endsWith('.png')) throw Error('invalid_screenshot');
        const file = path.join(world, 'evidence', shot.file);
        if (fs.lstatSync(file).isSymbolicLink() || h.digest(file) !== shot.sha256) throw Error('screenshot_changed');
        fs.copyFileSync(file, path.join(output, shot.file));
      }
    save();
  }
  console.log(
    'Full client: ' +
      report.passed +
      '/' +
      (report.passed + report.failed) +
      '; completed=' +
      report.completed +
      '; sourceStable=' +
      report.sourceStable +
      '; evidence=' +
      output
  );
  return report.finalQualification ? 0 : 1;
}
module.exports = { run };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check-driver') {
    const fs = require('node:fs'),
      path = require('node:path'),
      vm = require('node:vm');
    const files = [
      __filename,
      ...['support', 'electron', 'local'].map(name =>
        path.join(__dirname, 'fixtures/html-widget-full-client-' + name + '.cjs')
      ),
    ];
    for (const file of files) new vm.Script(fs.readFileSync(file, 'utf8'), { filename: path.basename(file) });
    const assert = require('node:assert/strict');
    const checkpoint = { checks: [{ pass: true }, { pass: true }], completed: false, passed: 0 };
    assert.deepEqual(phaseCounts(checkpoint), { passed: 2, failed: 1 });
    assert.deepEqual(phaseCounts({ ...checkpoint, completed: true }), { passed: 2, failed: 0 });
    for (const prior of [[], [{ passed: 2, failed: 0 }]]) {
      const report = { phases: [...prior] };
      const active = { pending: 'next', observed: [], readCheckpoint: () => ({ ...checkpoint, completed: true }) };
      recordInterruptedPhase(report, active);
      recordInterruptedPhase(report, active);
      assert.equal(report.phases.length, prior.length + 1);
      const interrupted = report.phases.at(-1);
      assert.equal(interrupted.passed, 2);
      assert.equal(interrupted.failed, 1);
      assert.equal(interrupted.completed, false);
      assert.equal(interrupted.processCleanup.confirmed, false);
    }
    const child = { exitCode: null, signalCode: null };
    assert.equal(canReleaseFixture({ child, familyGone: false }), false);
    child.exitCode = 0;
    assert.equal(canReleaseFixture({ child, familyGone: false }), false);
    assert.equal(canReleaseFixture({ child, familyGone: true }), true);
    const n = require('./fixtures/html-widget-full-client-electron.cjs').validate();
    console.log(
      'Full-client renderer syntax: ' +
        n +
        '/' +
        n +
        '; driver files: ' +
        files.length +
        '/' +
        files.length +
        '; no model/config loaded'
    );
  } else if (
    args.length === 1 ||
    (args.length === 2 && args[1] === '--local') ||
    (args.length === 3 && args[1] === '--layout')
  ) {
    run(args[0], { local: args[1] === '--local', layoutWorld: args[2] })
      .then(code => {
        process.exitCode = code;
      })
      .catch(() => {
        console.error('full_client_setup_failed');
        process.exitCode = 2;
      });
  } else {
    console.error('Usage: node tests/html-widget-full-client.cjs <pi> [--local | --layout <owned-temp-world>]');
    process.exitCode = 2;
  }
}
