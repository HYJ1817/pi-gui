'use strict';
// Optional Windows rendering check. See docs/ui/quota-evidence/README.md.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const baseline = '13e14e9f4178fc313e3c98561403c8032ff3b86d';
const repo = path.resolve(__dirname, '../..');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Same profile and engine isolation as tests/history-reading-electron.cjs.
function launch() {
  assert.equal(process.platform, 'win32');
  const before = process.argv.includes('--baseline');
  assert.deepEqual(process.argv.slice(2), before ? ['--baseline'] : []);
  const root = require('./test-temp.cjs').testTemp('pi-quota-render-', { evidence: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(Path|PATHEXT|COMSPEC|SystemRoot|WINDIR|SystemDrive|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(name)));
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'PI_CODING_AGENT_DIR', 'PI_GUI_DATA']) {
    env[key] = path.join(root, key);
    fs.mkdirSync(env[key]);
  }
  const git = (...args) => execFileSync('git', ['--no-optional-locks', ...args], { cwd: repo, windowsHide: true, encoding: 'utf8' }).trim();
  env.QUOTA_HEAD = before ? baseline : git('rev-parse', 'HEAD');
  env.QUOTA_ARCHIVE = String(before);
  const file = path.join(root, 'source.tar');
  if (before) {
    git('archive', '--format=tar', '--output=' + file, baseline, 'public');
    execFileSync('tar.exe', ['-xf', file, '-C', root], { cwd: root, windowsHide: true, env });
  }
  const engine = path.join(root, 'engine');
  fs.cpSync(path.dirname(require('electron')), engine, { recursive: true });
  console.log('Quota evidence', root);
  const child = spawnSync(path.join(engine, 'electron.exe'), ['--user-data-dir=' + path.join(root, 'profile'),
    '--disable-background-networking', '--disable-component-update', '--disable-sync', __filename],
  { cwd: root, env, windowsHide: true, timeout: 240000, stdio: 'inherit' });
  if (child.error) throw child.error;
  const report = JSON.parse(fs.readFileSync(path.join(root, 'report.json'), 'utf8'));
  console.table(report.cases.map(c => ({ id: c.id, checks: c.checks, failed: c.failures.length, queries: c.requests?.length })));
  if (child.status || !report.passed || !report.disposed) process.exitCode = 1;
}

async function run() {
  const { app, BrowserWindow, protocol, session } = require('electron');
  const root = fs.realpathSync(process.cwd());
  assert.match(path.basename(root), /^pi-quota-render-[a-zA-Z0-9]{6}$/);
  assert.equal(path.dirname(fs.realpathSync(os.tmpdir())), root);
  const evidence = path.join(root, 'evidence');
  fs.mkdirSync(evidence);
  const report = { created: new Date().toISOString(), head: process.env.QUOTA_HEAD, archive: process.env.QUOTA_ARCHIVE === 'true',
    platform: [os.platform(), os.release(), process.arch], electron: process.versions.electron, chrome: process.versions.chrome,
    blocked: 0, errors: [], cases: [], sources: {} };
  const assets = path.join(report.archive ? root : repo, 'public');
  const save = () => fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  const read = (name, file) => {
    const data = fs.readFileSync(file);
    const hash = digest(data);
    if (report.sources[name]) assert.equal(hash, report.sources[name], 'source changed during run');
    report.sources[name] = hash;
    return data;
  };
  const fixture = name => read(name, path.join(__dirname, name)).toString('utf8');
  fixture('quota-render.cjs');
  fixture('quota-render-scenarios.cjs');
  if (!report.archive) fixture('quota-render-tip.cjs');
  const inject = fixture('quota-render-page.js');
  const providers = JSON.parse(fixture('provider-management-scenarios.json')).live.snapshot;
  providers.services = ['openrouter', 'deepseek'].map(providerId => ({ ...providers.services[0], providerId, serviceId: providerId, enabled: true }));
  for (const key of ['appData', 'userData', 'sessionData', 'logs']) {
    const dir = path.join(root, 'profile', key);
    fs.mkdirSync(dir, { recursive: true });
    app.setPath(key, dir);
  }
  app.disableHardwareAcceleration();
  app.enableSandbox();
  app.on('window-all-closed', () => {});
  const scheme = 'quota-test';
  protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
  await app.whenReady();
  const isolated = session.fromPartition('quota-test');
  isolated.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, reply) => {
    report.blocked++;
    reply({ cancel: true });
  });
  const mime = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.woff2': 'font/woff2',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
  isolated.protocol.handle(scheme, request => {
    try {
      const url = new URL(request.url);
      assert.equal(url.host, 'fixture');
      const name = decodeURIComponent(url.pathname);
      const file = path.resolve(assets, '.' + name);
      assert.ok(file.startsWith(assets + path.sep) && fs.realpathSync(file).startsWith(assets + path.sep));
      return new Response(read('public' + name, file), { headers: { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' } });
    } catch (error) {
      report.errors.push('asset ' + (error.code || error.name));
      return new Response(null, { status: 500 });
    }
  });
  let win;
  try {
    win = new BrowserWindow({ show: false, skipTaskbar: true, width: 1320, height: 820, useContentSize: true,
      webPreferences: { session: isolated, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, backgroundThrottling: false, spellcheck: false } });
    const wc = win.webContents;
    wc.setFrameRate(60);
    await wc.loadURL('about:blank');
    wc.debugger.attach('1.3');
    const send = (method, params = {}) => wc.debugger.sendCommand(method, params);
    wc.debugger.on('message', (_, method, params) => {
      if (method === 'Runtime.exceptionThrown') {
        report.errors.push('renderer exception at line ' + params.exceptionDetails.lineNumber);
        console.error(params.exceptionDetails.exception?.description?.slice(0, 350));
      }
    });
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + inject + ')(' + JSON.stringify(providers) + ')' });
    const page = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')');
    const call = (name, ...args) => page((name, args) => window.probe[name](...args), name, args);
    const until = async (test, label) => {
      for (let i = 0; i < 160; i++) {
        if (await test()) return;
        await delay(25);
      }
      throw Error('timeout ' + label);
    };
    const render = async config => {
      const { width, height } = config;
      win.setContentSize(width, height);
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await wc.loadURL(scheme + '://fixture/index.html?' + new URLSearchParams(config));
      report.sandboxed = app.getAppMetrics().find(m => m.pid === wc.getOSProcessId())?.sandboxed;
      assert.equal(report.sandboxed, true);
      await until(() => call('connected'), 'EventSource');
      await call('open');
      await until(() => call('ready'), 'initial model');
      await call('paint');
      const actual = await call('appearance');
      assert.deepEqual([actual.width, actual.height, actual.theme, actual.language], [width, height, config.theme, config.language]);
      for (const name of ['tokens.css', 'ui/primitives.css', 'app-shell.css', 'styles.css', 'ui3-model.css']) assert.ok(actual.css.includes('/' + name));
      return actual;
    };
    const capture = async name => {
      if (name.includes('-stats-') || name.includes('-tip-')) await delay(320);
      await call('paint');
      const image = await wc.capturePage();
      assert.ok(!image.isEmpty());
      fs.writeFileSync(path.join(evidence, name + '.png'), image.toPNG(), { flag: 'wx' });
      return name + '.png';
    };
    await require('./quota-render-scenarios.cjs').exercise({ report, call, render, capture, send, delay, until, save });
    // Do not certify a mixture of revisions if a concurrent editor saved
    // between page loads, including a cached module or a fixture.
    for (const name of Object.keys(report.sources)) {
      if (name.startsWith('public/')) read(name, path.join(assets, name.slice(7)));
      else fixture(name);
    }
    assert.equal(report.blocked, 0);
    assert.deepEqual(report.errors, []);
    report.passed = report.cases.length === 8 && report.cases.every(c => c.checks && !c.failures.length);
  } catch (error) {
    report.failure = error.message.slice(0, 150);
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
