'use strict';

// Execute the actual production-main orchestration with in-memory files, a fake
// child and a synthetic clock. No Electron, OS query, disk write or network call.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');

module.exports = async function checkProductionObservation({ productionMain, observeProcessFamily, support, check }) {
  const cases = ['normal', 'first-query', 'capture-query', 'cleanup-query', 'handshake-write',
    'malformed-report', 'invalid-report-shape', 'missing-report', 'evidence-list', 'evidence-copy', 'report-save', 'timeout'];
  for (const fault of cases) {
    let tick = 0, queries = 0, spawned = 0, detached = 0, saved = 0;
    let stdoutDetached = 0, stderrDetached = 0, forbidden = 0;
    let recorded = null;
    const privateError = () => Error('fixture-private-value-must-not-enter-report');
    const forbiddenEffect = () => { forbidden++; throw Error('forbidden_effect'); };
    const pipe = unref => ({ on() {}, unref, destroy: forbiddenEffect, end: forbiddenEffect });
    const child = {
      pid: 11, exitCode: null, signalCode: null,
      once() {}, unref() { detached++; }, kill: forbiddenEffect,
      stdout: pipe(() => { stdoutDetached++; }), stderr: pipe(() => { stderrDetached++; }),
    };
    const root = { pid: 11, parent: 1, birth: '100', marker: true, exeSha256: 'exe', commandSha256: 'root' };
    const descendant = { pid: 12, parent: 11, birth: '200', marker: true, exeSha256: 'exe', commandSha256: 'child' };
    const success = {
      checks: [...support.PREFLIGHT_CHECKS, 'pointer-sidebar-roundtrip'].map(id => ({ id, pass: true })),
      failed: 0, completed: true, endedAt: '2026-11-29T00:00:00.000Z',
      cleanup: { quitObserved: true, runtimeOwners: { confirmed: true } },
    };
    const fakeSupport = {
      prepareProjects() {}, prepareFakePi: () => 'fixture-pi.cmd', freePort: async () => 1234,
      PREFLIGHT_CHECKS: support.PREFLIGHT_CHECKS, sameProcess: support.sameProcess, complete: support.complete,
      processTable() {
        queries++;
        if (fault === 'first-query' && queries === 1 || fault === 'capture-query' && queries === 2 || fault === 'cleanup-query' && queries === 3) throw privateError();
        return queries <= 2 ? [root, descendant] : [];
      },
      async sleep() {
        tick += fault === 'timeout' ? 160000 : 100;
        if (fault !== 'timeout') child.exitCode = 0;
      },
      saveJson(_file, report) {
        saved++;
        if (fault === 'report-save') throw privateError();
        recorded = JSON.parse(JSON.stringify(report));
      },
    };
    const fakeFs = {
      existsSync(file) { return path.basename(file) !== 'observer.json' || fault !== 'missing-report'; },
      writeFileSync() { if (fault === 'handshake-write') throw privateError(); },
      readFileSync() {
        if (fault === 'malformed-report') return '{invalid';
        return JSON.stringify(fault === 'invalid-report-shape' ? { checks: null } : success);
      },
      readdirSync() {
        if (fault === 'evidence-list') throw privateError();
        return [{ name: 'observer.json', isFile: () => true, isSymbolicLink: () => false },
          { name: 'fixture-output', isFile: () => false, isSymbolicLink: () => false }];
      },
      copyFileSync(src) { if (path.basename(src) !== 'observer.json') throw Error('must_not_copy_output_directory'); if (fault === 'evidence-copy') throw privateError(); },
    };
    const run = vm.runInNewContext('(' + productionMain.toString() + ')', {
      h: fakeSupport, fs: fakeFs, path, ROOT: 'fixture-root', observeProcessFamily,
      spawn() { spawned++; return child; }, Date: { now: () => tick },
      process: { stdout: { write: forbiddenEffect }, kill: forbiddenEffect },
    }, { timeout: 1000 });
    const report = await run('fixture-world', 'fixture-output', 'fixture-electron', {});
    check('production-main-fault-' + fault + '-qualified-result', () => {
      assert.equal(spawned, 1);
      assert.equal(report.completed, fault === 'normal');
      if (fault !== 'normal') assert.ok(report.failed >= 1);
      if (['first-query', 'capture-query', 'cleanup-query', 'handshake-write', 'malformed-report', 'invalid-report-shape', 'evidence-list', 'evidence-copy'].includes(fault)) {
        assert.equal(report.failure.code, 'production_observation_failed');
        assert.equal(report.processCleanup.confirmed, false);
        assert.equal(report.processCleanup.observationFailed, true);
      }
      if (fault === 'report-save') assert.equal(report.reportWriteFailed, true);
    });
    check('production-main-fault-' + fault + '-passive-reference-release', () => {
      const live = child.exitCode === null && child.signalCode === null;
      assert.equal(detached, live ? 1 : 0);
      assert.equal(stdoutDetached, live ? 1 : 0);
      assert.equal(stderrDetached, live ? 1 : 0);
      if (live) {
        assert.equal(report.fallbackCleanup.attempted, false);
        assert.equal(report.fallbackCleanup.manualInspectionRequired, true);
        assert.equal(report.completed, false);
      }
      assert.equal(forbidden, 0, 'no termination, pipe close, native output or external effect');
    });
    check('production-main-fault-' + fault + '-failure-evidence', () => {
      assert.equal(saved, 1, 'every post-spawn path attempts its phase report');
      if (fault === 'report-save') assert.equal(recorded, null);
      else assert.equal(recorded.completed, report.completed);
      assert.doesNotMatch(JSON.stringify(report), /fixture-private-value-must-not-enter-report/);
    });
  }
};
