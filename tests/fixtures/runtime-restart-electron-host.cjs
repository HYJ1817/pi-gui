'use strict';
// Offline composition root. Replace only the application bootstrap, workspace
// resolver and Pi RPC. Exercise the real session resources and disposal path.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, protocol, session } = require('electron');

const root = fs.realpathSync(process.cwd());
assert.match(path.basename(root), /^pi-runtime-restart-[a-zA-Z0-9]{6}$/);
for (const dir of [os.tmpdir(), process.env.HOME, process.env.PI_GUI_DATA, process.env.PI_CODING_AGENT_DIR]) {
  assert.equal(path.dirname(fs.realpathSync(dir)), root);
}
function directory(...parts) {
  const dir = path.join(...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const cwd = directory(root, 'workspace');
const sources = ['public/runtime-sessions.js', 'public/runtime-restart.js', 'public/ui/modal.js',
  'server/runtime-registry.js', 'server/runtime-restart-impact.js', 'server/runtime-routes.js',
  'server/session-runtime.js', 'server/managed-processes.js', 'extensions/pi-gui-process/runner-win.ps1'];
const report = { at: new Date().toISOString(), electron: process.versions.electron, windows: os.release(),
  sha256: Object.fromEntries(sources.map(file => [file, createHash('sha256').update(fs.readFileSync(path.resolve(__dirname, '../..', file))).digest('hex')])),
  calls: [], cases: [], blockedWeb: 0 };
const now = () => Math.round(performance.now());
async function until(check, label) {
  const deadline = now() + 25000;
  while (now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(40);
  }
  throw Error('timeout ' + label);
}

async function createBackend(publish) {
  const { createRuntimeRegistry } = await import('../../server/runtime-registry.js');
  const { createRuntimeRoutes } = await import('../../server/runtime-routes.js');
  const { createSessionRuntime } = await import('../../server/session-runtime.js');
  const workspace = { projectId: 'fixture', repoId: 'repo', workspaceId: 'worker', workspaceEpoch: 'one',
    cwd, root: cwd, branch: 'offline' };
  const validateWorkspace = w => {
    assert.equal(w.workspaceId, workspace.workspaceId);
    assert.equal(w.workspaceEpoch, workspace.workspaceEpoch);
  };
  // Same capability witness as tests/runtime-processes.cjs. Never launch a CLI.
  const pkg = directory(root, 'offline', 'node_modules', '@earendil-works', 'pi-coding-agent');
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-coding-agent', version: '1.0.4', bin: { pi: 'cli.cjs' },
  }));
  fs.writeFileSync(path.join(directory(pkg, 'dist/core/extensions'), 'types.d.ts'), 'getAllTools() registerTool<');
  const piBin = path.join(pkg, 'cli.cjs');
  fs.writeFileSync(piBin, "throw Error('unexpected CLI launch')");
  const sessionId = randomUUID(), timestamp = new Date().toISOString();
  const sessionDir = directory(process.env.PI_CODING_AGENT_DIR, 'sessions', 'fixture');
  const sessionFile = path.join(sessionDir, timestamp.replace(/[.:]/g, '-') + '_' + sessionId + '.jsonl');
  const header = { type: 'session', version: 3, id: sessionId, cwd, timestamp };
  fs.writeFileSync(sessionFile, JSON.stringify(header) + '\n');
  const dataDir = process.env.PI_GUI_DATA;
  const registry = createRuntimeRegistry({ dataDir, publish, validateWorkspace, resolveWorkspace: () => ({ ...workspace }),
    factory: async (context, emit) => {
      assert.equal(context.cwd, cwd);
      if (context.sessionId) assert.equal(context.sessionId, sessionId);
      const runtime = await createSessionRuntime({ context, emit, piBin, dataDir });
      return { ...runtime,
        start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
        getState: () => ({ state: 'ready', bridgeState: 'ready', bridgeRun: 1, piRunning: !runtime.cleanupConfirmed(), stop: null }),
        request: async cmd => {
          if (cmd.type === 'get_state') return { sessionId, sessionFile, isStreaming: false, isCompacting: false, pendingMessageCount: 0 };
          if (cmd.type === 'get_messages') return { messages: [] };
          throw Error('unexpected RPC');
        },
      };
    },
  });
  const routes = createRuntimeRoutes({ registry, validateWorkspace });
  const current = () => registry.snapshot().items[0];
  async function handle(request) {
    const body = request.method === 'POST' ? Buffer.from(await request.arrayBuffer()) : null;
    const req = Readable.from(body ? [body] : []);
    req.url = '/api/runtime-sessions'; req.method = request.method; req.headers = {};
    const data = body && JSON.parse(body);
    const call = { action: data?.action || 'snapshot', ms: now() };
    if (data?.action === 'process') call.process = data.args.action;
    if (data?.owner) {
      const owner = current()?.owner;
      call.current = !!owner && Object.keys(owner).every(key => owner[key] === data.owner[key]);
    }
    report.calls.push(call);
    let response;
    await routes.handle(req, {
      writeHead(status) { call.status = status; },
      end(content) {
        call.replyMs = now();
        response = new Response(content, { status: call.status, headers: { 'Content-Type': 'application/json' } });
      },
    });
    return response;
  }
  return { registry, current, handle, sessionId, async start() {
    await registry.start({ id: workspace.workspaceId, epoch: workspace.workspaceEpoch });
    await until(() => current()?.lifecycle === 'ready' && current().owner?.sessionId === sessionId, 'session binding');
    assert.equal(registry.historyTarget(current().conversationId).sessionLocator, sessionFile);
  } };
}

const driver = [
  'import { openRuntimeSessions } from "./runtime-sessions.js";',
  'import { observeRuntimeFrame, runtimeStore } from "./runtime-state.js";',
  'window.panel = { openRuntimeSessions, observeRuntimeFrame, runtimeStore, prompts: 0 };',
  // Count even a short-lived entry that could be missed by polling the DOM.
  'const layer = document.getElementById("confirmLayer");',
  'new MutationObserver(records => {',
  '  for (const record of records) if (record.oldValue !== null) panel.prompts++;',
  '}).observe(layer, { attributes: true, attributeOldValue: true, attributeFilter: ["hidden"] });',
].join('\n');
const assets = path.resolve(__dirname, '../../public');
const mime = { '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.woff2': 'font/woff2',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
function serve(request, backend) {
  const url = new URL(request.url);
  assert.equal(url.host, 'panel');
  if (url.pathname === '/api/runtime-sessions') return backend.handle(request);
  const file = path.resolve(assets, '.' + decodeURIComponent(url.pathname));
  if (!file.startsWith(assets + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return new Response(null, { status: 404 });
  }
  const content = url.pathname === '/app.js' ? driver : fs.readFileSync(file);
  return new Response(content, { headers: { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' } });
}

async function run(exercise) {
  for (const key of ['appData', 'userData', 'sessionData', 'logs']) app.setPath(key, directory(root, 'profile', key));
  app.disableHardwareAcceleration();
  app.enableSandbox();
  app.on('window-all-closed', () => {}); // Exit explicitly after the report and native helper have settled.
  protocol.registerSchemesAsPrivileged([{ scheme: 'restart-test', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
  await app.whenReady();
  const { closeNativeFiles } = await import('../../lib/secure-files.js');
  const isolated = session.fromPartition('restart-test');
  isolated.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, callback) => {
    report.blockedWeb++; callback({ cancel: true });
  });
  let win, frames = Promise.resolve(), delivering = false;
  const page = (fn, ...args) => win.webContents.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')');
  const shotDir = directory(root, 'evidence');
  async function capture(name) {
    await page(async () => {
      await document.fonts.ready;
      const animations = document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime < 1000);
      await Promise.allSettled(animations.map(a => a.finished));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const image = await win.webContents.capturePage();
    assert.ok(!image.isEmpty());
    fs.writeFileSync(path.join(shotDir, name + '.png'), image.toPNG());
  }
  const backend = await createBackend(frame => {
    if (!delivering || !['runtime_state', 'runtime_event', 'runtime_closed'].includes(frame.type)) return;
    frames = frames.then(() => page(event => panel.observeRuntimeFrame(event), frame));
  });
  isolated.protocol.handle('restart-test', req => serve(req, backend));
  try {
    await backend.start();
    win = new BrowserWindow({ show: false, skipTaskbar: true, width: 1120, height: 900, useContentSize: true,
      webPreferences: { session: isolated, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, backgroundThrottling: false, spellcheck: false } });
    await win.loadURL('restart-test://panel/index.html');
    report.sandboxed = app.getAppMetrics().find(m => m.pid === win.webContents.getOSProcessId())?.sandboxed;
    assert.equal(report.sandboxed, true);
    await page((project, selectedId) => panel.openRuntimeSessions(project, null, { selectedId }),
      { path: cwd, name: 'Fixture' }, backend.current().conversationId);
    delivering = true;
    await exercise({ ...backend, cwd, report, page, until, now, flush: () => frames, capture });
    await frames;
    assert.equal(report.blockedWeb, 0);
    assert.equal(win.isVisible(), false);
  } catch (error) {
    report.failure = error.code || error.name;
    throw error;
  } finally {
    delivering = false;
    try {
      await backend.registry.dispose();
      report.disposed = true;
    } finally {
      win?.destroy();
      isolated.protocol.unhandle('restart-test');
      try {
        await closeNativeFiles();
        report.passed = !report.failure && report.disposed === true;
      } finally {
        fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
      }
    }
  }
}
module.exports = { run };
