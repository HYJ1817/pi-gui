const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
  launchCleanupState,
  REQUIRED_CHECKPOINTS,
  scanFilesForSecrets,
  secretScanRoots,
} = require('./provider-closeout-packaged.cjs');

function lifecycleContext() {
  const source = fs.readFileSync(path.join(__dirname, 'provider-closeout-packaged.cjs'), 'utf8');
  const sandboxSource = source.slice(source.indexOf('const UNSAFE_SWITCH ='), source.indexOf('async function freePort()'));
  const captureSource = source.slice(source.indexOf('  const capture = () => {'), source.indexOf('  function start() {'))
    .replace('const capture =', 'globalThis.capture =');
  const completeSource = source.slice(source.indexOf('  function complete() {'), source.indexOf('  function persisted() {'));
  const context = {
    report: { launches: [{ pid: 202, exitCode: null, cleanup: null }], checks: REQUIRED_CHECKPOINTS.map(name => ({ name, pass: true })) },
    child: { exitCode: null, signalCode: null },
    tracker: { capture: () => [{ command: 'Pi GUI.exe --type=renderer --enable-sandbox' }] },
    launchCleanupState,
    REQUIRED_CHECKPOINTS,
    scanSecretSentinels: () => ({ pass: true }),
    save() {},
    fail(code) { throw Error(code); },
  };
  vm.createContext(context);
  vm.runInContext(sandboxSource + captureSource + completeSource, context);
  return context;
}

test('a stopped final launch retains its observed sandbox proof through completion', () => {
  const context = lifecycleContext();
  context.capture();
  const latest = context.report.launches.at(-1);
  assert.equal(latest.sandboxEvidence.verified, true);
  latest.exitCode = 0;
  latest.cleanup = { confirmed: true, launchPid: latest.pid };
  context.child.exitCode = 0;
  context.tracker.capture = () => [];
  assert.equal(context.complete().completed, true);
  assert.equal(latest.sandboxEvidence.verified, true);
});

test('final cleanup cannot borrow sandbox proof from an earlier launch', () => {
  const context = lifecycleContext();
  context.report.normalSandbox = true;
  context.report.sandboxEvidence = { verified: true };
  context.report.launches.unshift({ pid: 101, exitCode: 0, sandboxEvidence: { verified: true } });
  const latest = context.report.launches.at(-1);
  latest.exitCode = 0;
  latest.cleanup = { confirmed: true, launchPid: latest.pid };
  context.child.exitCode = 0;
  context.tracker.capture = () => [];
  assert.throws(() => context.complete(), /normal_sandbox_unverified/);
});

test('an unknown live process capture invalidates earlier sandbox proof', () => {
  const context = lifecycleContext();
  context.capture();
  context.tracker.capture = () => { throw Error('snapshot_unknown'); };
  assert.throws(() => context.complete(), /normal_sandbox_unverified/);
  assert.equal(context.report.normalSandbox, false);
});

test('final launch cleanup cannot inherit an earlier stopped launch', () => {
  const report = {
    launches: [
      { pid: 101, exitCode: 0, signal: null, cleanup: { confirmed: true } },
      { pid: 202, exitCode: null, signal: null, cleanup: null },
    ],
    cleanup: { confirmed: true, launchPid: 101 },
  };
  assert.equal(launchCleanupState(report, { exitCode: null, signalCode: null }).confirmed, false);
  report.launches[1].exitCode = 0;
  report.launches[1].cleanup = { confirmed: true, launchPid: 202 };
  assert.equal(launchCleanupState(report, { exitCode: 0, signalCode: null }).confirmed, true);
});

test('secret scan roots cover every isolated runtime location', () => {
  const locations = {
    home: 'C:/fixture/home',
    appdata: 'C:/fixture/appdata',
    localappdata: 'C:/fixture/localappdata',
    tmp: 'C:/fixture/tmp',
    agent: 'C:/fixture/agent',
    data: 'C:/fixture/data',
    runtime: 'C:/fixture/runtime',
    logs: 'C:/fixture/logs',
    profile: 'C:/fixture/profile',
    project: 'C:/fixture/project',
    evidence: 'C:/fixture/evidence',
  };
  assert.deepEqual(new Set(secretScanRoots(locations)), new Set(Object.values(locations)));
});

test('secret scan fails closed when an isolated root is unavailable', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-closeout-scan-'));
  const missing = path.join(parent, 'missing');
  try {
    const result = scanFilesForSecrets({ roots: [missing], sentinels: ['fixture-sentinel'], out: parent });
    assert.equal(result.pass, false);
    assert.equal(result.unreadable[0].file, 'missing');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
