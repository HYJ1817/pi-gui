'use strict';
// Windows only, offline, opt-in: node tests/reconnection-exits-electron.cjs
// PI_GUI_RECONNECTION_SOURCE can select a separate read-only integration checkout.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const digest = data => createHash('sha256').update(data).digest('hex');
const fixtures = ['reconnection-exits-page.js', 'reconnection-exits-scenarios.cjs', 'test-temp.cjs'];
const fixture = name => path.join(__dirname, 'fixtures', name);

function launch() {
  assert.equal(process.platform, 'win32', 'Windows Electron fixture');
  const source = fs.realpathSync(process.env.PI_GUI_RECONNECTION_SOURCE || repo);
  for (const name of ['runtime-recovery.js', 'reconnection.js']) fs.accessSync(path.join(source, 'public', name));
  const root = require('./fixtures/test-temp.cjs').testTemp('pi-reconnection-exits-', { evidence: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(Path|PATHEXT|COMSPEC|SystemRoot|WINDIR|SystemDrive|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(name)));
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'PI_CODING_AGENT_DIR', 'PI_GUI_DATA']) {
    env[key] = path.join(root, key);
    fs.mkdirSync(env[key]);
  }
  const head = cwd => execFileSync('git', ['--no-optional-locks', 'rev-parse', 'HEAD'],
    { cwd, windowsHide: true, encoding: 'utf8' }).trim();
  env.RECONNECTION_SOURCE = source;
  env.RECONNECTION_HEAD = head(source);
  env.RECONNECTION_TEST_HEAD = head(repo);
  // Copy the installed engine for normal Windows sandbox access, never install/update it.
  const engine = path.join(root, 'engine');
  fs.cpSync(path.join(source, 'node_modules', 'electron', 'dist'), engine, { recursive: true });
  const file = path.join(root, 'report.json');
  console.log('Reconnection evidence', file);
  const child = spawnSync(path.join(engine, 'electron.exe'), ['--user-data-dir=' + path.join(root, 'profile'),
    '--disable-background-networking', '--disable-component-update', '--disable-sync', __filename],
  { cwd: root, env, windowsHide: true, timeout: 240000, stdio: 'inherit' });
  if (child.error) throw child.error;
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  console.table(report.cases.map(({ id, passed, observations, failure }) => ({
    id, passed, covered: [...new Set(observations.flatMap(row => row.covered || []))].join(', '),
    offlineApprovalEnabled: observations.some(row => row.approvalControlsEnabled), failure: failure?.split('\n')[0],
  })));
  assert.equal(child.status, 0, 'Electron qualification failed, see ' + file);
  assert.ok(report.passed && report.disposed && report.sandboxed);
}

async function run() {
  const { app, BrowserWindow, protocol, session } = require('electron');
  const root = fs.realpathSync(process.cwd());
  assert.match(path.basename(root), /^pi-reconnection-exits-[a-zA-Z0-9]{6}$/);
  assert.equal(path.dirname(fs.realpathSync(os.tmpdir())), root);
  const assets = path.join(fs.realpathSync(process.env.RECONNECTION_SOURCE), 'public');
  const workspace = path.join(root, 'workspace'), evidence = path.join(root, 'evidence');
  for (const dir of [workspace, evidence]) fs.mkdirSync(dir);
  const report = {
    created: new Date().toISOString(), head: process.env.RECONNECTION_HEAD, testHead: process.env.RECONNECTION_TEST_HEAD,
    scope: 'Unpackaged Windows Electron. Production index, styles and runtime modules. Fixture replaces app.js bootstrap, registry and SSE. No Pi, accounts or external network.',
    platform: [os.platform(), os.release(), process.arch], electron: process.versions.electron, chrome: process.versions.chrome,
    sources: {}, errors: [], cases: [], blocked: 0, passed: false,
  };
  const save = () => fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  const files = new Map();
  function bytes(file) {
    const name = file.startsWith(assets + path.sep) ? 'public/' + path.relative(assets, file).replaceAll('\\', '/')
      : path.relative(repo, file).replaceAll('\\', '/');
    const data = fs.readFileSync(file), sha = digest(data);
    if (files.has(name)) assert.equal(report.sources[name], sha, 'source changed during run: ' + name);
    files.set(name, file);
    report.sources[name] = sha;
    return data;
  }
  for (const file of [__filename, ...fixtures.map(fixture)]) bytes(file);
  for (const key of ['appData', 'userData', 'sessionData', 'logs']) {
    const dir = path.join(root, 'profile', key);
    fs.mkdirSync(dir, { recursive: true });
    app.setPath(key, dir);
  }
  app.disableHardwareAcceleration();
  app.enableSandbox();
  app.on('window-all-closed', () => {});
  const scheme = 'reconnection-test';
  protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
  save();
  await app.whenReady();
  const isolated = session.fromPartition(scheme);
  isolated.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, callback) => {
    report.blocked++;
    callback({ cancel: true });
  });
  let win, backend;
  try {
    const { exercise } = require('./fixtures/reconnection-exits-scenarios.cjs');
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
        return new Response(bytes(name === '/app.js' ? fixture('reconnection-exits-page.js') : file),
          { headers: { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' } });
      } catch (error) {
        report.errors.push(String(error.message).slice(0, 250));
        return new Response(null, { status: 500 });
      }
    });
    win = new BrowserWindow({ show: false, skipTaskbar: true, width: 1320, height: 820, useContentSize: true,
      webPreferences: { session: isolated, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, backgroundThrottling: false, spellcheck: false } });
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.setFrameRate(60);
    await wc.loadURL('about:blank');
    wc.debugger.attach('1.3');
    const send = (method, params = {}) => wc.debugger.sendCommand(method, params);
    wc.debugger.on('message', (_, method, params) => {
      if (method === 'Runtime.exceptionThrown') report.errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
    });
    await send('Runtime.enable');
    const call = (name, ...args) => wc.executeJavaScript('window.reconnectionTest[' + JSON.stringify(name) + '](...' + JSON.stringify(args) + ')');
    async function render(config, instance) {
      backend = instance;
      const { width, height } = config;
      win.setContentSize(width, height);
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await wc.loadURL(scheme + '://fixture/index.html?case=' + config.id);
      report.sandboxed = app.getAppMetrics().find(m => m.pid === wc.getOSProcessId())?.sandboxed;
      assert.equal(report.sandboxed, true);
      return call('configure', config, instance.initial);
    }
    async function capture(name) {
      await call('paint');
      const image = await wc.capturePage();
      assert.ok(!image.isEmpty());
      const file = 'evidence/' + name + '.png';
      fs.writeFileSync(path.join(root, file), image.toPNG(), { flag: 'wx' });
      return file;
    }
    await exercise({ report, workspace, render, call, send, capture, save });
    assert.equal(win.isVisible(), false);
    assert.equal(report.blocked, 0);
    assert.deepEqual(report.errors, []);
    for (const file of files.values()) bytes(file);
    for (const name of ['index.html', 'reconnection.js', 'runtime-conversation.js', 'runtime-state.js',
      'runtime-store.js', 'runtime-recovery.js', 'shell.js', 'api.js']) assert.ok(report.sources['public/' + name], name);
    assert.ok(report.cases.length && report.cases.every(row => row.passed), 'see scenario failures in report.json');
    report.passed = true;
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
