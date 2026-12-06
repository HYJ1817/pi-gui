'use strict';

/* Real Chrome renderer pass for the production settings pages.
 * Desktop bridge and system API responses are local fixtures; the HTML shell,
 * modules, theme tokens and stylesheets are read unchanged from `public/`. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const arg = (name, fallback = '') => process.argv.findLast(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) || fallback;
const ROOT = path.resolve(arg('public-root', path.join(__dirname, '../public')));
const BASELINE_BEFORE = process.argv.includes('--baseline-before');
const REQUIRE_CUSTOM_PICKER = process.argv.includes('--require-custom-picker');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-settings-renderer-'));
const evidence = path.resolve(arg('evidence', path.join(world, 'evidence')));
const profile = path.join(world, 'chrome-profile');
fs.mkdirSync(evidence, { recursive: true });

const browserState = {
  global: false,
  project: null,
  session: null,
  preferences: {
    autoShowAgent: false,
    linkTarget: 'system',
    livePreviewAutoShow: false,
    livePreviewDefaultExpanded: true,
    livePreviewSize: 'medium',
    livePreviewRetainLastFrame: true,
    livePreviewReopen: 'next-task',
  },
  profiles: [
    { id: 'default', name: '默认 Profile', inUse: false },
    { id: 'visual-team', name: '团队测试', inUse: false },
    { id: 'visual-temporary', name: '临时会话', temporary: true, inUse: true },
  ],
  defaultProfileId: 'default',
};

const systemSnapshot = () => ({
  persistence: 'saved',
  effective: { keepAwake: false, preventDisplaySleep: false, closeBehavior: 'tray' },
  capabilities: { power: true, tray: true, network: true, cache: true },
  network: {
    settings: { mode: 'system', proxy: '', bypass: '', relaxed: false },
    effective: {
      electron: { mode: 'system' },
      backendStartup: { mode: 'system' },
      pi: { note: 'Pi 请求线路由当前 Agent 环境决定。' },
    },
    persistence: 'saved', restartRequired: false, error: '',
  },
  storage: {
    dataDirectory: 'C:\\Temp\\pi-gui-visual-data', source: 'managed', canMigrate: true,
    piAgentDirectory: 'C:\\Temp\\pi-gui-visual-agent', piAgentSource: 'resolver-default',
  },
  browserDirectory: 'C:\\Temp\\pi-gui-visual-browser',
  error: '',
});

const diagnostics = {
  system: { os: 'Windows', release: '11', arch: 'x64', node: '24.22.0' },
  bridge: { piRunning: true, bridgeRun: 7 },
  project: { selected: true },
  checks: [
    { id: 'data-readable', ok: true }, { id: 'data-writable', ok: true },
    { id: 'project-readable', ok: true }, { id: 'project-writable', ok: true },
    { id: 'pi-running', ok: true },
  ],
};

const bootstrap = String.raw`
import { openWorkSurface } from '/ui/workspace-surface.js';
import { hydrateIcons } from '/ui/icons.js';
import { openBrowserSettings } from '/browser-settings.js';
import { openSystemSettings } from '/system-settings.js';

const scope = { sessionId: 'visual-session', conversationId: 'visual-conversation' };
let savedNetwork = { mode: 'system', proxy: '', bypass: '', relaxed: false };
const cacheFixtures = {
  ready: { ok: true, scope: 'system-cache-p2', status: 'ready', bytes: 3072, diskBytes: 2048, memoryBytes: 1024, ticket: 'visual-ready', buckets: [
    { id: 'default-session-http-cache', status: 'ready', bytes: 1536, cacheBytes: 1536 },
    { id: 'default-session-code-cache', status: 'ready', bytes: 512, cacheBytes: 512 },
    { id: 'browser-memory-http-cache', status: 'ready', bytes: 512, cacheBytes: 512 },
    { id: 'runtime-memory-http-cache', status: 'ready', bytes: 512, cacheBytes: 512 },
  ] },
  'all-unknown-failed': { ok: false, scope: 'system-cache-p2', status: 'unknown', bytes: null, diskBytes: null, memoryBytes: null,
    error: '无法安全读取或清理缓存，请稍后重试。', buckets: [
      { id: 'default-session-http-cache', status: 'unknown', bytes: null, cacheBytes: null },
      { id: 'default-session-code-cache', status: 'unknown', bytes: null, cacheBytes: null },
      { id: 'browser-memory-http-cache', status: 'unknown', bytes: null, cacheBytes: null },
      { id: 'runtime-memory-http-cache', status: 'unknown', bytes: null, cacheBytes: null },
    ] },
  'partial-known': { ok: false, scope: 'system-cache-p2', status: 'unknown', bytes: null, diskBytes: null, memoryBytes: null,
    error: '无法安全读取或清理缓存，请稍后重试。', buckets: [
      { id: 'default-session-http-cache', status: 'ready', bytes: 4096, cacheBytes: 4096 },
      { id: 'default-session-code-cache', status: 'unknown', bytes: null, cacheBytes: null },
      { id: 'browser-memory-http-cache', status: 'empty', bytes: 0, cacheBytes: 0 },
      { id: 'runtime-memory-http-cache', status: 'unknown', bytes: null, cacheBytes: null },
    ] },
  'confirmed-zero': { ok: true, scope: 'system-cache-p2', status: 'empty', bytes: 0, diskBytes: 0, memoryBytes: 0, ticket: 'visual-empty', buckets: [
    { id: 'default-session-http-cache', status: 'empty', bytes: 0, cacheBytes: 0 },
    { id: 'default-session-code-cache', status: 'empty', bytes: 0, cacheBytes: 0 },
    { id: 'browser-memory-http-cache', status: 'empty', bytes: 0, cacheBytes: 0 },
    { id: 'runtime-memory-http-cache', status: 'empty', bytes: 0, cacheBytes: 0 },
  ] },
};
window.__cacheState = 'ready';
const listeners = { agent: new Set(), profiles: new Set(), preferences: new Set() };
window.piGuiDesktop = {
  runtimeBrowser: {
    async access(_session, projectId) { return { ok: true, available: true, projectId, global: window.__browserState.global, project: window.__browserState.project }; },
    async setAccess(_session, level, value) {
      if (level === 'session') { window.__browserState.session = value; return { ok: true, access: { effective: Boolean(value), session: value } }; }
      if (level === 'global') window.__browserState.global = Boolean(value);
      else window.__browserState.project = value;
      return { ok: true, available: true, global: window.__browserState.global, project: window.__browserState.project };
    },
    async status() { return { ok: true, available: true, access: { effective: false, session: null } }; },
    onAgentState(fn) { listeners.agent.add(fn); queueMicrotask(() => fn({ scope, state: { available: true, access: { effective: false, session: null } } })); return () => listeners.agent.delete(fn); },
    async preferences(request) {
      if (!request) return { ok: true, ...window.__browserState.preferences };
      window.__browserState.preferences[request.key] = request.value;
      const result = { ok: true, ...window.__browserState.preferences };
      for (const fn of listeners.preferences) fn(result);
      return result;
    },
    onPreferences(fn) { listeners.preferences.add(fn); return () => listeners.preferences.delete(fn); },
    async profile(request) {
      if (request.action === 'list') return { ok: true, value: { available: true, profiles: window.__browserState.profiles, defaultProfileId: window.__browserState.defaultProfileId } };
      if (request.action === 'create') window.__browserState.profiles.push({ id: 'visual-created', name: request.name, temporary: request.temporary });
      if (request.action === 'rename') window.__browserState.profiles.find(item => item.id === request.id).name = request.name;
      if (request.action === 'selectDefault') window.__browserState.defaultProfileId = request.id;
      const value = { available: true, profiles: window.__browserState.profiles, defaultProfileId: window.__browserState.defaultProfileId };
      for (const fn of listeners.profiles) fn(value);
      return { ok: true, value };
    },
    onProfiles(fn) { listeners.profiles.add(fn); return () => listeners.profiles.delete(fn); },
  },
  systemSettings: {
    async state() { return { ok: true, snapshot: window.__systemSnapshot() }; },
    async set(key, value) { const snapshot = window.__systemSnapshot(); snapshot.effective[key] = value; return { ok: true, snapshot }; },
    async quit() { return { ok: true }; },
    async saveNetwork(value) { savedNetwork = value; const snapshot = window.__systemSnapshot(); snapshot.network.settings = value; snapshot.network.restartRequired = value.mode !== 'system'; return { ok: true, snapshot }; },
    async testNetwork() { return { ok: true, code: 'connected', durationMs: 18 }; },
    async pickDataDirectory() { return { ok: false, code: 'cancelled' }; },
    async migrateData() { return { ok: false }; },
    async measureCache() {
      const fixture = cacheFixtures[window.__cacheState];
      if (!fixture) throw new Error('unknown visual cache state');
      return JSON.parse(JSON.stringify(fixture));
    },
    async clearCache() { return { ok: true, status: 'cleared', bytes: 0, diskBytes: 0, memoryBytes: 0 }; },
  },
};
window.__browserState = ${JSON.stringify(browserState)};
window.__systemSnapshot = ${systemSnapshot.toString()};
window.__diagnostics = ${JSON.stringify(diagnostics)};
window.__savedNetwork = () => savedNetwork;
window.__listeners = listeners;
hydrateIcons(document);

function showSettingsPage(kind) {
  const instance = openWorkSurface('settings', host => {
    host.classList.add('settings-detail');
    const card = document.createElement('section');
    card.className = 'modal-card settings-detail-card';
    card.setAttribute('role', 'region'); card.tabIndex = -1;
    host.append(card);
    const present = (build, dispose, options = {}) => {
      card.className = 'modal-card settings-detail-card' + (options.className ? ' ' + options.className : '');
      build(card, () => showSettingsPage(kind));
      return { isCurrent: () => true, dispose: dispose || (() => {}) };
    };
    if (kind === 'system') {
      openSystemSettings({ present, fetchStorage: async () => ({ ok: true, storage: { dataDirectory: 'C:\\Temp\\pi-gui-visual-data', source: 'managed', piAgentDirectory: 'C:\\Temp\\pi-gui-visual-agent', piAgentSource: 'resolver-default' } }),
        readDiagnostics: async () => ({ ok: true, diagnostics: window.__diagnostics }) });
    } else {
      openBrowserSettings({ present, project: 'visual-project', session: scope, getProjects: async () => ({ items: [{ worktreeProjectId: 'visual-project', name: 'Renderer fixture project', path: 'C:\\Temp\\pi-gui-visual-project' }] }) });
    }
  });
  document.querySelector('#nav' + (kind === 'system' ? 'System' : 'Browser'))?.setAttribute('aria-current', 'page');
  return instance;
}
window.showSettingsPage = showSettingsPage;
window.showSettingsPage(new URL(location.href).searchParams.get('page') || 'system');
window.__settingsVisualReady = true;
`;

function mediaType(file) {
  return ({ '.css': 'text/css', '.js': 'text/javascript', '.html': 'text/html', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' })[path.extname(file)] || 'application/octet-stream';
}

async function run() {
  assert.ok(fs.existsSync(CHROME), `Chrome not found: ${CHROME}`);
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    if (pathname === '/') {
      let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
      const entry = '<script type="module" src="/app.js"></script>';
      assert.ok(html.includes(entry), 'index.html must retain its application module entry');
      html = html.replace(entry, `<script type="module">${bootstrap}</script>`);
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(html); return;
    }
    const file = path.resolve(ROOT, '.' + pathname);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404); response.end(); return;
    }
    response.writeHead(200, { 'Content-Type': mediaType(file), 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--disable-component-update', '--disable-background-networking', '--disable-default-apps',
    '--metrics-recording-only', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${profile}`, origin],
  { stdio: 'ignore', windowsHide: true });
  let ws;
  try {
    const activePort = path.join(profile, 'DevToolsActivePort');
    let port = 0;
    for (let attempt = 0; attempt < 80 && !port; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      try { port = Number(fs.readFileSync(activePort, 'utf8').split(/\r?\n/)[0]); } catch {}
    }
    assert.ok(port > 0, 'Chrome must expose its temporary DevTools port');
    let pages;
    for (let attempt = 0; attempt < 40; attempt++) {
      try { pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (pages.some(page => page.type === 'page')) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const target = pages?.find(page => page.type === 'page');
    assert.ok(target, 'Chrome must expose a real page target');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    let sequence = 0;
    const pending = new Map();
    const pageErrors = [];
    ws.addEventListener('message', event => {
      const data = JSON.parse(event.data);
      if (data.method === 'Runtime.exceptionThrown') pageErrors.push(data.params.exceptionDetails?.text || 'renderer exception');
      if (data.id && pending.has(data.id)) { const resolve = pending.get(data.id); pending.delete(data.id); resolve(data); }
    });
    const send = (method, params = {}) => new Promise(resolve => { const id = ++sequence; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async expression => {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.result?.exceptionDetails) throw new Error(result.result.exceptionDetails.text || method);
      return result.result?.result?.value;
    };
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.navigate', { url: origin });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate('window.__settingsVisualReady === true').catch(() => false)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(await evaluate('window.__settingsVisualReady === true'), true, 'production settings renderer must mount');
    await new Promise(resolve => setTimeout(resolve, 250));

    const shots = [];
    const setViewport = async (width, height) => {
      const result = await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      assert.ok(!result.error, `Chrome rejected viewport ${width}x${height}: ${result.error?.message || 'unknown error'}`);
      await new Promise(resolve => setTimeout(resolve, 100));
      const actual = await evaluate('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })');
      assert.deepEqual([actual.width, actual.height], [width, height], 'the active CSS viewport must match the screenshot label');
      return actual;
    };
    const capture = async (name, viewport) => {
      // CDP viewport emulation is per-page state. Reapply it for every image so
      // special-state screenshots cannot inherit the last size in a matrix.
      const activeViewport = await setViewport(viewport.width, viewport.height);
      const png = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = path.join(evidence, `${name}.png`);
      fs.writeFileSync(file, Buffer.from(png.result.data, 'base64'));
      const metrics = await evaluate(`(()=>{const host=document.querySelector('.settings-detail'),heading=host?.querySelector('h1,h2,h3'),runtime=[...document.querySelectorAll('.settings-card-block')].find(item=>item.querySelector('h3')?.textContent?.trim()==='运行环境'),dialog=document.querySelector('#modal:not([hidden]) #modalCard'),cacheSize=document.querySelector('#system-cache-size'),cacheFeedback=document.querySelector('#system-cache-feedback'),cacheRefresh=document.querySelector('#system-cache-actions button:first-child'),cacheClear=document.querySelector('#system-cache-actions .danger'),cacheDetails=document.querySelector('#system-storage-details'),cacheBreakdown=document.querySelector('#system-storage-details .system-cache-breakdown');return {viewport:[innerWidth,innerHeight],dpr:devicePixelRatio,content:[host?.clientWidth,host?.scrollWidth],contentOverflow:Boolean(host&&host.scrollWidth>host.clientWidth+1),bodyOverflow:document.documentElement.scrollWidth>innerWidth,title:heading?.textContent,titleSize:heading&&getComputedStyle(heading).fontSize,nativeSelects:document.querySelectorAll('.browser-settings-card select').length,customPickers:document.querySelectorAll('.browser-settings-card .ds-picker-trigger').length,runtimeCardHeight:runtime?.getBoundingClientRect().height||null,runtimeDetailsOpen:document.querySelector('#system-runtime-diagnostics')?.open??null,storageDetailsOpen:[...document.querySelectorAll('.system-settings-disclosure,.system-settings-detail')].filter(item=>item.tagName==='DETAILS'&&item.id!=='system-runtime-diagnostics').some(item=>item.open),openPicker:Boolean(document.querySelector('.ds-picker-menu[role="listbox"]')),dialogTitle:dialog?.querySelector('h3')?.textContent||null,cacheSummary:cacheSize?.textContent?.trim()||null,cacheFeedback:cacheFeedback?.textContent?.trim()||null,cacheRefreshDisabled:cacheRefresh?.disabled??null,cacheClearDisabled:cacheClear?.disabled??null,cacheDetailsOpen:cacheDetails?.open??null,cacheBuckets:cacheBreakdown?.textContent?.trim()||null}})()`);
      assert.deepEqual(metrics.viewport, [viewport.width, viewport.height], 'captured viewport must match its requested dimensions');
      assert.deepEqual([metrics.dpr, activeViewport.dpr], [1, 1], 'screenshots use a deterministic DPR of 1');
      if (!BASELINE_BEFORE && ['系统', '浏览器'].includes(metrics.title)) {
        assert.equal(metrics.titleSize, '30px', `${metrics.title} title must match the shared settings heading size`);
      }
      if (name.startsWith('system-') && name.endsWith('-top') && metrics.runtimeDetailsOpen !== null) {
        assert.equal(metrics.runtimeDetailsOpen, false, 'runtime diagnostics are collapsed by default');
        assert.equal(metrics.storageDetailsOpen, false, 'storage details are collapsed by default');
      }
      shots.push({ file: path.relative(process.cwd(), file).split(path.sep).join('/'), metrics });
    };
    const pressKey = async key => {
      const codes = { Escape: 27, Tab: 9, ArrowDown: 40 };
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: codes[key] || 0 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: codes[key] || 0 });
    };
    const waitForPickerRemoval = async () => {
      for (let attempt = 0; attempt < 40; attempt++) {
        if (!await evaluate(`Boolean(document.querySelector('.ds-picker-menu[role="listbox"]'))`)) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail('the retiring picker node must be removed after the P1 exit animation');
    };
    const closingPickerState = async triggerSelector => evaluate(`(()=>{const trigger=document.querySelector(${JSON.stringify(triggerSelector)}),menu=document.querySelector('.ds-picker-menu[role="listbox"]');return {expanded:trigger?.getAttribute('aria-expanded'),controls:trigger?.getAttribute('aria-controls'),menuInert:menu?.inert===true,menuHidden:menu?.getAttribute('aria-hidden'),activeElementId:document.activeElement?.id||null}})()`);
    const clickByPointer = async selector => {
      const point = await evaluate(`(()=>{const rect=document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();return rect?{x:rect.left+rect.width/2,y:rect.top+rect.height/2}:null})()`);
      assert.ok(point, `pointer target not found: ${selector}`);
      for (const [type, extra] of [
        ['mouseMoved', {}], ['mousePressed', { button: 'left', clickCount: 1 }], ['mouseReleased', { button: 'left', clickCount: 1 }],
      ]) await send('Input.dispatchMouseEvent', { type, ...point, ...extra });
    };
    const revealInSettings = async selector => {
      const visible = await evaluate(`(()=>{const host=document.querySelector('.settings-detail'),target=document.querySelector(${JSON.stringify(selector)});if(!host||!target)return false;let r=target.getBoundingClientRect(),h=host.getBoundingClientRect();if(r.bottom>h.bottom)host.scrollTop+=r.bottom-h.bottom+8;r=target.getBoundingClientRect();if(r.top<h.top)host.scrollTop-=h.top-r.top+8;r=target.getBoundingClientRect();return r.top>=h.top-1&&r.bottom<=h.bottom+1})()`);
      assert.equal(visible, true, `settings target must be visible before interaction: ${selector}`);
    };
    const waitForCacheState = async expected => {
      let actual = null;
      for (let attempt = 0; attempt < 100; attempt++) {
        actual = await evaluate(`(()=>({summary:document.querySelector('#system-cache-size')?.textContent?.trim()||'',feedback:document.querySelector('#system-cache-feedback')?.textContent?.trim()||'',refreshDisabled:document.querySelector('#system-cache-actions button:first-child')?.disabled??true,clearDisabled:document.querySelector('#system-cache-actions .danger')?.disabled??true}))()`);
        if (!actual.refreshDisabled && actual.summary === expected.summary && actual.feedback === expected.feedback) return actual;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail(`cache UI did not settle for ${expected.name}: ${JSON.stringify(actual)}`);
    };
    const theme = async value => evaluate(`document.documentElement.dataset.theme=${JSON.stringify(value)};document.documentElement.style.colorScheme=${JSON.stringify(value)}`);

    await evaluate("window.showSettingsPage('system')"); await new Promise(resolve => setTimeout(resolve, 100));
    for (const [width, height] of [[1320, 820], [700, 600]]) for (const palette of ['dark', 'light']) {
      await theme(palette);
      await evaluate("document.querySelector('.settings-detail').scrollTop=0"); await capture(`system-${palette}-${width}x${height}-top`, { width, height });
      await evaluate("document.querySelector('.settings-detail').scrollTop=10000"); await capture(`system-${palette}-${width}x${height}-bottom`, { width, height });
      const details = await evaluate("[...document.querySelectorAll('.system-settings-disclosure, .system-settings-detail')].filter(item=>item.tagName==='DETAILS').map(item=>item.querySelector('summary')?.textContent)");
      for (const [index, label] of (details || []).entries()) {
        const expanded = await evaluate(`(()=>{const e=[...document.querySelectorAll('.system-settings-disclosure, .system-settings-detail')].filter(item=>item.tagName==='DETAILS')[${index}];if(!e)return false;e.open=true;document.querySelector('.settings-detail').scrollTop=0;return true})()`);
        if (expanded) { await capture(`system-${palette}-${width}x${height}-detail-${index}`, { width, height }); await evaluate(`document.querySelectorAll('.system-settings-disclosure, .system-settings-detail')[${index}].open=false`); }
      }
    }
    const cacheViewport = { width: 1320, height: 820 };
    await theme('light');
    await setViewport(cacheViewport.width, cacheViewport.height);
    const cacheStates = [
      { name: 'ready', summary: '3 KiB', feedback: '', clearDisabled: false, buckets: [
        '主窗口 HTTP 磁盘缓存：1.5 KiB', '主窗口编译代码缓存：512 B',
        '内置浏览器 HTTP 内存缓存：512 B', 'Runtime 浏览器 HTTP 内存缓存：512 B',
      ] },
      { name: 'all-unknown-failed', summary: '统计失败', feedback: '无法安全读取或清理缓存，请稍后重试。', clearDisabled: true, buckets: [
        '主窗口 HTTP 磁盘缓存：统计失败', '主窗口编译代码缓存：统计失败',
        '内置浏览器 HTTP 内存缓存：统计失败', 'Runtime 浏览器 HTTP 内存缓存：统计失败',
      ] },
      { name: 'partial-known', summary: '部分不可用 · 磁盘 大小未知 · 内存 大小未知', feedback: '无法安全读取或清理缓存，请稍后重试。', clearDisabled: true, buckets: [
        '主窗口 HTTP 磁盘缓存：4 KiB', '主窗口编译代码缓存：统计失败',
        '内置浏览器 HTTP 内存缓存：0 B', 'Runtime 浏览器 HTTP 内存缓存：统计失败',
      ] },
      { name: 'confirmed-zero', summary: '0 B', feedback: '', clearDisabled: true, buckets: [
        '主窗口 HTTP 磁盘缓存：0 B', '主窗口编译代码缓存：0 B',
        '内置浏览器 HTTP 内存缓存：0 B', 'Runtime 浏览器 HTTP 内存缓存：0 B',
      ] },
    ];
    for (const state of cacheStates) {
      await evaluate(`window.__cacheState=${JSON.stringify(state.name)};document.querySelector('#system-storage-details').open=false`);
      await revealInSettings('#system-cache-actions button:first-child');
      await clickByPointer('#system-cache-actions button:first-child');
      const settled = await waitForCacheState(state);
      assert.equal(settled.summary, state.summary, `${state.name} summary text`);
      assert.equal(settled.feedback, state.feedback, `${state.name} feedback text`);
      assert.equal(settled.clearDisabled, state.clearDisabled, `${state.name} clear action eligibility`);
      assert.equal(await evaluate("document.querySelector('#system-storage-details').open"), false, `${state.name} starts with storage details collapsed`);
      await revealInSettings('#system-cache-size');
      await capture(`system-cache-${state.name}-summary`, cacheViewport);

      await evaluate("document.querySelector('#system-storage-details').open=true");
      await revealInSettings('#system-storage-details');
      const bucketRows = await evaluate("[...document.querySelectorAll('#system-storage-details .system-cache-breakdown > p')].map(row=>row.textContent.trim())");
      assert.deepEqual(bucketRows.slice(0, 4), state.buckets, `${state.name} per-bucket details`);
      assert.match(bucketRows[4] || '', /GPU 缓存及 MCP Registry 未纳入/, `${state.name} keeps the cache boundary note`);
      await capture(`system-cache-${state.name}-buckets`, cacheViewport);
      await evaluate("document.querySelector('#system-storage-details').open=false");
      assert.equal(await evaluate("document.querySelector('#system-storage-details').open"), false, `${state.name} detail state resets after capture`);
    }
    await evaluate("window.__cacheState='ready';document.querySelector('#system-storage-details').open=false");
    await revealInSettings('#system-cache-actions button:first-child');
    await clickByPointer('#system-cache-actions button:first-child');
    await waitForCacheState(cacheStates[0]);
    assert.equal(await evaluate("window.__cacheState"), 'ready', 'the cache fixture resets to the normal ready state');
    assert.equal(await evaluate("document.querySelector('#system-storage-details').open"), false, 'storage details reset to collapsed after cache screenshots');
    const cacheFixtureReset = await evaluate("window.__cacheState === 'ready' && document.querySelector('#system-storage-details')?.open === false");
    assert.equal(cacheFixtureReset, true, 'cache fixture and storage details must be clean before the next page');
    const runtimeMetric = await evaluate("[...document.querySelectorAll('.settings-card-block')].find(item=>item.querySelector('h3')?.textContent?.trim()==='运行环境')?.getBoundingClientRect().height || null");
    assert.ok(Number.isFinite(runtimeMetric) && runtimeMetric > 0, 'the runtime environment card must be measured from its rendered DOM');

    await evaluate("window.showSettingsPage('browser')"); await new Promise(resolve => setTimeout(resolve, 250));
    for (const [width, height] of [[1320, 820], [700, 600]]) for (const palette of ['dark', 'light']) {
      await theme(palette);
      await evaluate("document.querySelector('.settings-detail').scrollTop=0"); await capture(`browser-${palette}-${width}x${height}-top`, { width, height });
      await evaluate("document.querySelector('.settings-detail').scrollTop=10000"); await capture(`browser-${palette}-${width}x${height}-bottom`, { width, height });
    }
    await evaluate("document.querySelector('.settings-detail').scrollTop=0");
    const pickerAvailable = await evaluate("!!document.querySelector('#browserSettingsLivePreviewSize')?.matches('.ds-picker-trigger')");
    if (REQUIRE_CUSTOM_PICKER) assert.ok(pickerAvailable, 'browser setting must use the shared picker');
    if (pickerAvailable) {
      for (const [name, palette, width, height] of [
        ['browser-dark-1320x820-picker-open', 'dark', 1320, 820],
        ['browser-light-700x600-picker-open', 'light', 700, 600],
      ]) {
        await theme(palette);
        await setViewport(width, height);
        await revealInSettings('#browserSettingsLivePreviewSize');
        await clickByPointer('#browserSettingsLivePreviewSize');
        await new Promise(resolve => setTimeout(resolve, 80));
        const pickerState = await evaluate(`(()=>{const trigger=document.querySelector('#browserSettingsLivePreviewSize'),menu=trigger?.getAttribute('aria-controls')&&document.getElementById(trigger.getAttribute('aria-controls'));return {expanded:trigger?.getAttribute('aria-expanded'),menuClass:menu?.className||null,menuRole:menu?.getAttribute('role')||null,rect:trigger?.getBoundingClientRect().toJSON()||null}})()`);
        assert.equal(await evaluate(`Boolean(document.querySelector('.ds-picker-menu[role="listbox"]'))`), true, `shared picker listbox must be open before capture: ${JSON.stringify(pickerState)}`);
        await capture(name, { width, height });
        await pressKey('Escape');
        assert.deepEqual(await closingPickerState('#browserSettingsLivePreviewSize'), {
          expanded: 'false', controls: null, menuInert: true, menuHidden: 'true', activeElementId: 'browserSettingsLivePreviewSize',
        }, 'Escape must logically close the picker, hide its retiring visual, and restore focus before the exit finishes');
        await waitForPickerRemoval();
      }
    } else if (REQUIRE_CUSTOM_PICKER) {
      assert.fail('the requested shared picker trigger is missing');
    }
    await theme('light');
    await setViewport(700, 600);
    await revealInSettings('#browserSettingsProject');
    await evaluate("document.querySelector('#browserSettingsProject').focus()");
    await pressKey('ArrowDown');
    assert.equal(await evaluate("Boolean(document.querySelector('.ds-picker-menu[role=\"listbox\"]'))"), true,
      'keyboard activation opens the project picker before Tab navigation');
    await pressKey('Tab');
    const tabExit = await evaluate(`(()=>{const trigger=document.querySelector('#browserSettingsProject'),menu=document.querySelector('.ds-picker-menu[role="listbox"]');return {logicalOpen:trigger?.getAttribute('aria-expanded')==='true',controls:trigger?.getAttribute('aria-controls'),menuInert:menu?.inert===true,menuHidden:menu?.getAttribute('aria-hidden'),activeElementId:document.activeElement?.id||null,focusVisible:Boolean(document.activeElement?.matches?.(':focus-visible'))}})()`);
    assert.deepEqual(tabExit, { logicalOpen: false, controls: null, menuInert: true, menuHidden: 'true', activeElementId: 'browserSettingsProjectAccess', focusVisible: true },
      'Tab closes the portaled picker and visibly focuses the next setting in logical order');
    await waitForPickerRemoval();
    await capture('browser-light-700x600-tab-next', { width: 700, height: 600 });
    const dialogViewport = { width: 1320, height: 820 };
    await theme('light');
    await setViewport(dialogViewport.width, dialogViewport.height);
    await evaluate("document.querySelector('#browserSettingsCreateProfile').click()"); await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(await evaluate("document.querySelector('#modal:not([hidden]) #modalCard h3')?.textContent"), '新建 Profile', 'new Profile dialog must be rendered');
    assert.equal(await evaluate("document.querySelectorAll('#modal:not([hidden]) #modalCard select').length"), 0, 'new Profile dialog must have no native select');
    await capture('browser-light-1320x820-profile-create-dialog', dialogViewport);
    await evaluate("document.querySelector('#modalCard .modal-actions button:not([type=submit])')?.click()");
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(await evaluate("document.querySelector('#modal')?.hidden"), true, 'new Profile dialog cancel action must close the modal');

    await evaluate("document.querySelector('[data-profile-action=\"visual-team\"]').click()"); await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(await evaluate("Boolean(document.querySelector('#actionMenu [role=menuitem]'))"), true, 'Profile action menu must be rendered');
    await evaluate("[...document.querySelectorAll('#actionMenu [role=menuitem]')].find(item=>item.textContent.includes('重命名'))?.click()");
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(await evaluate("document.querySelector('#modal:not([hidden]) #modalCard h3')?.textContent"), '重命名 Profile', 'Profile edit dialog must be rendered');
    assert.equal(await evaluate("document.querySelectorAll('#modal:not([hidden]) #modalCard select').length"), 0, 'Profile edit dialog must have no native select');
    await capture('browser-light-1320x820-profile-edit-dialog', dialogViewport);
    await pressKey('Escape');
    assert.equal(await evaluate("document.querySelector('#modal')?.hidden"), true, 'Escape must close the Profile dialog');

    assert.equal(pageErrors.length, 0, `renderer errors: ${pageErrors.join('; ')}`);
    if (REQUIRE_CUSTOM_PICKER) {
      assert.equal(await evaluate("document.querySelectorAll('.browser-settings-card select').length"), 0, 'the browser settings page must contain no native selects');
      assert.equal(await evaluate("document.querySelectorAll('.browser-settings-card .ds-picker-trigger').length"), 7, 'all seven browser selects must use the shared picker');
    }
    const browserInfo = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const summary = { node: process.version, browser: browserInfo.Browser, chromiumBinary: path.basename(CHROME), publicRoot: path.relative(process.cwd(), ROOT) || '.', evidence: path.relative(process.cwd(), evidence), mode: BASELINE_BEFORE ? 'before-baseline' : 'current-source', rendererOnly: true,
      cacheFixtureReset,
      fixturesOnly: true, viewportMatrix: [[1320, 820], [700, 600]], themes: ['dark', 'light'], runtimeCardHeight: runtimeMetric, pageErrors, screenshots: shots };
    fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(summary, null, 2) + '\n');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    try { ws?.close(); } catch {}
    chrome.kill();
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
