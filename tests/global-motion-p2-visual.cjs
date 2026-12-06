/*
 * Real-browser visual evidence for global-motion P2. This driver is opt-in;
 * it is never part of npm test and never uses no-sandbox or a renderer demo.
 * Chromium runs the real source server. Electron runs the supplied packaged
 * executable with its original main/preload and isolated TEMP-owned state.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const BASELINE_REV = 'f0220686';
const args = process.argv.slice(2);
const valueOf = key => {
  const inline = args.find(item => item.startsWith(key + '='));
  if (inline) return inline.slice(key.length + 1);
  const index = args.indexOf(key);
  return index >= 0 ? args[index + 1] : null;
};
const has = key => args.includes(key);
const engine = valueOf('--engine');
const executable = valueOf('--exe');
const outputArg = valueOf('--out');
const baseline = has('--baseline');
const coreOnly = has('--core');
const repairsOnly = has('--repairs');
const fail = code => Object.assign(new Error(code), { code });
const rounded = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const exited = child => child.exitCode !== null || child.signalCode !== null;

function validateArguments() {
  if (has('--help')) {
    console.log('node tests/global-motion-p2-visual.cjs --engine chromium|electron --exe ABS --out TEMP [--baseline] [--core] [--repairs]');
    process.exit(0);
  }
  if (!['chromium', 'electron'].includes(engine)) throw fail('engine_required');
  if (!path.isAbsolute(executable || '')) throw fail('absolute_executable_required');
  if (!fs.statSync(executable, { throwIfNoEntry: false })?.isFile()) throw fail('executable_missing');
  if (!path.isAbsolute(outputArg || '')) throw fail('absolute_temp_output_required');
  const tempRoot = fs.realpathSync(os.tmpdir());
  const resolved = path.resolve(outputArg);
  const normalizedTemp = tempRoot.toLowerCase().replace(/[\\/]+$/u, '');
  if (!resolved.toLowerCase().startsWith(normalizedTemp + path.sep.toLowerCase())) throw fail('output_outside_temp');
  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent)) throw fail('output_parent_missing');
  const realParent = fs.realpathSync(parent);
  if (!realParent.toLowerCase().startsWith(tempRoot.toLowerCase() + path.sep.toLowerCase())) throw fail('output_outside_temp');
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) throw fail('output_symlink_rejected');
  return resolved;
}

function listFiles(root) {
  const rows = [];
  const visit = (dir, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      const target = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(target, relative);
      else if (entry.isFile()) rows.push({ relative, bytes: fs.readFileSync(target) });
    }
  };
  visit(root);
  return rows.sort((a, b) => a.relative.localeCompare(b.relative));
}

function treeIdentity(root) {
  const files = listFiles(root);
  const digest = crypto.createHash('sha256');
  let bytes = 0;
  for (const file of files) {
    digest.update(file.relative.replaceAll('\\', '/') + '\0');
    digest.update(file.bytes);
    bytes += file.bytes.length;
  }
  return { files: files.length, bytes, sha256: digest.digest('hex') };
}

function sourceRevisionArchive(world, revision) {
  const safeRevision = revision.replace(/[^a-z0-9_-]/giu, '_').slice(0, 48);
  const archive = path.join(world, 'source-' + safeRevision + '.tar');
  const data = execFileSync('git', ['archive', revision, 'public', 'electron/main.cjs', 'electron/preload.cjs'], {
    cwd: ROOT, maxBuffer: 96 * 1024 * 1024, windowsHide: true,
  });
  fs.writeFileSync(archive, data, { flag: 'wx' });
  const extracted = path.join(world, 'source-' + safeRevision);
  fs.mkdirSync(extracted, { recursive: true });
  execFileSync('tar.exe', ['-xf', archive, '-C', extracted], { cwd: world, windowsHide: true, stdio: 'ignore' });
  return extracted;
}

function packageIdentity(exe, world, report) {
  const appRoot = path.join(path.dirname(exe), 'resources', 'app');
  const packagedPublic = path.join(appRoot, 'public');
  const packagedMain = path.join(appRoot, 'main.cjs');
  const packagedPreload = path.join(appRoot, 'preload.cjs');
  if (!fs.existsSync(packagedPublic) || !fs.existsSync(packagedMain) || !fs.existsSync(packagedPreload)) {
    report.packageIdentity = { state: 'unavailable', publicMatchesBase: null, originalMainMatchesBase: null, preloadMatchesBase: null };
    if (baseline) throw fail('packaged_source_identity_unavailable');
    return;
  }
  const identityRevision = baseline ? BASELINE_REV
    : execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
  const revisionSource = sourceRevisionArchive(world, identityRevision);
  const revisionPublic = path.join(revisionSource, 'public');
  const trackedNames = execFileSync('git', ['ls-tree', '-r', '--name-only', identityRevision, 'public'], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
  }).split(/\r?\n/u).filter(name => name.startsWith('public/')).map(name => name.slice('public/'.length)).sort();
  const packagedFiles = listFiles(packagedPublic);
  const packagedByName = new Map(packagedFiles.map(file => [file.relative.replaceAll('\\', '/'), file.bytes]));
  const trackedMismatches = trackedNames.filter(name => {
    const expected = path.join(revisionPublic, ...name.split('/'));
    return !packagedByName.get(name)?.equals(fs.readFileSync(expected));
  });
  const trackedSet = new Set(trackedNames);
  const packagedExtraNames = packagedFiles.map(file => file.relative.replaceAll('\\', '/')).filter(name => !trackedSet.has(name)).sort();
  const generatedVendorRoot = path.join(ROOT, 'public', 'vendor', 'file-preview');
  const generatedVendorFiles = fs.existsSync(generatedVendorRoot)
    ? listFiles(generatedVendorRoot).map(file => ({ relative: 'vendor/file-preview/' + file.relative.replaceAll('\\', '/'), bytes: file.bytes })) : [];
  const generatedVendorNames = generatedVendorFiles.map(file => file.relative).sort();
  const generatedVendorByName = new Map(generatedVendorFiles.map(file => [file.relative, file.bytes]));
  const generatedVendorMismatches = packagedExtraNames.filter(name => !name.startsWith('vendor/file-preview/')
    || !generatedVendorByName.get(name)?.equals(packagedByName.get(name)));
  const generatedVendorSetMismatch = packagedExtraNames.length !== generatedVendorNames.length
    || packagedExtraNames.some((name, index) => name !== generatedVendorNames[index]);
  const mainBytes = fs.readFileSync(path.join(revisionSource, 'electron', 'main.cjs'));
  const preloadBytes = fs.readFileSync(path.join(revisionSource, 'electron', 'preload.cjs'));
  const trackedPublicIdentity = {
    revision: identityRevision,
    trackedFileCount: trackedNames.length,
    mismatchCount: trackedMismatches.length,
    mismatches: trackedMismatches.slice(0, 40),
    extraFileCount: packagedExtraNames.length,
    extrasOutsideGeneratedVendor: packagedExtraNames.filter(name => !name.startsWith('vendor/file-preview/')).slice(0, 40),
    generatedVendorFileCount: generatedVendorNames.length,
    generatedVendorSetMatchesLocal: !generatedVendorSetMismatch,
    generatedVendorMismatchCount: generatedVendorMismatches.length,
    generatedVendorMismatches: generatedVendorMismatches.slice(0, 40),
    matchesRevision: trackedMismatches.length === 0 && !generatedVendorSetMismatch && generatedVendorMismatches.length === 0,
  };
  const identity = {
    state: 'verified', expectedRevision: identityRevision, baselineCommit: baseline ? BASELINE_REV : null,
    packagedPublic: treeIdentity(packagedPublic), expectedTrackedPublic: treeIdentity(revisionPublic),
    trackedPublic: trackedPublicIdentity, publicMatchesExpectedRevision: trackedPublicIdentity.matchesRevision,
    packagedMainSha256: hash(fs.readFileSync(packagedMain)), p1SourceMainSha256: hash(mainBytes),
    originalMainMatchesExpectedRevision: fs.readFileSync(packagedMain).equals(mainBytes),
    packagedPreloadSha256: hash(fs.readFileSync(packagedPreload)), p1SourcePreloadSha256: hash(preloadBytes),
    preloadMatchesExpectedRevision: fs.readFileSync(packagedPreload).equals(preloadBytes),
  };
  report.packageIdentity = identity;
  if (!identity.publicMatchesExpectedRevision || !identity.originalMainMatchesExpectedRevision || !identity.preloadMatchesExpectedRevision) {
    throw fail(baseline ? 'packaged_baseline_identity_mismatch' : 'packaged_source_identity_mismatch');
  }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

function safeEnvironment(world, port) {
  const inherited = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT']) {
    if (process.env[key]) inherited[key] = process.env[key];
  }
  const dir = name => {
    const value = path.join(world, name);
    fs.mkdirSync(value, { recursive: true });
    return value;
  };
  const fixtureProject = dir('project-a');
  const otherProject = dir('project-b');
  fs.writeFileSync(path.join(fixtureProject, 'fixture.txt'), 'Temporary visual fixture only.\n', { flag: 'wx' });
  fs.writeFileSync(path.join(fixtureProject, 'attach-a.txt'), 'Local attachment fixture A.\n', { flag: 'wx' });
  fs.writeFileSync(path.join(fixtureProject, 'attach-b.txt'), 'Local attachment fixture B.\n', { flag: 'wx' });
  fs.writeFileSync(path.join(otherProject, 'fixture.txt'), 'Second temporary project fixture.\n', { flag: 'wx' });
  const gitEnv = { ...inherited, GIT_CONFIG_GLOBAL: path.join(world, 'no-global-git-config'), GIT_CONFIG_NOSYSTEM: '1' };
  execFileSync('git', ['init', '-b', 'main'], { cwd: fixtureProject, env: gitEnv, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: fixtureProject, env: gitEnv, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=Motion fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Temporary motion fixture'], {
    cwd: fixtureProject, env: gitEnv, windowsHide: true, stdio: 'ignore',
  });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(fixtureProject, 'attach-image.png'), png, { flag: 'wx' });
  const data = dir('data');
  fs.writeFileSync(path.join(data, 'projects.json'), JSON.stringify({ active: fixtureProject, items: [
    { name: 'Motion fixture B', path: otherProject }, { name: 'Motion fixture A', path: fixtureProject },
  ] }), { flag: 'wx' });
  const pi = path.join(world, 'pi.cmd');
  // Mirror the existing parallel-runtime fixture's source-qualified package.
  // A version-only standalone shim cannot prove the real tool-guard contract.
  const pkg = path.join(world, 'node_modules', '@earendil-works', 'pi-coding-agent');
  fs.mkdirSync(path.join(pkg, 'dist/core/extensions'), { recursive: true });
  fs.mkdirSync(path.join(pkg, 'dist/cli'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.3.0', bin: { pi: 'cli.cjs' } }));
  fs.writeFileSync(path.join(pkg, 'dist/core/extensions/types.d.ts'), [
    'type ExtensionHandler<T, U = void> = (event: T) => Promise<U>;',
    'interface ToolCallEventResult { block?: boolean }',
    'getAllTools(): ToolInfo[];', 'registerTool<T>(tool: T): void;',
    'on(event: "tool_call", handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>): void;',
    ...['session_start', 'tool_result', 'tool_execution_end', 'agent_settled']
      .map(event => `on(event: "${event}", handler: ExtensionHandler<unknown>): void;`),
  ].join('\n'));
  fs.writeFileSync(path.join(pkg, 'dist/core/session-manager.d.ts'), 'getSessionId(): string;');
  fs.writeFileSync(path.join(pkg, 'dist/cli/args.js'), 'if (arg === "--extension") {}');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'global-motion-p2-pi.cjs'), path.join(pkg, 'cli.cjs'));
  fs.writeFileSync(pi, '@echo off\r\n"%MOTION_FIXTURE_NODE%" "%~dp0node_modules\\@earendil-works\\pi-coding-agent\\cli.cjs" %*\r\n', { flag: 'wx' });
  const user = dir('user');
  const local = dir('local');
  const appData = dir('roaming');
  const temp = dir('tmp');
  const codingAgent = dir('agent');
  const runtime = dir('runtime');
  const env = {
    ...inherited,
    PORT: String(port), PI_GUI_DATA: data, PI_GUI_RUNTIME_DIR: runtime, PI_CODING_AGENT_DIR: codingAgent,
    PI_CWD: fixtureProject, PI_BIN: pi, PI_GUI_OPEN: '0', PI_GUI_OFFLINE: '1', PI_OFFLINE: '1',
    HOME: user, USERPROFILE: user, LOCALAPPDATA: local, APPDATA: appData, TEMP: temp, TMP: temp,
    MOTION_FIXTURE_NODE: process.execPath, SYSTEM_PI_TRACE: path.join(world, 'pi-trace.jsonl'),
    GIT_CONFIG_GLOBAL: path.join(world, 'no-global-git-config'), GIT_CONFIG_NOSYSTEM: '1',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost,::1',
    NODE_OPTIONS: `--require="${path.join(ROOT, 'tests', 'fixtures', 'system-settings-offline.cjs').replaceAll('\\', '/')}"`,
  };
  return { env, fixtureProject, port, user };
}

function connectCdp(url) {
  const ws = new WebSocket(url);
  const pending = new Map(), listeners = new Map();
  let nextId = 0;
  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(fail('cdp_connect_timeout')), 20_000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(fail('cdp_connect_failed')); }, { once: true });
  });
  const rejectAll = () => {
    for (const task of pending.values()) { clearTimeout(task.timer); task.reject(fail('cdp_closed')); }
    pending.clear();
  };
  ws.addEventListener('close', rejectAll);
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const task = pending.get(message.id);
    if (task) {
      pending.delete(message.id); clearTimeout(task.timer);
      if (message.error) task.reject(fail('cdp_command_failed'));
      else task.resolve(message.result);
    } else for (const listener of listeners.get(message.method) || []) {
      Promise.resolve().then(() => listener(message.params)).catch(() => {});
    }
  });
  return {
    opened,
    send(method, params = {}) {
      return opened.then(() => new Promise((resolve, reject) => {
        const id = ++nextId;
        // Renderer predicates have their own bounded 20–25 s deadlines. Give
        // their result time to cross CDP rather than racing the same deadline.
        const timer = setTimeout(() => { pending.delete(id); reject(fail('cdp_timeout_' + method.split('.')[0].toLowerCase())); }, 35_000);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params }));
      }));
    },
    on(method, listener) { const group = listeners.get(method) || new Set(); group.add(listener); listeners.set(method, group); },
    close() { rejectAll(); ws.close(); },
  };
}

async function waitHttp(url, child, timeoutMs = 30_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (exited(child)) throw fail('server_exited_before_ready');
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch { /* Wait on the owned server's readiness condition. */ }
    await new Promise(resolve => setImmediate(resolve));
  }
  throw fail('server_ready_timeout');
}

async function waitDevTools(profile, expectedOrigin, child) {
  const started = Date.now();
  while (Date.now() - started < 30_000) {
    if (exited(child)) throw fail('electron_exited_before_ready');
    try {
      const port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/u)[0]);
      if (Number.isInteger(port) && port > 0) {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const target = targets.find(item => item.type === 'page' && item.url.startsWith(expectedOrigin));
        if (target) return { port, target };
      }
    } catch { /* Electron has not published its DevTools target yet. */ }
    await new Promise(resolve => setImmediate(resolve));
  }
  throw fail('devtools_target_timeout');
}

async function launchVisualChromium(executable, world, profile, env) {
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--disable-component-update', '--disable-background-networking',
    '--disable-default-apps', '--disable-extensions', '--metrics-recording-only',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, '--window-size=1320,820',
  ];
  // Current Chromium headless creates its initial page itself. Passing an
  // explicit about:blank creates a second page and is rejected as multi-target.
  const child = spawn(executable, args, { cwd: world, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const diagnostics = { executable, launchFlags: { headless: true, noSandbox: false, explicitUrl: false },
    stdoutBytes: 0, stderrBytes: 0, stderrTail: [], exit: null, spawnCode: null, forcedTermination: false };
  child.stdout.on('data', chunk => { diagnostics.stdoutBytes += chunk.length; });
  child.stderr.on('data', chunk => {
    diagnostics.stderrBytes += chunk.length;
    for (const line of chunk.toString('utf8').split(/\r?\n/u).filter(Boolean)) {
      diagnostics.stderrTail.push(line.slice(0, 300));
      if (diagnostics.stderrTail.length > 12) diagnostics.stderrTail.shift();
    }
  });
  child.once('error', error => { diagnostics.spawnCode = error.code || 'spawn_failed'; });
  child.once('exit', (code, signal) => { diagnostics.exit = { code, signal }; });
  let cdp = null;
  try {
    const started = Date.now();
    let target = null;
    while (Date.now() - started < 30_000) {
      if (exited(child) || diagnostics.spawnCode) throw fail('chromium_exited_before_devtools');
      try {
        const port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/u)[0]);
        if (Number.isInteger(port) && port > 0) {
          const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
          target = targets.find(item => item.type === 'page');
          if (target) break;
        }
      } catch { /* Chrome publishes its profile and CDP target asynchronously. */ }
      await new Promise(resolve => setImmediate(resolve));
    }
    if (!target) throw fail('chromium_devtools_target_timeout');
    cdp = connectCdp(target.webSocketDebuggerUrl);
    await cdp.opened;
  } catch (error) {
    diagnostics.failureCode = error?.code || 'chromium_launch_failed';
    try {
      if (cdp) { await cdp.send('Browser.close').catch(() => {}); cdp.close(); }
      else if (child.exitCode === null) execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch { /* The final report records cleanup state below. */ }
    throw Object.assign(fail('chromium_launch_or_cdp_unavailable'), { diagnostics });
  }
  return {
    cdp, diagnostics,
    async close() {
      if (cdp) await cdp.send('Browser.close').catch(() => {});
      const deadline = Date.now() + 10_000;
      while (!exited(child) && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
      if (!exited(child) && process.platform === 'win32') {
        diagnostics.forcedTermination = true;
        try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* Cleanup result stays unconfirmed. */ }
        const killDeadline = Date.now() + 10_000;
        while (!exited(child) && Date.now() < killDeadline) await new Promise(resolve => setImmediate(resolve));
      }
      cdp?.close();
      diagnostics.exit = !exited(child) ? null : { code: child.exitCode, signal: child.signalCode };
      return diagnostics;
    },
  };
}

async function run() {
  const out = validateArguments();
  fs.mkdirSync(out, { recursive: true });
  const runWorld = fs.mkdtempSync(path.join(out, 'fixture-world-'));
  const report = {
    schema: 1, engine, baseline, baselineSourceCommit: BASELINE_REV,
    scope: repairsOnly ? 'P2 final repairs R1/R2/R3 only' : coreOnly ? 'C4/C5/C7/P1; native C6 recorded separately' : 'C4/C5/C6/C7/P1',
    startedAt: new Date().toISOString(), checks: [], records: [], screenshots: [], motionTraces: [],
    recording: { state: 'not-started', frameCount: 0 }, performance: null, cleanup: { confirmed: false },
    sourceIdentity: { head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
      driverSha256: hash(fs.readFileSync(__filename)), fixtureSha256: hash(fs.readFileSync(path.join(__dirname, 'fixtures', 'global-motion-p2-pi.cjs'))) },
  };
  let server = null, app = null, chrome = null, cdp = null, appLog = null;
  const check = (name, passed, details = {}) => {
    // The pinned P1 package is a before comparison, not expected to satisfy
    // newly introduced P2 motion/identity assertions. Preserve its observations
    // without calling their absence a pass or weakening final-package checks.
    const comparison = baseline && /^C[4-7] /u.test(name);
    report.checks.push({ name, passed: comparison ? null : Boolean(passed),
      ...(comparison ? { kind: 'baseline-comparison', satisfiesP2: Boolean(passed) } : {}), details });
    console.log(`${comparison ? 'BEFORE' : passed ? 'PASS' : 'FAIL'} ${name}`);
  };
  const safeFail = error => ({ code: /^[a-z][a-z0-9_]{0,80}$/u.test(error?.code || '') ? error.code : 'visual_step_failed' });
  const frames = [];
  const frameDrops = new Set();
  let currentStep = 'initialize';

  try {
    const port = await freePort();
    const { env, fixtureProject, user } = safeEnvironment(runWorld, port);
    report.executable = { path: executable, bytes: fs.statSync(executable).size, sha256: hash(fs.readFileSync(executable)) };
    report.environment = { platform: process.platform, nodeMajor: Number(process.versions.node.split('.')[0]), appPort: port,
      normalSandboxFlags: engine === 'electron' ? { noSandbox: false, disableSandbox: false } : null };
    if (baseline && engine !== 'electron') throw fail('baseline_mode_requires_packaged_electron');
    if (engine === 'electron') packageIdentity(executable, runWorld, report);

    currentStep = 'start-app';
    const logFd = fs.openSync(path.join(out, engine + '.log'), 'w');
    appLog = logFd;
    if (engine === 'electron') {
      const profile = path.join(runWorld, 'profile'); fs.mkdirSync(profile, { recursive: true });
      app = spawn(executable, ['--remote-debugging-port=0', `--user-data-dir=${profile}`,
        '--disable-background-networking', '--proxy-server=http://127.0.0.1:1'], {
        cwd: runWorld, env, windowsHide: false, stdio: ['ignore', logFd, logFd],
      });
      const { target } = await waitDevTools(profile, `http://127.0.0.1:${port}/`, app);
      cdp = connectCdp(target.webSocketDebuggerUrl);
      await cdp.opened;
      report.environment.runtime = 'packaged-original-main';
      report.environment.profileUnderTemp = fs.realpathSync(profile).toLowerCase().startsWith(fs.realpathSync(os.tmpdir()).toLowerCase() + path.sep.toLowerCase());
    } else {
      server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', logFd, logFd] });
      await waitHttp(`http://127.0.0.1:${port}/`, server);
      const profile = path.join(runWorld, 'chromium-profile'); fs.mkdirSync(profile, { recursive: true });
      const browserEnv = { ...env };
      // Windows resolves Known Folders from the account profile registry. Keep
      // that identity for the browser process while redirecting AppData, cache,
      // TEMP and the actual Chromium profile into the disposable fixture.
      if (process.env.USERPROFILE) browserEnv.USERPROFILE = process.env.USERPROFILE;
      try { chrome = await launchVisualChromium(executable, runWorld, profile, browserEnv); }
      catch (error) {
        report.chromiumLaunch = error?.diagnostics || { failureCode: error?.code || 'chromium_launch_failed' };
        throw error;
      }
      cdp = chrome.cdp;
      report.environment.runtime = 'standalone-chromium-production-source';
      report.chromiumLaunch = chrome.diagnostics;
    report.environment.profileUnderTemp = fs.realpathSync(profile).toLowerCase().startsWith(fs.realpathSync(os.tmpdir()).toLowerCase() + path.sep.toLowerCase());
    }

    const send = (method, params = {}) => cdp.send(method, params);
    report.environment.browser = await send('Browser.getVersion');
    try { report.environment.windowBounds = (await send('Browser.getWindowForTarget')).bounds; }
    catch { report.environment.windowBounds = { state: 'not-exposed-by-browser-protocol' }; }
    const read = async expression => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw fail('renderer_evaluation_failed');
      return result.result?.value;
    };
    let traceEvents = [], traceName = null, traceResolve = null, traceState = 'idle';
    cdp.on('Tracing.dataCollected', event => {
      if (!traceName || !Array.isArray(event?.value)) return;
      for (const item of event.value) {
        if (traceEvents.length >= 100_000) break;
        if (!['Layout', 'UpdateLayoutTree', 'PrePaint', 'Paint', 'CompositeLayers', 'Layerize', 'RasterTask', 'DrawFrame'].includes(item?.name)) continue;
        traceEvents.push({ name: item.name, durationUs: Number.isFinite(item.dur) ? item.dur : 0, phase: item.ph || null });
      }
    });
    cdp.on('Tracing.tracingComplete', () => { traceState = 'complete'; traceResolve?.(); traceResolve = null; });
    const beginMotionTrace = async name => {
      if (traceName) return false;
      traceEvents = []; traceName = name; traceState = 'starting';
      try {
        await send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline',
          options: 'sampling-frequency=10000', transferMode: 'ReportEvents' });
        traceState = 'recording';
        return true;
      } catch {
        report.motionTraces.push({ name, state: 'unavailable' }); traceName = null; traceState = 'idle';
        return false;
      }
    };
    const endMotionTrace = async () => {
      if (!traceName) return;
      const name = traceName;
      const completed = new Promise(resolve => { traceResolve = resolve; });
      traceState = 'stopping';
      await send('Tracing.end').catch(() => {});
      await Promise.race([completed, new Promise(resolve => setTimeout(resolve, 5000))]);
      const totals = {};
      for (const event of traceEvents) {
        const total = totals[event.name] || { count: 0, totalMs: 0, maxMs: 0 };
        const durationMs = event.durationUs / 1000;
        total.count++;
        total.totalMs = rounded(total.totalMs + durationMs);
        total.maxMs = Math.max(total.maxMs, durationMs);
        totals[event.name] = total;
      }
      for (const value of Object.values(totals)) value.maxMs = rounded(value.maxMs);
      report.motionTraces.push({ name, state: traceState, eventCount: traceEvents.length, durations: totals });
      traceEvents = []; traceName = null; traceState = 'idle'; traceResolve = null;
    };
    const pageOrigin = `http://127.0.0.1:${port}`;
    const navigate = async () => {
      await send('Page.enable'); await send('Runtime.enable'); await send('Input.enable').catch(() => {});
      await send('Network.enable');
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      if (engine === 'chromium') await send('Page.navigate', { url: pageOrigin + '/' });
    };
    await navigate();
    let searchRequests = 0;
    cdp.on('Network.requestWillBeSent', event => {
      try {
        const url = new URL(event.request?.url);
        if (url.origin === pageOrigin && url.pathname === '/api/sessions/search') searchRequests++;
      } catch { /* Store only the route count, never the query string. */ }
    });

    currentStep = 'wait-app-ready';
    const ready = await read(`new Promise(resolve=>{const end=performance.now()+25000;function frame(){if(document.querySelector('#btnTopbarSearch')&&document.querySelector('#stream')&&document.querySelector('.project.active'))return resolve({ready:true,preload:!!window.piGuiDesktop,requireType:typeof require,processType:typeof process,width:innerWidth,height:innerHeight,dpr:devicePixelRatio});if(performance.now()>end)return resolve({ready:false});requestAnimationFrame(frame)}requestAnimationFrame(frame)})`);
    check('production app booted with isolated project and renderer boundary', ready?.ready === true
      && (engine !== 'electron' || (ready.preload === true && ready.requireType === 'undefined' && ready.processType === 'undefined')),
    { ready: ready?.ready === true, preloadPresent: ready?.preload === true, nodeGlobalsAbsent: ready?.requireType === 'undefined' && ready?.processType === 'undefined' });
    report.environment.viewport = { width: ready?.width || null, height: ready?.height || null, dpr: ready?.dpr || null };
    report.environment.projectUnderTemp = fs.realpathSync(fixtureProject).toLowerCase().startsWith(fs.realpathSync(os.tmpdir()).toLowerCase());
    report.fixture = { realPi: false, realModel: false, projectWrites: 'temporary git fixture only', userDataUnderTemp: fs.realpathSync(user).toLowerCase().startsWith(fs.realpathSync(os.tmpdir()).toLowerCase()) };
    report.environment.reducedMotionForNormalCapture = 'no-preference';

    cdp.on('Page.screencastFrame', event => {
      frames.push({ timestamp: event.metadata?.timestamp ?? null, data: event.data });
      if (frames.length > 3000) frameDrops.add('frame_limit');
      void send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {});
    });
    await send('Page.startScreencast', { format: 'jpeg', quality: 84, maxWidth: 1200, maxHeight: 820, everyNthFrame: 1 });
    report.recording.state = 'capturing';
    report.recording.startedAt = new Date().toISOString();
    await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
    await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    report.environment.captureViewport = await read(`({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,theme:document.documentElement.dataset.theme,fontSize:getComputedStyle(document.documentElement).fontSize})`);
    const screenshot = async name => {
      const data = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(out, name + '.png');
      fs.writeFileSync(file, Buffer.from(data.data, 'base64'), { flag: 'w' });
      report.screenshots.push({ name, file, bytes: fs.statSync(file).size, sha256: hash(fs.readFileSync(file)) });
    };
    await screenshot('p2-before');

    await read(`(()=>{window.__p2MotionEvidence={raf:[],longTasks:[],protected:new Map(),rafFrame:0};try{new PerformanceObserver(list=>window.__p2MotionEvidence.longTasks.push(...list.getEntries().map(e=>Math.round(e.duration*100)/100))).observe({type:'longtask',buffered:true})}catch{};const tick=()=>{const active=[...document.getAnimations()].filter(a=>a.playState==='running');window.__p2MotionEvidence.raf.push({at:performance.now(),active:active.length});if(window.__p2MotionEvidence.raf.length<20000)window.__p2MotionEvidence.rafFrame=requestAnimationFrame(tick)};window.__p2MotionEvidence.rafFrame=requestAnimationFrame(tick);const selectors=['.think-dots','.ui2-runtime-thinking-head','.action-menu','#composerPopover','#modal','.modal-motion-exit'];for(const selector of selectors)for(const node of document.querySelectorAll(selector))for(const animation of node.getAnimations())window.__p2MotionEvidence.protected.set(animation,{selector,duration:animation.effect?.getTiming()?.duration??null,playState:animation.playState});return {protectedCount:window.__p2MotionEvidence.protected.size}})()`);

    async function click(selector, index = 0) {
      const target = await read(`(()=>{const nodes=[...document.querySelectorAll(${JSON.stringify(selector)})],n=nodes[${index}];if(!n)return {count:nodes.length};n.scrollIntoView({block:'nearest',inline:'nearest'});const r=n.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,h=document.elementFromPoint(x,y),hidden=n.closest('[hidden]');return {count:nodes.length,disabled:!!n.disabled,hidden:hidden?.id||hidden?.className||null,rect:{x:r.x,y:r.y,width:r.width,height:r.height},hit:h?{tag:h.tagName,class:h.className}:null,point:!n.disabled&&!hidden&&r.width>0&&r.height>0&&h&&(h===n||n.contains(h)||n.closest('label')?.contains(h))?{x,y}:null}})()`);
      report.lastClick = { selector, index, ...target };
      const point = target.point;
      if (!point) throw fail('target_not_interactable');
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    }
    async function clickText(selector, text, occurrence = 0) {
      const point = await read(`(()=>{const matches=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(node=>node.textContent.trim()===${JSON.stringify(text)});const n=matches[${occurrence}];if(!n||n.disabled||n.closest('[hidden]'))return null;n.scrollIntoView({block:'center',inline:'nearest'});const r=n.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,h=document.elementFromPoint(x,y);return h&&(h===n||n.contains(h))?{x,y}:null})()`);
      if (!point) throw fail('text_target_not_interactable');
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    }
    async function key(key, { composing = false } = {}) {
      const virtualKey = ({ Escape: 27, Enter: 13, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Tab: 9 })[key] || 0;
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: virtualKey,
        ...(composing ? { isComposing: true, keyCode: 229 } : {}) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: virtualKey,
        ...(composing ? { isComposing: true, keyCode: 229 } : {}) });
    }
    const modifiedKey = async (key, modifiers) => {
      const virtualKey = key === 'ArrowLeft' ? 37 : key === 'ArrowRight' ? 39 : 0;
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: virtualKey, modifiers });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: virtualKey, modifiers });
    };
    const waitFor = async (expression, timeout = 10000) => {
      const promise = `new Promise(resolve=>{const stop=performance.now()+${timeout};function frame(){let value=false;try{value=Boolean(${expression})}catch{}if(value)return resolve(true);if(performance.now()>=stop)return resolve(false);requestAnimationFrame(frame)}requestAnimationFrame(frame)})`;
      return read(promise);
    };
    const waitForSearchRequests = async (target, timeout = 15000) => {
      const deadline = Date.now() + timeout;
      while (searchRequests < target && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
      return searchRequests >= target;
    };

    if (repairsOnly) {
      currentStep = 'p2-final-repairs';
      await require('./fixtures/global-motion-p2-repairs.cjs')({
        read, send, click, key, waitFor, screenshot, check, report, runWorld, fixtureProject,
      });
    } else {
    currentStep = 'stable-project-rows';
    const projectListReady = await waitFor(`document.querySelectorAll('#projects > .project[data-project-path]').length>=2`);
    if (projectListReady) {
      const projectBefore = await read(`(()=>{window.__p2StableProject=document.querySelectorAll('#projects > .project[data-project-path]')[1];const row=window.__p2StableProject;return {count:document.querySelectorAll('#projects > .project[data-project-path]').length,top:row?Math.round(row.getBoundingClientRect().top*10)/10:null,stableKey:Boolean(row?.dataset.projectPath)}})()`);
      await click('.pj-row-menu-trigger', 0);
      const removeOptionReady = await waitFor(`document.querySelectorAll('#actionMenu [role="menuitem"]').length>0`);
      if (!removeOptionReady) throw fail('project_remove_menu_missing');
      const menuMotion = await read(`(()=>{const n=document.querySelector('#actionMenu');return {duration:n?.getAnimations().find(a=>a.playState==='running')?.effect?.getTiming().duration||0,expanded:document.querySelector('.pj-row-menu-trigger')?.getAttribute('aria-expanded'),role:n?.getAttribute('role')}})()`);
      check('P1 action menu retains its 240ms motion and immediate semantics', menuMotion.duration===240&&menuMotion.expanded==='true'&&menuMotion.role==='menu', menuMotion);
      await clickText('#actionMenu [role="menuitem"]', '移除项目');
      const confirmationReady = await waitFor(`document.querySelector('#confirmLayer')&&!document.querySelector('#confirmLayer').hidden`);
      if (!confirmationReady) throw fail('project_remove_confirmation_missing');
      const confirmMotion = await read(`(()=>{const n=document.querySelector('#confirmCard'),geometry=n?.closest('.modal-motion-geometry');return {duration:geometry?.getAnimations().find(a=>a.playState==='running')?.effect?.getTiming().duration||0,role:n?.getAttribute('role'),focusInside:n?.contains(document.activeElement)}})()`);
      check('P1 confirm retains its 280ms motion and dialog focus', confirmMotion.duration===280&&confirmMotion.role==='dialog'&&confirmMotion.focusInside, confirmMotion);
      await clickText('#confirmLayer button', '移除项目');
      const projectRemoved = await waitFor(`document.querySelectorAll('#projects > .project[data-project-path]').length===1`);
      await waitFor(`(()=>{const row=document.querySelector('#projects > .project[data-project-path]');return row&&[...row.getAnimations()].every(animation=>animation.playState!=='running')&&!document.querySelector('.pi-layout-motion-exit')})()`, 10000);
      const projectAfter = await read(`(()=>{const row=document.querySelector('#projects > .project[data-project-path]');return {count:document.querySelectorAll('#projects > .project[data-project-path]').length,retained:row===window.__p2StableProject,top:row?Math.round(row.getBoundingClientRect().top*10)/10:null,ghosts:document.querySelectorAll('.pi-layout-motion-exit').length}})()`);
      const projectShift = Number.isFinite(projectBefore.top) && Number.isFinite(projectAfter.top) && projectAfter.top < projectBefore.top - 1;
      check('C5 project removal retains the neighboring project node while it moves', projectRemoved && projectAfter.retained && projectShift,
        { countBefore: projectBefore.count, countAfter: projectAfter.count, retained: projectAfter.retained, shifted: projectShift, ghosts: projectAfter.ghosts });
      report.records.push({ name: 'project-list-layout', before: projectBefore, after: projectAfter, shifted: projectShift });
    } else check('C5 two project rows are mounted from TEMP fixture', false, { projectRows: 0 });

    currentStep = 'fixture-history-owner-path';
    await waitFor(`[...document.querySelectorAll('.pj-sess-primary')].some(button=>button.closest('.pj-sess')?.dataset.sessionId&&button.closest('.pj-sess')?.getAttribute('aria-current')!=='true')`);
    const historyTarget = await read(`(()=>{const buttons=[...document.querySelectorAll('.pj-sess-primary')];const index=buttons.findIndex(button=>{const row=button.closest('.pj-sess');return row?.dataset.sessionId&&row.getAttribute('aria-current')!=='true'});return {sessionRows:document.querySelectorAll('.pj-sess[data-session-id]').length,buttonIndex:index,rows:[...document.querySelectorAll('.pj-sess')].map(row=>({hasNativeId:!!row.dataset.sessionId,current:row.getAttribute('aria-current'),buttonCount:row.querySelectorAll('button.pj-sess-primary').length}))}})()`);
    report.fixtureHistoryTarget = historyTarget;
    if (historyTarget.buttonIndex < 0) throw fail('fixture_history_session_missing');
    const historyNativeId = await read(`document.querySelectorAll('.pj-sess-primary')[${historyTarget.buttonIndex}]?.closest('.pj-sess')?.dataset.sessionId||null`);
    if (!historyNativeId) throw fail('fixture_history_identity_missing');
    await click('.pj-sess[data-session-id=' + JSON.stringify(historyNativeId) + '] .pj-sess-primary');
    const ownerPredicate = `(()=>{const root=document.querySelector('#runtimeView .runtime-conversation[data-conversation-id]'),row=[...document.querySelectorAll('.pj-sess')].find(row=>row.dataset.sessionId===${JSON.stringify(historyNativeId)}&&row.getAttribute('aria-current')==='true');return !!root?.dataset.conversationId&&row?.dataset.conversationId===root.dataset.conversationId})()`;
    const fixtureHistory = await waitFor(`${ownerPredicate}&&document.querySelector('#workspace')?.dataset.workspaceView==='runtime'&&document.querySelector('#runtimeView .plan-card .plan-head')?.getBoundingClientRect().height>0&&document.querySelector('#runtimeView .tl-item .tl-head')`);
    if (!fixtureHistory) throw fail('fixture_history_not_loaded');
    report.fixtureHistoryOwner = { intendedNativeIdHash: hash(historyNativeId), selectedRowMatchesRuntime: true };
    report.records.push({ name: 'fixture-history-owner-path', sessionRows: historyTarget.sessionRows,
      planMounted: await read("Boolean(document.querySelector('.plan-card .plan-head'))"),
      toolMounted: await read("Boolean(document.querySelector('.tl-item .tl-head'))") });

    currentStep = 'protected-thinking-snapshot';
    await read(`(()=>{window.__p2SendProbe=[];document.querySelector('#runtimeView .rtc-send').addEventListener('click',event=>{const root=document.querySelector('#runtimeView .runtime-conversation'),row=document.querySelector('.pj-sess[aria-current="true"]');window.__p2SendProbe.push({trusted:event.isTrusted,disabled:event.currentTarget.disabled,valueLength:root?.querySelector('textarea')?.value.length,selectedMatchesRuntime:row?.dataset.conversationId===root?.dataset.conversationId,nativeMatchesIntended:row?.dataset.sessionId===${JSON.stringify(historyNativeId)}})},{capture:true});return true})()`);
    await click('#runtimeView .rtc-composer textarea');
    await send('Input.insertText', { text: 'offline motion visual probe' });
    const canSend = await waitFor(`${ownerPredicate}&&document.querySelector('#runtimeView .rtc-send')&&!document.querySelector('#runtimeView .rtc-send').disabled`);
    if (!canSend) throw fail('fixture_prompt_not_sendable');
    await click('#runtimeView .rtc-send');
    const promptStarted = await waitFor(`${ownerPredicate}&&document.querySelector('#runtimeView .rtc-output')?.textContent.includes('Offline fixture thinking state')&&document.querySelector('#runtimeView .rtc-composer textarea')?.value===''`);
    report.promptReadiness = await read(`(async()=>{const {runtimeStore}=await import('/runtime-state.js');const root=document.querySelector('#runtimeView .runtime-conversation'),row=document.querySelector('.pj-sess[aria-current="true"]'),record=runtimeStore.get(root?.dataset.conversationId);return {clicks:window.__p2SendProbe,selectedMatchesRuntime:row?.dataset.conversationId===root?.dataset.conversationId,nativeMatchesIntended:row?.dataset.sessionId===${JSON.stringify(historyNativeId)},recordNativeMatchesIntended:record?.item.nativeSessionId===${JSON.stringify(historyNativeId)},lifecycle:record?.item.lifecycle,activity:record?.item.activity,hasOwner:!!record?.owner,needsNativeHistory:!!record?.needsNativeHistory,valueLength:root?.querySelector('textarea')?.value.length,notice:root?.querySelector('.rtc-notice')?.textContent}})()`);
    if (!promptStarted) throw fail('fixture_prompt_not_started');
    const thinkingVisible = await waitFor(`(()=>{const dots=document.querySelector('#runtimeView .rtc-state .thinking-dots');if(!dots||!dots.isConnected||dots.closest('[hidden]'))return false;const rect=dots.getBoundingClientRect(),animations=[...dots.children].flatMap(node=>node.getAnimations());return rect.width>0&&rect.height>0&&dots.children.length===4&&animations.length===4&&animations.every(animation=>animation.playState==='running')})()`);
    if (!thinkingVisible) throw fail('p1_thinking_indicator_missing');
    report.protectedThinking = await read(`(()=>{const dots=document.querySelector('#runtimeView .rtc-state .thinking-dots');window.__p2ThinkingNode=dots;const handles=[...dots.children].flatMap(node=>node.getAnimations());for(const animation of handles)window.__p2MotionEvidence.protected.set(animation,{selector:'#runtimeView .rtc-state .thinking-dots',duration:animation.effect?.getTiming()?.duration??null});return {dots:dots.children.length,phase:dots.dataset.phase,handleCount:handles.length,activeHandles:handles.filter(animation=>animation.playState==='running').length,durations:handles.map(animation=>animation.effect?.getTiming()?.duration||0)}})()`);
    check('P1 Thinking snapshot has its original live animation handles', report.protectedThinking.dots === 4
      && report.protectedThinking.handleCount === 4 && report.protectedThinking.activeHandles === 4
      && report.protectedThinking.durations.every(duration => duration > 0),
    { dots: report.protectedThinking.dots, handleCount: report.protectedThinking.handleCount,
      activeHandles: report.protectedThinking.activeHandles, durations: report.protectedThinking.durations });

    // History is read-only and intentionally has no live model owner. Probe
    // the shared picker only after the actual prompt has resumed this Runtime.
    currentStep = 'p1-model-motion';
    const modelReady = await waitFor(`document.querySelector('#runtimeView .rtc-model-trigger')&&!document.querySelector('#runtimeView .rtc-model-trigger').disabled&&!document.querySelector('#runtimeView .rtc-model-trigger').hidden`);
    if (!modelReady) throw fail('p1_model_trigger_missing');
    await click('#runtimeView .rtc-model-trigger');
    const modelMotion = await read(`(()=>{const n=document.querySelector('#composerPopover');return {duration:n?.getAnimations().find(a=>a.playState==='running')?.effect?.getTiming().duration||0,hidden:!!n?.hidden,expanded:document.querySelector('#runtimeView .rtc-model-trigger')?.getAttribute('aria-expanded'),inputConnected:!!n?.querySelector('input')?.isConnected}})()`);
    check('P1 model retains its 280ms motion and stable input owner', modelMotion.duration===280&&!modelMotion.hidden&&modelMotion.expanded==='true'&&modelMotion.inputConnected, modelMotion);
    await key('Escape');
    await waitFor(`document.querySelector('#composerPopover').hidden&&document.activeElement===document.querySelector('#runtimeView .rtc-model-trigger')`);

    currentStep = 'disclosure-visuals';
    const disclosures = [
      { name: 'plan', head: '#runtimeView .plan-card .plan-head', body: '#runtimeView .plan-card .plan-list' },
      { name: 'tool', head: '#runtimeView .tl-item .tl-toggle', body: '#runtimeView .tl-item .tl-more' },
      { name: 'work-log', head: '#runtimeView .conversation-work-log .conversation-work-head', body: '#runtimeView .conversation-work-log .conversation-work-list' },
    ];
    await beginMotionTrace('C4-disclosure-motion');
    for (const item of disclosures) {
      const present = await read(`Boolean(document.querySelector(${JSON.stringify(item.head)})&&document.querySelector(${JSON.stringify(item.body)}))`);
      if (!present) { check('C4 ' + item.name + ' fixture content mounted', false, { targetPresent: false }); continue; }
      if (item.name==='tool' && await read("document.querySelector('#runtimeView .conversation-work-list')?.hidden===true")) { await click('#runtimeView .conversation-work-head'); await waitFor("[...document.querySelector('#runtimeView .conversation-work-list').getAnimations()].every(a=>a.playState!=='running')"); }
      const measure = () => read(`(()=>{const h=document.querySelector(${JSON.stringify(item.head)}),b=document.querySelector(${JSON.stringify(item.body)}),scroller=h?.closest('.rtc-output');let n=b;while(n&&n!==scroller){if(n.nextElementSibling&&!n.nextElementSibling.hidden){n=n.nextElementSibling;break}n=n.parentElement}if(n===scroller)n=null;const r=b?.getBoundingClientRect(),hr=h?.getBoundingClientRect(),nr=n?.getBoundingClientRect();return {hidden:!!b?.hidden,expanded:h?.getAttribute('aria-expanded'),height:Math.round((r?.height||0)*10)/10,bodyTop:Math.round((r?.top||0)*10)/10,neighborTop:nr?Math.round(nr.top*10)/10:null,neighborOffset:nr&&hr?Math.round((nr.top-hr.top)*10)/10:null,scrollTop:scroller?.scrollTop??null,scrollHeight:scroller?.scrollHeight??null,active:[...(b?.getAnimations()||[])].some(a=>a.playState==='running'),temporaryMotion:b?.hasAttribute('data-disclosure-painting')||b?.parentElement?.hasAttribute('data-disclosure-moving')}})()`);
      const animationInfo = () => read(`(()=>{const b=document.querySelector(${JSON.stringify(item.body)});const a=[...(b?.getAnimations()||[])].find(x=>x.playState==='running');return a?{duration:a.effect?.getTiming()?.duration||0,currentTime:Number(a.currentTime)||0}:null})()`);
      const waitFraction = async animation => {
        if (!animation?.duration) return false;
        return read(`new Promise(resolve=>{const b=document.querySelector(${JSON.stringify(item.body)}),a=[...(b?.getAnimations()||[])].find(x=>x.playState==='running');if(!a)return resolve(false);const target=${Math.max(1, Math.round(animation.duration / 2))};function frame(){if(a.playState!=='running')return resolve(false);if(Number(a.currentTime||0)>=target)return resolve(true);requestAnimationFrame(frame)}requestAnimationFrame(frame)})`);
      };
      const initial = await measure();
      if (!initial.hidden) await click(item.head);
      const closed = await waitFor(`document.querySelector(${JSON.stringify(item.body)})?.hidden===true&&[...document.querySelector(${JSON.stringify(item.body)}).getAnimations()].every(a=>a.playState!=='running')`);
      await click(item.head);
      const start = await measure();
      const forwardAnimation = await animationInfo();
      const reachedForwardMid = await waitFraction(forwardAnimation);
      const mid = await measure();
      await click(item.head);
      const reverseStart = await measure();
      const reverseAnimation = await animationInfo();
      const reachedReverseMid = await waitFraction(reverseAnimation);
      const reverseMid = await measure();
      const endWait = await waitFor(`document.querySelector(${JSON.stringify(item.body)})?.hidden===true&&document.querySelector(${JSON.stringify(item.head)})?.getAttribute('aria-expanded')==='false'&&[...document.querySelector(${JSON.stringify(item.body)}).getAnimations()].every(a=>a.playState!=='running')`, 10000);
      const end = await measure();
      const neighborMoved = Number.isFinite(mid.neighborOffset) && Number.isFinite(end.neighborOffset) && Math.abs(mid.neighborOffset - end.neighborOffset) > 1;
      const neighborMeasured = Number.isFinite(mid.neighborOffset) && Number.isFinite(end.neighborOffset);
      const noGhost = await read("!document.querySelector('.pi-layout-motion-exit,.modal-motion-exit')");
      const cleaned = end.hidden && !end.active && !end.temporaryMotion && noGhost;
      const passed = closed && forwardAnimation?.duration >= 220 && reachedForwardMid && mid.height > start.height
        && reverseAnimation?.duration >= 220 && reachedReverseMid && reverseMid.height < mid.height && endWait && cleaned
        && (!neighborMeasured || neighborMoved);
      report.records.push({ name: item.name, initial, forward: { start, mid, durationMs: forwardAnimation?.duration || null },
        reverse: { start: reverseStart, mid: reverseMid, durationMs: reverseAnimation?.duration || null }, end,
        neighborMoved, neighborFlowVerified: neighborMeasured ? neighborMoved : null, cleaned,
        animationHandleCounts: { forward: Number(Boolean(forwardAnimation)), reverse: Number(Boolean(reverseAnimation)) } });
      check('C4 ' + item.name + ' real fold height, reverse, cleanup' + (neighborMeasured ? ', and neighbor flow' : ' (neighbor unavailable)'), passed,
        { closed, reachedForwardMid, reachedReverseMid, neighborMoved, neighborFlowVerified: neighborMeasured ? neighborMoved : null, cleaned });
    }
    await endMotionTrace();
    report.protectedThinking.afterNormalMotion = await read(`(()=>{const dots=window.__p2ThinkingNode,expected=[...window.__p2MotionEvidence.protected.keys()],active=new Set(document.getAnimations()),handles=dots?[...dots.children].flatMap(n=>n.getAnimations()):[];return {expected:expected.length,retained:expected.filter(a=>active.has(a)).length,sameNode:dots===document.querySelector('#runtimeView .rtc-state .thinking-dots'),connected:!!dots?.isConnected,phase:dots?.dataset.phase,transition:dots?.dataset.transition||null,activeHandles:handles.filter(a=>a.playState==='running').length,durations:handles.map(a=>a.effect?.getTiming().duration),nativeNames:handles.every(a=>a.animationName?.startsWith('thinking-dots-'))}})()`);
    check('P1 Thinking preserves its node and native phase animations through P2 disclosure motion', report.protectedThinking.afterNormalMotion.sameNode && report.protectedThinking.afterNormalMotion.connected
      && report.protectedThinking.afterNormalMotion.activeHandles === 4 && report.protectedThinking.afterNormalMotion.nativeNames, report.protectedThinking.afterNormalMotion);

    currentStep = 'search-ime';
    const measureSearch = () => read(`(()=>{const bar=document.querySelector('.pj-search'),input=bar?.querySelector('input'),r=bar?.getBoundingClientRect(),a=bar?.getAnimations().find(a=>a.playState==='running');return {height:r?.height||0,top:r?.top||0,expanded:document.querySelector('#btnTopbarSearch')?.getAttribute('aria-expanded'),inputFocused:input===document.activeElement,inputInert:!!input?.closest('[inert]'),focus:document.activeElement?.id||document.activeElement?.className||null,animation:a?{duration:a.effect?.getTiming().duration,currentTime:a.currentTime,keyframes:a.effect?.getKeyframes().map(frame=>({height:frame.height,marginBottom:frame.marginBottom}))}:null}})()`);
    const searchMid = () => read(`new Promise(resolve=>{const bar=document.querySelector('.pj-search'),a=bar?.getAnimations().find(a=>a.playState==='running');if(!a)return resolve(false);const until=performance.now()+1000;function tick(){if(a.playState!=='running'||performance.now()>until)return resolve(false);if(Number(a.currentTime||0)>=a.effect.getTiming().duration*.45)return resolve(true);requestAnimationFrame(tick)}requestAnimationFrame(tick)})`);
    const searchToggle = engine === 'electron' ? '#btnTopbarSearch' : '#btnTopbarSearch';
    await click(searchToggle);
    const searchReady = await waitFor(`document.querySelector('.pj-search-input')`);
    if (!searchReady) throw fail('session_search_input_missing');
    if (!await read("document.activeElement===document.querySelector('.pj-search-input')")) throw fail('search_immediate_focus_missing');
    const searchOpenStart = await measureSearch();
    await read(`(()=>{window.__p2Ime=[];const input=document.querySelector('.pj-search-input');for(const type of ['compositionstart','compositionupdate','compositionend','input','keydown'])input.addEventListener(type,event=>window.__p2Ime.push({type,trusted:event.isTrusted,composing:event.isComposing,key:event.key==='Escape'?'Escape':null,keyCode:event.keyCode,connected:input.isConnected}),true);return true})()`);
    const searchBeforeComposition = searchRequests;
    await send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    const searchOpenMidReached = await searchMid();
    const searchOpenMid = await measureSearch();
    await key('Escape', { composing: true });
    const composingEscape = await read(`(()=>{const input=document.querySelector('.pj-search-input');return {same:document.activeElement===input,connected:input?.isConnected,valueLength:input?.value.length||0,escapeTrusted:window.__p2Ime.some(e=>e.type==='keydown'&&e.key==='Escape'&&e.trusted&&e.composing)}})()`);
    await read("import('/session-search.js').then(module=>module.refreshSearch())");
    const partialSearchLaunched = await waitForSearchRequests(searchBeforeComposition + 1, 700);
    await send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
    await send('Input.insertText', { text: '中文' });
    const committed = await read(`(()=>{window.__p2SearchInput=document.querySelector('.pj-search-input');const input=window.__p2SearchInput;return {connected:input?.isConnected,valueLength:input?.value.length||0,caret:input?.selectionStart,focus:document.activeElement===input,compositionEnd:window.__p2Ime.some(e=>e.type==='compositionend'&&e.trusted),inputTrusted:window.__p2Ime.some(e=>e.type==='input'&&e.trusted)}})()`);
    report.imeEvents = await read('window.__p2Ime');
    const committedSearch = await waitForSearchRequests(searchBeforeComposition + 1);
    const initialSearchResults = await waitFor(`document.querySelectorAll('.pj-sr[data-native-session-id]').length>=2`);
    const requestsBeforeRefresh = searchRequests;
    await read("import('/session-search.js').then(module=>module.refreshSearch())");
    const refreshedSearch = await waitForSearchRequests(requestsBeforeRefresh + 1);
    const refreshReady = await waitFor(`window.__p2SearchInput===document.querySelector('.pj-search-input')&&document.activeElement===window.__p2SearchInput&&window.__p2SearchInput.selectionStart===2`);
    const searchMotion = await read(`(()=>{const bar=document.querySelector('.pj-search');return {present:!!bar,height:Math.round((bar?.getBoundingClientRect().height||0)*10)/10,animation:!!bar?.getAnimations().length}})()`);
    const imeBehaviorPassed = composingEscape.same && composingEscape.connected
      && composingEscape.valueLength === 1 && composingEscape.escapeTrusted && committed.connected && committed.valueLength === 2
      && committed.caret === 2 && committed.focus && committed.inputTrusted
      && !partialSearchLaunched && committedSearch && initialSearchResults && refreshedSearch && refreshReady;
    check('C7 composition behavior retains text, caret, focus and completed results', imeBehaviorPassed,
      { composingEscape, committed, partialSearchLaunched, committedSearch, initialSearchResults, refreshedSearch, refreshPreserved: refreshReady });
    check('C7 trusted Chinese IME survives refresh and composing Escape', composingEscape.same && composingEscape.connected
      && composingEscape.valueLength === 1 && composingEscape.escapeTrusted && committed.connected && committed.valueLength === 2
      && committed.caret === 2 && committed.focus && committed.compositionEnd && committed.inputTrusted
      && !partialSearchLaunched && committedSearch && initialSearchResults && refreshedSearch && refreshReady,
    { composingEscape, committed: { ...committed, valueLength: committed.valueLength }, partialSearchLaunched,
      committedSearch, initialSearchResults, refreshedSearch, refreshPreserved: refreshReady, searchMotion });

    currentStep = 'stable-session-results';
    const oldSearchResult = await read(`(()=>{const node=document.querySelector('.pj-sr[data-native-session-id]');if(!node)return {count:0};window.__p2StableSearchResult=node;return {count:document.querySelectorAll('.pj-sr[data-native-session-id]').length,top:Math.round(node.getBoundingClientRect().top*10)/10}})()`);
    const sessionDir = path.join(runWorld, 'agent', 'sessions', '--' + fixtureProject.replace(/[\\/:]/gu, '-') + '--');
    fs.mkdirSync(sessionDir, { recursive: true });
    const addedSessionId = crypto.randomUUID();
    const addedAt = new Date();
    const addedEntry = { type: 'message', id: crypto.randomUUID(), parentId: null, timestamp: addedAt.getTime(), message: {
      role: 'user', content: [{ type: 'text', text: '中文新增会话用于稳定搜索结果排序。' }], timestamp: addedAt.getTime(),
    } };
    const addedHeader = { type: 'session', version: 3, id: addedSessionId, cwd: fixtureProject, timestamp: addedAt.toISOString() };
    const addedFile = addedAt.toISOString().replace(/[:.]/gu, '-') + '_' + addedSessionId + '.jsonl';
    fs.writeFileSync(path.join(sessionDir, addedFile), [addedHeader, addedEntry].map(entry => JSON.stringify(entry)).join('\n') + '\n', { flag: 'wx' });
    const layoutRequest = searchRequests;
    await read("import('/session-search.js').then(module=>module.refreshSearch())");
    const listRefreshRequested = await waitForSearchRequests(layoutRequest + 1);
    const newerResultCommitted = await waitFor(`document.querySelector('.pj-sr[data-native-session-id="${addedSessionId}"]')`, 10000);
    const resultAnimationStarted = await waitFor(`window.__p2StableSearchResult?.isConnected&&window.__p2StableSearchResult.getAnimations().some(animation=>animation.playState==='running')`, 10000);
    if (resultAnimationStarted) await waitFor(`window.__p2StableSearchResult.getBoundingClientRect().top>${oldSearchResult.top + 1}`, 1000);
    const stableSearchAfter = await read(`(()=>{const old=window.__p2StableSearchResult;const rows=[...document.querySelectorAll('.pj-sr[data-native-session-id]')];return {count:rows.length,retained:!!old?.isConnected,moved:old?Math.round(old.getBoundingClientRect().top*10)/10:null,firstIsNew:rows[0]!==old,layoutAnimations:old?.getAnimations().length||0}})()`);
    const sessionResultShift = Number.isFinite(oldSearchResult.top) && Number.isFinite(stableSearchAfter.moved)
      && stableSearchAfter.moved > oldSearchResult.top + 1;
    check('C5 session search preserves and animates an existing row when a newer fixture arrives',
      listRefreshRequested && newerResultCommitted && stableSearchAfter.count >= 3 && stableSearchAfter.retained && stableSearchAfter.firstIsNew
      && sessionResultShift && resultAnimationStarted,
      { countBefore: oldSearchResult.count, countAfter: stableSearchAfter.count, retained: stableSearchAfter.retained,
        firstIsNew: stableSearchAfter.firstIsNew, newerResultCommitted: Boolean(newerResultCommitted), shifted: sessionResultShift, layoutAnimations: stableSearchAfter.layoutAnimations });
    report.records.push({ name: 'session-search-layout', before: oldSearchResult, after: stableSearchAfter, shifted: sessionResultShift });

    await key('Escape');
    const cleared = await read(`(()=>{const input=document.querySelector('.pj-search-input');return {connected:input?.isConnected,valueLength:input?.value.length||0,focus:document.activeElement===input}})()`);
    await key('Escape');
    const searchClosed = await waitFor(`document.querySelector('#btnTopbarSearch')?.getAttribute('aria-expanded')==='false'`);
    const searchCloseStart = await measureSearch();
    const searchCloseMidReached = await searchMid();
    const searchCloseMid = await measureSearch();
    await waitFor(`document.querySelector('.pj-search')?.getAnimations().every(animation=>animation.playState!=='running')`);
    const searchCloseEnd = await measureSearch();
    check('C7 search uses actual in-flow open and close geometry with immediate focus', searchOpenStart.inputFocused
      && searchOpenStart.animation?.duration===280 && searchOpenMidReached && searchOpenMid.height>searchOpenStart.height
      && searchCloseStart.animation?.duration===250 && searchCloseMidReached && searchCloseMid.height<searchCloseStart.height
      && searchCloseEnd.height===0 && !searchCloseEnd.animation,
      { openDuration:searchOpenStart.animation?.duration||0,closeDuration:searchCloseStart.animation?.duration||0,searchOpenMidReached,searchCloseMidReached });
    report.records.push({ name:'search-geometry',open:{start:searchOpenStart,mid:searchOpenMid,end:searchMotion},close:{start:searchCloseStart,mid:searchCloseMid,end:searchCloseEnd} });
    check('C7 ordinary Escape clears then closes search with owner focus cleanup', cleared.connected && cleared.valueLength === 0 && cleared.focus && searchClosed,
      { cleared, searchClosed });

    currentStep = 'attachment-layout';
    // The real attachment button captures conversation/scope before opening
    // the native chooser. Setting files directly would skip that owner step.
    await send('Page.setInterceptFileChooserDialog', { enabled: true });
    await send('DOM.enable');
    const documentNode = await send('DOM.getDocument', { depth: -1 });
    const fileInputNode = await send('DOM.querySelector', { nodeId: documentNode.root.nodeId, selector: '#runtimeView .rtc-composer input[type="file"]' });
    if (!fileInputNode.nodeId) throw fail('fixture_file_input_missing');
    await click('#runtimeView .rtc-attach');
    await send('DOM.setFileInputFiles', { nodeId: fileInputNode.nodeId, files: [path.join(fixtureProject, 'attach-a.txt')] });
    const firstAttachmentReady = await waitFor(`document.querySelectorAll('#runtimeView .rtc-attachment-tray > .att').length===1&&!document.querySelector('#runtimeView .rtc-attachment-tray > .att.loading')`, 15000);
    const firstAttachment = await read(`(()=>{const card=document.querySelector('#runtimeView .rtc-attachment-tray > .att');window.__p2StableAttachment=card;return {count:document.querySelectorAll('#runtimeView .rtc-attachment-tray > .att').length,top:card?Math.round(card.getBoundingClientRect().top*10)/10:null,offset:card?Math.round((card.getBoundingClientRect().top-card.parentElement.getBoundingClientRect().top)*10)/10:null,stableKey:Boolean(card?.dataset.attachmentId)}})()`);
    await click('#runtimeView .rtc-attach');
    await send('DOM.setFileInputFiles', { nodeId: fileInputNode.nodeId, files: [path.join(fixtureProject, 'attach-image.png')] });
    const secondAttachmentReady = await waitFor(`document.querySelectorAll('#runtimeView .rtc-attachment-tray > .att').length===2&&!document.querySelector('#runtimeView .rtc-attachment-tray > .att.loading')`, 20000);
    await waitFor(`[...document.querySelectorAll('#runtimeView .rtc-attachment-tray > .att')].every(node=>node.getAnimations().every(animation=>animation.playState!=='running'))`);
    const attachmentReordered = await read(`(()=>{const old=window.__p2StableAttachment;return {count:document.querySelectorAll('#runtimeView .rtc-attachment-tray > .att').length,retained:!!old?.isConnected,top:old?.isConnected?Math.round(old.getBoundingClientRect().top*10)/10:null,offset:old?.isConnected&&old.parentElement?Math.round((old.getBoundingClientRect().top-old.parentElement.getBoundingClientRect().top)*10)/10:null,mediaFirst:document.querySelector('#runtimeView .rtc-attachment-tray > .att')?.classList.contains('att-media')===true,motion:!!old?.getAnimations().length}})()`);
    const attachmentShifted = Number.isFinite(firstAttachment.offset) && Number.isFinite(attachmentReordered.offset)
      && attachmentReordered.offset > firstAttachment.offset + 1;
    check('C5 attachment media-first insertion retains and moves the existing file card', firstAttachmentReady && secondAttachmentReady
      && attachmentReordered.count === 2 && attachmentReordered.retained && attachmentReordered.mediaFirst && attachmentShifted,
      { firstReady: firstAttachmentReady, secondReady: secondAttachmentReady, retained: attachmentReordered.retained,
        mediaFirst: attachmentReordered.mediaFirst, shifted: attachmentShifted, motionHandle: attachmentReordered.motion });
    report.records.push({ name: 'attachment-layout', before: firstAttachment, after: attachmentReordered });
    if (secondAttachmentReady) {
      await click('#runtimeView .rtc-attachment-tray > .att-media .att-x');
      const attachmentRemoved = await waitFor(`document.querySelectorAll('#runtimeView .rtc-attachment-tray > .att').length===1&&!document.querySelector('.pi-layout-motion-exit')`);
      const remainingRetained = await read("document.querySelector('#runtimeView .rtc-attachment-tray > .att')===window.__p2StableAttachment");
      check('C5 attachment removal cleans visual exit and retains the remaining card', attachmentRemoved && remainingRetained,
        { removed: attachmentRemoved, remainingRetained });
    }
    report.protectedThinking.afterNormalMotion.afterC7AndAttachment = await read(`(()=>{const dots=window.__p2ThinkingNode,expected=[...window.__p2MotionEvidence.protected.keys()],active=new Set(document.getAnimations()),handles=dots?[...dots.children].flatMap(n=>n.getAnimations()):[];return {expected:expected.length,retained:expected.filter(a=>active.has(a)).length,sameNode:dots===document.querySelector('#runtimeView .rtc-state .thinking-dots'),connected:!!dots?.isConnected,phase:dots?.dataset.phase,transition:dots?.dataset.transition||null,activeHandles:handles.filter(a=>a.playState==='running').length,durations:handles.map(a=>a.effect?.getTiming().duration),nativeNames:handles.every(a=>a.animationName?.startsWith('thinking-dots-'))}})()`);
    check('P1 Thinking preserves its node and native phase animations through search and attachments',
      report.protectedThinking.afterNormalMotion.afterC7AndAttachment.sameNode && report.protectedThinking.afterNormalMotion.afterC7AndAttachment.connected
      && report.protectedThinking.afterNormalMotion.afterC7AndAttachment.activeHandles === 4 && report.protectedThinking.afterNormalMotion.afterC7AndAttachment.nativeNames,
      report.protectedThinking.afterNormalMotion.afterC7AndAttachment);

    currentStep = 'reduced-motion';
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const reducedTarget = disclosures.find(item => item.name === 'plan');
    const hasReducedTarget = await read(`Boolean(document.querySelector(${JSON.stringify(reducedTarget.head)})&&document.querySelector(${JSON.stringify(reducedTarget.body)}))`);
    if (hasReducedTarget) {
      const beforeReduced = await read(`(()=>{const b=document.querySelector(${JSON.stringify(reducedTarget.body)});return {hidden:b.hidden,animations:b.getAnimations().filter(a=>a.playState==='running').length}})()`);
      await click(reducedTarget.head);
      const afterReduced = await read(`(()=>{const b=document.querySelector(${JSON.stringify(reducedTarget.body)});return {hidden:b.hidden,animations:b.getAnimations().filter(a=>a.playState==='running').length,ghosts:document.querySelectorAll('.pi-layout-motion-exit,.modal-motion-exit').length}})()`);
      check('C4 reduced motion settles disclosure without ghost work', beforeReduced.hidden !== afterReduced.hidden && afterReduced.animations === 0 && afterReduced.ghosts === 0,
        { before: beforeReduced, after: afterReduced });
      await click(reducedTarget.head);
    } else check('C4 reduced motion disclosure fixture present', false, { targetPresent: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    currentStep = 'surface-lifecycle';
    if (engine === 'electron' && !coreOnly) {
      await click('#btnWorkPanel');
      await waitFor(`document.querySelector('#rightPane')`);
      let launcher = await waitFor(`document.querySelector('.work-panel-launcher-row[data-tool="browser"]')`);
      if (launcher) await click('.work-panel-launcher-row[data-tool="browser"]');
      else await read("import('/ui/secondary-surface.js').then(module=>module.openSecondaryTool('browser'))");
      const browserReady = await waitFor(`document.querySelector('.browser-viewport,#browserViewport')`, 15000);
      check('C6 native Browser Surface mounted through production owner', browserReady === true
        && await read("Boolean(window.piGuiDesktop?.runtimeBrowser&&window.piGuiDesktop?.isDesktop)"), { browserReady });
      if (browserReady) {
        const openResult = await read("window.piGuiDesktop.runtimeBrowser.onState?true:false");
        const initialTabs = await read("document.querySelectorAll('.runtime-browser-tab').length");
        await click('.runtime-browser-add');
        await waitFor(`document.querySelectorAll('.runtime-browser-tab').length>${initialTabs}`);
        await click('.runtime-browser-add');
        await click('.runtime-browser-add');
        const threeTabs = await waitFor(`document.querySelectorAll('.runtime-browser-tab-label').length>=3`);
        const tabState = await read(`(()=>{const tabs=[...document.querySelectorAll('.runtime-browser-tab-label')];return {count:tabs.length,selected:tabs.filter(n=>n.getAttribute('aria-selected')==='true').length}})()`);
        check('C6 Browser selected layer has three native tabs for trusted transitions', threeTabs && tabState.count >= 3 && tabState.selected === 1,
          { tabCount: tabState.count, selectedCount: tabState.selected });
        const widthGeometry = [];
        const widthTransitions = [];
        await beginMotionTrace('C6-browser-selection-motion');
        for (const width of [900, 700, 1100]) {
          await send('Emulation.setDeviceMetricsOverride', { width, height: 760, deviceScaleFactor: 1, mobile: false });
          await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
          const indices = await read(`(()=>{const tabs=[...document.querySelectorAll('.runtime-browser-tab-label')];const selected=tabs.findIndex(node=>node.getAttribute('aria-selected')==='true');return {count:tabs.length,selected,targets:tabs.map((_,index)=>index).filter(index=>index!==selected)}})()`);
          if (indices.count < 3 || indices.targets.length < 2) {
            widthTransitions.push({ width, passed: false, reason: 'three_tabs_required' });
            continue;
          }
          const measure = () => read(`(()=>{const list=document.querySelector('.runtime-browser-tablist');const marker=list?.querySelector('.selection-motion-indicator');const rect=marker?.getBoundingClientRect();const selected=list?.querySelector('.runtime-browser-tab-label[aria-selected="true"]');const target=selected?.getBoundingClientRect();const animation=marker?.getAnimations().find(item=>item.playState==='running');const box=r=>r?{left:Math.round(r.left*10)/10,top:Math.round(r.top*10)/10,right:Math.round(r.right*10)/10,bottom:Math.round(r.bottom*10)/10,width:Math.round(r.width*10)/10,height:Math.round(r.height*10)/10}:null;return {viewport:{width:innerWidth,height:innerHeight},marker:box(rect),selected:box(target),transformOrigin:marker?getComputedStyle(marker).transformOrigin:null,animation:animation?{playState:animation.playState,duration:Math.round((animation.effect?.getTiming().duration||0)*10)/10,currentTime:Math.round((Number(animation.currentTime)||0)*10)/10}:null,markerCount:list?.querySelectorAll('.selection-motion-indicator').length||0,insideViewport:!!rect&&rect.left>=0&&rect.right<=innerWidth}})()`);
          const waitFraction = fraction => read(`new Promise(resolve=>{const list=document.querySelector('.runtime-browser-tablist');const animation=list?.querySelector('.selection-motion-indicator')?.getAnimations().find(item=>item.playState==='running');if(!animation)return resolve(false);const stop=performance.now()+5000;function frame(){if(animation.playState!=='running'||performance.now()>stop)return resolve(false);if(Number(animation.currentTime||0)>=(animation.effect?.getTiming().duration||0)*${fraction})return resolve(true);requestAnimationFrame(frame)}requestAnimationFrame(frame)})`);
          const firstIndex = indices.targets[0], takeoverIndex = indices.targets[1];
          await click('.runtime-browser-tab-label', firstIndex);
          const firstStarted = await waitFor(`document.querySelector('.runtime-browser-tablist .selection-motion-indicator')?.getAnimations().some(animation=>animation.playState==='running')`);
          const start = await measure();
          const firstMidReached = firstStarted && await waitFraction(0.45);
          const mid = await measure();
          await click('.runtime-browser-tab-label', takeoverIndex);
          const takeoverStarted = await waitFor(`document.querySelector('.runtime-browser-tablist .selection-motion-indicator')?.getAnimations().some(animation=>animation.playState==='running')`);
          const takeoverStart = await measure();
          const takeoverMidReached = takeoverStarted && await waitFraction(0.45);
          const takeoverMid = await measure();
          const settled = await waitFor(`(()=>{const list=document.querySelector('.runtime-browser-tablist');return list&& !list.querySelector('.selection-motion-indicator')&&[...list.querySelectorAll('.runtime-browser-tab-label')].every(node=>[...node.getAnimations()].every(animation=>animation.playState!=='running'))})()`, 10000);
          const end = await measure();
          const closeBox = (a,b) => Boolean(a&&b&&Math.abs(a.left-b.left)<=8&&Math.abs(a.top-b.top)<=8&&Math.abs(a.width-b.width)<=8&&Math.abs(a.height-b.height)<=8);
          const takeoverContinuedFromCurrentFrame = closeBox(mid.marker, takeoverStart.marker);
          const geometryInside = [start,mid,takeoverStart,takeoverMid].every(item=>item.marker&&item.insideViewport);
          const originPreserved = start.transformOrigin==='0px 0px'&&mid.transformOrigin==='0px 0px'
            &&takeoverStart.transformOrigin==='0px 0px'&&takeoverMid.transformOrigin==='0px 0px';
          const movedAtMid = closeBox(start.marker,mid.marker)===false&&closeBox(takeoverStart.marker,takeoverMid.marker)===false;
          const cleanEnd = settled&&end.markerCount===0&&end.marker===null&&end.selected!==null;
          const passed = firstStarted&&firstMidReached&&takeoverStarted&&takeoverMidReached
            &&takeoverContinuedFromCurrentFrame&&geometryInside&&originPreserved&&movedAtMid&&cleanEnd;
          widthGeometry.push({ width, inside: geometryInside, transformOrigin: originPreserved });
          widthTransitions.push({ width, passed, firstStarted, firstMidReached, takeoverStarted, takeoverMidReached,
            takeoverContinuedFromCurrentFrame, geometryInside, originPreserved, movedAtMid, cleanEnd,
            start, mid, takeoverStart, takeoverMid, end });
        }
        await endMotionTrace();
        check('C6 variable-width Browser selection samples start, mid, end and current-frame takeover', widthTransitions.length === 3 && widthTransitions.every(item=>item.passed),
          { widths: widthTransitions.map(item=>({width:item.width,passed:item.passed,firstMidReached:item.firstMidReached,takeoverMidReached:item.takeoverMidReached,
            takeoverContinuedFromCurrentFrame:item.takeoverContinuedFromCurrentFrame,geometryInside:item.geometryInside,originPreserved:item.originPreserved,cleanEnd:item.cleanEnd})) });
        report.records.push({ name: 'browser-surface', nativeApiPresent: true, stateRead: openResult, tabState, widthGeometry, widthTransitions });
      }

      await read("import('/ui/secondary-surface.js').then(module=>module.openSecondaryTool('terminal'))");
      const terminalReady = await waitFor(`document.querySelector('.terminal-tabbar .terminal-new')`, 15000);
      if (terminalReady) {
        await click('.terminal-new');
        const terminalCreated = await waitFor(`document.querySelectorAll('.terminal-tab').length>=1`, 20000);
        const terminalState = await read(`(()=>({tabs:document.querySelectorAll('.terminal-tab').length,terminalVisible:!!document.querySelector('.terminal-surface:not([hidden])'),xterm:!!document.querySelector('.terminal-surface .xterm')}))()`);
        check('C6 native Terminal creates a fixture-owned session and visible xterm', terminalCreated && terminalState.terminalVisible,
          { created: terminalCreated, visible: terminalState.terminalVisible, xterm: terminalState.xterm });
        if (terminalCreated) {
          await click('.terminal-tab-close');
          const terminalClosed = await waitFor(`document.querySelectorAll('.terminal-tab').length===0`, 15000);
          check('C6 native Terminal close releases its tab before app teardown', terminalClosed, { closed: terminalClosed });
        }
      } else check('C6 native Terminal Surface mounted through production owner', false, { terminalReady: false });

      const surfaceTabs = await read("import('/ui/secondary-surface.js').then(module=>module.secondaryTabs().map(tab=>({view:tab.view,active:tab.active,mounted:tab.mounted})))");
      report.records.push({ name: 'secondary-surface-lifecycle', tabs: surfaceTabs.map(tab => ({ view: tab.view, active: tab.active, mounted: tab.mounted })) });
      await read("import('/ui/secondary-surface.js').then(module=>{for(const tab of module.secondaryTabs())module.closeSecondarySurface(tab.id)})");
    } else {
      report.records.push({ name: 'native-surface-lifecycle', state: coreOnly ? 'separate-native-acceptance-driver' : 'not-applicable-to-standalone-chromium' });
    }

    }
    currentStep = 'protected-handles-and-cleanup';
    await send('Page.stopScreencast').catch(() => {});
    report.recording.frameCount = frames.length;
    report.recording.dropped = [...frameDrops];
    report.recording.timestamps = frames.map(frame => frame.timestamp);
    const frameDir = path.join(out, 'frames'); fs.mkdirSync(frameDir, { recursive: true });
    frames.forEach((frame, index) => fs.writeFileSync(path.join(frameDir, String(index).padStart(6, '0') + '.jpg'), Buffer.from(frame.data, 'base64')));
    fs.writeFileSync(path.join(out, 'timestamps.json'), JSON.stringify(report.recording.timestamps));
    await screenshot('p2-after');
    report.performance = await read(`(()=>{const state=window.__p2MotionEvidence||{raf:[],longTasks:[],protected:new Map()};cancelAnimationFrame(state.rafFrame);const gaps=state.raf.slice(1).map((row,index)=>({ms:row.at-state.raf[index].at,active:row.active>0||state.raf[index].active>0})).filter(gap=>gap.active).map(gap=>gap.ms);const current=new Set(document.getAnimations());let retained=0;for(const animation of state.protected.keys())if(current.has(animation))retained++;return {rafSamples:state.raf.length,activeSamples:state.raf.filter(row=>row.active>0).length,gapsOver25:gaps.filter(gap=>gap>25).length,maxActiveGapMs:Math.round(Math.max(0,...gaps)*10)/10,longTasks:state.longTasks.length,longTaskMaxMs:Math.round(Math.max(0,...state.longTasks)*10)/10,protectedHandlesBefore:state.protected.size,protectedHandlesRetained:retained,ghostCount:document.querySelectorAll('.pi-layout-motion-exit,.modal-motion-exit').length,temporaryMotionCount:document.querySelectorAll('[data-disclosure-moving],[data-disclosure-painting],.selection-motion-indicator').length}})()`);
    if (repairsOnly) check('R1/R2/R3 cleanup leaves no exit snapshots or temporary motion nodes',
      report.performance.ghostCount === 0 && report.performance.temporaryMotionCount === 0,
      { ghostCount: report.performance.ghostCount, temporaryMotionCount: report.performance.temporaryMotionCount });
    else check('P2 cleanup leaves no transient nodes after P1 Thinking was preserved during normal motion',
      report.protectedThinking.afterNormalMotion.afterC7AndAttachment?.activeHandles === 4
      && report.performance.ghostCount === 0 && report.performance.temporaryMotionCount === 0,
      { protectedHandlesBefore: report.performance.protectedHandlesBefore, protectedHandlesRetained: report.performance.protectedHandlesRetained,
        p1RetainedBeforeReducedMotion: report.protectedThinking.afterNormalMotion.afterC7AndAttachment?.retained,
        ghostCount: report.performance.ghostCount, temporaryMotionCount: report.performance.temporaryMotionCount });
    report.recording.state = 'captured';
    report.recording.endedAt = new Date().toISOString();
    report.recording.encoder = 'ffmpeg is optional; see timestamps.json and normal-speed encode command in video-manifest.json';
    report.sourceIdentity = { ...report.sourceIdentity, endingHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
      workingTree: execFileSync('git', ['status', '--short'], { cwd: ROOT, encoding: 'utf8' }).trim().split(/\r?\n/u).filter(Boolean).length };
  } catch (error) {
    report.error = { step: currentStep, ...safeFail(error) };
    if (cdp) {
      try {
        const diagnostic = await cdp.send('Runtime.evaluate', { returnByValue: true, expression: `(()=>{const rect=n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {view:document.querySelector('#workspace')?.dataset.workspaceView,reduced:matchMedia('(prefers-reduced-motion:reduce)').matches,inputs:[...document.querySelectorAll('textarea')].map(n=>({id:n.id,class:n.className,hidden:n.closest('[hidden]')?.id||n.closest('[hidden]')?.className||null,disabled:n.disabled,rect:rect(n)})),dots:[...document.querySelectorAll('.thinking-dots')].map(n=>({class:n.parentElement?.className,hidden:n.closest('[hidden]')?.id||n.closest('[hidden]')?.className||null,phase:n.dataset.phase,rect:rect(n),children:[...n.children].map(c=>({name:getComputedStyle(c).animationName,duration:getComputedStyle(c).animationDuration,handles:c.getAnimations().map(a=>({state:a.playState,time:a.currentTime}))}))})),heads:[...document.querySelectorAll('.plan-head,.tl-head,.conversation-work-head')].slice(0,12).map(n=>({class:n.className,hidden:n.closest('[hidden]')?.className||null,rect:rect(n)}))}})()` });
        report.failureDiagnostic = diagnostic.result?.value;
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(out, 'failure.png'), Buffer.from(shot.data, 'base64'));
      } catch { report.failureDiagnostic = { state: 'unavailable' }; }
    }
    console.error('P2 visual driver failed at ' + currentStep + ': ' + report.error.code);
  } finally {
    try { await cdp?.send('Page.stopScreencast').catch(() => {}); } catch { /* Teardown continues. */ }
    if (engine === 'electron' && cdp) await cdp.send('Browser.close').catch(() => {});
    if (chrome) await chrome.close().catch(() => {});
    for (const child of [app, server]) {
      if (!child || exited(child)) continue;
      // A Windows signal kill of only the source server can orphan its RPC
      // guardian. Target the still-owned live process tree before its PID exits.
      if (process.platform === 'win32') {
        try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* Read back its actual exit below. */ }
      } else child.kill();
      const deadline = Date.now() + 5000;
      while (!exited(child) && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve));
    }
    cdp?.close?.();
    if (appLog !== null) fs.closeSync(appLog);
    if (frames.length) {
      fs.mkdirSync(path.join(out, 'frames'), { recursive: true });
      frames.forEach((frame, index) => fs.writeFileSync(path.join(out, 'frames', String(index).padStart(6, '0') + '.jpg'), Buffer.from(frame.data, 'base64')));
      report.recording.frameCount = frames.length;
      report.recording.timestamps = frames.map(frame => frame.timestamp);
      report.recording.state = report.error ? 'partial' : 'complete';
      fs.writeFileSync(path.join(out, 'timestamps.json'), JSON.stringify(report.recording.timestamps));
    }
    report.cleanup.confirmed = [app, server].filter(Boolean).every(exited) && (!chrome || chrome.diagnostics.exit !== null);
    report.cleanup.ownedProcesses = [app, server].filter(Boolean).length;
    report.cleanup.exitObservations = [app, server].filter(Boolean).map(child => ({ code: child.exitCode, signal: child.signalCode }));
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    const ffmpeg = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const ffmpegPath = process.env.PATH ? process.env.PATH.split(path.delimiter).map(dir => path.join(dir, ffmpeg)).find(file => fs.existsSync(file)) : null;
    let concat = 'ffconcat version 1.0\n';
    // CDP acknowledgements and frame deliveries can arrive out of timestamp
    // order. Keep each image paired with its timestamp; preserve idle gaps.
    const orderedFrames = frames.map((frame, index) => ({ index, timestamp: frame.timestamp }))
      .filter(frame => Number.isFinite(frame.timestamp)).sort((a, b) => a.timestamp - b.timestamp || a.index - b.index);
    const times = orderedFrames.map(frame => frame.timestamp);
    const intervals = times.slice(1).map((time, index) => time - times[index]).filter(delta => delta > 0);
    const sortedIntervals = [...intervals].sort((a,b) => a-b);
    const lastDuration = sortedIntervals.length ? sortedIntervals[Math.floor(sortedIntervals.length / 2)] : 1 / 60;
    orderedFrames.forEach((frame, index) => {
      const name = 'frames/' + String(frame.index).padStart(6, '0') + '.jpg';
      const delta = index + 1 < times.length ? times[index + 1] - times[index] : lastDuration;
      concat += `file '${name}'\noption framerate 1000\nduration ${delta.toFixed(6)}\n`;
    });
    if (orderedFrames.length) concat += `file 'frames/${String(orderedFrames.at(-1).index).padStart(6, '0')}.jpg'\noption framerate 1000\n`;
    fs.writeFileSync(path.join(out, 'frames.ffconcat'), concat);
    const movieName = `p2-${engine}${baseline ? '-baseline' : '-after'}.mp4`;
    const command = ffmpegPath
      ? `ffmpeg -f concat -safe 0 -i frames.ffconcat -fps_mode vfr -bf 0 -pix_fmt yuv420p -movflags +faststart "${movieName}"`
      : null;
    fs.writeFileSync(path.join(out, 'video-manifest.json'), JSON.stringify({ frameCount: report.recording.frameCount,
      timestamps: 'timestamps.json', frameDurations: intervals.length, ffmpegAvailable: Boolean(ffmpegPath), command,
      normalSpeed: orderedFrames.length === frames.length,
      reorderedFrames: orderedFrames.filter((frame, index) => frame.index !== index).length,
      missingTimestamps: frames.length - orderedFrames.length,
      timingSource: 'Chromium Page.screencastFrame metadata timestamps, stable chronological image pairs' }, null, 2) + '\n');
    console.log('Evidence directory: ' + out);
  }
  if (report.error || report.checks.some(item => item.passed === false) || !report.cleanup.confirmed) process.exitCode = 1;
}

run().catch(error => {
  console.error('P2 visual driver argument failure: ' + (/^[a-z][a-z0-9_]{0,80}$/u.test(error?.code || '') ? error.code : 'driver_failed'));
  process.exitCode = 1;
});
