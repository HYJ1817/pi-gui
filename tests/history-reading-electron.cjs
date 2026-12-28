'use strict';
// Optional offline Windows rendering qualification. Both commands run the same
// assertions. The first is expected to fail on the pre-P3 Git archive.
// node tests/history-reading-electron.cjs --baseline
// node tests/history-reading-electron.cjs
// Append --restart for the separate real-time local queue expiry check.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const baseline = '73de90e4dbf6a0d23dd05b36ece3db4f56f22d1b';
const repo = path.resolve(__dirname, '..');
const hash = data => createHash('sha256').update(data).digest('hex');

function launch() {
  assert.equal(process.platform, 'win32', 'Windows Electron fixture');
  const args = process.argv.slice(2);
  const archive = args.includes('--baseline');
  const restart = args.includes('--restart');
  assert.deepEqual(args, [...(archive ? ['--baseline'] : []), ...(restart ? ['--restart'] : [])]);
  const root = require('./fixtures/test-temp.cjs').testTemp('pi-history-reading-', { evidence: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(Path|PATHEXT|COMSPEC|SystemRoot|WINDIR|SystemDrive|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(name)));
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'PI_CODING_AGENT_DIR', 'PI_GUI_DATA']) {
    env[key] = path.join(root, key);
    fs.mkdirSync(env[key]);
  }
  env.NODE_PATH = path.join(repo, 'node_modules');
  env.READING_RESTART = restart ? '1' : '0';
  const git = (...args) => execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo, windowsHide: true, encoding: 'utf8' }).trim();
  env.READING_HEAD = archive ? baseline : git('rev-parse', 'HEAD');
  env.READING_SOURCE = archive ? path.join(root, 'source') : repo;
  if (archive) {
    fs.mkdirSync(env.READING_SOURCE);
    const file = path.join(root, 'source.tar');
    git('archive', '--format=tar', '--output=' + file, baseline, 'public', 'server', 'lib', 'package.json');
    execFileSync('tar.exe', ['-xf', file, '-C', env.READING_SOURCE], { cwd: root, windowsHide: true, env });
  }
  // Windows sandboxed children must be able to access the engine and profile.
  const engine = path.join(root, 'engine');
  fs.cpSync(path.dirname(require('electron')), engine, { recursive: true });
  const file = path.join(root, 'report.json');
  console.log('History reading evidence', file);
  const child = spawnSync(path.join(engine, 'electron.exe'), ['--user-data-dir=' + path.join(root, 'profile'),
    '--disable-background-networking', '--disable-component-update', '--disable-sync', __filename],
  { cwd: root, env, windowsHide: true, timeout: 300000, stdio: 'inherit' });
  if (child.error) throw child.error;
  const result = JSON.parse(fs.readFileSync(file, 'utf8'));
  console.table(result.totals);
  assert.equal(child.status, 0, 'Electron qualification failed, see ' + file);
  assert.ok(result.passed && result.disposed && result.sandboxed);
}

async function run() {
  const { app, BrowserWindow, protocol, session } = require('electron');
  const root = fs.realpathSync(process.cwd());
  assert.match(path.basename(root), /^pi-history-reading-[a-zA-Z0-9]{6}$/);
  assert.equal(path.dirname(fs.realpathSync(os.tmpdir())), root);
  const workspace = path.join(root, 'workspace');
  const evidence = path.join(root, 'evidence');
  for (const dir of [workspace, evidence]) fs.mkdirSync(dir);
  const source = fs.realpathSync(process.env.READING_SOURCE);
  const assets = path.join(source, 'public');
  const created = new Date().toISOString();
  const report = { created, head: process.env.READING_HEAD, archive: source !== repo,
    restart: process.env.READING_RESTART === '1',
    scope: 'Production index, CSS, native v3 reader, execution projection, Store, recovery and conversation. Synthetic registry, protocol responses and runtime events. No live Pi or SSE.',
    platform: [os.platform(), os.release(), process.arch], electron: process.versions.electron, chrome: process.versions.chrome,
    sources: {}, errors: [], sessions: [], cases: [], blocked: 0 };
  const save = () => fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  const checkpoint = name => { report.stage = name; save(); console.log(name); };
  checkpoint('initializing');
  const bytes = (name, file) => {
    const data = fs.readFileSync(file), digest = hash(data);
    if (report.sources[name] && report.sources[name] !== digest) throw Error('source changed while testing ' + name);
    report.sources[name] = digest;
    return data;
  };
  for (const file of [__filename, require.resolve('./fixtures/history-reading-scenarios.cjs'),
    require.resolve('./fixtures/history-reading-restart.cjs'),
    require.resolve('./fixtures/history-reading-backend.cjs')]) bytes(path.basename(file), file);
  for (const file of ['server/session-history.js', 'server/execution-timeline-history.js']) bytes(file, path.join(source, file));
  for (const key of ['appData', 'userData', 'sessionData', 'logs']) {
    const dir = path.join(root, 'profile', key);
    fs.mkdirSync(dir, { recursive: true });
    app.setPath(key, dir);
  }
  app.disableHardwareAcceleration();
  app.enableSandbox();
  app.on('window-all-closed', () => {});
  const scheme = 'history-test';
  protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
  await app.whenReady();
  checkpoint('app ready');
  const isolated = session.fromPartition('history-test');
  isolated.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, callback) => {
    report.blocked++;
    callback({ cancel: true });
  });
  let win;
  try {
    const { readSessionMessages } = await import(pathToFileURL(path.join(source, 'server/session-history.js')));
    const { projectExecutionHistory } = await import(pathToFileURL(path.join(source, 'server/execution-timeline-history.js')));
    const { createBackend, exercise } = require('./fixtures/history-reading-scenarios.cjs');
    const backend = createBackend({ readSessionMessages, projectExecutionHistory, workspace });
    const mime = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.woff2': 'font/woff2',
      '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
    isolated.protocol.handle(scheme, async request => {
      try {
        const url = new URL(request.url);
        assert.equal(url.host, 'fixture');
        if (url.pathname.startsWith('/api/')) return await backend.respond(request, url);
        const name = decodeURIComponent(url.pathname);
        const file = path.resolve(assets, '.' + name);
        assert.ok(file.startsWith(assets + path.sep) && fs.realpathSync(file).startsWith(assets + path.sep));
        const data = name === '/app.js' ? bytes('history-reading-page.js', path.join(__dirname, 'fixtures/history-reading-page.js'))
          : bytes('public' + name, file);
        return new Response(data, { headers: { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' } });
      } catch (error) {
        report.errors.push(String(error.message).slice(0, 250));
        return new Response(null, { status: 500 });
      }
    });
    win = new BrowserWindow({ show: false, skipTaskbar: true, width: 1320, height: 820, useContentSize: true,
      webPreferences: { session: isolated, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, backgroundThrottling: false, spellcheck: false } });
    const wc = win.webContents;
    wc.setFrameRate(60);
    checkpoint('loading blank page');
    await wc.loadURL('about:blank');
    wc.debugger.attach('1.3');
    const send = (method, params = {}) => wc.debugger.sendCommand(method, params);
    wc.debugger.on('message', (_, method, params) => {
      if (method === 'Runtime.exceptionThrown') report.errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
    });
    checkpoint('attaching debugger');
    await send('Runtime.enable');
    const page = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')');
    const call = (name, ...args) => page((name, args) => window.reading[name](...args), name, args);
    const render = async config => {
      checkpoint('loading ' + config.id);
      win.setContentSize(config.width, config.height);
      await send('Emulation.setDeviceMetricsOverride', { width: config.width, height: config.height, deviceScaleFactor: 1, mobile: false });
      await wc.loadURL(scheme + '://fixture/index.html?mode=' + config.id);
      checkpoint('configuring ' + config.id);
      report.sandboxed = app.getAppMetrics().find(m => m.pid === wc.getOSProcessId())?.sandboxed;
      assert.equal(report.sandboxed, true);
      const actual = await call('configure', config, workspace);
      report.sessions.push({ config, actual });
      assert.deepEqual([actual.width, actual.height, actual.theme, actual.language, actual.reduced],
        [config.width, config.height, config.theme, config.language, false]);
      assert.ok(actual.css.includes('/runtime-conversation.css') && actual.css.includes('/ui/primitives.css'));
    };
    const capture = async name => {
      await page(() => document.fonts.ready.then(() => reading.paint()));
      const image = await wc.capturePage();
      assert.ok(!image.isEmpty());
      fs.writeFileSync(path.join(evidence, name + '.png'), image.toPNG(), { flag: 'wx' });
      return name + '.png';
    };
    await exercise({ report, backend, call, page, render, capture, send, save, delay });
    assert.equal(win.isVisible(), false);
    assert.equal(report.blocked, 0);
    assert.deepEqual(report.errors, []);
    report.passed = report.cases.every(row => !row.failures.length);
    if (!report.passed) throw Error('See individual scenario failures');
  } catch (error) {
    report.failure = String(error.stack).slice(0, 1500);
    throw error;
  } finally {
    win?.destroy();
    isolated.protocol.unhandle(scheme);
    report.disposed = true;
    save();
  }
}

if (process.versions.electron) {
  const { app } = require('electron');
  run().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
} else launch();
