'use strict';
// Standalone known-vulnerability evidence driver. Never called by npm test/CI.
const { fork, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const { assert, fs, os, path, fixture, inside } = require('./support.cjs');
const root = path.resolve(__dirname, '../..');
const ids = Array.from({ length: 16 }, (_, i) => 'F-' + String(i + 1).padStart(2, '0'));
const filesystemIds = new Set(['F-01', 'F-02', 'F-03', 'F-04', 'F-05', 'F-14', 'F-15']);
const moduleFor = id => path.join(__dirname, filesystemIds.has(id) ? 'filesystem.cjs' : 'boundaries.cjs');
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function safeError(error) {
  return { name: String(error?.name || 'Error').slice(0, 64),
    code: /^[A-Z0-9_]+$/.test(error?.code || '') ? error.code : null };
}

async function worker(id) {
  assert.ok(ids.includes(id), 'unknown finding');
  const isolation = fixture('worker-' + id);
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PI_CODING_AGENT_DIR', 'PI_GUI_DATA']) {
    process.env[name] = isolation.mkdir(name.toLowerCase());
  }
  const run = require(moduleFor(id)).cases[id];
  assert.equal(typeof run, 'function', 'every finding must have an executable probe');
  const result = await run();
  assert.ok(['reproduced', 'pending', 'not-reproduced'].includes(result?.status));
  assert.ok(Number.isInteger(result.checks) && result.checks >= 0);
  if (result.status === 'pending') assert.ok(result.limitation, 'pending requires an explicit evidence gap');
  process.send({ type: 'result', id, ...result });
  process.disconnect();
}

function isolatedEnvironment() {
  const env = {};
  const allowed = new Set(['path', 'systemroot', 'windir', 'comspec', 'pathext', 'temp', 'tmp', 'tmpdir',
    'systemdrive', 'processor_architecture', 'number_of_processors']);
  for (const [key, value] of Object.entries(process.env)) if (allowed.has(key.toLowerCase())) env[key] = value;
  return env;
}

async function execute(id) {
  return new Promise(resolve => {
    const start = performance.now();
    const child = fork(__filename, ['--worker', id], { cwd: root, env: isolatedEnvironment(),
      execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let result, timedOut = false, stderrBytes = 0;
    child.stderr.on('data', value => { stderrBytes += value.length; });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 120_000);
    child.on('message', message => {
      if (message?.type === 'result' && message.id === id) result = message;
    });
    child.once('error', error => { result = { id, status: 'facility-error', checks: 0, error: safeError(error) }; });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (!result || code !== 0 || timedOut) result = { id, status: 'facility-error', checks: 0,
        error: result?.error || { name: timedOut ? 'Timeout' : 'ChildExit', code: null } };
      delete result.type;
      resolve({ ...result, childExitCode: code, signal, stderrBytes, elapsedMs: Math.round(performance.now() - start) });
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const option = name => { const at = args.indexOf(name); return at < 0 ? null : args[at + 1]; };
  const known = new Set(['--all', '--case', '--repeat', '--output']);
  for (let i = 0; i < args.length; i++) {
    assert.ok(known.has(args[i]), 'unknown argument');
    if (args[i] !== '--all') { assert.ok(args[i + 1] && !args[i + 1].startsWith('--'), 'missing option value'); i++; }
  }
  const selected = args.includes('--all') ? ids : [option('--case')];
  assert.ok(selected.every(id => ids.includes(id)), 'use --all or --case F-01');
  assert.ok(!(args.includes('--all') && args.includes('--case')), 'choose one selection');
  const repeats = Number(option('--repeat') || 1);
  assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 10, 'repeat must be 1..10');
  const evidence = fixture('results');
  const output = option('--output') ? path.resolve(option('--output')) : evidence.resolve('results.json');
  assert.ok(inside(os.tmpdir(), output), 'raw evidence output must be inside TEMP');
  assert.equal(fs.lstatSync(path.dirname(output)).isSymbolicLink(), false, 'output parent must be ordinary directory');
  // Junctions in any ancestor would defeat the lexical check above, so also
  // prove physical containment of the resolved parent inside the real TEMP.
  const physicalParent = fs.realpathSync(path.dirname(output));
  assert.ok(inside(fs.realpathSync(os.tmpdir()), physicalParent), 'output parent must physically resolve inside TEMP');
  // The final path itself must not be a reparse point, and an existing file is
  // never silently overwritten: raw evidence is one-shot per invocation.
  let preexisting = null;
  try { preexisting = fs.lstatSync(output); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  assert.equal(preexisting, null, 'output file must not already exist (symlink or regular file)');
  const results = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const id of selected) {
      const result = { repeat, ...await execute(id) };
      results.push(result);
      console.log(`${id} repeat=${repeat} ${result.status} checks=${result.checks} childExit=${result.childExitCode}`);
    }
  }
  const report = { schemaVersion: 1, purpose: 'known-vulnerability evidence; reproduced does not mean safe',
    sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim(),
    timestamp: new Date().toISOString(), environment: { node: process.version, platform: process.platform, arch: process.arch,
      release: os.release() },
    probeDigests: Object.fromEntries(['run.cjs', 'support.cjs', 'filesystem.cjs', 'boundaries.cjs', 'http-child.cjs']
      .filter(file => fs.existsSync(path.join(__dirname, file))).map(file => [file, digest(path.join(__dirname, file))])), results };
  // OS-level exclusive create closes the check-then-write window: any racer or
  // pre-created symlink at the final path makes the write fail instead of
  // overwriting or following it.
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  assert.equal(fs.lstatSync(output).isSymbolicLink(), false, 'written evidence must be a regular file');
  console.log('Evidence: ' + output);
  const failures = results.filter(item => item.status === 'facility-error').length;
  const unresolved = results.filter(item => item.status === 'pending' || item.status === 'not-reproduced').length;
  console.log(`Observed ${results.filter(item => item.status === 'reproduced').length}/${results.length}; pending/not-reproduced ${unresolved}; facility errors ${failures}. NOT security acceptance.`);
  process.exitCode = failures ? 1 : unresolved ? 2 : 0;
}

if (process.argv[2] === '--worker') {
  worker(process.argv[3]).catch(error => {
    process.send?.({ type: 'result', id: process.argv[3], status: 'facility-error', checks: 0, error: safeError(error) });
    process.exitCode = 1;
    process.disconnect?.();
  });
} else main().catch(error => { console.error(safeError(error)); process.exitCode = 1; });
