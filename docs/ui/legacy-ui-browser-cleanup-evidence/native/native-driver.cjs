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

const ROOT = 'C:\\Users\\21022\\.codex\\worktrees\\legacy-ui-browser-cleanup\\pi-GUI';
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
const fail = code => Object.assign(new Error(code), { code });
const rounded = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const exited = child => child.exitCode !== null || child.signalCode !== null;

function validateArguments() {
  if (has('--help')) {
    console.log('node tests/global-motion-p2-visual.cjs --engine chromium|electron --exe ABS --out TEMP [--baseline] [--core]');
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
  const revisionSource = baseline ? sourceRevisionArchive(world, identityRevision) : ROOT;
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
  const runtimeNames = baseline ? [] : [
    'browser-view.cjs',
    'browser-runtime-tabs.cjs',
    'browser-runtime-host.cjs',
    'browser-live-stream.cjs',
    'browser-agent.cjs',
  ];
  const runtimeFiles = Object.fromEntries(runtimeNames.map(name => {
    const source = path.join(revisionSource, 'electron', name);
    const packaged = path.join(appRoot, name);
    return [name, {
      packagedSha256: fs.existsSync(packaged) ? hash(fs.readFileSync(packaged)) : null,
      expectedSha256: hash(fs.readFileSync(source)),
      matches: fs.existsSync(packaged) && fs.readFileSync(packaged).equals(fs.readFileSync(source)),
    }];
  }));
  const trackedPublicIdentity = {
    revision: identityRevision,
    expectedSource: baseline ? 'git-archive:' + BASELINE_REV : 'current-worktree',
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
    state: 'verified', expectedRevision: identityRevision, expectedSource: baseline ? 'git-archive' : 'current-dirty-worktree',
    baselineCommit: baseline ? BASELINE_REV : null,
    packagedPublic: treeIdentity(packagedPublic), expectedTrackedPublic: treeIdentity(revisionPublic),
    trackedPublic: trackedPublicIdentity, publicMatchesExpectedRevision: trackedPublicIdentity.matchesRevision,
    packagedMainSha256: hash(fs.readFileSync(packagedMain)), p1SourceMainSha256: hash(mainBytes),
    originalMainMatchesExpectedRevision: fs.readFileSync(packagedMain).equals(mainBytes),
    packagedPreloadSha256: hash(fs.readFileSync(packagedPreload)), p1SourcePreloadSha256: hash(preloadBytes),
    preloadMatchesExpectedRevision: fs.readFileSync(packagedPreload).equals(preloadBytes),
    runtimeFiles,
    runtimeFilesMatchExpected: runtimeNames.every(name => runtimeFiles[name].matches),
  };
  report.packageIdentity = identity;
  if (!identity.publicMatchesExpectedRevision || !identity.originalMainMatchesExpectedRevision
    || !identity.preloadMatchesExpectedRevision || !identity.runtimeFilesMatchExpected) {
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
      if (message.error) task.reject(fail('cdp_command_failed_'+task.method.replace(/[^a-z]/giu,'_').toLowerCase()));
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
        pending.set(id, { resolve, reject, timer, method });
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
    scope: 'Focused C6 original packaged native Browser and PTY continuity; not full P2 acceptance',
    startedAt: new Date().toISOString(), checks: [], records: [], screenshots: [], motionTraces: [],
    recording: { state: 'not-started', frameCount: 0 }, performance: null, cleanup: { confirmed: false },
    sourceIdentity: { head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
      driverSha256: hash(fs.readFileSync(__filename)), fixtureSha256: hash(fs.readFileSync(path.join(__dirname, 'fixtures', 'global-motion-p2-pi.cjs'))) },
  };
  let server = null, app = null, chrome = null, cdp = null, appLog = null, debugPort = null, localFixture = null, osHelper = null, desktopVideo = null;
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
      const { target, port: discoveredDebugPort } = await waitDevTools(profile, `http://127.0.0.1:${port}/`, app); debugPort = discoveredDebugPort;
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
    await send('Emulation.clearDeviceMetricsOverride');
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
    await click('.pj-sess-primary', historyTarget.buttonIndex);
    const fixtureHistory = await waitFor(`document.querySelector('#workspace')?.dataset.workspaceView==='runtime'&&document.querySelector('#runtimeView .plan-card .plan-head')?.getBoundingClientRect().height>0&&document.querySelector('#runtimeView .tl-item .tl-head')`);
    if (!fixtureHistory) throw fail('fixture_history_not_loaded');
    report.records.push({ name: 'fixture-history-owner-path', sessionRows: historyTarget.sessionRows,
      planMounted: await read("Boolean(document.querySelector('.plan-card .plan-head'))"),
      toolMounted: await read("Boolean(document.querySelector('.tl-item .tl-head'))") });

    currentStep = 'protected-thinking-snapshot';
    await click('#runtimeView .rtc-composer textarea');
    await send('Input.insertText', { text: 'offline motion visual probe' });
    const canSend = await waitFor(`document.querySelector('#runtimeView .rtc-send')&&!document.querySelector('#runtimeView .rtc-send').disabled`);
    if (!canSend) throw fail('fixture_prompt_not_sendable');
    await click('#runtimeView .rtc-send');
    const promptStarted = await waitFor(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('Offline fixture thinking state')&&document.querySelector('#runtimeView .rtc-composer textarea')?.value===''`);
    if (!promptStarted) {
      const owners=await read(`import('/runtime-state.js').then(({runtimeStore})=>({root:document.querySelector('#runtimeView')?.dataset.conversationId,rows:[...document.querySelectorAll('.pj-sess')].map(n=>({conversationId:n.dataset.conversationId,nativeId:n.dataset.sessionId,current:n.getAttribute('aria-current'),activity:n.dataset.activity})),store:runtimeStore.values().map(r=>({conversationId:r.item?.conversationId,nativeId:r.item?.nativeSessionId,owner:r.owner,activity:r.item?.activity,lifecycle:r.item?.lifecycle}))}))`);
      const mask=v=>v?hash(v):null;
      report.preflightMismatch={kind:'initial_prompt_running_on_other_visible_fixture_row',rootHash:mask(owners.root),rows:owners.rows.map(n=>({...n,conversationId:mask(n.conversationId),nativeId:mask(n.nativeId)})),store:owners.store.map(n=>({...n,conversationId:mask(n.conversationId),nativeId:mask(n.nativeId),owner:n.owner?Object.fromEntries(Object.entries(n.owner).map(([k,v])=>[k,typeof v==='string'?mask(v):v])):null}))};
      const runningIndex=await read(`(()=>[...document.querySelectorAll('.pj-sess-primary')].findIndex(n=>n.closest('.pj-sess').dataset.activity==='running'))()`);
      if(runningIndex<0)throw fail('fixture_live_owner_missing');
      await click('.pj-sess-primary',runningIndex);
      if(!await waitFor(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('Offline fixture thinking state')&&document.querySelector('#runtimeView .rtc-composer textarea')?.value===''`))throw fail('fixture_live_owner_not_presented');
      report.preflightMismatch.continuedBy='trusted sidebar click to actual running TEMP fixture row';
    }
    const thinkingVisible = await waitFor(`(()=>{const dots=document.querySelector('#runtimeView .rtc-state .thinking-dots');if(!dots||!dots.isConnected||dots.closest('[hidden]'))return false;const rect=dots.getBoundingClientRect(),animations=[...dots.children].flatMap(node=>node.getAnimations());return rect.width>0&&rect.height>0&&dots.children.length===4&&animations.length===4&&animations.every(animation=>animation.playState==='running')})()`);
    if (!thinkingVisible) throw fail('p1_thinking_indicator_missing');
    report.protectedThinking = await read(`(()=>{const dots=document.querySelector('#runtimeView .rtc-state .thinking-dots');window.__p2ThinkingNode=dots;const handles=[...dots.children].flatMap(node=>node.getAnimations());for(const animation of handles)window.__p2MotionEvidence.protected.set(animation,{selector:'#runtimeView .rtc-state .thinking-dots',duration:animation.effect?.getTiming()?.duration??null});return {dots:dots.children.length,phase:dots.dataset.phase,handleCount:handles.length,activeHandles:handles.filter(animation=>animation.playState==='running').length,durations:handles.map(animation=>animation.effect?.getTiming()?.duration||0)}})()`);
    check('P1 Thinking snapshot has its original live animation handles', report.protectedThinking.dots === 4
      && report.protectedThinking.handleCount === 4 && report.protectedThinking.activeHandles === 4
      && report.protectedThinking.durations.every(duration => duration > 0),
    { dots: report.protectedThinking.dots, handleCount: report.protectedThinking.handleCount,
      activeHandles: report.protectedThinking.activeHandles, durations: report.protectedThinking.durations });

    currentStep = 'native-helper';
    const helperFile = path.resolve(__dirname, '..', 'native-input.ps1');
    osHelper = spawn('powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File',helperFile,'-OwnerPid',String(app.pid)], {windowsHide:true,stdio:['pipe','pipe','pipe']});
    const helperLines = require('node:readline').createInterface({input:osHelper.stdout});
    const helperQueue=[]; let helperReadyResolve;
    const helperReady=new Promise(resolve=>helperReadyResolve=resolve);
    helperLines.on('line',line=>{try{const row=JSON.parse(line);if(row.ready)helperReadyResolve(row);else helperQueue.shift()?.(row)}catch{}});
    const helperInfo=await Promise.race([helperReady,new Promise((_,reject)=>setTimeout(()=>reject(fail('native_helper_timeout')),20000))]);
    const nativeCommand=command=>new Promise(resolve=>{helperQueue.push(resolve);osHelper.stdin.write(JSON.stringify(command)+'\n')});
    const nativeClick=point=>nativeCommand({action:'click',x:point.x*ready.dpr,y:point.y*ready.dpr});
    report.nativeHelper={foregroundInput:'Win32 client-to-screen mouse event',windowHandlePresent:!!helperInfo.handle};
    const win={bounds:await nativeCommand({action:'bounds'})};
    report.nativeWindow={initial:win.bounds};
    await nativeCommand({action:'resize',width:1200*ready.dpr,height:850*ready.dpr});
    await waitFor('innerWidth>=1000');
    report.nativeWindow.afterResize=({bounds:await nativeCommand({action:'bounds'})});

    currentStep='native-browser-open';
    await click('#btnWorkPanel');
    if(await waitFor(`document.querySelector('.work-panel-launcher-row[data-tool="browser"]')`))await click('.work-panel-launcher-row[data-tool="browser"]');
    else await read("import('/ui/secondary-surface.js').then(m=>m.openSecondaryTool('browser'))");
    if(!await waitFor(`document.querySelector('.runtime-browser-add')`,20000))throw fail('runtime_browser_toolbar_missing');
    check('C6 Browser uses production native owner',await read(`!!window.piGuiDesktop?.runtimeBrowser&&document.querySelector('#browserViewport')?.getBoundingClientRect().width>0`));

    currentStep='native-local-fixture';
    const fixturePort=await freePort();
    let fixtureLoads=0;
    localFixture=require('node:http').createServer((req,res)=>{
      const match=/^\/tab-(\d+)/.exec(req.url||'');if(!match){res.writeHead(404).end();return}
      fixtureLoads++;
      const n=Number(match[1]);
      const titles=['A','Wide fixture Browser tab two','C native continuity','Fourth fixture'];
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      res.end(`<!doctype html><title>${titles[n]}</title><style>body{font:18px system-ui;margin:0;background:#f0f5fa;color:#193343;min-height:2800px}header{padding:16px}button{position:fixed;left:15%;top:38%;width:70%;height:100px;font:20px system-ui}input{position:absolute;left:20px;top:90px;width:320px;height:36px;font:18px system-ui}p{padding:16px}main{height:2500px;padding:16px}</style><header>LOCAL TEMP NATIVE FIXTURE ${n+1}</header><input id=field aria-label="Unsent form state"><button id=hit>Click native view</button><p id=counter></p><main>Tall native fixture for scroll retention</main><script>window.fixtureIdentity=crypto.randomUUID();window.fixtureCounter=0;window.fixtureHits=[];setInterval(()=>{fixtureCounter++;document.querySelector('#counter').textContent='Live native counter '+fixtureCounter},100);document.querySelector('#hit').onclick=e=>{fixtureHits.push({trusted:e.isTrusted,x:e.clientX,y:e.clientY});e.target.textContent='Native hits '+fixtureHits.length};const field=document.querySelector('#field');field.value='unsent-'+${n};field.focus();field.setSelectionRange(5,11);field.addEventListener('input',()=>{window.fixtureInputEvents=(window.fixtureInputEvents||0)+1});window.scrollTo(0,640);</script>`);
    });
    await new Promise(resolve=>localFixture.listen(fixturePort,'127.0.0.1',resolve));
    const nativeSessions=[];
    const nativeRead=async(client,expression)=>{let r;const deadline=Date.now()+10000;for(;;){try{r=await client.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});break}catch(e){if(e.code!=='cdp_command_failed_runtime_evaluate'||Date.now()>=deadline)throw e;await new Promise(resolve=>setImmediate(resolve))}}if(r.exceptionDetails)throw fail('native_evaluation_failed');return r.result?.value};
    const waitNative=async(client,expression,timeout=10000)=>nativeRead(client,`new Promise(resolve=>{const end=performance.now()+${timeout};function frame(){if(${expression})return resolve(true);if(performance.now()>end)return resolve(false);setTimeout(frame,20)}frame()})`);
    for(let index=0;index<4;index++){
      await waitFor(`!document.querySelector('.runtime-browser-add').disabled`);
      await click('.runtime-browser-add');
      if(!await waitFor(`document.querySelectorAll('.runtime-browser-tab-label').length>=${index+1}`))throw fail('native_tab_create_timeout');
      await click('#browserAddress');
      await send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});
      await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});
      await send('Input.insertText',{text:`http://127.0.0.1:${fixturePort}/tab-${index}`});
      await key('Enter');
      let target=null;const deadline=Date.now()+15000;
      while(Date.now()<deadline&&!target){const targets=await(await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();target=targets.find(t=>t.type==='page'&&t.url===`http://127.0.0.1:${fixturePort}/tab-${index}`);if(!target)await new Promise(resolve=>setImmediate(resolve));}
      if(!target)throw fail('native_local_target_missing');
      const client=connectCdp(target.webSocketDebuggerUrl);await client.opened;
      if(!await waitNative(client,`!!window.fixtureIdentity&&innerWidth>0&&!!document.querySelector('#hit')`))throw fail('native_fixture_not_ready');
      const state=await nativeRead(client,`({identity:fixtureIdentity,counter:fixtureCounter,width:innerWidth,height:innerHeight,dpr:devicePixelRatio,hits:fixtureHits.length,url:location.href,form:document.querySelector('#field').value,selection:[document.querySelector('#field').selectionStart,document.querySelector('#field').selectionEnd],scrollY,historyLength:history.length})`);
      nativeSessions.push({client,targetId:target.id,identity:state.identity,start:state});
    }
    report.nativeTabs={count:nativeSessions.length,createdLoads:fixtureLoads,targets:nativeSessions.map(n=>hash(n.targetId)),documents:nativeSessions.map(n=>hash(n.identity))};
    check('C6 four real native Browser tabs load independent local documents',nativeSessions.length===4&&new Set(nativeSessions.map(n=>n.targetId)).size===4&&new Set(nativeSessions.map(n=>n.identity)).size===4,{count:nativeSessions.length,distinctTargets:4,distinctDocuments:4});
    await read(`window.__nativeRetainedTabs=[...document.querySelectorAll('.runtime-browser-tab')];window.__nativeViewport=document.querySelector('#browserViewport')`);
    await screenshot('native-browser-initial');

    const selectionState=()=>read(`(()=>{const list=document.querySelector('.runtime-browser-tablist'),marker=list?.querySelector('.selection-motion-indicator'),animation=marker?.getAnimations().find(a=>a.playState==='running'),selected=[...list.querySelectorAll('[role=tab]')].findIndex(n=>n.getAttribute('aria-selected')==='true');const box=n=>{const r=n?.getBoundingClientRect();return r?{x:r.x,y:r.y,w:r.width,h:r.height}:null};return {selected,selectedCount:list.querySelectorAll('[aria-selected=true]').length,focusIndex:[...list.querySelectorAll('[role=tab]')].indexOf(document.activeElement),marker:box(marker),markerCount:list.querySelectorAll('.selection-motion-indicator').length,animation:animation?{time:Number(animation.currentTime),duration:animation.effect.getTiming().duration}:null,target:box(list.querySelector('[aria-selected=true]')),tabsRetained:window.__nativeRetainedTabs.every((n,i)=>n===document.querySelectorAll('.runtime-browser-tab')[i]),panelTransform:getComputedStyle(document.querySelector('.rp-surface-browser')).transform,viewport:box(document.querySelector('#browserViewport')),ariaControls:[...list.querySelectorAll('[role=tab]')].every(n=>n.getAttribute('aria-controls')==='browserViewport')}})()`);
    const settle=()=>waitFor(`!document.querySelector('.runtime-browser-tablist .selection-motion-indicator')`,10000);
    const sampleMotion=async(name,index,{keyboard=null,takeover=null}={})=>{
      const before=await selectionState();
      if(keyboard){await key(keyboard)}else await click('.runtime-browser-tab-label',index);
      const awaitingOwner=await selectionState();
      const running=await waitFor(`document.querySelector('.runtime-browser-tablist .selection-motion-indicator')?.getAnimations().some(a=>a.playState==='running')`,1500);
      const start=await selectionState();
      if(running)await read(`new Promise(resolve=>{const a=document.querySelector('.runtime-browser-tablist .selection-motion-indicator')?.getAnimations().find(a=>a.playState==='running');function frame(){if(!a||a.playState!=='running'||Number(a.currentTime)>=a.effect.getTiming().duration*.38)return resolve();requestAnimationFrame(frame)}requestAnimationFrame(frame)})`);
      const mid=await selectionState();
      let takeoverState=null;
      if(takeover!==null){await click('.runtime-browser-tab-label',takeover);takeoverState=await selectionState()}
      const settled=await settle(),end=await selectionState();
      const expected=takeover??index;
      const pass=running&&start.selected===index&&start.selectedCount===1&&!!mid.marker&&mid.markerCount===1&&end.selected===expected&&end.selectedCount===1&&settled&&!end.marker&&end.tabsRetained&&end.panelTransform==='none'&&end.ariaControls&&(!keyboard||end.focusIndex===expected);
      const item={name,before,awaitingOwner,start,mid,takeover:takeoverState,end,passed:pass};
      report.records.push(item);check('C6 '+name,pass,{running,selected:start.selected,endSelected:end.selected,focus:end.focusIndex,duration:start.animation?.duration||mid.animation?.duration,retained:end.tabsRetained,clean:!end.marker});
      return item;
    };
    await beginMotionTrace('native-C6-tab-selection');
    currentStep='native-selection-adjacent';
    await sampleMotion('adjacent native tab selection',2);
    currentStep='native-selection-far';
    await sampleMotion('far native tab selection',0);
    currentStep='native-selection-rapid';
    await sampleMotion('rapid native tab current-frame takeover',3,{takeover:1});
    currentStep='native-selection-keyboard';
    await click('.runtime-browser-tab-label',1);await settle();
    await sampleMotion('keyboard ArrowRight selected ARIA and focus',2,{keyboard:'ArrowRight'});
    await sampleMotion('keyboard Home selected ARIA and focus',0,{keyboard:'Home'});
    await endMotionTrace();

    await click('.runtime-browser-tab-label',1);await settle();
    currentStep='native-bounds-hitmatrix';
    report.nativeGeometry=[];
    for(const width of [920,1100,1300]){
      await nativeCommand({action:'resize',width:width*ready.dpr,height:850*ready.dpr});
      await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      const actualBounds=({bounds:await nativeCommand({action:'bounds'})});
      await waitNative(nativeSessions[0].client,`innerWidth===Math.round(${(await selectionState()).viewport.w})`);
      const gui=await selectionState();
      const content=await nativeRead(nativeSessions[0].client,`(()=>{const r=document.querySelector('#hit').getBoundingClientRect();return {w:innerWidth,h:innerHeight,dpr:devicePixelRatio,x:r.x+r.width/2,y:r.y+r.height/2,hits:fixtureHits.length}})()`);
      const beforeHits=content.hits;
      const input=await nativeClick({x:gui.viewport.x+content.x,y:gui.viewport.y+content.y});
      const hit=await waitNative(nativeSessions[0].client,`fixtureHits.length>${beforeHits}`,3000);
      const after=await nativeRead(nativeSessions[0].client,`({hits:fixtureHits.length,last:fixtureHits.at(-1),identity:fixtureIdentity,counter:fixtureCounter,w:innerWidth,h:innerHeight})`);
      const passed=hit&&input.ok&&after.last?.trusted===true&&after.identity===nativeSessions[0].identity&&Math.abs(gui.viewport.w-after.w)<=1&&Math.abs(gui.viewport.h-after.h)<=1;
      const item={requestedWidth:width,actualBounds:actualBounds.bounds,guiViewport:gui.viewport,nativeViewport:{width:after.w,height:after.h,dpr:content.dpr},input:{ok:input.ok,foreground:input.foreground},trustedHit:hit&&after.last?.trusted===true,retained:after.identity===nativeSessions[0].identity,passed};
      report.nativeGeometry.push(item);check('C6 real native window bounds and OS hit '+width,passed,item);
      await screenshot('native-bounds-'+width);
    }

    currentStep='native-recording';
    const ffmpeg=execFileSync('python',['-c','import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())'],{encoding:'utf8',windowsHide:true}).trim();
    const captureBounds=await nativeCommand({action:'bounds'});
    const captureLog=fs.openSync(path.join(out,'native-desktop-encoder.log'),'w');
    const desktopCaptureStartedAt=new Date().toISOString();
    desktopVideo=spawn(ffmpeg,['-hide_banner','-loglevel','warning','-f','lavfi','-i',`ddagrab=output_idx=0:framerate=30:draw_mouse=1:video_size=${captureBounds.width}x${captureBounds.height}:offset_x=${captureBounds.left}:offset_y=${captureBounds.top},hwdownload,format=bgra`,'-c:v','libx264','-preset','ultrafast','-crf','20','-pix_fmt','yuv420p','-vf','scale=1200:820:force_original_aspect_ratio=decrease,pad=1200:820:(ow-iw)/2:(oh-ih)/2','-y',path.join(out,baseline?'native-desktop-before.mp4':'native-desktop-after.mp4')],{windowsHide:true,stdio:['pipe',captureLog,captureLog]});
    desktopVideo.on('error',()=>{});
    desktopVideo.on('exit',(code)=>{const clickedAt=Date.parse(report.hiddenBrowserOcclusion?.clickedAt||'');report.desktopRecording={code,file:path.join(out,baseline?'native-desktop-before.mp4':'native-desktop-after.mp4'),source:'DXGI Desktop Duplication crop bounded exactly to owned packaged window at 30fps',captureBounds,captureStartedAt:desktopCaptureStartedAt,clickedAt:Number.isFinite(clickedAt)?new Date(clickedAt).toISOString():null,hiddenClickOffsetSeconds:Number.isFinite(clickedAt)?Math.round((clickedAt-Date.parse(desktopCaptureStartedAt))/10)/100:null,normalSpeed:true}});

    currentStep='native-recorded-selection';
    await sampleMotion('recorded adjacent native tab selection',2);
    await sampleMotion('recorded far native tab selection',4);
    await sampleMotion('recorded native tab current-frame takeover',0,{takeover:3});
    await click('.runtime-browser-tab-label',1);await settle();

    currentStep='native-terminal-create';
    await read("import('/ui/secondary-surface.js').then(m=>m.openSecondaryTool('terminal'))");
    if(!await waitFor(`document.querySelector('.terminal-new')&&!document.querySelector('.terminal-new').disabled`,20000))throw fail('terminal_new_unavailable');
    if(!await waitFor(`document.querySelector('.terminal-tab')`,3000))await click('.terminal-new');
    if(!await waitFor(`document.querySelector('.terminal-tab[data-state=running]')&&document.querySelector('.terminal-surface .xterm-helper-textarea')`,20000))throw fail('terminal_start_timeout');
    await read(`window.__nativeXterm=document.getElementById(document.querySelector('.terminal-tab.is-active [role=tab]').getAttribute('aria-controls')).querySelector('.xterm');window.__nativeTerminalId=document.querySelector('.terminal-tab.is-active').dataset.terminalId`);
    const terminalInitial=await read(`import('/api.js').then(async api=>{const list=await api.listTerminals();const id=window.__nativeTerminalId;window.__nativeTerminalSession=list.sessions.find(s=>s.id===id);return {id,session:window.__nativeTerminalSession,count:list.sessions.length}})`);
    const terminalHash=hash(terminalInitial.id);
    const typeTerminal=async text=>{
      await read(`document.getElementById(document.querySelector('.terminal-tab.is-active [role=tab]').getAttribute('aria-controls')).querySelector('.xterm-helper-textarea').focus()`);
      await send('Input.insertText',{text});await key('Enter');
    };
    const outputHas=async text=>read(`import('/api.js').then(async api=>{const r=await api.readTerminal(window.__nativeTerminalId,0);return {found:typeof r.text==='string'&&r.text.includes(${JSON.stringify(text)}),keys:Object.keys(r),session:r.session?{state:r.session.state,id:r.session.id}:null}})`);
    await typeTerminal("$global:p2Counter=731; Write-Output ('P2-SEED-' + $global:p2Counter)");
    let seeded=false;const seedDeadline=Date.now()+10000;let seedResult;
    while(Date.now()<seedDeadline&&!seeded){seedResult=await outputHas('P2-SEED-731');seeded=seedResult.found;if(!seeded)await new Promise(resolve=>setImmediate(resolve));}
    report.terminalSeed={idHash:terminalHash,seeded,responseKeys:seedResult.keys};
    check('native PTY executes first joined marker before switches',seeded,{idHash:terminalHash,seeded,responseKeys:seedResult.keys});
    const beforeHidden=await Promise.all(nativeSessions.map(async n=>nativeRead(n.client,'({identity:fixtureIdentity,counter:fixtureCounter,hits:fixtureHits.length,url:location.href,form:document.querySelector("#field").value,selection:[document.querySelector("#field").selectionStart,document.querySelector("#field").selectionEnd],scrollY,historyLength:history.length})')));
    const terminalStateBefore=await read(`import('/api.js').then(async api=>{const r=await api.listTerminals();return r.sessions.find(s=>s.id===window.__nativeTerminalId)})`);
    report.terminalSessionKeys=Object.keys(terminalStateBefore||{});
    await screenshot('native-terminal-first-marker');

    currentStep='native-hidden-browser-occlusion';
    const hiddenBefore=await Promise.all(nativeSessions.map(n=>nativeRead(n.client,'fixtureHits.length')));
    const hiddenDom=await selectionState();const hiddenGui={viewport:report.nativeGeometry.at(-1).guiViewport};
    const hiddenButton=await nativeRead(nativeSessions[0].client,`(()=>{const r=document.querySelector('#hit').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    const hiddenClick=await nativeClick({x:hiddenGui.viewport.x+hiddenButton.x,y:hiddenGui.viewport.y+hiddenButton.y});
    await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const hiddenAfter=await Promise.all(nativeSessions.map(n=>nativeRead(n.client,'fixtureHits.length')));
    report.hiddenBrowserOcclusion={activeSurface:await read(`document.querySelector('.work-surface-tab[aria-selected=true]')?.dataset.surface||document.querySelector('.work-surface-tab-select[aria-selected=true]')?.closest('.work-surface-tab')?.dataset.surface`),trustedOSClick:!!hiddenClick.ok,clickedAt:new Date().toISOString(),hiddenDOMRect:hiddenDom.viewport,lastVisibleViewport:hiddenGui.viewport,clickPoint:{x:hiddenGui.viewport.x+hiddenButton.x,y:hiddenGui.viewport.y+hiddenButton.y},before:hiddenBefore,after:hiddenAfter,hiddenHits:hiddenAfter.map((n,i)=>n-hiddenBefore[i])};
    check('native hidden Browser rejects real OS hit while Terminal owns body',hiddenClick.ok&&hiddenAfter.every((n,i)=>n===hiddenBefore[i]),report.hiddenBrowserOcclusion);
    currentStep='native-surface-switch-continuity';
    report.surfaceSwitches=[];
    for(let round=0;round<3;round++){
      await click('.work-surface-tab[data-surface="runtime-browser"] .work-surface-tab-select');
      if(!await waitFor(`document.querySelector('#browserViewport')?.getBoundingClientRect().width>0&&!document.querySelector('#browserViewport')?.closest('[hidden]')`))throw fail('browser_surface_resume_timeout');
      const browserState=await selectionState();
      const content=await nativeRead(nativeSessions[0].client,`(()=>{const r=document.querySelector('#hit').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,hits:fixtureHits.length,counter:fixtureCounter}})()`);
      const clicked=await nativeClick({x:browserState.viewport.x+content.x,y:browserState.viewport.y+content.y});
      const hit=await waitNative(nativeSessions[0].client,`fixtureHits.length>${content.hits}`,3000);
      await click('.work-surface-tab[data-surface="terminal"] .work-surface-tab-select');
      const state=await read(`import('/api.js').then(async api=>{const r=await api.listTerminals(),s=r.sessions.find(s=>s.id===window.__nativeTerminalId);return {sameNode:window.__nativeXterm===document.getElementById(document.querySelector('.terminal-tab.is-active [role=tab]').getAttribute('aria-controls')).querySelector('.xterm'),connected:!!window.__nativeXterm?.isConnected,id:document.querySelector('.terminal-tab.is-active')?.dataset.terminalId,sameSession:!!s&&s.state==='running',session:s,count:r.sessions.length}})`);
      const passed=clicked.ok&&hit&&state.sameNode&&state.connected&&state.id===terminalInitial.id&&state.sameSession;
      report.surfaceSwitches.push({round:round+1,browserHit:hit,trustedNativeInput:clicked.ok,retainedXterm:state.sameNode,retainedPty:state.id===terminalInitial.id,sessionRunning:state.sameSession,count:state.count,passed});
      check('native Browser Terminal round '+(round+1)+' preserves hit and PTY',passed,report.surfaceSwitches.at(-1));
    }
    await typeTerminal("$global:p2Counter++; Write-Output ('P2-AFTER-' + $global:p2Counter)");
    let continued=false;const afterDeadline=Date.now()+10000;while(Date.now()<afterDeadline&&!continued){continued=(await outputHas('P2-AFTER-732')).found;if(!continued)await new Promise(resolve=>setImmediate(resolve));}
    check('native PTY process variable continues through Browser switches',continued,{joinedMarker732:continued,initialMarker731:seeded,idHash:terminalHash});
    const afterHidden=await Promise.all(nativeSessions.map(async n=>nativeRead(n.client,'({identity:fixtureIdentity,counter:fixtureCounter,hits:fixtureHits.length,url:location.href,form:document.querySelector("#field").value,selection:[document.querySelector("#field").selectionStart,document.querySelector("#field").selectionEnd],scrollY,historyLength:history.length})')));
    report.nativeCounterContinuity=afterHidden.map((n,i)=>({targetHash:hash(nativeSessions[i].targetId),sameDocument:n.identity===nativeSessions[i].identity,before:beforeHidden[i].counter,after:n.counter,increased:n.counter>beforeHidden[i].counter,hits:n.hits,urlPreserved:n.url===beforeHidden[i].url,formPreserved:n.form===beforeHidden[i].form,selectionPreserved:JSON.stringify(n.selection)===JSON.stringify(beforeHidden[i].selection),scrollPreserved:n.scrollY===beforeHidden[i].scrollY,historyPreserved:n.historyLength===beforeHidden[i].historyLength}));
    check('native Browser URL form selection scroll and history survive hidden surface',report.nativeCounterContinuity.every(n=>n.urlPreserved&&n.formPreserved&&n.selectionPreserved&&n.scrollPreserved&&n.historyPreserved),{tabs:report.nativeCounterContinuity});
    check('native Browser documents and counters survive hidden surface',report.nativeCounterContinuity.every(n=>n.sameDocument&&n.increased),{tabs:report.nativeCounterContinuity});
    await screenshot('native-terminal-after-switches');

    currentStep='native-cleanup';
    const closeCount=await read(`document.querySelectorAll('.terminal-tab').length`);
    for(let i=0;i<closeCount;i++){await click('.terminal-tab-close');await waitFor(`document.querySelectorAll('.terminal-tab').length===${closeCount-i-1}`,15000)}
    const closed=await waitFor(`document.querySelectorAll('.terminal-tab').length===0`,15000);
    const noPty=await read(`import('/api.js').then(async api=>(await api.listTerminals()).sessions.length===0)`);
    check('native explicit terminal close releases fixture PTY',closed&&noPty,{tabClosed:closed,listEmpty:noPty});
    await click('.work-surface-tab[data-surface="runtime-browser"] .work-surface-tab-select');
    await waitFor(`!document.querySelector('.selection-motion-indicator')`,10000);
    const finalState=await selectionState();
    const cleanup=await read(`({indicators:document.querySelectorAll('.selection-motion-indicator').length,ghosts:document.querySelectorAll('.pi-layout-motion-exit,.modal-motion-exit').length,temporary:document.querySelectorAll('[data-disclosure-moving],[data-disclosure-painting]').length,viewportRetained:document.querySelector('#browserViewport')===window.__nativeViewport})`);
    check('C6 temporary motion state cleans up with original Browser DOM',cleanup.indicators===0&&cleanup.ghosts===0&&cleanup.temporary===0&&cleanup.viewportRetained&&finalState.tabsRetained,cleanup);
    await screenshot('native-browser-final');
    for(const n of nativeSessions)n.client.close();
    report.recording.endedAt=new Date().toISOString();
    report.sourceIdentity.endingHead=execFileSync('git',['rev-parse','HEAD'],{cwd:ROOT,encoding:'utf8'}).trim();

  } catch (error) {
    report.error = { step: currentStep, ...safeFail(error), exceptionType: error?.name, stackFrames: String(error?.stack||'').split('\n').slice(1,4).map(v=>v.replaceAll(ROOT,'WORKSPACE').replaceAll(__dirname,'TEMP_DRIVER')) };
    if (cdp) {
      try {
        const diagnostic = await cdp.send('Runtime.evaluate', { returnByValue: true, expression: `(()=>{const rect=n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}};return {view:document.querySelector('#workspace')?.dataset.workspaceView,reduced:matchMedia('(prefers-reduced-motion:reduce)').matches,inputs:[...document.querySelectorAll('textarea')].map(n=>({id:n.id,class:n.className,hidden:n.closest('[hidden]')?.id||n.closest('[hidden]')?.className||null,disabled:n.disabled,rect:rect(n)})),dots:[...document.querySelectorAll('.thinking-dots')].map(n=>({class:n.parentElement?.className,hidden:n.closest('[hidden]')?.id||n.closest('[hidden]')?.className||null,phase:n.dataset.phase,rect:rect(n),children:[...n.children].map(c=>({name:getComputedStyle(c).animationName,duration:getComputedStyle(c).animationDuration,handles:c.getAnimations().map(a=>({state:a.playState,time:a.currentTime}))}))})),heads:[...document.querySelectorAll('.plan-head,.tl-head,.conversation-work-head')].slice(0,12).map(n=>({class:n.className,hidden:n.closest('[hidden]')?.className||null,rect:rect(n)}))}})()` });
        report.failureDiagnostic = diagnostic.result?.value; report.nativeDiagnostic = (await cdp.send('Runtime.evaluate',{returnByValue:true,expression:`(()=>({tabs:[...document.querySelectorAll('.runtime-browser-tab-label')].map(n=>({title:n.title,selected:n.getAttribute('aria-selected')})),surface:[...document.querySelectorAll('.work-surface-tab')].map(n=>({view:n.dataset.surface,selected:n.querySelector('[role=tab]')?.getAttribute('aria-selected')})),errors:[...document.querySelectorAll('.rp-error,.terminal-notice')].map(n=>({hidden:!!n.hidden,textLength:n.textContent.length})),terminalTabs:document.querySelectorAll('.terminal-tab').length}))()`})).result?.value;
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(out, 'failure.png'), Buffer.from(shot.data, 'base64'));
      } catch { report.failureDiagnostic = { state: 'unavailable' }; }
    }
    console.error('P2 visual driver failed at ' + currentStep + ': ' + report.error.code);
  } finally {
    if (desktopVideo && desktopVideo.exitCode===null && desktopVideo.signalCode===null) { desktopVideo.stdin.write('q'); await new Promise(resolve=>desktopVideo.once('exit',resolve)); }
    if (osHelper) osHelper.kill();
    if (localFixture) await new Promise(resolve=>localFixture.close(resolve));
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
    const times = (Array.isArray(report.recording.timestamps) ? report.recording.timestamps : []).filter(Number.isFinite);
    const intervals = times.slice(1).map((time, index) => time - times[index]).filter(delta => delta > 0);
    const sortedIntervals = [...intervals].sort((a,b) => a-b);
    const lastDuration = sortedIntervals.length ? sortedIntervals[Math.floor(sortedIntervals.length / 2)] : 1 / 60;
    frames.forEach((frame, index) => {
      const name = 'frames/' + String(index).padStart(6, '0') + '.jpg';
      const delta = index + 1 < times.length ? times[index + 1] - times[index] : lastDuration;
      const duration = Number.isFinite(delta) && delta > 0 ? delta : lastDuration;
      concat += `file '${name}'\nduration ${duration.toFixed(6)}\n`;
    });
    if (frames.length) concat += `file 'frames/${String(frames.length - 1).padStart(6, '0')}.jpg'\n`;
    fs.writeFileSync(path.join(out, 'frames.ffconcat'), concat);
    const movieName = `p2-${engine}${baseline ? '-baseline' : '-after'}.mp4`;
    const command = ffmpegPath
      ? `ffmpeg -f concat -safe 0 -i frames.ffconcat -fps_mode vfr -pix_fmt yuv420p -movflags +faststart "${movieName}"`
      : null;
    fs.writeFileSync(path.join(out, 'video-manifest.json'), JSON.stringify({ frameCount: report.recording.frameCount,
      timestamps: 'timestamps.json', frameDurations: intervals.length, ffmpegAvailable: Boolean(ffmpegPath), command,
      normalSpeed: true, timingSource: 'Chromium Page.screencastFrame metadata timestamps' }, null, 2) + '\n');
    console.log('Evidence directory: ' + out);
  }
  if (report.error || report.checks.some(item => item.passed === false)) process.exitCode = 1;
}

run().catch(error => {
  console.error('P2 visual driver argument failure: ' + (/^[a-z][a-z0-9_]{0,80}$/u.test(error?.code || '') ? error.code : 'driver_failed'));
  process.exitCode = 1;
});
