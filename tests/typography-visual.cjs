/* Opt-in offline typography evidence; production renderer/CSS, scripted data.
 * Every profile, upload and screenshot is isolated in os.tmpdir(). Browser CDP
 * uses the existing Chromium launcher; Electron is a separate explicit run.
 * No Pi, model, real project, credentials or global display settings are used.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));
const phase = args.has('--before') ? 'before' : 'after';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const j = JSON.stringify;
const MIXED = 'Allo / MiSans 中英文排版 0123456789，￥1,234.56 · 88.8 TPS · 龘靐齉𠮷';
const MESSAGES = [
  { role: 'user', content: [{ type: 'text', text: '请检查 Typography：Allo / MiSans，响应耗时 1.25s，输出 1234 tokens。' }] },
  { role: 'assistant', content: [{ type: 'thinking', thinking: 'Checking the typography / 正在核对中英文混排。' }, { type: 'text', text: '## Typography 排版检查\n\nEnglish UI and 中文正文 0123456789。**重点内容**与普通文字保持层级，罕见字：龘靐齉𠮷。\n\n| Metric 指标 | Value 数值 |\n| --- | ---: |\n| Throughput | 88.8 TPS |\n| Tokens | 1,234,567 |\n\n```js\nconst greeting = "Hello 你好";\nconsole.log(greeting, 1234.56);\n```\n\n- 第一项 First item\n- 第二项 Second item' }] },
];
const BASE = [
  { width: 1320, height: 820, theme: 'dark', zoom: 1 },
  { width: 1320, height: 820, theme: 'light', zoom: 1 },
  { width: 700, height: 600, theme: 'dark', zoom: 1 },
  { width: 700, height: 600, theme: 'light', zoom: 1 },
];
const SURFACES = ['welcome', 'classic', 'appearance', 'models', 'tasks', 'providers', 'skills', 'extensions', 'mcp', 'system', 'logs', 'info', 'files', 'changes', 'terminal', 'browser', 'feedback'];

function ensureTempWorld(value) {
  const world = path.resolve(value);
  const relative = path.relative(path.resolve(os.tmpdir()), world);
  if (world === ROOT || world.startsWith(ROOT + path.sep)) throw new Error('Typography fixture must use os.tmpdir(), not the project');
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Typography evidence/profile/upload must be inside os.tmpdir()');
  }
  // Refuse a TEMP symlink/junction that resolves onto real user/project data.
  const real = fs.realpathSync(world);
  const actual = path.relative(fs.realpathSync(os.tmpdir()), real);
  if (!actual || actual === '..' || actual.startsWith('..' + path.sep) || path.isAbsolute(actual)) {
    throw new Error('Typography TEMP directory must not resolve outside os.tmpdir()');
  }
  return real;
}
// Runs unchanged in the renderer and the offline driver tests. Preserve null,
// false and undefined instead of coercing an owner's result to availability.
async function openSecondaryEvidence(name, owners, doc, timeoutMs = 15000) {
  const tool = owners.secondaryTools().find(tool => tool.id === name);
  const disabled = tool && (typeof tool.disabled === 'function' ? tool.disabled() : tool.disabled);
  const result = await owners.openSecondaryTool(name);
  const openResult = { type: result === null ? 'null' : typeof result };
  if (result === null || typeof result === 'boolean') openResult.value = result;
  if (result && typeof result === 'object') openResult.view = result.view || null;
  if (!tool || disabled) return { status: 'not-covered', openResult,
    reason: disabled ? 'owner disabled in this environment' : 'owner not registered or unavailable in this environment' };
  if (result === null || result === false) return { status: 'failed', openResult, reason: 'available owner declined to open' };
  const marker = { files: 'files-surface', changes: 'changes', terminal: 'terminal-surface', browser: 'browser-surface' }[name];
  const start = Date.now();
  let state;
  do {
    const instance = owners.secondarySurfaceInstance(name), host = instance?.host;
    const active = owners.secondaryTabs().find(tab => tab.active);
    const tab = host && doc.getElementById(host.getAttribute('aria-labelledby'));
    const rect = host?.getBoundingClientRect();
    let visible = Boolean(host?.isConnected && rect.width > 0 && rect.height > 0 && instance.isVisible());
    for (let node = host; visible && node; node = node.parentElement) {
      const style = doc.defaultView.getComputedStyle(node);
      if (node.hidden || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') visible = false;
    }
    state = { activeView: active?.view || null, mounted: Boolean(active?.mounted && instance),
      domActive: Boolean(tab?.getAttribute('aria-selected') === 'true' && tab.getAttribute('aria-controls') === host.id && active?.view === instance.view),
      domVisible: visible, ownerDom: Boolean(host?.classList.contains(marker) && host.childElementCount > 0) };
    if (state.mounted && state.domActive && state.domVisible && state.ownerDom) return { status: 'passed', openResult, state };
    if (Date.now() - start >= timeoutMs) break;
    await new Promise(resolve => doc.defaultView.setTimeout(resolve, Math.min(70, timeoutMs)));
  } while (true);
  return { status: 'failed', openResult, state, reason: 'available owner did not show its active, visible surface before timeout' };
}
function recordSecondaryEvidence(report, name, cfg, evidence) {
  const entry = { label: name + ': owner open and visible surface', configuration: cfg, detail: evidence };
  if (evidence.status === 'not-covered') { report.notCovered.push(entry); return false; }
  const passed = evidence.status === 'passed';
  report.checks.push({ ...entry, passed });
  if (!passed) report.failures.push(entry.label);
  return passed;
}
async function checkDriver() {
  const assert = require('node:assert/strict');
  let checks = 0;
  const check = async (label, run) => { await run(); checks++; console.log(`ok ${checks} - ${label}`); };
  await check('wide/narrow and dark/light baseline dimensions are explicit', () => {
    assert.equal(BASE.length, 4);
    assert.deepEqual([...new Set(BASE.map(cfg => cfg.theme))].sort(), ['dark', 'light']);
    assert.deepEqual([...new Set(BASE.map(cfg => cfg.width))].sort((a,b) => a-b), [700, 1320]);
  });
  await check('representative settings, messages and secondary tools remain in the matrix', () => {
    for (const surface of ['classic', 'appearance', 'providers', 'info', 'files', 'terminal', 'browser']) assert.ok(SURFACES.includes(surface));
  });
  await check('mixed fixture covers CJK, Latin, numbers, rare glyphs and monospace code', () => {
    assert.match(MIXED, /0123456789/); assert.match(MIXED, /𠮷/);
    assert.ok(MESSAGES[1].content.some(part => part.text?.includes('```js')));
  });
  await check('TEMP root and project directories are refused before any browser/profile write', () => {
    assert.throws(() => ensureTempWorld(os.tmpdir()), /os.tmpdir/);
    assert.throws(() => ensureTempWorld(ROOT), /os.tmpdir/);
  });
  async function withOwners(run) {
    const { JSDOM } = require('jsdom'), { bundle } = require('./esm-bundle.cjs');
    const dom = new JSDOM('<section id="pane" hidden><div id="workPanelTabs"></div><div class="rp-body"></div></section>', {
      url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
    });
    const w = dom.window, root = w.document.getElementById('pane');
    // Explicit rectangle double: these tests verify driver decisions, not layout.
    w.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 400, height: 300 });
    w.eval(bundle(path.join(ROOT, 'public/ui/secondary-surface.js')).code);
    w.configureSecondaryPane({ root, isOpen: () => !root.hidden, open: () => { root.hidden = false; }, refresh() {} });
    const mount = (view, marker = view === 'browser' ? 'browser-surface' : 'files-surface') => w.openSecondarySurface(view, host => {
      host.classList.add(marker); host.append(w.document.createElement('div'));
    });
    try { await run(w, w.document, mount, root); }
    finally { w.configureSecondaryPane(null); w.close(); }
  }
  const emptyReport = () => ({ checks: [], failures: [], notCovered: [] });
  await check('missing owner null is N/A, never a pass or permission to capture', () => withOwners(async (w, doc) => {
    const evidence = await openSecondaryEvidence('browser', w, doc, 0), report = emptyReport();
    assert.equal(evidence.status, 'not-covered'); assert.deepEqual(evidence.openResult, { type: 'null', value: null });
    assert.match(evidence.reason, /not registered or unavailable/);
    assert.equal(recordSecondaryEvidence(report, 'browser', BASE[0], evidence), false);
    assert.equal(report.checks.length, 0); assert.equal(report.failures.length, 0); assert.equal(report.notCovered.length, 1);
  }));
  await check('unavailable and disabled owners are explicitly not covered', () => withOwners(async (w, doc) => {
    for (const options of [{ available: () => false }, { disabled: true }]) {
      w.registerSecondaryTool({ id: 'browser', ...options, open: () => { throw Error('must not open'); } });
      const evidence = await openSecondaryEvidence('browser', w, doc, 0);
      assert.equal(evidence.status, 'not-covered'); assert.equal(evidence.openResult.value, null);
    }
  }));
  await check('undefined success waits for the real active owner DOM instead of testing truthiness', () => withOwners(async (w, doc, mount) => {
    w.registerSecondaryTool({ id: 'browser', open: () => { w.setTimeout(() => mount('browser'), 5); } });
    const evidence = await openSecondaryEvidence('browser', w, doc, 1000), report = emptyReport();
    assert.equal(evidence.status, 'passed'); assert.deepEqual(evidence.openResult, { type: 'undefined' });
    assert.equal(evidence.state.domActive && evidence.state.domVisible && evidence.state.ownerDom, true);
    assert.equal(recordSecondaryEvidence(report, 'browser', BASE[0], evidence), true); assert.equal(report.checks.length, 1);
  }));
  await check('an available owner opening the wrong surface fails and cannot be captured', () => withOwners(async (w, doc, mount) => {
    w.registerSecondaryTool({ id: 'browser', open: () => mount('files') });
    const evidence = await openSecondaryEvidence('browser', w, doc, 0), report = emptyReport();
    assert.equal(evidence.status, 'failed'); assert.equal(evidence.openResult.view, 'files');
    assert.equal(recordSecondaryEvidence(report, 'browser', BASE[0], evidence), false);
    assert.equal(report.checks[0].passed, false); assert.equal(report.failures.length, 1); assert.equal(report.notCovered.length, 0);
  }));
  await check('a mounted but hidden owner surface is a failure, not N/A', () => withOwners(async (w, doc, mount, root) => {
    w.registerSecondaryTool({ id: 'browser', open: () => { const result = mount('browser'); root.hidden = true; return result; } });
    const evidence = await openSecondaryEvidence('browser', w, doc, 0);
    assert.equal(evidence.status, 'failed'); assert.equal(evidence.state.domVisible, false);
  }));
  await check('active tab metadata without the matching owner DOM is insufficient', () => withOwners(async (w, doc, mount) => {
    w.registerSecondaryTool({ id: 'browser', open: () => mount('browser', 'files-surface') });
    const evidence = await openSecondaryEvidence('browser', w, doc, 0);
    assert.equal(evidence.status, 'failed'); assert.equal(evidence.state.domActive, true); assert.equal(evidence.state.ownerDom, false);
  }));
  await check('null and false from an available owner remain failures with their original result type', () => withOwners(async (w, doc) => {
    for (const value of [null, false]) {
      w.registerSecondaryTool({ id: 'browser', open: () => value });
      const evidence = await openSecondaryEvidence('browser', w, doc, 0);
      assert.equal(evidence.status, 'failed'); assert.equal(evidence.openResult.value, value);
      assert.equal(evidence.openResult.type, value === null ? 'null' : 'boolean');
    }
  }));
  console.log(`Typography visual driver: ${checks}/${checks} checks passed (driver only; no screenshots).`);
}

async function until(test, label, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await test()) return; await sleep(70); }
  throw new Error('Timeout: ' + label);
}
async function harness(world) {
  const child = spawn(process.execPath, [path.join(ROOT, 'tests/visual-harness.cjs')], {
    cwd: world, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HARNESS_PORT: '0', VISUAL_UPLOAD_DIR: path.join(world, 'uploads') },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const baseUrl = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Harness startup timeout')), 15000);
    child.once('error', reject);
    child.stdout.on('data', data => { output += data; const m = output.match(/http:\/\/127\.0\.0\.1:\d+/); if (m) { clearTimeout(timeout); resolve(m[0]); } });
    child.stderr.on('data', data => { output += data; });
  });
  return { child, baseUrl };
}
async function run(page, world, baseUrl, engine) {
  const report = { phase, engine, source: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
    workingTree: execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim(),
    trackedDiffSha256: require('node:crypto').createHash('sha256').update(execFileSync('git', ['diff', '--no-ext-diff', '--binary', 'HEAD'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })).digest('hex'),
    driverSha256: require('node:crypto').createHash('sha256').update(fs.readFileSync(__filename)).digest('hex'),
    platform: process.platform, version: process.versions, fixture: 'production frontend + offline visual-harness + typography messages',
    dpi: 'OS DPI unchanged; zoom is Electron webContents zoom / Chromium CSS zoom, NOT system DPI',
    coverageLimits: ['Driver is a starting matrix, not global acceptance', 'Runtime timeline, real desktop shell/titlebar/native menus, credential window, system DPI and full interaction-state matrix require separate evidence', 'FontFace loading is not proof of per-glyph platform-font hits'],
    sandbox: args.has('--no-sandbox') ? 'disabled-explicitly' : 'normal', checks: [], captures: [], failures: [], notCovered: [] };
  function check(ok, label, detail) { report.checks.push({ label, passed: !!ok, detail }); if (!ok) report.failures.push(label); }
  const evaluate = page.evaluate;
  async function capture(surface, cfg) {
    await sleep(120);
    await evaluate('document.fonts.ready.then(()=>true)');
    const id = `${phase}-${engine}-${cfg.width}-${cfg.theme}-${Math.round(cfg.zoom * 100)}-${surface}`;
    const file = path.join(world, id + '.png');
    const metrics = await evaluate(`(() => {
      const sample = s => { const e = document.querySelector(s); if (!e) return null; const c = getComputedStyle(e), r = e.getBoundingClientRect();
        return { family:c.fontFamily,size:c.fontSize,weight:c.fontWeight,lineHeight:c.lineHeight,tracking:c.letterSpacing,variation:c.fontVariationSettings,numeric:c.fontVariantNumeric,x:r.x,y:r.y,width:r.width,height:r.height }; };
      return { viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio}, overflow:document.documentElement.scrollWidth > innerWidth + 1,
        body:sample('body'),message:sample('.msg.assistant .assistant-text > p, .msg.assistant .assistant-text, .rtc-output > p'),button:sample('.btn'),input:sample('textarea'),code:sample('pre code'),
        title:sample('.settings-detail-card > h3, .stage h1, .welcome h2'), fontRequests:performance.getEntriesByType('resource').filter(e=>/\\.(woff2?|ttf)(\\?|$)/.test(e.name)).map(e=>({file:new URL(e.name).pathname,bytes:e.transferSize,duration:Math.round(e.duration)})) };
    })()`);
    check(!metrics.overflow, id + ': no viewport horizontal overflow', metrics.viewport);
    await page.screenshot(file);
    report.captures.push({ id, file, metrics });
  }
  async function boot(cfg) {
    await page.configure(cfg);
    await page.navigate(baseUrl);
    await page.wait(`document.querySelector('#connText')?.textContent === '已连接'`, 'renderer boot');
    await evaluate(`(async()=>{ const t=await import('/theme.js'); await t.setThemePreference(${j(cfg.theme)}); const f=await import('/fonts.js'); f.applyFontScale(100); })()`);
    if (engine === 'chromium') await evaluate(`document.documentElement.style.zoom = ${j(cfg.zoom)}`);
    await sleep(200);
  }
  async function surface(name, cfg) {
    if (name === 'welcome') {
      await evaluate(`(async()=>{await fetch('/api/__conversation?what=empty');})()`);
      return;
    }
    if (name === 'classic' || name === 'models') {
      await evaluate(`(async()=>{ const m=await import('/messages.js'); m.rebuildFromMessages({messages:${j(MESSAGES)}}); })()`);
      if (name === 'models') await evaluate(`document.querySelector('#btnModel, #modelBtn, [aria-label="选择模型"]')?.click()`);
      return;
    }
    if (['files', 'changes', 'terminal', 'browser'].includes(name)) {
      const evidence = await evaluate(`(async()=>{const m=await import('/ui/secondary-surface.js'); return (${openSecondaryEvidence.toString()})(${j(name)},m,document);})()`);
      return recordSecondaryEvidence(report, name, cfg, evidence);
    }
    if (name === 'feedback') {
      await evaluate(`(async()=>{const {confirmModal}=await import('/ui/modal.js'); confirmModal({title:'Confirm 确认操作',message:${j(MIXED)},confirmText:'Confirm 确认',onConfirm:()=>{}});})()`);
      return;
    }
    const nav = { appearance: '#navAppearance', tasks: '#navPlanner', providers: '#navProviders', skills: '#navSkills', extensions: '#navExtensions', mcp: '#navMcp', system: '#navSystem', logs: '#navLogs', info: '#navInfo' }[name];
    if (!nav) throw new Error('Unknown surface');
    await page.click('#navGlobalMore');
    await page.wait(`!document.querySelector('#globalMoreMenu').hidden`, 'settings navigation');
    await evaluate(`document.querySelector(${j(nav)}).click()`);
    if (name === 'tasks') await page.click('.pt-manage');
    await sleep(250);
    if (name === 'appearance') await page.wait(`!!document.querySelector('.settings-font-trigger')`, 'appearance');
  }
  for (const cfg of BASE) {
    for (const name of (args.has('--quick') ? ['classic', 'appearance'] : SURFACES)) {
      await boot(cfg);
      if (await surface(name, cfg) !== false) await capture(name, cfg);
    }
  }
  for (const zoom of [1.25, 1.5]) for (const theme of ['dark', 'light']) {
    const cfg = { width: 700, height: 600, theme, zoom };
    await boot(cfg); await surface('classic'); await capture('classic', cfg);
    await boot(cfg); await surface('appearance'); await capture('appearance', cfg);
  }
  // Font preferences are driven through the production picker; no real account.
  await boot(BASE[0]); await surface('appearance');
  const monoBefore = await evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--font-mono')`);
  await page.click('.settings-font-trigger');
  await page.wait(`!!document.querySelector('.settings-font-option')`, 'font picker');
  await capture('font-menu', BASE[0]);
  await evaluate(`(()=>{const e=[...document.querySelectorAll('.settings-font-option')].find(n=>n.textContent.includes('等宽优先')); if(!e)throw Error('missing legacy font');e.click();})()`);
  check(await evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--font-sans').includes('Cascadia')`), 'legacy mono selection applies immediately');
  await page.navigate(baseUrl);
  await page.wait(`document.querySelector('#connText')?.textContent === '已连接'`, 'restart/reload');
  check(await evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--font-sans').includes('Cascadia')`), 'explicit selection survives renderer reload');
  check(monoBefore === await evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--font-mono')`), 'font picker never changes mono token');
  if (phase === 'after') {
    check(await evaluate(`(async()=>{const f=await import('/fonts.js'); f.writeFontPreference(''); f.applyFontPreference(''); return getComputedStyle(document.body).fontFamily.includes('Allo');})()`), 'reset restores bundled default');
    const fonts = await evaluate(`(async()=>{
      const result = [];
      for (const [family, text, weights] of [['Allo','Hello 0123456789',[300,400,500,600]],['MiSans','你好中文',[300,400,500,600]]]) {
        for (const weight of weights) {
          const faces = await document.fonts.load(weight + ' 13px "' + family + '"', text);
          result.push({ family, weight, faces: faces.map(face => ({family:face.family,weight:face.weight,status:face.status})) });
        }
      }
      return result;
    })()`);
    check(fonts.every(row => row.faces.length > 0 && row.faces.every(face => face.status === 'loaded' && face.family.replace(/["']/g,'') === row.family)), 'declared local faces really load (not a fallback-only fonts.check)', fonts);
  }
  report.summary = { passed: report.checks.filter(c => c.passed).length, failed: report.failures.length, notCovered: report.notCovered.length, screenshots: report.captures.length };
  fs.writeFileSync(path.join(world, 'report.json'), j(report, null, 2) + '\n');
  console.log(JSON.stringify({ evidence: world, ...report.summary }));
  if (report.failures.length) throw new Error(report.failures.join('\n'));
}

async function main() {
  const world = ensureTempWorld(process.env.TYPOGRAPHY_WORLD || fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-typography-')));
  if (args.has('--electron') && !process.versions.electron) {
    const env = { ...process.env, TYPOGRAPHY_WORLD: world }; delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require('electron'), [__filename, ...process.argv.slice(2)], { cwd: world, env, stdio: 'inherit', windowsHide: true });
    child.on('exit', code => process.exit(code ?? 1)); return;
  }
  const host = await harness(world);
  let page;
  try {
    if (process.versions.electron) {
      const { app, BrowserWindow } = require('electron');
      app.setPath('userData', path.join(world, 'userData')); app.on('window-all-closed', () => {});
      await app.whenReady();
      const win = new BrowserWindow({ width: 1320, height: 820, useContentSize: true, show: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      win.webContents.debugger.attach('1.3');
      const send = (method, params) => win.webContents.debugger.sendCommand(method, params);
      const evaluate = expression => win.webContents.executeJavaScript(expression);
      page = { evaluate, navigate: url => win.loadURL(url), wait: (e,l) => until(() => evaluate(e).catch(()=>false),l),
        configure: async cfg => { win.setContentSize(cfg.width,cfg.height); win.webContents.setZoomFactor(cfg.zoom); },
        screenshot: async file => fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG()),
        click: async selector => { const p=await evaluate(`(()=>{const r=document.querySelector(${j(selector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
          await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p}); await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p}); },
        close: async()=>{win.destroy();app.quit();} };
      await run(page, world, host.baseUrl, 'electron');
    } else {
      const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
      fs.mkdirSync(path.join(world, 'profile'));
      page = await launchChromium({ world, profile: path.join(world,'profile'), baseUrl:host.baseUrl, env:{...process.env} });
      page.navigate = url => page.cdp.send('Page.navigate',{url});
      page.configure = cfg => page.cdp.send('Emulation.setDeviceMetricsOverride',{width:cfg.width,height:cfg.height,deviceScaleFactor:1,mobile:false});
      await run(page, world, host.baseUrl, 'chromium');
    }
  } finally { host.child.kill(); if(page)await page.close(); }
}
(args.has('--check-driver') ? checkDriver() : main()).catch(error => { console.error(error.stack); process.exit(1); });
