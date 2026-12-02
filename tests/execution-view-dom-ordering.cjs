'use strict';
/* Execution-view DOM ordering regression: real Chromium, real production
 * modules. Pins the failure that the 2026-12 real-model acceptance exposed:
 * orderConversationNodes picked moveBefore whenever both endpoints shared a
 * connectivity state, but moveBefore is a state-preserving atomic move within
 * ONE tree. Native block nodes created in the same render pass as a fresh
 * execution turn view sit in different detached roots, and Chromium throws
 * HierarchyRequestError ("invalid hierarchy") where insertBefore reparents
 * legally — one throw aborted the first mount, so every redraw re-threw,
 * hundreds of uncaught renderer errors killed the composer mid-soak. jsdom
 * lacks moveBefore entirely, so no jsdom suite can see this class of bug.
 *
 * Coverage, all in real Chromium against the production view:
 *  - native probe matrix: the exact moveBefore legality map (same root is both
 *    necessary and sufficient; connectivity alone never is);
 *  - minimal sequences, including the steer-migration three-step reproduction;
 *  - positive controls: host input poisoned with the view's own internal
 *    containers must be skipped by the forensic tripwire without a throw;
 *  - matrix/edge/random fuzz with per-step structural invariants.
 * Electron dev crashes on Win11 26200 without --no-sandbox, and the suite
 * targets DOM semantics rather than sandbox posture, so the flag is a
 * process argument by design (packaged acceptance owns sandbox proof). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const FIXTURE = path.join(__dirname, 'fixtures/execution-view-dom/electron-main.cjs');
const SUITES = 'native,minimal,controls,matrix:0:150,edges:0:30,random:1:120,random-details:1:120';

function checkSyntax() {
  const vm = require('node:vm');
  for (const file of [__filename, FIXTURE, path.join(__dirname, 'fixtures/execution-view-dom/scenarios.cjs')]) {
    new vm.Script(fs.readFileSync(file, 'utf8'), { filename: path.basename(file) });
  }
  console.log('execution-view-dom driver syntax: 3/3');
}
if (process.argv.includes('--check-driver')) { checkSyntax(); process.exit(0); }

async function main() {
  if (process.platform !== 'win32') {
    console.log('execution-view-dom ordering: skipped (windows-only harness)');
    return;
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const os = require('node:os');
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-exec-view-dom-'));
  /* Low-integrity scratch so sandboxed renderer processes may write their
   * caches and session data (repo's established pattern for Electron suites). */
  if (process.platform === 'win32') {
    try { require('node:child_process').execFileSync('icacls', [probe, '/setintegritylevel', '(OI)(CI)L'], { stdio: 'ignore', windowsHide: true }); }
    catch { /* environments that disallow icacls still run with the default ACL */ }
  }
  const child = spawn(require('electron'), ['--no-sandbox', '--allow-file-access-from-files', FIXTURE,
    '--suites=' + SUITES, '--scratch=' + probe],
    { cwd: path.resolve(__dirname, '..'), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  const code = await new Promise(resolve => child.once('close', resolve));
  const reports = [];
  let done = null;
  for (const line of out.split('\n')) {
    if (!line.startsWith('SUITE:')) continue;
    const data = JSON.parse(line.slice(6));
    if (data.done) done = data;
    else reports.push(data);
  }
  if (err.trim()) {
    const noise = /dbus|GPU stall|fontconfig|hardware acceleration|node_bindings/i;
    const meaningful = err.split('\n').filter(line => line.trim() && !noise.test(line));
    assert.equal(meaningful.length, 0, 'unexpected electron stderr: ' + meaningful.slice(0, 3).join(' | ').slice(0, 400));
  }
  assert.notEqual(done, null, 'harness never reached completion (exit ' + code + ')');
  assert.equal(code, 0, 'electron harness exited ' + code);
  assert.equal((done.nativeErrors || []).length, 0, 'renderer process crashed: ' + JSON.stringify((done.nativeErrors || [])[0] || null));
  const names = new Set(reports.map(report => report.suite));
  for (const required of ['native', 'minimal', 'controls', 'matrix', 'edges', 'random', 'random-details']) {
    assert.ok(names.has(required), 'missing suite ' + required);
  }
  let totalUpdates = 0, totalMoves = 0, totalInvariants = 0;
  const failures = [];
  for (const report of reports) {
    totalUpdates += report.updates; totalMoves += report.moves; totalInvariants += report.invariantChecks || 0;
    assert.equal(report.structuralOverlaps, 0, report.suite + ': a host node structurally contains an activity list');
    assert.equal(report.releaseErrors, 0, report.suite + ': view release threw');
    assert.deepEqual(report.unexpectedTripwires || [], [], report.suite + ': forensic tripwire fired on legitimate input');
    for (const error of report.errors) {
      if (!error.positiveControl) failures.push(report.suite + '/' + error.id + ': ' + error.name + ' ' + error.message.slice(0, 120));
    }
    if (report.suite === 'controls') {
      assert.ok(report.positiveControlsCovered >= 4, 'positive control coverage missing');
      assert.equal(report.positiveControlTripwires, report.positiveControlsCovered,
        'poisoned host input must be caught by the tripwire, not by a throw');
    }
    if (report.suite === 'native') {
      /* The legality map itself is the pinned contract: same-root is both
       * necessary and sufficient — connectedness never is. Any Chromium drift
       * here invalidates the guard's premise and must fail loudly. */
      assert.ok(Array.isArray(report.legality) && report.legality.length >= 8, 'native legality matrix incomplete');
      for (const probe of report.legality) {
        assert.equal(probe.errored, !probe.sameRoot,
          probe.id + ': moveBefore legality drifted from the same-root contract ' + JSON.stringify(report.legality));
      }
    }
  }
  fs.rmSync(probe, { recursive: true, force: true });
  assert.deepEqual(failures, [], 'unexpected ordering failures:\n' + failures.join('\n'));
  assert.ok(totalUpdates >= 2500, 'fuzz volume shrank unexpectedly: ' + totalUpdates);
  assert.ok(totalMoves >= 500, 'moveBefore stopped being exercised entirely: ' + totalMoves);
  assert.ok(totalInvariants >= 1000, 'structural invariant checks shrank: ' + totalInvariants);
  console.log('execution-view-dom ordering: ' + reports.length + '/7 suites clean; '
    + totalUpdates + ' updates, ' + totalMoves + ' state-preserving moves, '
    + totalInvariants + ' invariant checks, ' + (done.elapsedMs / 1000).toFixed(1) + 's, chrome ' + done.versions.chrome);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
