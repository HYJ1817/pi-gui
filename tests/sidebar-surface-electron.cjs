'use strict';

/* Explicit Windows desktop acceptance, not the headless canonical test chain.
 * --before exports HEAD public/ into TEMP: concurrent product edits cannot turn
 * the baseline into a mixed source screenshot. --after is connected separately.
 * Nothing inherits real Pi/model credentials, HOME or application data.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const h = require('./fixtures/visual-replies-support.cjs');
const { copyElectron, waitForExit } = require('./fixtures/visual-replies-functional-support.cjs');
const ROOT = path.resolve(__dirname, '..');

function options(argv) {
  if (argv.length === 1 && argv[0] === '--check-driver') return { mode: 'check-driver', diagnostic: false };
  const modes = argv.filter(value => ['--before', '--after', '--production-main'].includes(value));
  if (modes.length !== 1 || argv.filter(value => value === '--diagnostic-no-sandbox').length > 1 || argv.some(value => !modes.includes(value) && value !== '--diagnostic-no-sandbox')) throw Error('invalid_arguments');
  if (modes[0] === '--production-main' && argv.includes('--diagnostic-no-sandbox')) throw Error('production_main_requires_normal_sandbox');
  return { mode: modes[0].slice(2), diagnostic: argv.includes('--diagnostic-no-sandbox') };
}
// Observation only: matching identities or parentage never grants permission to
// terminate a PID. Reject reused-parent edges at every generation, not just by
// comparing descendants with the root's creation time.
function observeProcessFamily(all, original) {
  const validBirth = row => typeof row?.birth === 'string' && /^\d+$/.test(row.birth);
  if (original?.marker !== true || !validBirth(original) || !all.some(row => h.sameProcess(row, original))) return [];
  const observed = new Map([[original.pid, original]]);
  for (let changed = true; changed;) {
    changed = false;
    for (const row of all) {
      const parent = observed.get(row.parent);
      if (parent && !observed.has(row.pid) && validBirth(row) && BigInt(row.birth) >= BigInt(parent.birth)) {
        observed.set(row.pid, row); changed = true;
      }
    }
  }
  return [...observed.values()];
}
async function checkDriver() {
  const assert = require('node:assert/strict'), vm = require('node:vm');
  let count = 0;
  const check = (name, fn) => { fn(); count++; console.log('PASS ' + name); };
  for (const mode of ['before', 'after', 'production-main', 'check-driver']) check('mode-' + mode, () => assert.deepEqual(options(['--' + mode]), { mode, diagnostic: false }));
  for (const args of [[], ['--before', '--after'], ['--before', '--before'], ['--production-main', '--after'], ['--after', '--unknown'], ['--after', '--no-sandbox'], ['--after', '--disable-web-security'], ['--check-driver', '--after'], ['--check-driver', '--diagnostic-no-sandbox'], ['--diagnostic-no-sandbox'], ['--after', '--diagnostic-no-sandbox', '--diagnostic-no-sandbox']]) check('reject-' + (args.join(' ') || 'missing-mode'), () => assert.throws(() => options(args)));
  check('production-main-requires-normal-sandbox', () => assert.throws(() => options(['--production-main', '--diagnostic-no-sandbox']), /production_main_requires_normal_sandbox/));
  const first = { scenariosFinished: true, restartExpectation: { width: 356, glass: '60' }, errors: [], exit: { code: 0, timedOut: false, signal: null, spawnError: null, stderrDrained: true } };
  check('measure-restart-after-complete-matrix', () => assert.equal(canMeasureRestart(first), true));
  const qualified = { ...first, completed: true, checks: [{ pass: true }] };
  check('clean-renderer-phase-qualifies', () => assert.equal(qualifiedRendererPhase(qualified), true));
  for (const [reason, patch] of Object.entries({ gpuDuringFlush: { errors: [{ kind: 'gpu-process-gone' }] },
    lateGPUStderr: { nativeOutput: { stderr: '[ERROR:gpu_process_host.cc] GPU process exited unexpectedly: exit_code=2' } },
    unclosedStderr: { exit: { ...first.exit, stderrDrained: false } }, timedOut: { exit: { ...first.exit, timedOut: true } }, partial: { scenariosFinished: false },
    failedAssertion: { checks: [{ pass: false }] }, signaled: { exit: { ...first.exit, signal: 'SIGTERM' } } })) {
    check('renderer-phase-refuses-' + reason, () => assert.equal(qualifiedRendererPhase({ ...qualified, ...patch }), false));
  }
  const failed = { ...first, exit: { ...first.exit, code: 1 }, completed: false, failure: { code: 'one-or-more-recorded-checks-failed' } };
  check('collected-AA-failure-is-not-erased-by-second-DPR', () => { assert.equal(canMeasureRestart(failed), true); assert.equal(failed.completed, false); });
  for (const [reason, patch] of Object.entries({ partial: { scenariosFinished: false }, missingCheckpoint: { restartExpectation: null },
    timeout: { exit: { ...failed.exit, timedOut: true } }, crash: { exit: { ...failed.exit, code: null, signal: 'SIGTERM' } },
    rendererError: { errors: [{ kind: 'console-error' }] }, unexpectedQuit: { failure: { code: 'early_exit' } } })) {
    check('no-second-phase-' + reason, () => assert.equal(canMeasureRestart({ ...failed, ...patch }), false));
  }
  for (const mode of ['before', 'after']) check('explicit-diagnostic-' + mode, () => assert.deepEqual(options(['--' + mode, '--diagnostic-no-sandbox']), { mode, diagnostic: true }));
  for (const file of ['tests/sidebar-surface-electron.cjs', 'tests/fixtures/sidebar-surface-desktop.cjs', 'tests/fixtures/sidebar-surface-renderer.cjs']) check('parse-' + file, () => new vm.Script(fs.readFileSync(path.join(ROOT, file), 'utf8'), { filename: file }));
  const { renderer, validate, STATUS_AA_THRESHOLD, STATUS_CASES, STATUS_TARGETS, statusFixtureData, sampleStatusPixel } = require('./fixtures/sidebar-surface-renderer.cjs');
  check('all-renderer-function-templates-compile', () => assert.equal(validate(), Object.keys(renderer).length));
  check('status-matrix-keeps-aa-4.5-and-both-theme-endpoints', () => {
    assert.equal(STATUS_AA_THRESHOLD, 4.5);
    assert.deepEqual(STATUS_CASES, [{ theme: 'dark', opacity: 40 }, { theme: 'dark', opacity: 100 }, { theme: 'light', opacity: 40 }, { theme: 'light', opacity: 100 }]);
  });
  check('status-matrix-real-component-roles-no-action-menu-substitution', () => {
    assert.deepEqual(Object.keys(STATUS_TARGETS), ['environmentCheck', 'environmentError', 'environmentInstall', 'providerPage', 'providerDialog', 'providerMenu']);
    assert.equal(Object.values(STATUS_TARGETS).flat().length, 12);
    assert.equal(new Set(Object.values(STATUS_TARGETS).flat().map(row => row.id)).size, 12);
    for (const row of Object.values(STATUS_TARGETS).flat()) {
      assert.match(row.token, /^--ds-text-(?:danger|warning|success)$/);
      assert.doesNotMatch(row.selector + row.sampleOwner + row.surfaceOwner, /actionMenu|is-disabled/);
    }
  });
  check('status-fixture-public-environment-dto-and-optional-failure-shape', () => {
    const data = statusFixtureData();
    assert.equal(data.environment.firstRun, false); assert.equal(data.environment.shouldPrompt, false);
    assert.deepEqual(data.environment.items.map(item => item.status), ['ready', 'ready', 'needs-install']);
    assert.equal(data.job.state, 'running'); assert.equal(data.job.current, 'git');
    assert.deepEqual(data.job.components.map(item => item.status), ['done', 'done', 'failed']);
    assert.equal(data.job.components[2].kind, 'recommended'); assert.ok(data.job.components[2].error);
    assert.deepEqual(data.job.warnings, ['git-install-failed']);
    assert.notEqual(statusFixtureData().job, data.job);
  });
  check('status-fixture-normal-enabled-api-key-service-not-disabled-oauth', () => {
    const { management } = statusFixtureData(), service = management.services[0];
    assert.equal(management.schemaVersion, 1); assert.equal(management.services.length, 1);
    assert.equal(service.serviceId, 'surface-enabled-api'); assert.equal(service.enabled, true); assert.equal(service.readOnly, false);
    assert.equal(service.source, 'configuration'); assert.equal(service.authMode, 'environment');
    assert.match(service.connection.baseUrl, /^https:\/\/[^/]+\.invalid\//);
    assert.equal(management.catalog[0].category, 'api-key'); assert.equal(management.capabilities.syncMode, 'deferred');
    assert.equal(management.sync.state, 'error'); assert.equal(management.capabilities.privateDesktopBridge, false);
    assert.deepEqual(management.capabilities.discoveryModes, []);
  });
  const scope = { window: { sidebarSurfaceFixture: {} } };
  const statusApi = vm.runInNewContext('(' + renderer.statusApi.toString().replace(/^\w+\(/, 'function(') + ')', scope);
  check('status-api-starts-in-memory-only', () => {
    const started = statusApi('start', statusFixtureData());
    assert.equal(started.active, true); assert.equal(started.calls.length, 0);
    assert.throws(() => statusApi('start', statusFixtureData()), /already_active/);
  });
  for (const [route, method] of [['/api/environment', 'GET'], ['/api/environment/recheck', 'POST'], ['/api/environment/job', 'GET'], ['/api/provider-management', 'GET'], ['/api/providers', 'GET'], ['/api/provider-management/services/surface-enabled-api/cache', 'GET']]) {
    check('status-api-intercepts-' + method + '-' + route, () => {
      const reply = scope.window.sidebarSurfaceFixture.statusApi.respond(route, method);
      assert.equal(reply.code, 200); assert.equal(reply.value.ok, true);
      assert.equal(statusApi('inspect').calls.at(-1).intercepted, true);
    });
  }
  check('status-api-environment-recheck-can-fail-without-backend', () => {
    scope.window.sidebarSurfaceFixture.statusApi.environmentError = true;
    const reply = scope.window.sidebarSurfaceFixture.statusApi.respond('/api/environment/recheck', 'POST');
    assert.equal(reply.value.ok, false); assert.ok(reply.value.error);
  });
  check('status-api-draft-is-deliberately-refused-not-persisted', () => {
    const reply = scope.window.sidebarSurfaceFixture.statusApi.respond('/api/provider-management/drafts', 'POST');
    assert.equal(reply.code, 400); assert.equal(reply.value.code, 'invalid_request');
    assert.equal(statusApi('inspect').calls.at(-1).expected, true);
  });
  for (const [route, method] of [['/api/environment/install', 'POST'], ['/api/environment/pi-path', 'POST'], ['/api/provider-management/commit', 'POST'], ['/api/provider-management/discover', 'POST'], ['/api/provider-management/test', 'POST'], ['/api/provider-auth/login', 'POST'], ['/api/providers/surface-enabled-api', 'DELETE'], ['/api/restart', 'POST']]) {
    check('status-api-refuses-' + method + '-' + route, () => {
      const reply = scope.window.sidebarSurfaceFixture.statusApi.respond(route, method);
      assert.equal(reply.code, 422); assert.equal(reply.value.ok, false);
      assert.equal(statusApi('inspect').calls.at(-1).expected, false);
    });
  }
  check('status-api-dispose-removes-interceptor-owner', () => {
    assert.equal(statusApi('stop').active, false);
    assert.equal(scope.window.sidebarSurfaceFixture.statusApi, undefined);
    assert.throws(() => statusApi('inspect'), /not_active/);
  });
  const dimensions = { width: 2, height: 2 }, viewport = { width: 2, height: 2 };
  const pixels = Buffer.from([255,255,255,255, 0,0,0,255, 255,0,0,255, 0,0,255,255]);
  const target = { x: .5, y: .5, ink: [0,0,0,255], effectiveOpacity: 1 };
  check('status-pixel-srgb-black-white-is-21-not-glyph-antialias', () => {
    const row = sampleStatusPixel(target, pixels, dimensions, viewport);
    assert.equal(row.contrast, 21); assert.deepEqual(row.pixel.bg, [255,255,255]);
    assert.equal(row.pixel.x, 0); assert.equal(row.pixel.y, 0);
  });
  check('status-pixel-bgra-channel-order', () => {
    const row = sampleStatusPixel({ ...target, x: 1.5, y: 1.5 }, pixels, dimensions, viewport);
    assert.deepEqual(row.pixel.bg, [255,0,0]);
  });
  check('status-pixel-applies-real-message-opacity', () => {
    const row = sampleStatusPixel({ ...target, effectiveOpacity: .9 }, pixels, dimensions, viewport);
    assert.ok(row.effectiveInk.every(n => Math.abs(n - 25.5) < 1e-10));
    assert.ok(row.contrast < 21 && row.contrast > 4.5);
  });
  check('status-pixel-accounts-for-alpha-and-dpr-edge', () => {
    const row = sampleStatusPixel({ ...target, x: 1.9, y: 1.9, ink: [255,255,255,128] }, pixels, dimensions, { width: 2, height: 2 });
    assert.equal(row.pixel.x, 1); assert.equal(row.pixel.y, 1);
    const scaled = sampleStatusPixel({ ...target, x: .9, y: .9 }, pixels, dimensions, { width: 1, height: 1 });
    assert.equal(scaled.pixel.x, 1); assert.equal(scaled.pixel.y, 1);
  });
  check('status-pixel-rejects-offscreen-malformed-and-nonopaque-raster', () => {
    for (const patch of [{x: -1}, {x: 2}, {y: NaN}, {effectiveOpacity: .9, ink: [0,0,0]}, {effectiveOpacity: 2}]) assert.throws(() => sampleStatusPixel({ ...target, ...patch }, pixels, dimensions, viewport), /invalid_status_pixel/);
    assert.throws(() => sampleStatusPixel(target, pixels.subarray(0, 4), dimensions, viewport), /geometry/);
    const transparent = Buffer.from(pixels); transparent[3] = 254;
    assert.throws(() => sampleStatusPixel(target, transparent, dimensions, viewport), /alpha/);
  });
  const desktop = fs.readFileSync(path.join(ROOT,'tests/fixtures/sidebar-surface-desktop.cjs'),'utf8');
  // Only evaluate our own string/template literal, with representative scalar
  // substitutions. Never execute a renderer expression or the Electron fixture.
  const literal = /\b(?:read|until)\(\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)/g;
  const substitutions = { JSON, selector:'#fixture', text:'fixture', width:1320, height:820, pointerId:1, themeName:'dark' };
  let templates = 0;
  for (const match of desktop.matchAll(literal)) {
    // call(renderer.method) assembles '(' + function + ')'; validate() above
    // compiles that same complete wrapper, not its opening-string fragment.
    if (desktop.slice(match.index+match[0].length).trimStart().startsWith('+')) continue;
    check('renderer-inline-template-' + (++templates), () => {
      const expression = vm.runInNewContext(match[1],substitutions,{timeout:1000});
      assert.equal(typeof expression,'string'); new vm.Script(expression);
    });
  }
  check('renderer-inline-templates-found', () => assert.ok(templates > 0));
  const identity = (pid, parent, birth, marker = true) => ({ pid, parent, birth, marker, exeSha256: 'fixture-exe', commandSha256: 'fixture-command-' + pid });
  const original = identity(10, 1, '100');
  const child = identity(20, 10, '200');
  const observedIds = rows => observeProcessFamily(rows, original).map(row => row.pid);
  check('process-observation-normal-temporal-lineage', () => assert.deepEqual(observedIds([identity(30, 20, '300'), child, original]), [10, 20, 30]));
  check('process-observation-rejects-child-older-than-root', () => assert.deepEqual(observedIds([original, identity(20, 10, '99')]), [10]));
  check('process-observation-rejects-reused-intermediate-parent', () => assert.deepEqual(observedIds([original, child, identity(30, 20, '150')]), [10, 20]));
  check('process-observation-rejects-reused-root-pid', () => assert.deepEqual(observedIds([{ ...original, birth: '101' }, child]), []));
  check('process-observation-rejects-changed-root-command', () => assert.deepEqual(observedIds([{ ...original, commandSha256: 'foreign' }, child]), []));
  check('process-observation-requires-marked-original-root', () => assert.deepEqual(observeProcessFamily([original, child], { ...original, marker: false }), []));
  check('process-observation-exited-root-cannot-claim-orphans', () => assert.deepEqual(observedIds([child]), []));
  check('process-observation-missing-birth-is-not-lineage', () => {
    for (const birth of [undefined, null, '', 'unknown', '-1']) assert.deepEqual(observedIds([original, { ...child, birth }]), [10]);
  });
  check('process-observation-unmarked-descendant-is-observation-not-kill-authority', () => assert.deepEqual(observedIds([original, { ...child, marker: false }]), [10, 20]));
  check('process-observation-compares-ticks-numerically', () => assert.deepEqual(observeProcessFamily([identity(10, 1, '9'), identity(20, 10, '10')], identity(10, 1, '9')).map(row => row.pid), [10, 20]));
  check('production-observer-has-no-pid-or-tree-termination', () => assert.doesNotMatch(productionMain.toString(), /terminateOwned|canTerminate|taskkill|Stop-Process|\.kill\s*\(/));
  check('production-observer-retains-incomplete-cleanup-failure', () => {
    assert.match(productionMain.toString(), /identity-observation-does-not-authorize-termination/);
    assert.match(productionMain.toString(), /report\.completed = false/);
  });
  await require('./fixtures/sidebar-surface-safety.cjs')({ productionMain, observeProcessFamily, support: h, check });
  check('parse-only-did-not-load-electron', () => assert.equal(Object.keys(require.cache).some(file => /node_modules[\\/]electron[\\/]/.test(file)), false));
  console.log(`Sidebar surface driver: ${count}/${count}; renderer templates=${Object.keys(renderer).length}; no Electron import, TEMP world, spawn or model`);
  return 0;
}
function git(...args) {
  const result = spawnSync('git', args, { cwd: ROOT, env: h.gitEnv(ROOT), windowsHide: true, maxBuffer: 96 * 1024 * 1024 });
  if (result.status !== 0) throw Error('baseline_git_failed');
  return result.stdout;
}
function sourceIdentity() {
  const files = [];
  function walk(dir) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.isFile() && /\.(?:js|css|html)$/.test(item.name)) files.push(path.relative(ROOT, full).replaceAll('\\', '/'));
    }
  }
  walk(path.join(ROOT, 'public'));
  const digests = Object.fromEntries(files.sort().map(file => [file, h.digest(path.join(ROOT, file))]));
  const diff = git('diff', '--binary', 'HEAD', '--', 'public', 'electron', 'server', 'server.js', 'tests/visual-harness.cjs');
  const driverDigests = Object.fromEntries(['tests/sidebar-surface-electron.cjs', 'tests/fixtures/sidebar-surface-desktop.cjs', 'tests/fixtures/sidebar-surface-renderer.cjs'].map(file => [file, h.digest(path.join(ROOT, file))]));
  return { head: String(git('rev-parse', 'HEAD')).trim(), diffSha256: h.hashText(diff), diffBytes: diff.length,
    status: String(git('status', '--porcelain', '--', 'public', 'electron', 'server', 'server.js', 'tests/visual-harness.cjs')).trim().split(/\r?\n/).filter(Boolean),
    assetsSha256: h.hashText(JSON.stringify(digests)), digests, driverSha256: h.hashText(JSON.stringify(driverDigests)), driverDigests };
}
function exportBaseline(world, sha) {
  const snapshot = path.join(world, 'baseline'), archive = path.join(world, 'baseline.tar');
  fs.mkdirSync(snapshot);
  const result = spawnSync('git', ['archive', '--format=tar', '--output=' + archive, sha, 'public'], {
    cwd: ROOT, env: h.gitEnv(world), windowsHide: true, stdio: 'pipe' });
  if (result.status !== 0) throw Error('baseline_archive_failed');
  const unpacked = spawnSync('tar.exe', ['-xf', archive, '-C', snapshot], { cwd: world, windowsHide: true, stdio: 'pipe' });
  if (unpacked.status !== 0) throw Error('baseline_unpack_failed');
  const publicRoot = path.join(snapshot, 'public');
  const files = String(git('ls-tree', '-r', '--name-only', sha, '--', 'public')).trim().split(/\r?\n/).filter(Boolean);
  const digests = Object.fromEntries(files.map(file => [file, h.digest(path.join(snapshot, file))]));
  return { publicRoot, description: 'git archive HEAD public/; immutable TEMP snapshot, production renderer and CSS; offline harness APIs',
    head: sha, archiveSha256: h.digest(archive), files: files.length, digests };
}
async function startHarness(world, env, port, publicRoot) {
  const child = spawn(process.execPath, [path.join(ROOT, 'tests/visual-harness.cjs')], {
    cwd: world, env: { ...env, HARNESS_PORT: String(port), VISUAL_PUBLIC_ROOT: publicRoot, VISUAL_UPLOAD_DIR: path.join(world, 'uploads') },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', data => { stdout = (stdout + data).slice(-12000); });
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-12000); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('harness_start_timeout')), 20000);
    const data = chunk => { if (String(chunk).includes('http://127.0.0.1:' + port)) { clearTimeout(timer); child.stdout.removeListener('data', data); resolve(); } };
    child.stdout.on('data', data);
    child.once('error', () => { clearTimeout(timer); reject(Error('harness_spawn_failed')); });
    child.once('exit', () => { clearTimeout(timer); reject(Error('harness_early_exit')); });
  });
  return { child, logs: () => ({ stdout, stderr }) };
}
async function runPhase(world, out, executable, env, phase, args = []) {
  const file = path.join(out, phase + '.json');
  const log = { stdout: '', stderr: '' };
  const child = spawn(executable, [path.join(ROOT, 'tests/fixtures/sidebar-surface-desktop.cjs'),
    '--user-data-dir=' + path.join(world, 'profile'), ...args], {
    cwd: world, env: { ...env, SIDEBAR_SURFACE_PHASE: phase, SIDEBAR_SURFACE_REPORT: file }, windowsHide: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let spawnError = null, gpuExited = false;
  const closed = new Promise(resolve => child.once('close', resolve));
  child.once('error', error => { spawnError = error.code || error.name; });
  child.stdout.on('data', data => { log.stdout = (log.stdout + data).slice(-32000); process.stdout.write(data); });
  child.stderr.on('data', data => {
    log.stderr = (log.stderr + data).slice(-32000);
    if (/GPU process exited unexpectedly/i.test(log.stderr)) gpuExited = true;
  });
  const exited = await waitForExit(child, 420000);
  // 'exit' can precede the last bytes of Chromium stderr. A GPU failure after
  // renderer teardown must remain a failure even if the renderer wrote exit 0.
  let drainTimer;
  const drained = exited && await Promise.race([closed.then(() => true), new Promise(resolve => { drainTimer = setTimeout(() => resolve(false), 5000); })]);
  clearTimeout(drainTimer);
  const report = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { checks: [], screenshots: [], completed: false, failure: 'before_first_fixture_instruction' };
  Object.assign(report, { exit: { code: child.exitCode, signal: child.signalCode, spawnError, timedOut: !exited, stderrDrained: drained }, nativeOutput: log });
  if (gpuExited || !drained) {
    (report.errors ||= []).push({ kind: gpuExited ? 'native-gpu-process-exited-unexpectedly' : 'native-output-incomplete' });
    report.completed = false; report.qualification = 'unverified';
    report.failure ||= { code: 'native-renderer-failure' };
  }
  if (!exited) {
    // Direct spawned handle, not a guessed/reused PID. A timeout never qualifies.
    child.kill(); await waitForExit(child, 5000);
  }
  h.saveJson(file, report);
  return report;
}
async function productionMain(world, out, executable, env) {
  h.prepareProjects(world);
  const port = await h.freePort();
  const file = path.join(world, 'evidence/observer.json');
  const child = spawn(executable, [path.join(ROOT, 'tests/fixtures/visual-replies-electron.cjs'), '--user-data-dir=' + path.join(world, 'profile')], {
    cwd: world, env: { ...env, PORT: String(port), PI_BIN: h.prepareFakePi(world), VISUAL_REPLIES_OBSERVER: '1', VISUAL_REPLIES_MODE: 'preflight' },
    windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '', spawnError = null, observed = [];
  let report = { checks: [], failed: 1, completed: false, failure: 'before_first_observer_instruction' };
  try {
    child.once('error', error => { spawnError = error.code || error.name; });
    child.stdout.on('data', data => { stdout = (stdout + data).slice(-32000); process.stdout.write(data); });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-32000); });
    const original = h.processTable(world).find(item => item.pid === child.pid && item.marker);
    const deadline = Date.now() + 150000;
    while (!spawnError && child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
      if (!observed.length && fs.existsSync(path.join(world, 'ready-for-cleanup'))) {
        observed = original ? observeProcessFamily(h.processTable(world), original) : [];
        fs.writeFileSync(path.join(world, 'processes-observed'), observed.length >= 2 ? 'confirmed' : 'unconfirmed');
      }
      await h.sleep(100);
    }
    if (fs.existsSync(file)) {
      const recorded = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!recorded || typeof recorded !== 'object' || !Array.isArray(recorded.checks)) throw Error('invalid_observer_report');
      report = recorded;
    }
    report.exit = { code: child.exitCode, signal: child.signalCode, spawnError };
    let residual = observed;
    for (let attempt = 0; attempt < 6; attempt++) {
      const current = h.processTable(world);
      residual = observed.filter(item => current.some(candidate => h.sameProcess(item, candidate)));
      if (!residual.length) break;
      await h.sleep(250);
    }
    report.processCleanup = { observationOnly: true, parentEdgesCheckedByCreationTime: true,
      observed: observed.length, residual: residual.length, identities: observed };
    report.processCleanup.confirmed = observed.length >= 2 && report.processCleanup.residual === 0;
    report.privacy = { verified: true, temporaryWorldValidated: true, environment: 'allowlist-with-temp-user-roots', realPiOrModel: false };
    report.completed = h.complete(report, [...h.PREFLIGHT_CHECKS, 'pointer-sidebar-roundtrip']);
    for (const entry of fs.readdirSync(path.join(world, 'evidence'), { withFileTypes: true })) {
      if (entry.isFile() && !entry.isSymbolicLink()) fs.copyFileSync(path.join(world, 'evidence', entry.name), path.join(out, entry.name));
    }
  } catch {
    report.failed = Math.max(1, report.failed || 0);
    report.completed = false;
    report.failure = { code: 'production_observation_failed' };
    report.processCleanup = { ...(report.processCleanup || {}), confirmed: false, observationFailed: true };
  } finally {
    report.exit = { code: child.exitCode, signal: child.signalCode, spawnError };
    report.nativeOutput = { stdout, stderr };
    report.unverified = ['new-sidebar-drag-and-glass-interaction-in-production-main', 'native-Browser-instance-and-occlusion', 'packaged-app', 'real-Pi-or-model'];
    if (child.exitCode === null && child.signalCode === null) {
      // All post-spawn failures stay failures, including a denied first query.
      // Passive unref is not closing a live pipe or authorizing PID termination.
      report.fallbackCleanup = { attempted: false, reason: 'identity-observation-does-not-authorize-termination', manualInspectionRequired: true };
      report.completed = false;
      report.failed = Math.max(1, report.failed || 0);
      child.unref(); child.stdout?.unref?.(); child.stderr?.unref?.();
    }
    try { h.saveJson(path.join(out, 'production-main.json'), report); }
    catch { report.completed = false; report.failed = Math.max(1, report.failed || 0); report.reportWriteFailed = true; }
  }
  return report;
}
function canMeasureRestart(first) {
  // Retain independent-process evidence when contrast checks failed but the
  // entire first matrix ran to its normal persistence checkpoint. Never start
  // a second phase after a timeout, crash, partial run or renderer error.
  return first.scenariosFinished === true && Boolean(first.restartExpectation)
    && !first.exit?.timedOut && !first.exit?.signal && !first.exit?.spawnError
    && first.errors?.length === 0 && (first.exit?.code === 0 || (first.exit?.code === 1
      && first.failure?.code === 'one-or-more-recorded-checks-failed'));
}
function qualifiedRendererPhase(phase) {
  return phase.completed === true && phase.scenariosFinished === true && !phase.failure && phase.errors?.length === 0
    && phase.checks.length > 0 && phase.checks.every(c => c.pass === true)
    && phase.exit?.code === 0 && phase.exit.timedOut === false && phase.exit.stderrDrained === true
    && !/GPU process exited unexpectedly/i.test(phase.nativeOutput?.stderr || '') && !phase.exit.signal && !phase.exit.spawnError;
}
async function run(config) {
  if (config.mode === 'check-driver') return checkDriver();
  if (!['before','after','production-main'].includes(config.mode) || (config.mode === 'production-main' && config.diagnostic)) throw Error('invalid_run_configuration');
  if (process.platform !== 'win32') throw Error('windows_required');
  // Explicit, isolated remeasurement when only one scale was interrupted. A
  // new profile and single process can never qualify the complete matrix.
  const singleDpr = process.env.PI_GUI_SURFACE_TEST_DPR;
  if (singleDpr !== undefined && (config.mode !== 'after' || !['1', '1.5'].includes(singleDpr))) throw Error('invalid_dpr_selection');
  const world = h.createWorld({ manualCleanup: true });
  const out = fs.mkdtempSync(path.join(world, 'evidence', 'sidebar-surface-' + config.mode + '-'));
  const report = { schemaVersion: 1, mode: config.mode, diagnosticNoSandbox: config.diagnostic, startedAt: new Date().toISOString(),
    qualification: 'unverified', completed: false, world, evidence: out, checks: 0, passed: 0, failed: 0, screenshots: 0,
    privacy: { allMutableUserRootsInOsTmpdir: true, inheritedCredentials: false, realPiOrModel: false },
    unverified: config.mode === 'before' ? ['new-sidebar-resize-interaction', 'new-glass-preference', 'process-restart-restoration', 'new-layout-performance', 'production-main-baseline'] : [],
    phases: [] };
  let harness;
  const save = () => h.saveJson(path.join(out, 'results.json'), report);
  console.log('Sidebar surface evidence: ' + out);
  try {
    report.sourceStart = sourceIdentity(); save();
    const runtime = copyElectron(world, require('electron'));
    report.runtime = { ...runtime, electronVersion: require('electron/package.json').version, node: process.version,
      sandboxOverride: config.diagnostic, copyOnly: true };
    const env = { ...h.childEnvironment(world), SIDEBAR_SURFACE_WORLD: world, SIDEBAR_SURFACE_OUTPUT: out,
      SIDEBAR_SURFACE_MODE: config.mode, SIDEBAR_SURFACE_DIAGNOSTIC: config.diagnostic ? '1' : '0' };
    if (config.mode === 'production-main') report.phases.push(await productionMain(world, out, runtime.executable, env));
    else {
      const snapshot = config.mode === 'before' ? exportBaseline(world, report.sourceStart.head) : null;
      report.rendererSource = snapshot || { publicRoot: path.join(ROOT, 'public'), description: 'live worktree production renderer/CSS; offline harness APIs' };
      const port = await h.freePort();
      harness = await startHarness(world, env, port, report.rendererSource.publicRoot);
      Object.assign(env, { SIDEBAR_SURFACE_ORIGIN: 'http://127.0.0.1:' + port, SIDEBAR_SURFACE_PUBLIC_ROOT: report.rendererSource.publicRoot });
      const flags = config.diagnostic ? ['--no-sandbox'] : [];
      const dpr = singleDpr ?? '1';
      report.singleDpr = singleDpr ?? null;
      report.phases.push(await runPhase(world, out, runtime.executable, { ...env, SIDEBAR_SURFACE_DPR: dpr }, config.mode + (dpr === '1' ? '-100' : '-150'), flags));
      if (!singleDpr && (config.mode === 'after' ? canMeasureRestart(report.phases[0]) : report.phases[0].completed)) report.phases.push(await runPhase(world, out, runtime.executable,
        { ...env, SIDEBAR_SURFACE_DPR: '1.5', SIDEBAR_SURFACE_RESTART: config.mode === 'after' ? '1' : '0' }, config.mode + '-150', flags));
      report.harnessOutput = harness.logs();
    }
    report.sourceEnd = sourceIdentity();
    report.liveSourceStable = report.sourceStart.assetsSha256 === report.sourceEnd.assetsSha256
      && report.sourceStart.head === report.sourceEnd.head && report.sourceStart.diffSha256 === report.sourceEnd.diffSha256
      && report.sourceStart.driverSha256 === report.sourceEnd.driverSha256;
    report.unverified = [...new Set([...report.unverified, ...report.phases.flatMap(phase => phase.unverified || [])])];
    report.checks = report.phases.reduce((sum, phase) => sum + phase.checks.length, 0);
    report.passed = report.phases.reduce((sum, phase) => sum + phase.checks.filter(row => row.pass).length, 0);
    report.failed = report.checks - report.passed;
    report.screenshots = report.phases.reduce((sum, phase) => sum + (phase.screenshots || phase.shots || []).length, 0);
    report.pngBytes = report.phases.reduce((sum, phase) => sum + (phase.screenshots || phase.shots || []).reduce((bytes, shot) => bytes + shot.bytes, 0), 0);
    report.completed = report.phases.length === (config.mode === 'production-main' || singleDpr ? 1 : 2)
      && report.phases.every(phase => config.mode === 'production-main' ? phase.completed && phase.exit.code === 0 : qualifiedRendererPhase(phase))
      && (config.mode === 'before' || report.liveSourceStable);
    if (singleDpr) report.unverified.push('single-DPR supplemental run; no independent-process restart or complete two-DPR matrix claim');
    if (config.mode === 'after' && !singleDpr) {
      const [first, second] = report.phases;
      report.processRestartProof = Boolean(second && canMeasureRestart(first) && first.processBootId !== second.processBootId
        && first.origin === second.origin && first.profile === second.profile
        && second.checks.some(item => item.id === 'independent-process-restart-restores-same-origin-profile' && item.pass));
      report.completed = report.completed && report.processRestartProof;
    }
    if (!report.liveSourceStable && config.mode !== 'before') report.sourceQualificationFailure = 'production-source-changed-during-run';
    if (!report.completed) report.failed = Math.max(1, report.failed);
    report.qualification = report.completed ? (config.diagnostic ? 'diagnostic-interaction-only-NOT-normal-sandbox' : singleDpr ? 'single-DPR-renderer-normal-sandbox-only' :
      config.mode === 'before' ? 'immutable-baseline-renderer-normal-sandbox-only' : config.mode === 'production-main' ? 'production-main-normal-sandbox-launch-only' : 'renderer-interaction-only') : 'unverified';
  } catch (error) {
    report.failure = { name: error.name, code: error.message, stack: error.stack };
    report.failed = Math.max(1, report.failed); report.completed = false;
  } finally {
    if (harness?.child.exitCode === null) { harness.child.kill(); report.harnessStopped = await waitForExit(harness.child, 10000); }
    report.endedAt = new Date().toISOString(); report.elapsedMs = Date.parse(report.endedAt) - Date.parse(report.startedAt); save();
  }
  console.log(`Sidebar surface ${config.mode}: ${report.passed}/${report.checks}; failed=${report.failed}; screenshots=${report.screenshots}; ${report.qualification}`);
  console.log('Evidence: ' + out);
  // Keep TEMP fixture/runtime as evidence until the parent has copied/reviewed it.
  return report.completed ? 0 : 1;
}
module.exports = { options, run, sourceIdentity, exportBaseline, checkDriver };
if (require.main === module) run(options(process.argv.slice(2))).then(code => { process.exitCode = code; }).catch(error => { console.error(error); process.exitCode = 1; });
