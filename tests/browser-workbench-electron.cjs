'use strict';
// Real native-view fixture. No Pi, model, user project or remote web requests.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawnSync, execFileSync } = require('node:child_process');
if (!process.versions.electron) {
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-t2b-native-'));
  const env = { ...process.env, T2B_WORLD: world, T2B_NODE: process.execPath }; delete env.ELECTRON_RUN_AS_NODE;
  const args = [__filename];
  if (process.argv.includes('--p2')) args.push('--p2');
  if (env.T2B_TEST_NO_SANDBOX === '1') args.push('--no-sandbox');
  const result = spawnSync(require('electron'), args, { env, stdio: 'inherit', windowsHide: true, timeout: 240000 });
  try { fs.rmSync(world, { recursive: true, force: true, maxRetries: 5 }); } catch {}
  process.exit(result.status ?? 1);
}
const { app, BrowserWindow, ipcMain, session, webContents } = require('electron');
const http = require('node:http'), assert = require('node:assert/strict');
const { createBrowserController, isBrowserWebContents } = require('../electron/browser-view.cjs');
const { createBrowserAgentHost } = require('../electron/browser-agent-host.cjs');
const { createRuntimeBrowserHost } = require('../electron/browser-runtime-host.cjs');
const { createBrowserProfiles } = require('../electron/browser-profiles.cjs');
const { createBrowserAccessStore } = require('../electron/browser-access-store.cjs');
const { createBrowserNetworkBoundary } = require('../electron/browser-network-boundary.cjs');
const ROOT = path.resolve(__dirname, '..');
const p2 = process.argv.includes('--p2');
const OUT = path.resolve(process.env.T2B_EVIDENCE_DIR || path.join(p2 ? process.env.T2B_WORLD : ROOT,
  p2 ? 'p2-evidence' : 'docs/evidence/t2-b-browser-workbench'));
let win, server, pageServer, browser, agent, runtimeHost, fixtureTerminal, fakePtyRecords = [], checks = 0;
const rows = [], shots = [], sleep = ms => new Promise(r => setTimeout(r, ms));
const check = (name, value) => { assert.ok(value, name); checks++; rows.push(name); console.log('PASS ' + name); };
const until = async (fn, name) => { for (let i = 0; i < 150; i++) { if (await fn()) return; await sleep(40); } throw Error('Timeout: ' + name); };
const scope = id => ({ backendInstance: 'fixture', runtimeId: id, runtimeGeneration: 'g', projectId: 'project', workspaceId: id, workspaceEpoch: 'e', conversationId: id, sessionId: id });
const fixtureModule = `
import {S} from '/state.js';
import {initRightPane} from '/right-pane.js';
import {configureSecondaryPane,registerSecondaryTool} from '/ui/secondary-surface.js';
import {attachBrowserPane} from '/browser-pane.js';
import {openSplitWorkbench} from '/ui/split-workbench.js';
import {createRuntimeSecondary} from '/runtime-secondary.js';
import {runtimeStore,seedRuntimeSnapshot} from '/runtime-state.js';
import {setGitConversationScope,gitConversationScope} from '/api.js';
import {openBrowserSettings} from '/browser-settings.js';
import {initSettingsSurface} from '/ui/settings-surface.js';
import {showRuntimeConversation} from '/ui/workspace-surface.js';
import {hydrateIcons} from '/ui/icons.js';
S.workspaceGeneration=1;S.switching=false;S.bridgeState='ready';
document.getElementById('projectSidebar').hidden=true;
const pane=initRightPane();
configureSecondaryPane(pane,{
  getScope:()=>gitConversationScope()||'classic',
  getIdentity:()=>JSON.stringify(runtimeStore.get(gitConversationScope())?.owner||null),
});
const browser=attachBrowserPane(pane,{openWorkbench:openSplitWorkbench});
const runtime=createRuntimeSecondary({pane});
registerSecondaryTool({id:'browser',views:['runtime-browser'],label:'浏览器',open:()=>runtime.openBrowser()});
hydrateIcons(document);
const settings=initSettingsSurface();
const settingsScope=id=>{const {repoId,...scope}=runtimeStore.get(id)?.owner || {};return id ? scope : null};
document.getElementById('navBrowser').onclick=()=>openBrowserSettings({
  present:(...args)=>settings.presentDetail('navBrowser',...args),
  project:'project',session:settingsScope(window.test.selected),
  getProjects:async()=>({items:[{worktreeProjectId:'project',name:'Fixture project'}]}),
});
const spec={transport:{index:async()=>({ok:true,workspace:{id:'fixture',generation:'1'},documents:[{id:'1'.repeat(32),path:'SPEC.md',bytes:10}]}),document:async()=>({ok:true,document:{id:'1'.repeat(32),path:'SPEC.md',content:'# Fixture specs'}})}};
window.test={pane,browser,runtime,store:runtimeStore,seedRuntimeSnapshot,setGitConversationScope,specs:()=>openSplitWorkbench({specsOptions:spec}),
  focus(id){this.selected=id;setGitConversationScope(id);showRuntimeConversation();runtime.focus(id);return {selected:this.selected,scope:gitConversationScope()}}};
window.fixtureReady=true;
`;
async function post(connection, route, body, header = 'X-Pi-Browser-Token') {
  return (await fetch(connection.url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', [header]: connection.token }, body: JSON.stringify(body) })).json();
}
async function main() {
  const world = process.env.T2B_WORLD;
  assert.ok(world && path.isAbsolute(world)); app.setPath('userData', path.join(world, 'user-data'));
  await app.whenReady(); fs.mkdirSync(OUT, { recursive: true });
  const project = path.join(world, 'project'); fs.mkdirSync(project);
  const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(world, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } });
  git('init', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(project, 'example.js'), 'const value = 1;\n'); git('add', '.'); git('commit', '-m', 'fixture');
  fs.writeFileSync(path.join(project, 'example.js'), 'const value = 2;\n');
  const worktreeB = path.join(world, 'worktree-b'); git('worktree', 'add', '-b', 'fixture/b', worktreeB);
  fs.writeFileSync(path.join(project, 'workspace.txt'), 'A'); fs.writeFileSync(path.join(worktreeB, 'workspace.txt'), 'B');
  const { createTerminal, TERMINAL_LIMITS } = await import('../server/terminal.js');
  fixtureTerminal = createTerminal({
    scopeForRequest: async req => req.headers?.['x-pi-gui-conversation'] === 'B'
      ? { root: worktreeB, scopeId: 'fixture-B', generation: 'fixture-B-1' }
      : null,
    enabled: true,
    limits: { ...TERMINAL_LIMITS, scopeSweepMs: 0 },
    platform: 'fixture',
    env: { PATH: 'fixture', PI_GUI_TOKEN: 'must-not-leak' },
    spawnPty: spawn => {
      const dataListeners = [], exitListeners = [];
      let exited = false;
      const pty = {
        pid: 720000 + fakePtyRecords.length,
        writes: [],
        resizes: [],
        killed: false,
        onData(listener) {
          dataListeners.push(listener);
          return { dispose() { const index = dataListeners.indexOf(listener); if (index >= 0) dataListeners.splice(index, 1); } };
        },
        onExit(listener) {
          exitListeners.push(listener);
          return { dispose() { const index = exitListeners.indexOf(listener); if (index >= 0) exitListeners.splice(index, 1); } };
        },
        write(data) { pty.writes.push(data); },
        resize(cols, rows) { pty.resizes.push([cols, rows]); },
        kill() {
          if (exited) return;
          pty.killed = true;
          queueMicrotask(() => pty.emitExit(0, null));
        },
        emitData(data) { for (const listener of [...dataListeners]) listener(data); },
        emitExit(code, signal = null) {
          if (exited) return;
          exited = true;
          for (const listener of [...exitListeners]) listener({ exitCode: code, signal });
        },
      };
      fakePtyRecords.push({ spawn: { ...spawn, env: { ...spawn.env } }, pty });
      return pty;
    },
    killPty: pty => pty.kill(),
  });
  pageServer = http.createServer((req, res) => {
    if (req.url === '/icon.png') {
      res.setHeader('Content-Type', 'image/png');
      return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2WsAAAAASUVORK5CYII=', 'base64'));
    }
    if (req.url === '/slow') { setTimeout(() => res.end('<h1>Slow page</h1>'), 1800); return; }
    if (req.url === '/login') res.setHeader('Set-Cookie', 'fixture_login=active; HttpOnly; Path=/; Max-Age=3600');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const workspace = req.url === '/B' ? fs.readFileSync(path.join(worktreeB, 'workspace.txt'), 'utf8') : fs.readFileSync(path.join(project, 'workspace.txt'), 'utf8');
    res.end(`<!doctype html><title>${req.url === '/two' ? 'Deployment notes and release status' : 'Local preview'}</title><link rel="icon" href="/icon.png"><style>body{font:16px sans-serif;padding:16px;background:#eef2ef;color:#24342a}input,button{font:inherit;max-width:90%}article{height:600px}</style><h1>Local preview ${req.url === '/two' ? 'Two' : 'One'}</h1><p>Temporary worktree ${workspace}</p><p>${req.headers.cookie?.includes('fixture_login=active') ? 'Login retained' : 'Signed out'}</p><input id="draft" aria-label="Preview draft"><button id="save" onclick="this.textContent='Saved'">Save</button><p><a href="/two">Second page</a></p><article>Browser content scrolls independently.</article>`);
  });
  await new Promise(r => pageServer.listen(0, '127.0.0.1', r));
  server = http.createServer((req, res) => {
    const requestUrl = new URL(req.url, 'http://localhost'), route = requestUrl.pathname;
    if (route === '/api/terminal' || route === '/api/terminal/status') {
      return fixtureTerminal.handle(req, res, requestUrl);
    }
    if (route.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json');
      const id = req.headers['x-pi-gui-conversation'] || 'classic';
      if (route === '/api/git/status') return res.end(JSON.stringify({ ok: true, isRepo: true, files: [{ path: `${id}-example.js`, status: 'M', additions: 1, deletions: 1 }] }));
      if (route === '/api/git/diff') return res.end(JSON.stringify({ ok: true, working: git('diff'), staged: '', binary: false, truncated: false }));
      return res.end(JSON.stringify({ ok: true }));
    }
    if (route === '/fixture.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(fixtureModule); }
    const file = path.resolve(ROOT, 'public', route === '/' ? 'index.html' : '.' + route);
    if (!file.startsWith(path.join(ROOT, 'public') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript'
      : file.endsWith('.woff2') ? 'font/woff2' : 'text/html; charset=utf-8');
    let data = fs.readFileSync(file); if (route === '/') data = data.toString().replace('src="/app.js"', 'src="/fixture.js"'); res.end(data);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`, page = `http://127.0.0.1:${pageServer.address().port}`;
  const terminalRequest = async (route, { method = 'GET', body } = {}) => {
    const response = await fetch(origin + route, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-pi-gui-conversation': 'B',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return response.json();
  };
  win = new BrowserWindow({ title: 'T2-B native verification', width: 1200, height: 850, useContentSize: true, show: true,
    webPreferences: { preload: path.join(ROOT, 'electron/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const applicationView = win.contentView;
  browser = createBrowserController({ origin, getWindow: () => win, ipcMain, isVisible: () => !runtimeHost || runtimeHost.isLegacyVisible() }); browser.register();
  agent = createBrowserAgentHost({ browser, origin, getWindow: () => win, ipcMain, extensionPath: path.join(ROOT, 'extensions/pi-gui-browser/index.js') }); await agent.start();
  const accessFile = path.join(world, 'browser-access.json');
  const profilesFile = path.join(world, 'browser-profiles.json');
  const profileStore = p2 ? createBrowserProfiles({file:profilesFile,sessionForPartition:id=>session.fromPartition(id)}) : null;
  const external = [];
  const boundary = p2 ? createBrowserNetworkBoundary(origin) : null;
  runtimeHost = createRuntimeBrowserHost({ origin, getWindow: () => win, ipcMain, onFocus: flag => browser.setOccluded(flag),
    access: p2 ? createBrowserAccessStore(accessFile) : undefined, profiles: profileStore, boundary, strictSender: p2,
    extensionPath: path.join(ROOT,'extensions/pi-gui-browser/index.js'),
    createController: options => createBrowserController({...options, openExternal: async url => {external.push(url);}}),
  }); await runtimeHost.start();
  await win.loadURL(origin); const read = code => win.webContents.executeJavaScript(code, true);
  await until(() => read('window.fixtureReady===true'), 'renderer ready');
  if (p2) {
    await require('./fixtures/browser-settings-electron-scenarios.cjs')({
      world, win, read, until, check, host:runtimeHost, scope, page, accessFile, profilesFile, profileStore, external, out:OUT,
    });
    console.log(`Browser settings P2 Electron: ${checks}/${checks}; ${OUT}`);
    return;
  }
  const native = () => win.contentView.children.find(v => v.webContents === browser.getWebContents());
  const visibleBrowsers = () => {
    const children = win.contentView.children;
    return children.slice(children.indexOf(applicationView) + 1).filter(view => isBrowserWebContents(view.webContents));
  };
  const boundsMatch = async () => {
    const r = await read(`(()=>{const r=document.getElementById('browserViewport')?.getBoundingClientRect();return r&&{x:r.x,y:r.y,width:r.width,height:r.height}})()`), v = native();
    if (!r || !v) return false; const b = v.getBounds(), z = win.webContents.getZoomFactor();
    return ['x', 'y', 'width', 'height'].every(k => Math.abs(b[k] - r[k] * z) <= 1);
  };
  const shot = async name => {
    await sleep(180);
    // Keep actual renderer and native-page captures separate; never composite them.
    fs.writeFileSync(path.join(OUT, name + '.png'), (await win.capturePage()).toPNG()); shots.push(name + '.png');
    const child = visibleBrowsers()[0];
    if (child) { fs.writeFileSync(path.join(OUT, name + '-native-page.png'), (await child.webContents.capturePage()).toPNG()); shots.push(name + '-native-page.png'); }
  };
  await read('test.browser.open()'); await until(() => browser.getWebContents(), 'native creation');
  await until(()=>read(`!document.querySelector('.browser-empty').hidden`),'blank guidance');
  check('app-owned empty page hides the native blank view', !native());
  await shot('00-browser-empty');
  await read(`document.querySelector('#browserAddress').value='file:///not-allowed';document.querySelector('#browserAddress').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))`);
  await until(()=>read(`!document.querySelector('#browserError').hidden`),'rejected empty URL');
  check('rejected navigation preserves empty guidance and native occlusion', !native()&&await read(`!document.querySelector('.browser-empty').hidden&&!document.querySelector('#browserError').hidden`));
  browser.navigate(page);
  await until(() => browser.getState().url === page + '/' && !browser.getState().loading, 'local page');
  await until(boundsMatch, 'single bounds'); check('single Browser has valid native viewport', true);
  await read("document.getElementById('browserAddress').blur()");
  await shot('01-browser-single');
  const wc = browser.getWebContents(), identity = wc.id;
  await wc.executeJavaScript("document.getElementById('draft').value='retained fixture draft'");
  await read('test.browser.openSplit()'); await until(boundsMatch, 'split bounds');
  await until(() => read("!!document.querySelector('.workbench-pane-browser')&&!!document.querySelector('.chg-main')"), 'Changes loaded');
  check('Browser and Changes simultaneously visible', await read("!!document.querySelector('.workbench-pane-browser')&&!!document.querySelector('.chg-main')"));
  check('single to split preserves native page and form', wc.id === identity && await wc.executeJavaScript("document.getElementById('draft').value==='retained fixture draft'"));
  await read("document.querySelector('.chg-main').click()"); await sleep(150);
  check('Diff expansion renders actual Git patch without replacing Browser', browser.getWebContents().id === identity && await read("!document.querySelector('.chg-diff').hidden&&document.querySelector('.chg-diff').textContent.includes('value = 2')"));
  const activation = await post(agent.bridge.connection(), '/session', { requestId: 't2b-session' });
  check('Agent Control starts disabled with a real isolated bridge session', activation.ok && agent.agent.status().enabled === false);
  await agent.agent.setEnabled(true);
  const snapshot = await agent.agent.execute({ requestId: 't2b-snapshot', action: 'snapshot', args: {} });
  const input = snapshot.elements?.find(e => e.role === 'textbox');
  const fill = await agent.agent.execute({ requestId: 't2b-fill', action: 'fill', args: { ref: input?.ref, text: 'Agent fixture draft' } });
  check('Agent Control fills local native page in split', fill.ok && await wc.executeJavaScript("document.getElementById('draft').value==='Agent fixture draft'"));
  await agent.agent.setEnabled(false);
  check('explicit disable rejects further Agent page actions', (await agent.agent.execute({ requestId: 't2b-disabled', action: 'snapshot', args: {} })).code === 'agent_control_disabled');
  const pageButton = await wc.executeJavaScript("(()=>{const r=document.getElementById('save').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
  wc.sendInputEvent({ type: 'mouseDown', ...pageButton, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', ...pageButton, button: 'left', clickCount: 1 });
  await until(() => wc.executeJavaScript("document.getElementById('save').textContent==='Saved'"), 'native page pointer click');
  check('actual native-page pointer remains interactive in split', true);
  for (const width of [1536, 1200, 900, 720]) {
    win.setContentSize(width, 850); await sleep(180); await until(boundsMatch, 'resize bounds ' + width);
    check(`${width}px native view matches visible viewport`, true);
    check(`${width}px no horizontal document overflow`, await read('document.documentElement.scrollWidth<=innerWidth+1'));
    await shot('02-browser-changes-' + width);
  }
  await read("document.querySelector('[data-workbench-tab=changes]').click()"); await until(() => !native(), 'fallback detach');
  check('Changes fallback really detaches native Browser', true); await shot('03-narrow-changes');
  await read("document.querySelector('[data-workbench-tab=browser]').click()"); await until(boundsMatch, 'fallback restore');
  check('Browser tab restores same native page', browser.getWebContents().id === identity);
  win.setContentSize(1200, 850); await sleep(150);
  const splitter = await read("(()=>{const r=document.querySelector('.workbench-splitter').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  const old = native().getBounds().height;
  win.webContents.sendInputEvent({ type: 'mouseDown', ...splitter, button: 'left', clickCount: 1 }); await sleep(80);
  check('native Browser detaches during actual pointer drag', !native());
  win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(splitter.x), y: Math.round(splitter.y - 60) });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(splitter.x), y: Math.round(splitter.y - 60), button: 'left', clickCount: 1 });
  await until(boundsMatch, 'drag restore'); check('pointer drag updates Browser bounds', native().getBounds().height !== old);
  for (let i = 0; i < 3; i++) {
    const point = await read("(()=>{const r=document.querySelector('.workbench-splitter').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
    win.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 }); await sleep(20);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y + (i % 2 ? -35 : 35) });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y + (i % 2 ? -35 : 35), button: 'left', clickCount: 1 });
    await until(boundsMatch, 'repeated drag');
  }
  check('repeated actual drags keep one correctly bounded native view', visibleBrowsers().length === 1);
  await read("document.querySelector('.workbench-splitter').focus()");
  const keyboardBefore = native().getBounds().height;
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
  await sleep(80); await until(boundsMatch, 'keyboard bounds');
  check('keyboard resizing updates native bounds and persists shared ratio', native().getBounds().height !== keyboardBefore && await read("Number.isFinite(JSON.parse(localStorage.getItem('pi-gui.workbench.split.v1')).ratio)"));
  await read("document.getElementById('modal').hidden=false"); await until(() => !native(), 'modal detach');
  check('modal excludes native Browser', true); await shot('04-modal-occlusion');
  await read("document.getElementById('modal').hidden=true"); await until(boundsMatch, 'modal restore');
  win.webContents.setZoomFactor(1.25); await sleep(200); await until(boundsMatch, 'zoom bounds');
  check('125 percent app zoom converts CSS to native DIP', true); await shot('05-zoom-125');
  win.webContents.setZoomFactor(1); win.setContentSize(1200, 420); await sleep(200);
  check('short window degrades to tabs', await read("document.querySelector('.workbench-split').classList.contains('is-fallback')"));
  await shot('06-short-window'); win.setContentSize(1200, 850); await sleep(150); await until(boundsMatch, 'height restore');
  browser.navigate(page + '/two'); await until(() => browser.getState().canGoBack && !browser.getState().loading, 'second page');
  browser.command('back'); await until(() => browser.getState().url === page + '/' && !browser.getState().loading, 'back');
  browser.command('forward'); await until(() => browser.getState().url === page + '/two' && !browser.getState().loading, 'forward');
  browser.command('reload'); await until(() => !browser.getState().loading, 'reload'); check('back forward and reload retain same native page', browser.getWebContents().id === identity);
  check('preview session is not GUI default session', wc.session !== session.defaultSession);
  for (let i = 0; i < 20; i++) { await read("document.getElementById('browserSplit').click()"); await read('test.browser.openSplit()'); }
  await until(boundsMatch, 'twenty transitions'); check('twenty layout switches retain exactly one native view', visibleBrowsers().length === 1 && browser.getWebContents().id === identity);
  await read('void test.specs()');
  await until(() => !native() && read("!!document.querySelector('#workbenchSpecsPane')"), 'Specs replaces the visible Browser surface');
  check('Specs opens while the inactive Browser keeps its native page', browser.getWebContents()?.id === identity);
  for (let i = 0; i < 20; i++) {
    await read('test.browser.openSplit()'); await until(()=>browser.getWebContents(),'reopen creates a view');
    await browser.navigate(page); await until(boundsMatch, 'reopen cycle');
    check(`native reopen cycle ${i + 1} has one view`, visibleBrowsers().length === 1);
    await read("document.getElementById('browserClose').click()");
    await until(() => browser.getWebContents() === null && visibleBrowsers().length === 0, 'native close cycle');
  }
  check('twenty real reopen and close cycles leave no native view', visibleBrowsers().length === 0);
  await until(() => webContents.getAllWebContents().every(wc => !isBrowserWebContents(wc)), 'closed native webContents released');
  check('twenty native close cycles leave no hidden browser webContents', true);
  const env = runtimeHost.environment(), connection = { url: env.PI_GUI_RUNTIME_BROWSER_URL, token: env.PI_GUI_RUNTIME_BROWSER_TOKEN };
  for (const id of ['A', 'B']) await post(connection, '/action', { action: 'allocate', scope: scope(id) }, 'X-Pi-Runtime-Browser-Token');
  await read(`test.store.seed({backendInstance:'fixture',items:${JSON.stringify(['A', 'B'].map(id => ({ conversationId: id, owner: { ...scope(id), repoId: 'r' }, lifecycle: 'ready', activity: 'idle', workspace: { branch: id } })))}})`);
  for (const id of ['A', 'B', 'A']) {
    await post(connection, '/action', { action: 'focus', scope: scope(id) }, 'X-Pi-Runtime-Browser-Token');
    await read(`test.setGitConversationScope('${id}');test.runtime.focus('${id}');test.runtime.openBrowserSplit()`);
    const record = [...runtimeHost.records.values()].find(r => r.scope.conversationId === id);
    await until(() => record.tabs.getTab(), 'runtime tab ' + id);
    record.tabs.getTab().controller.navigate(page + '/' + id);
    await until(() => visibleBrowsers().some(v => v.webContents === record.tabs.getTab()?.controller.getWebContents()), 'runtime native ' + id);
    await until(() => !record.tabs.getTab().controller.getState().loading, 'runtime page loaded ' + id);
    check(`focused ${id} displays its real temporary Worktree page`, await record.tabs.getTab()?.controller.getWebContents().executeJavaScript(`document.body.textContent.includes('Temporary worktree ${id}')`));
    check(`focused ${id} has only its own native view`, visibleBrowsers().length === 1 &&
      visibleBrowsers()[0].webContents === record.tabs.getTab()?.controller.getWebContents());
    check(`focused ${id} Changes is scoped`, await read(`document.querySelector('.chg-path').textContent.startsWith('${id}-')`));
    await shot('07-focused-' + id);
  }
  const records = [...runtimeHost.records.values()];
  check('runtime A and B have distinct nondefault sessions', records[0].tabs.getTab()?.controller.getWebContents().session !== records[1].tabs.getTab().controller.getWebContents().session && records.every(r => r.tabs.getTab()?.controller.getWebContents().session !== session.defaultSession));
  const recordA = records.find(r => r.scope.conversationId === 'A');
  const backgroundRecord = records.find(r => r.scope.conversationId === 'B');
  const backgroundWc = backgroundRecord.tabs.getTab().controller.getWebContents();
  const backgroundView = win.contentView.children.find(view => view.webContents === backgroundWc);
  check('background Runtime remains attached for background Agent work', Boolean(backgroundView) && win.contentView.children.indexOf(backgroundView) < win.contentView.children.indexOf(applicationView));
  check('attached parked Runtime view is natively invisible', backgroundView?.getVisible() === false);
  const nativeIdentities = new Map([
    ['A', recordA.tabs.getTab().controller.getWebContents().id],
    ['B', backgroundWc.id],
  ]);
  for (let i = 0; i < 12; i++) {
    const id = i % 2 ? 'A' : 'B';
    await post(connection, '/action', { action: 'focus', scope: scope(id) }, 'X-Pi-Runtime-Browser-Token');
    await read(`test.focus('${id}');test.runtime.openBrowser();true`);
    const target = (id === 'A' ? recordA : backgroundRecord).tabs.getTab().controller.getWebContents();
    await until(() => visibleBrowsers().length === 1 && visibleBrowsers()[0].webContents === target &&
      visibleBrowsers()[0].getVisible() === true, 'rapid Runtime switch ' + i + ' ' + id);
  }
  check('rapid A/B focus switching leaves exactly one visible owning view',
    visibleBrowsers().length === 1 && visibleBrowsers()[0].webContents === recordA.tabs.getTab().controller.getWebContents() &&
    backgroundView.getVisible() === false);
  check('rapid A/B switching retains each Runtime WebContents identity',
    recordA.tabs.getTab().controller.getWebContents().id === nativeIdentities.get('A') &&
    backgroundWc.id === nativeIdentities.get('B') && !backgroundWc.isDestroyed());
  const terminalStatus = await terminalRequest('/api/terminal/status');
  const terminalStarted = await terminalRequest('/api/terminal', { method: 'POST', body: { action: 'start', cols: 100, rows: 30 } });
  const terminalPtyRecord = fakePtyRecords.at(-1);
  const terminalIdentity = {
    id: terminalStarted.session?.id,
    createdAt: terminalStarted.session?.createdAt,
    pty: terminalPtyRecord?.pty,
  };
  const terminalStartedSecond = await terminalRequest('/api/terminal', {
    method: 'POST',
    body: { action: 'create', cols: 96, rows: 28 },
  });
  const secondTerminalPtyRecord = fakePtyRecords.at(-1);
  const secondTerminalIdentity = {
    id: terminalStartedSecond.session?.id,
    createdAt: terminalStartedSecond.session?.createdAt,
    pty: secondTerminalPtyRecord?.pty,
  };
  await terminalRequest('/api/terminal', { method: 'POST',
    body: { action: 'input', id: terminalIdentity.id, data: 'terminal before hide\r' } });
  terminalPtyRecord.pty.emitData('terminal output before hide\r\n');
  await terminalRequest('/api/terminal', { method: 'POST',
    body: { action: 'input', id: secondTerminalIdentity.id, data: 'terminal two before hide\r' } });
  secondTerminalPtyRecord.pty.emitData('terminal two output before hide\r\n');
  const terminalBefore = await terminalRequest('/api/terminal?' + new URLSearchParams({ id: terminalIdentity.id, since: '0' }));
  const secondTerminalBefore = await terminalRequest('/api/terminal?' + new URLSearchParams({ id: secondTerminalIdentity.id, since: '0' }));
  check('fixture composes production Terminal over scope B with an injected PTY',
    terminalStatus.pty === true && terminalStarted.ok === true && terminalStarted.session?.state === 'running' &&
    terminalIdentity.id && Number.isFinite(terminalIdentity.createdAt) && terminalPtyRecord.pty &&
    terminalPtyRecord.spawn.cwd.replace(/\\/g, '/') === worktreeB.replace(/\\/g, '/'));
  check('Terminal starts with real session identity, cursor and exact PTY write',
    terminalBefore.ok === true && terminalBefore.text === 'terminal output before hide\r\n' &&
    Number.isSafeInteger(terminalBefore.cursor) && terminalBefore.cursor > 0 &&
    JSON.stringify(terminalPtyRecord.pty.writes) === JSON.stringify(['terminal before hide\r']));
  check('two Terminal sessions coexist with independent identity and PTY output',
    terminalStartedSecond.ok === true && secondTerminalIdentity.id !== terminalIdentity.id &&
    secondTerminalIdentity.createdAt !== terminalIdentity.createdAt &&
    secondTerminalIdentity.pty !== terminalIdentity.pty &&
    secondTerminalBefore.ok === true && secondTerminalBefore.text === 'terminal two output before hide\r\n' &&
    JSON.stringify(secondTerminalPtyRecord.pty.writes) === JSON.stringify(['terminal two before hide\r']));
  const closingPage = records[0].tabs.getTab()?.controller.getWebContents();
  await post(connection, '/action', { action: 'dispose', scope: scope('A') }, 'X-Pi-Runtime-Browser-Token');
  check('session close destroys its native page', records[0].tabs.getTab()?.controller.getWebContents() == null);
  await until(() => closingPage.isDestroyed(), 'session native page destroyed');
  check('disposed session has no live hidden webContents', true);
  await read('test.pane.close()'); await until(() => visibleBrowsers().length === 0, 'workbench detach');
  check('closing workbench leaves no displayed native views', visibleBrowsers().length === 0);
  check('closing workbench keeps the same Browser identity attached and invisible',
    backgroundRecord.tabs.getTab()?.controller.getWebContents() === backgroundWc &&
    win.contentView.children.includes(backgroundView) && backgroundView.getVisible() === false);
  backgroundRecord.tabs.setEnabled(true);
  backgroundRecord.tabs.setControl(backgroundRecord.tabs.getTab().id, 'agent');
  const hiddenSnapshot = await backgroundRecord.tabs.execute({ action: 'snapshot', args: { tabId: backgroundRecord.tabs.getTab().id } });
  const hiddenInput = hiddenSnapshot.elements?.find(element => element.role === 'textbox');
  const hiddenFill = await backgroundRecord.tabs.execute({ action: 'fill',
    args: { tabId: backgroundRecord.tabs.getTab().id, ref: hiddenInput?.ref, text: 'hidden Agent fixture draft' } });
  check('background Agent snapshot and fill work while parked native view is invisible',
    hiddenSnapshot.ok && hiddenFill.ok && await backgroundWc.executeJavaScript("document.getElementById('draft').value==='hidden Agent fixture draft'"));
  await shot('08-hidden-agent-work');
  fs.writeFileSync(path.join(OUT, '08-hidden-agent-work-native-page.png'), (await backgroundWc.capturePage()).toPNG());
  shots.push('08-hidden-agent-work-native-page.png');
  await backgroundWc.executeJavaScript(`
    window.__runtimeNativeInputProbe=[];
    document.getElementById('save').textContent='Save';
    document.getElementById('save').addEventListener('click', event => {
      window.__runtimeNativeInputProbe.push({ trusted:event.isTrusted, control:window.__runtimeNativeInputProbe.length });
    });
  `);
  const hiddenButton = await backgroundWc.executeJavaScript("(()=>{const r=document.getElementById('save').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
  backgroundWc.sendInputEvent({ type: 'mouseDown', ...hiddenButton, button: 'left', clickCount: 1 });
  backgroundWc.sendInputEvent({ type: 'mouseUp', ...hiddenButton, button: 'left', clickCount: 1 });
  await backgroundWc.executeJavaScript('true');
  await sleep(80);
  check('native input to a detached Runtime view cannot revoke Agent control',
    backgroundRecord.tabs.getTab().control === 'agent');
  await post(connection, '/action', { action: 'focus', scope: scope('B') }, 'X-Pi-Runtime-Browser-Token');
  const rendererBFocus = await read("(()=>{try{return {ok:true,...test.focus('B')}}catch(error){return {ok:false,error:String(error),stack:error.stack}}})()");
  check('restore presents the renderer B owner after the real A to B transition',
    rendererBFocus.ok && rendererBFocus.selected === 'B' && rendererBFocus.scope === 'B');
  await read('test.runtime.openBrowser();true');
  let restored = false;
  for (let i = 0; i < 150; i++) {
    restored = backgroundView.getVisible() === true && visibleBrowsers().includes(backgroundView);
    if (restored) break;
    await sleep(40);
  }
  if (!restored) {
    throw Error('runtime display restore: ' + JSON.stringify({
      visible: backgroundView.getVisible(), destroyed: backgroundWc.isDestroyed(),
      childIndex: win.contentView.children.indexOf(backgroundView),
      applicationIndex: win.contentView.children.indexOf(applicationView),
      bounds: backgroundView.getBounds(), paneOpen: await read('test.pane.isOpen()'),
      surface: await read('test.pane.surface()'), hidden: await read("Boolean(document.querySelector('.browser-surface')?.closest('[hidden]'))"),
      runtime: backgroundRecord.tabs.status(), snapshot: backgroundRecord.tabs.snapshot(),
    }));
  }
  check('reopening panel reveals the same Browser identity and retained form',
    backgroundRecord.tabs.getTab()?.controller.getWebContents() === backgroundWc &&
    await backgroundWc.executeJavaScript("document.getElementById('draft').value==='hidden Agent fixture draft'"));
  const terminalList = await terminalRequest('/api/terminal', { method: 'POST', body: { action: 'list' } });
  const terminalAfterReopen = await terminalRequest('/api/terminal?' + new URLSearchParams({ id: terminalIdentity.id, since: '0' }));
  const terminalTail = await terminalRequest('/api/terminal?' + new URLSearchParams({ id: terminalIdentity.id, since: String(terminalBefore.cursor) }));
  const secondTerminalAfterReopen = await terminalRequest('/api/terminal?' + new URLSearchParams({ id: secondTerminalIdentity.id, since: '0' }));
  const listedTerminal = terminalList.sessions?.find(session => session.id === terminalIdentity.id);
  const listedSecondTerminal = terminalList.sessions?.find(session => session.id === secondTerminalIdentity.id);
  check('Browser hide and reopen preserve Terminal session ID and creation identity',
    listedTerminal?.id === terminalIdentity.id && listedTerminal.createdAt === terminalIdentity.createdAt &&
    listedTerminal.state === 'running');
  check('Browser hide and reopen preserve both coexisting Terminal sessions and PTYs',
    listedSecondTerminal?.id === secondTerminalIdentity.id &&
    listedSecondTerminal.createdAt === secondTerminalIdentity.createdAt &&
    listedSecondTerminal.state === 'running' &&
    secondTerminalPtyRecord.pty === secondTerminalIdentity.pty &&
    !secondTerminalPtyRecord.pty.killed &&
    secondTerminalAfterReopen.ok === true &&
    secondTerminalAfterReopen.text === secondTerminalBefore.text);
  check('Browser visibility changes neither replay nor erase Terminal output',
    terminalAfterReopen.ok === true && terminalAfterReopen.text === terminalBefore.text &&
    terminalTail.ok === true && terminalTail.text === '' && terminalTail.cursor === terminalBefore.cursor);
  await backgroundWc.executeJavaScript("document.getElementById('save').textContent='Save';window.__runtimeNativeInputProbe=[]");
  const visibleButton = await backgroundWc.executeJavaScript("(()=>{const r=document.getElementById('save').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
  backgroundWc.sendInputEvent({ type: 'mouseDown', ...visibleButton, button: 'left', clickCount: 1 });
  backgroundWc.sendInputEvent({ type: 'mouseUp', ...visibleButton, button: 'left', clickCount: 1 });
  await until(() => backgroundWc.executeJavaScript(
    "document.getElementById('save').textContent==='Saved'&&window.__runtimeNativeInputProbe.length===1"), 'visible native input');
  check('revealed native input reaches the page as trusted and takes control',
    await backgroundWc.executeJavaScript('window.__runtimeNativeInputProbe[0]?.trusted===true') &&
    backgroundRecord.tabs.getTab().control === 'user');
  const terminalAfterInput = await terminalRequest('/api/terminal', {
    method: 'POST',
    body: { action: 'input', id: terminalIdentity.id, data: 'terminal after browser reopen\r' },
  });
  check('Terminal input after Browser reopen reaches the exact original PTY',
    terminalAfterInput.ok === true && terminalPtyRecord.pty === terminalIdentity.pty &&
    JSON.stringify(terminalPtyRecord.pty.writes) === JSON.stringify([
      'terminal before hide\r',
      'terminal after browser reopen\r',
    ]));
  await read('test.pane.close()'); await until(() => backgroundView.getVisible() === false, 'runtime display hide');
  check('second panel hide keeps the same attached invisible Browser identity',
    backgroundRecord.tabs.getTab()?.controller.getWebContents() === backgroundWc &&
    win.contentView.children.includes(backgroundView));
  const terminalAfterSecondHide = await terminalRequest('/api/terminal', { method: 'POST', body: { action: 'list' } });
  check('second Browser hide leaves the same workspace PTY alive',
    terminalAfterSecondHide.sessions?.some(session => session.id === terminalIdentity.id &&
      session.createdAt === terminalIdentity.createdAt && session.state === 'running') &&
    terminalPtyRecord.pty.killed === false);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ checks, failed: 0, rows, shots, electron: process.versions.electron,
    sandboxQualification: process.env.T2B_TEST_NO_SANDBOX === '1' || app.commandLine.hasSwitch('no-sandbox')
      ? 'not verified: isolated fixture uses --no-sandbox'
      : 'normal startup',
    fixture: 'production modules/CSS/preload/native controllers; temporary Git fixture, HTTP status adapter, two real runtime Browser scopes; no real Pi or model' }, null, 2));
  console.log(`Browser workbench Electron: ${checks}/${checks}; ${OUT}`);
}
main().then(() => cleanup(0), async error => { console.error(error.stack); try { fs.writeFileSync(path.join(OUT, 'failure.json'), JSON.stringify({ checks, error: error.message, rows }, null, 2)); } catch {} await cleanup(1); });
async function cleanup(code) {
  try { await fixtureTerminal?.dispose(); } catch {}
  try { await runtimeHost?.stop(); await agent?.stop(); browser?.destroy(); win?.destroy(); } catch {}
  try { server?.closeAllConnections(); server?.close(); pageServer?.closeAllConnections(); pageServer?.close(); } catch {}
  app.exit(code);
}
