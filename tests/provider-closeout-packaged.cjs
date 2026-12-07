/* Opt-in Windows acceptance support. Runs the unchanged packaged manifest,
 * main and preload. No debugger, injected renderer, mock SDK or sandbox bypass.
 * UI actions are performed through the native computer-use surface separately.
 * All mutable state and the deterministic HTTP supplier are fixture-owned. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const readline = require('node:readline');
const { pathToFileURL } = require('node:url');
const { createTracker, stopObserved } = require('./fixtures/native-subagent-live-process.cjs');
const ROOT = path.resolve(__dirname, '..');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const fail = code => { throw Object.assign(Error(code), { code }); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const keyA = 'pc-fixture-never-valid-A';
const keyB = 'pc-fixture-never-valid-B';
const protectedPath = (value, root) => {
  if (!path.isAbsolute(value || '') || !path.isAbsolute(root || '')) fail('absolute_output_and_named_root_required');
  const target = path.resolve(value), expected = path.resolve(root);
  if (!target.toLowerCase().startsWith(expected.toLowerCase() + path.sep)) fail('output_outside_named_acceptance_root');
  for (let current = target; current !== path.dirname(current); current = path.dirname(current)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) fail('reparse_output_rejected');
  }
  return target;
};
function files(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) fail('package_reparse_rejected');
    const name = prefix + entry.name, full = path.join(directory, entry.name);
    return entry.isDirectory() ? files(full, name + '/') : [{ name, bytes: fs.readFileSync(full) }];
  });
}
function packageIdentity(exe) {
  const app = path.join(path.dirname(exe), 'resources/app');
  const manifest = JSON.parse(fs.readFileSync(path.join(app, 'package.json')));
  if (manifest.main !== 'main.cjs') fail('original_package_main_required');
  const names = ['main.cjs', 'preload.cjs', 'provider-credentials.cjs', 'provider-credential-preload.cjs', 'desktop-qualification.cjs'];
  const entries = names.map(name => {
    const actual = fs.readFileSync(path.join(app, name)), source = fs.readFileSync(path.join(ROOT, 'electron', name));
    return { name, sha256: hash(actual), sourceSha256: hash(source), matchesWorkingTree: actual.equals(source) };
  });
  const treeDigest = directory => hash(files(directory).sort((a, b) => a.name.localeCompare(b.name)).map(({ name, bytes }) => name + '\t' + hash(bytes) + '\n').join(''));
  const backend = fs.readFileSync(path.join(app, 'server.cjs'));
  const buildBackend = fs.readFileSync(path.join(ROOT, 'build/server.cjs'));
  return { exe, exeSha256: hash(fs.readFileSync(exe)), manifestMain: manifest.main, manifestSha256: hash(fs.readFileSync(path.join(app, 'package.json'))),
    entries, publicSourceDigest: treeDigest(path.join(ROOT, 'public')), publicPackagedDigest: treeDigest(path.join(app, 'public')),
    backendSha256: hash(backend), buildBackendSha256: hash(buildBackend), backendMatchesBuild: backend.equals(buildBackend) };
}
const UNSAFE_SWITCH = /(?:^|\s)--(?:no-sandbox|remote-debugging(?:-port|-pipe)?|inspect(?:-brk)?|disable-web-security|single-process)(?:=|\s|$)/i;
function sandboxEvidence(family) {
  const commands = family.map(process => process.command).filter(Boolean);
  const renderers = commands.filter(command => /(?:^|\s)--type=renderer(?:=|\s|$)/i.test(command));
  const protectedRenderers = renderers.filter(command => /(?:^|\s)--enable-sandbox(?:=|\s|$)/i.test(command));
  const unsafeSwitches = commands.filter(command => UNSAFE_SWITCH.test(command));
  return { rendererCount: renderers.length, protectedRendererCount: protectedRenderers.length,
    unsafeSwitchCount: unsafeSwitches.length, verified: renderers.length > 0 &&
      protectedRenderers.length === renderers.length && unsafeSwitches.length === 0 };
}
async function freePort() {
  const server = http.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function prepare({ exe, out, outputRoot = os.tmpdir(), baseline = false, copyApplication = false }) {
  if (process.platform !== 'win32') fail('windows_required');
  if (!path.isAbsolute(exe || '') || !fs.statSync(exe, { throwIfNoEntry: false })?.isFile()) fail('absolute_packaged_executable_required');
  out = protectedPath(out, outputRoot);
  if (fs.existsSync(out)) fail('fresh_output_required');
  fs.mkdirSync(out, { recursive: true });
  const dir = name => { const full = path.join(out, name); fs.mkdirSync(full); return full; };
  const locations = Object.fromEntries(['home', 'appdata', 'localappdata', 'tmp', 'agent', 'data', 'runtime', 'logs', 'profile', 'project', 'evidence'].map(name => [name, dir(name)]));
  const identity = packageIdentity(exe);
  if (!baseline && (identity.entries.some(entry => !entry.matchesWorkingTree) ||
      identity.publicSourceDigest !== identity.publicPackagedDigest || !identity.backendMatchesBuild)) fail('stale_packaged_bytes');
  const sourceIdentity = identity;
  if (copyApplication) { const target = path.join(out, 'application'); fs.cpSync(path.dirname(exe), target, { recursive: true }); exe = path.join(target, path.basename(exe)); }
  const launchIdentity = packageIdentity(exe);
  if (!baseline && (launchIdentity.exeSha256 !== sourceIdentity.exeSha256 ||
      launchIdentity.publicPackagedDigest !== sourceIdentity.publicPackagedDigest ||
      launchIdentity.backendSha256 !== sourceIdentity.backendSha256)) fail('copied_package_identity_mismatch');
  const { createPiLaunch } = await import(pathToFileURL(path.join(ROOT, 'server/pi-launch.js')).href);
  const launch = createPiLaunch({ getCwd: () => ROOT }), pi = launch.cliEntry();
  if (!pi.ok) fail('real_pi_unavailable');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|ProgramFiles(?:\(x86\))?)$/i.test(name)));
  Object.assign(env, { HOME: locations.home, USERPROFILE: locations.home, APPDATA: locations.appdata, LOCALAPPDATA: locations.localappdata,
    TEMP: locations.tmp, TMP: locations.tmp, TMPDIR: locations.tmp, PI_CODING_AGENT_DIR: locations.agent, PI_GUI_DATA: locations.data,
    PI_GUI_RUNTIME_DIR: locations.runtime, PI_GUI_LOG_DIR: locations.logs, PI_GUI_OPEN: '0', PI_GUI_OFFLINE: '1', PI_OFFLINE: '1', PI_TELEMETRY: '0',
    PI_BIN: launch.identity().bin, PI_CWD: locations.project, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(out, 'no-global-git-config'), GIT_TERMINAL_PROMPT: '0',
    ELECTRON_ENABLE_LOGGING: '1', ELECTRON_LOG_FILE: path.join(locations.evidence, 'chromium.log'), PORT: String(await freePort()) });
  fs.writeFileSync(path.join(locations.agent, 'settings.json'), JSON.stringify({ packages: [], extensions: [], skills: [], promptTemplates: [], themes: [], quietStartup: true, retry: { enabled: false } }));
  fs.writeFileSync(path.join(locations.data, 'projects.json'), JSON.stringify({ active: locations.project, items: [{ path: locations.project, name: 'Provider closeout fixture' }] }));
  fs.writeFileSync(path.join(locations.data, 'session-title-settings.json'), JSON.stringify({ version: 1, autoEnabled: false, revision: 1, enabledAt: new Date().toISOString() }));
  execFileSync('git.exe', ['init', '-b', 'main'], { cwd: locations.project, env, windowsHide: true, stdio: 'ignore' });
  const report = { startedAt: new Date().toISOString(), layer: 'original-packaged-entry-native-ui-real-pi-loopback-supplier', baseline,
    head: execFileSync('git.exe', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim(),
    identity: launchIdentity, sourceIdentity, piVersion: pi.version, normalSandbox: null,
    sandboxEvidence: null, debugger: false, locations, requests: [], launches: [], checks: [], completed: false };
  const save = () => fs.writeFileSync(path.join(locations.evidence, 'report.json'), JSON.stringify(report, null, 2));
  const model = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const authorization = req.headers.authorization || '';
    const key = authorization === 'Bearer ' + keyA ? 'A' : authorization === 'Bearer ' + keyB ? 'B' : authorization ? 'unexpected' : 'none';
    let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { res.writeHead(400).end(); return; }
    const fact = { method: req.method, path: req.url, key, model: typeof body.model === 'string' ? body.model : null, streaming: body.stream === true, at: Date.now() };
    report.requests.push(fact); save();
    if (req.method === 'GET' && /^\/v1(?:-other)?\/models$/.test(req.url)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'closeout-tiny', object: 'model', owned_by: 'local-fixture', context_window: 32768 }, { id: 'closeout-second', object: 'model', owned_by: 'local-fixture' }] })); return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const common = { id: 'closeout-' + report.requests.length, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: body.model };
      if (body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        for (const [delta, finish_reason] of [[{ role: 'assistant' }, null], [{ content: 'PROVIDER_CLOSEOUT_OK' }, null], [{}, 'stop']])
          res.write('data: ' + JSON.stringify({ ...common, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
        res.end('data: [DONE]\n\n');
      } else { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ...common, choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })); }
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"message":"fixture route unavailable"}}');
  });
  await new Promise((resolve, reject) => model.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + model.address().port;
  fs.writeFileSync(path.join(out, 'fixture-input.json'), JSON.stringify({ providerId: 'closeout-fixture', displayName: 'Closeout Local', baseUrl: origin + '/v1', otherBaseUrl: origin + '/v1-other', keyASha256: hash(keyA), keyBSha256: hash(keyB) }, null, 2));
  let child, tracker;
  const capture = () => {
    if (!tracker) return [];
    try {
      const family = tracker.capture();
      const evidence = sandboxEvidence(family);
      if (evidence.verified) {
        report.sandboxEvidence = evidence;
        report.normalSandbox = true;
      } else if (evidence.unsafeSwitchCount > 0) {
        report.sandboxEvidence = evidence;
        report.normalSandbox = false;
        fail('unsafe_sandbox_switch_observed');
      }
      save();
      return family;
    } catch (error) {
      report.trackingError = error.safeCode || error.code || 'unknown';
      save();
      return [];
    }
  };
  function start() {
    if (child && child.exitCode === null && child.signalCode === null) fail('previous_application_running');
    const args = ['--disable-background-networking', '--force-renderer-accessibility', '--enable-logging=file', '--log-file=' + env.ELECTRON_LOG_FILE, '--user-data-dir=' + locations.profile];
    // This is the interactive product window, not a background helper.
    child = spawn(exe, args, { cwd: out, env, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
    tracker = createTracker({ pid: child.pid, marker: exe });
    const run = { pid: child.pid, exe, args, startedAt: new Date().toISOString(), exitCode: null }; report.launches.push(run); save();
    const output = fs.createWriteStream(path.join(locations.evidence, 'application-' + report.launches.length + '.log'));
    child.stdout.pipe(output, { end: false }); child.stderr.pipe(output, { end: false });
    child.once('exit', (code, signal) => { run.exitCode = code; run.signal = signal; run.exitedAt = new Date().toISOString(); output.end(); save(); });
    child.once('error', error => { run.error = error.code; save(); });
    return child.pid;
  }
  async function stop() {
    capture();
    const cleanup = tracker ? await stopObserved(tracker.observed) : { confirmed: true, residual: 0, unknown: 0 };
    if (child && child.exitCode === null && child.signalCode === null) {
      await Promise.race([once(child, 'exit'), wait(10_000)]);
    }
    report.cleanup = cleanup; save(); return cleanup;
  }
  async function close() { const cleanup = await stop(); model.closeAllConnections(); await new Promise(resolve => model.close(resolve)); save(); return cleanup; }
  function checkpoint(name, pass, detail) { report.checks.push({ name, pass: pass === true, detail, at: new Date().toISOString() }); save(); if (pass !== true) fail('checkpoint_failed:' + name); }
  function scanSecretSentinels() {
    const roots = [locations.logs, locations.data, locations.evidence, locations.agent];
    const allowed = new Set([path.join(locations.agent, 'auth.json')]);
    const findings = [];
    let scanned = 0;
    const visit = file => {
      if (allowed.has(path.resolve(file)) || !fs.statSync(file).isFile()) return;
      const stat = fs.statSync(file);
      if (stat.size > 10 * 1024 * 1024) return;
      let bytes; try { bytes = fs.readFileSync(file); } catch { return; }
      scanned++;
      if (bytes.includes(Buffer.from(keyA)) || bytes.includes(Buffer.from(keyB))) {
        findings.push(path.relative(out, file).replaceAll(path.sep, '/'));
      }
    };
    const walk = directory => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) fail('secret_scan_reparse_rejected');
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(full); else visit(full);
      }
    };
    for (const root of roots) if (fs.existsSync(root)) walk(root);
    return { scanned, findings, pass: findings.length === 0 };
  }
  function complete() {
    capture();
    if (!report.sandboxEvidence?.verified || report.normalSandbox !== true) fail('normal_sandbox_unverified');
    if (!report.checks.length || report.checks.some(check => check.pass !== true)) fail('all_checkpoints_must_pass');
    const secretScan = scanSecretSentinels();
    report.secretScan = secretScan;
    if (!secretScan.pass) fail('secret_sentinel_found_outside_auth_storage');
    report.completed = true; report.completedAt = new Date().toISOString(); save();
    return { completed: true, checks: report.checks.length, secretScan };
  }
  function persisted() {
    const target = path.join(locations.agent, 'auth.json');
    let auth = {}; if (fs.existsSync(target)) auth = JSON.parse(fs.readFileSync(target));
    const modelFile = path.join(locations.agent, 'models.json'), modelText = fs.existsSync(modelFile) ? fs.readFileSync(modelFile, 'utf8') : '', models = modelText ? JSON.parse(modelText) : {};
    return { authExists: fs.existsSync(target), providerPresent: Object.hasOwn(auth, 'closeout-fixture'), keyA: auth['closeout-fixture']?.key === keyA, keyB: auth['closeout-fixture']?.key === keyB,
      keyFixturePresent: Object.hasOwn(auth, 'closeout-key-fixture'), keyFixtureA: auth['closeout-key-fixture']?.key === keyA,
      keyFixtureB: auth['closeout-key-fixture']?.key === keyB,
      providers: Object.entries(models.providers || {}).map(([id, value]) => ({ id, modelIds: (value.models || []).map(model => model.id) })), modelsContainFixtureKey: modelText.includes(keyA) || modelText.includes(keyB) };
  }
  save();
  return { out, env, report, origin, start, stop, close, capture, checkpoint, complete, scanSecretSentinels,
    persisted, save, get child() { return child; } };
}
module.exports = { prepare, packageIdentity, protectedPath };
if (require.main === module) {
  const args = process.argv.slice(2), value = name => args[args.indexOf(name) + 1];
  if (args.includes('--check-driver')) {
    new (require('node:vm').Script)(fs.readFileSync(__filename, 'utf8'));
    if (args.some(arg => /--(?:no-sandbox|remote-debugging|inspect|disable-web-security)/.test(arg))) fail('unsafe_argument');
    const namedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-driver-boundary-'));
    try {
      if (protectedPath(path.join(namedRoot, 'fresh'), namedRoot) !== path.join(namedRoot, 'fresh')) fail('protected_path_rejected_valid_child');
      let escaped = false;
      try { protectedPath(path.join(namedRoot, '..', 'escaped'), namedRoot); } catch { escaped = true; }
      if (!escaped) fail('protected_path_accepted_escape');
    } finally { fs.rmSync(namedRoot, { recursive: true, force: true }); }
    const sandbox = sandboxEvidence([{ command: 'Pi GUI.exe --type=renderer --enable-sandbox' }]);
    if (!sandbox.verified || sandbox.rendererCount !== 1 || sandbox.protectedRendererCount !== 1) fail('sandbox_evidence_rejected_valid_renderer');
    const unsafe = sandboxEvidence([{ command: 'Pi GUI.exe --type=renderer --no-sandbox' }]);
    if (unsafe.verified || unsafe.unsafeSwitchCount !== 1) fail('sandbox_evidence_accepted_unsafe_renderer');
    console.log('provider-closeout-packaged driver checks: 4/4; actual desktop acceptance remains opt-in');
  } else if (process.env.PI_GUI_PROVIDER_CLOSEOUT !== '1') console.log('SKIP: set PI_GUI_PROVIDER_CLOSEOUT=1; use --exe ABS --out fresh-absolute-subdirectory [--output-root ABS] [--baseline] [--copy-application] [--probe|--interactive]');
  else prepare({ exe: value('--exe'), out: value('--out'), outputRoot: args.includes('--output-root') ? value('--output-root') : os.tmpdir(), baseline: args.includes('--baseline'), copyApplication: args.includes('--copy-application') }).then(async harness => {
    const pid = harness.start(); console.log(JSON.stringify({ pid, out: harness.out, supplier: harness.origin, evidence: harness.report.locations.evidence }));
    let tracking = setInterval(() => harness.capture(), 3000);
    if (args.includes('--probe')) {
      await wait(18000); harness.capture();
      harness.report.probe = { alive: harness.child.exitCode === null && harness.child.signalCode === null, exitCode: harness.child.exitCode };
      clearInterval(tracking); const cleanup = await harness.close(); console.log(JSON.stringify({ probe: harness.report.probe, cleanup }));
      if (!harness.report.probe.alive || !cleanup.confirmed) process.exitCode = 1;
    } else if (args.includes('--interactive')) {
      const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
      input.on('line', async line => {
        const command = line.trim().toLowerCase();
        try {
          if (command === 'stop') {
            clearInterval(tracking);
            harness.report.stop = { persisted: harness.persisted(), requestedAt: new Date().toISOString() };
            harness.save();
            console.log(JSON.stringify({ command, cleanup: await harness.stop(), persisted: harness.persisted() }));
          } else if (command === 'start' || command === 'restart') {
            if (command === 'restart') {
              clearInterval(tracking);
              harness.report.restart = {
                persistedBeforeStop: harness.persisted(),
                cleanup: await harness.stop(),
                requestedAt: new Date().toISOString(),
              };
              harness.save();
            }
            const nextPid = harness.start();
            tracking = setInterval(() => harness.capture(), 3000);
            console.log(JSON.stringify({ command, pid: nextPid, persisted: harness.persisted() }));
          } else if (command === 'status') {
            console.log(JSON.stringify({ running: harness.child?.exitCode === null && harness.child?.signalCode === null,
              normalSandbox: harness.report.normalSandbox, sandboxEvidence: harness.report.sandboxEvidence,
              launches: harness.report.launches, checks: harness.report.checks, persisted: harness.persisted() }));
          } else if (command.startsWith('checkpoint ')) {
            const [, name, verdict, ...rest] = line.trim().split(/\s+/);
            if (!/^[a-z0-9_-]{1,80}$/.test(name || '') || !['pass', 'fail'].includes(verdict)) {
              throw Object.assign(Error('usage: checkpoint <slug> <pass|fail> [detail]'), { code: 'invalid_checkpoint' });
            }
            harness.checkpoint(name, verdict === 'pass', rest.join(' ') || null);
            console.log(JSON.stringify({ command: 'checkpoint', name, verdict }));
          } else if (command === 'complete') {
            console.log(JSON.stringify({ command, ...harness.complete() }));
          } else if (command === 'secrets') {
            console.log(JSON.stringify({ command, ...harness.scanSecretSentinels() }));
          } else if (command === 'quit') {
            clearInterval(tracking);
            harness.report.interactiveClosedAt = new Date().toISOString();
            harness.save();
            input.close();
            await harness.close();
            process.exit();
          } else {
            console.log('commands: status | checkpoint <slug> <pass|fail> [detail] | complete | secrets | stop | start | restart | quit');
          }
        } catch (error) {
          console.error(JSON.stringify({ command, error: error.code || error.message }));
        }
      });
      input.once('close', async () => { clearInterval(tracking); await harness.close(); });
    } else {
      const shutdown = async () => { clearInterval(tracking); await harness.close(); process.exit(); };
      process.once('SIGINT', shutdown); process.once('SIGTERM', shutdown);
      harness.child.once('exit', async () => { clearInterval(tracking); await harness.close(); });
    }
  }).catch(error => { console.error(error.code || error.message); process.exitCode = 1; });
}
