/* Real sandboxed Electron proof for the remaining credential desktop controls.
 * The backend is a task-created IPC fixture. Inline SDK/HTTP staging is covered
 * by provider-overhaul-backend; this harness proves production preload wiring. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const listen = require('./fixtures/chromium-loopback.cjs');
const ROOT = path.resolve(__dirname, '..');

if (process.versions.electron) {
  main().catch(error => { console.error(error); require('electron').app.exit(1); });
} else {
  const world = require('./fixtures/test-temp.cjs').testTemp('pi-cred-desktop-', { evidence: true });
  const env = { ...process.env, CRED_DESKTOP_WORLD: world };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  let executable = require('electron');
  if (process.platform === 'win32') {
    // The Windows sandbox can reject the shared dependency directory. Run the
    // same local engine from this fixture, as the other sandboxed drivers do.
    const engine = path.join(world, 'engine');
    fs.cpSync(path.dirname(executable), engine, { recursive: true });
    executable = path.join(engine, path.basename(executable));
  }
  const child = spawn(executable, [__filename], { env, stdio: 'inherit', windowsHide: true });
  child.once('error', error => { console.error(error); process.exitCode = 1; });
  child.once('exit', (code, signal) => {
    if (code !== 0) console.error(`credential desktop Electron exited: code=${code} signal=${signal || 'none'} fixture=${world}`);
    process.exitCode = code ?? 1;
  });
}

async function main() {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const { createProviderCredentialDesktop } = require('../electron/provider-credentials.cjs');
  const { desktopQualification } = require('../electron/desktop-qualification.cjs');
  const world = process.env.CRED_DESKTOP_WORLD;
  app.setPath('userData', path.join(world, 'profile'));
  app.setPath('sessionData', path.join(world, 'session'));
  app.on('window-all-closed', () => {});
  const watchdog = setTimeout(() => { console.error('desktop controls watchdog'); app.exit(1); }, 60_000);
  await app.whenReady();
  const verdict = desktopQualification({ argv: process.argv, execArgv: process.execArgv, env: process.env,
    hasSwitch: name => app.commandLine.hasSwitch(name), backendConnected: true });
  assert.equal(verdict.ok, true, `normal desktop qualification required: ${verdict.reason}`);
  let checks = 1;
  const check = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
  const backendPath = path.join(world, 'fixture-backend.cjs');
  fs.writeFileSync(backendPath, `process.on('message', frame => {
    const {id,action}=frame;
    const reply=action==='capability'?{ok:true,epoch:'fixture-epoch',stagingEnabled:true,sdkQualified:true,nativePersistence:false,storageRepairAvailable:false}:
      action==='close-draft'&&frame.backendEpoch==='fixture-epoch'?{ok:true}:{ok:false,code:'invalid_request'};
    process.send({type:'provider-credential',id,...reply});
  });`);
  const child = spawn(process.execPath, [backendPath], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
  const server = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>Credential desktop fixture</title>' + (request.url === '/' ? '<iframe src="/frame"></iframe>' : ''));
  });
  const origin = await listen(server);
  const options = { show: false, webPreferences: { preload: path.join(ROOT, 'electron/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } };
  const win = new BrowserWindow(options);
  for (const channel of ['pi-gui:browser-agent-status', 'pi-gui:runtime-browser-status', 'pi-gui:theme-set']) ipcMain.handle(channel, () => ({ ok: true }));
  const desktop = createProviderCredentialDesktop({ ipcMain, getMainWindow: () => win, getBackend: () => child,
    isDesktopQualified: () => verdict.ok === true });
  let foreign;
  try {
    await win.loadURL(origin);
    const evaluate = source => win.webContents.executeJavaScript(source, true);
    check(await evaluate('Object.keys(piGuiDesktop.providerCredentials).sort()'), ['closeDraft', 'repairStorage', 'status'], 'preload exposes only supported controls');
    const status = await evaluate('piGuiDesktop.providerCredentials.status()');
    check(status.keyStaging, true, 'inline memory staging is independent of storage ACL');
    check(status.nativePersistence, false);
    check(status.reason, 'storage_unqualified');
    check(status.epoch, 'fixture-epoch');
    check(await evaluate("piGuiDesktop.providerCredentials.closeDraft({draftId:'fixture-draft'})"), { ok: true });
    check(await evaluate("piGuiDesktop.providerCredentials.closeDraft({draftId:'../outside'})"), { ok: false, code: 'invalid_request' });
    check(await evaluate("typeof document.querySelector('iframe').contentWindow.piGuiDesktop"), 'undefined', 'subframe gets no desktop bridge');
    check(await evaluate('typeof require'), 'undefined');
    check(await evaluate('typeof piGuiDesktop.providerCredentials.open'), 'undefined');
    foreign = new BrowserWindow(options);
    await foreign.loadURL(origin);
    check(await foreign.webContents.executeJavaScript('piGuiDesktop.providerCredentials.status()', true), { ok: false, code: 'forbidden' }, 'same-origin foreign window is not the qualified main window');
    check(BrowserWindow.getAllWindows().length, 2, 'no credential child window is created');
    const qualification = over => desktopQualification({ backendConnected: true, hasSwitch: () => false, env: {}, argv: [], execArgv: [], ...over });
    for (const [flag, reason] of [['--no-sandbox', 'no_sandbox'], ['--remote-debugging-port=9222', 'debug_port'], ['--remote-debugging-pipe', 'debug_pipe'],
      ['--inspect=9229', 'debug_inspector'], ['--inspect-brk', 'debug_inspector'], ['--single-process', 'single_process'], ['--disable-web-security', 'web_security_disabled']]) {
      check(qualification({ argv: [flag] }).reason, reason);
    }
    check(qualification({ backendConnected: false }).reason, 'backend_unavailable');
    check(qualification({ env: { ELECTRON_DISABLE_SANDBOX: '1' } }).reason, 'sandbox_disabled');
    check(qualification({ env: { NODE_OPTIONS: '--inspect=9229' } }).reason, 'debug_inspector');
    check(qualification({ hasSwitch: () => { throw Error('fixture'); } }).reason, 'desktop_unqualified');
    const report = { kind: 'production-preload-and-desktop-controls-with-IPC-backend-fixture', checks,
      provesNativeSdkOrPersistence: false, sandboxSwitchDisabled: app.commandLine.hasSwitch('no-sandbox'), world };
    fs.writeFileSync(path.join(world, 'report.json'), JSON.stringify(report, null, 2));
    console.log(`provider-credential-desktop: ${checks} assertions passed; evidence=${path.join(world, 'report.json')}`);
  } finally {
    desktop.dispose();
    foreign?.destroy(); win.destroy();
    child.disconnect(); child.kill();
    await new Promise(resolve => server.close(resolve));
    clearTimeout(watchdog);
    app.quit();
  }
}
