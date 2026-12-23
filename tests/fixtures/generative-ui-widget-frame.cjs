'use strict';
// A small normal-sandbox renderer for the real-Pi tool contract. This is not the
// product viewer: it proves html_widget run against the production frame realm.
const fs = require('node:fs'), path = require('node:path');
const { spawn } = require('node:child_process');
const h = process.env.WIDGET_FRAME_CHILD === '1' ? null : require('./visual-replies-support.cjs');
async function createFrameHost({ world, sessionId, widgets, htmlArtifactDocument }) {
  h.validateWorld(world);
  const source = require('electron'), dist = path.join(world, 'widget-electron-runtime');
  fs.cpSync(path.dirname(source), dist, { recursive: true, errorOnExist: true, force: false });
  const executable = path.join(dist, path.basename(source));
  if (h.digest(executable) !== h.digest(source)) throw Error('frame_electron_digest_mismatch');
  const main = path.join(world, 'widget-frame-main.cjs');
  fs.copyFileSync(__filename, main);
  const env = { ...h.childEnvironment(world), WIDGET_FRAME_CHILD: '1', WIDGET_FRAME_REPO: h.ROOT };
  delete env.PI_BIN;
  const child = spawn(executable, [main, '--user-data-dir=' + path.join(world, 'widget-frame-profile'), '--disable-background-networking'],
    { cwd: world, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const pending = new Map(), facts = { renderer: 'production-htmlArtifactDocument-in-normal-sandbox', exit: null, stderrBytes: 0,
    sourceSha256: h.digest(source), executableSha256: h.digest(executable), runResults: 0, telemetry: 0 };
  let serial = 0, current = null, polling = false, timer;
  child.stderr.on('data', data => { facts.stderrBytes += data.length; }); child.stdout.resume();
  const exited = new Promise(resolve => child.once('exit', (code, signal) => {
    facts.exit = { code, signal }; for (const waiter of pending.values()) waiter.reject(Error('frame_child_exited')); pending.clear(); resolve();
  }));
  child.on('message', message => {
    if (message.type === 'ready') facts.qualification = message.facts;
    const waiter = pending.get(message.id);
    if (waiter) { pending.delete(message.id); clearTimeout(waiter.timer); message.ok ? waiter.resolve(message.value) : waiter.reject(Error('frame_command_failed')); }
  });
  const call = (action, fields = {}) => new Promise((resolve, reject) => {
    if (facts.exit) { reject(Error('frame_child_exited')); return; }
    const id = ++serial, timeout = setTimeout(() => { pending.delete(id); reject(Error('frame_command_timeout')); }, 10000);
    pending.set(id, { resolve, reject, timer: timeout }); child.send({ id, action, ...fields });
  });
  const until = async fn => { const end = Date.now() + 15000; while (!await fn()) { if (facts.exit || Date.now() > end) throw Error('frame_ready_timeout'); await h.sleep(50); } };
  try { await until(() => facts.qualification); }
  catch (error) { if (!facts.exit) child.kill(); await Promise.race([exited, h.sleep(3000)]); throw error; }
  async function poll() {
    if (polling || !current || facts.exit) return;
    polling = true;
    try {
      const values = await call('drain');
      for (const value of values) {
        if (value.action === 'run-result') {
          widgets.runResult({ sessionId, reference: current.reference, instanceId: current.instanceId,
            requestId: value.requestId, result: value.result }); facts.runResults++;
        } else if (value.action === 'telemetry') {
          widgets.telemetry({ sessionId, reference: current.reference, errors: value.errors }); facts.telemetry++;
        }
      }
      const commands = widgets.sync({ sessionId, reference: current.reference, instanceId: current.instanceId });
      for (const command of commands) await call('deliver', { value: { schemaVersion: 1, type: 'widget', id: current.id,
        nonce: current.nonce, action: 'run', ...command } });
    } catch { facts.pollFailures = (facts.pollFailures || 0) + 1; }
    finally { polling = false; }
  }
  return {
    facts,
    capture(file) { return call('capture', { file }); },
    async mount(reference, html, state) {
      current = { reference, instanceId: 'real_frame_0000001', id: reference.id, nonce: require('node:crypto').randomBytes(16).toString('hex') };
      const origin = facts.qualification.origin;
      const doc = htmlArtifactDocument(html, { id: current.id, nonce: current.nonce, hostOrigin: origin,
        theme: { colorScheme: 'dark', values: {} },
        widget: { id: reference.widgetId, version: reference.widgetVersion, state, readOnly: false } });
      await call('mount', { doc, envelope: { id: current.id, nonce: current.nonce } });
      await until(async () => (await call('inspect')).ready);
      widgets.sync({ sessionId, reference, instanceId: current.instanceId });
      clearInterval(timer); timer = setInterval(() => { void poll(); }, 100);
      return call('inspect');
    },
    async close() {
      clearInterval(timer);
      if (!facts.exit) { try { await call('quit'); } catch {} await Promise.race([exited, h.sleep(3000)]); }
      if (!facts.exit) { child.kill(); await Promise.race([exited, h.sleep(3000)]); facts.forcedCleanup = true; }
      return facts;
    },
  };
}
async function childMain() {
  // This file is copied to TEMP before Electron loads it. Resolve production
  // sources from the explicit test-owned parent path, not installed Pi internals.
  const { app, BrowserWindow, session, ipcMain } = require('electron');
  const { createServer } = require('node:http');
  const repo = process.env.WIDGET_FRAME_REPO;
  const { createHtmlArtifactSecurity, configureHtmlArtifactBlink } = require(path.join(repo, 'electron/html-artifact-security.cjs'));
  configureHtmlArtifactBlink(app);
  app.enableSandbox(); let win, security, host;
  app.setPath('userData', path.join(process.cwd(), 'widget-frame-profile'));
  app.setPath('crashDumps', path.join(process.cwd(), 'widget-frame-crash'));
  const script = function () {
    window.fixtureEvents = []; window.fixtureEnvelope = null;
    window.addEventListener('message', event => {
      const frame = document.getElementById('fixture'), value = event.data, envelope = window.fixtureEnvelope;
      if (frame && envelope && event.source === frame.contentWindow && value?.id === envelope.id && value?.nonce === envelope.nonce
        && value?.type === 'widget' && ['run-result', 'telemetry'].includes(value.action)) window.fixtureEvents.push(value);
    });
  };
  await app.whenReady();
  host = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset="utf-8"><body><script>(' + script.toString() + ')()</script></body>'); });
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + host.address().port;
  security = createHtmlArtifactSecurity({ getWindow: () => win,
    origin, hasSwitch: name => app.commandLine.hasSwitch(name), getSwitchValue: name => app.commandLine.getSwitchValue(name) });
  security.installIpc(ipcMain); security.installSessionGuards(session.defaultSession);
  await security.prepareSessionNetwork(session.defaultSession);
  security.installRequestGuards(session.defaultSession, { token: 'synthetic-frame-token', tokenHeader: 'x-widget-frame-token', backendConnected: () => true });
  win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
    nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false, webviewTag: false, allowRunningInsecureContent: false,
    preload: path.join(repo, 'electron/preload.cjs') } });
  security.attachWebContents(win.webContents);
  await win.loadURL(origin);
  const prefs = win.webContents.getLastWebPreferences();
  const facts = { origin, electron: process.versions.electron, sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation,
    nodeIntegration: prefs.nodeIntegration, webSecurity: prefs.webSecurity, noSandbox: app.commandLine.hasSwitch('no-sandbox') };
  if (!facts.sandbox || !facts.contextIsolation || facts.nodeIntegration || !facts.webSecurity || facts.noSandbox) throw Error('unsafe_frame_environment');
  const evaluate = (fn, ...args) => win.webContents.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  process.on('message', async command => {
    try {
      let value;
      if (command.action === 'mount') {
        value = await evaluate(async (doc, envelope) => {
          document.getElementById('fixture')?.remove();
          const frame = document.createElement('iframe'); frame.id = 'fixture'; frame.name = 'pi-gui-html-artifact';
          frame.setAttribute('sandbox', ''); document.body.append(frame);
          const registered = await piGuiDesktop.htmlArtifacts.registerFrame({ name: 'pi-gui-html-artifact' });
          if (!registered?.ok) throw Error('frame_registration_failed');
          window.fixtureEnvelope = envelope; window.fixtureEvents = [];
          frame.sandbox = 'allow-scripts'; frame.srcdoc = doc; return { registered: true };
        }, command.doc, command.envelope);
      } else if (command.action === 'inspect') {
        const frame = win.webContents.mainFrame.framesInSubtree.find(frame => frame.name === 'pi-gui-html-artifact' && frame.url === 'about:srcdoc');
        value = frame ? await frame.executeJavaScript('({ready:!!window.pi,hasSvg:!!document.querySelector("svg"),state:window.pi?.state.get()})') : { ready: false };
      } else if (command.action === 'drain') value = await evaluate(() => window.fixtureEvents.splice(0));
      else if (command.action === 'capture') {
        const relative = path.relative(process.cwd(), command.file);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('capture_outside_temp');
        fs.writeFileSync(command.file, (await win.webContents.capturePage()).toPNG()); value = { captured: true };
      }
      else if (command.action === 'deliver') value = await evaluate(value => { document.getElementById('fixture').contentWindow.postMessage(value, '*'); return true; }, command.value);
      else if (command.action === 'quit') {
        process.send?.({ id: command.id, ok: true }); security.dispose(); win.destroy(); host.closeAllConnections(); host.close(() => app.exit(0)); return;
      }
      process.send?.({ id: command.id, ok: true, value });
    } catch { process.send?.({ id: command.id, ok: false }); }
  });
  process.send?.({ type: 'ready', facts });
}
if (process.env.WIDGET_FRAME_CHILD === '1' && process.versions.electron) childMain().catch(() => require('electron').app.exit(1));
else module.exports = { createFrameHost };

