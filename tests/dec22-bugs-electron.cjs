/* Opt-in: node tests/dec22-bugs-electron.cjs --all [--retain-success]
 * Normal sandbox, native production ESM/CSS, declared API doubles, unique TEMP.
 * No real Pi/auth/supplier calls; never disables sandbox. Not in npm test. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const EVIDENCE = path.join(ROOT, 'docs/ui/dec22-bugs-evidence');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));
const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + String.fromCharCode(10));
const retainCapture = id => [
  'headers-wide-dark-invalid','headers-wide-light-reopened','headers-narrow-dark-reopened',
  'headers-narrow-light-invalid','headers-narrow-dark-font150-reopened','headers-narrow-light-font150-reopened',
  'sessions-dark-chinese-mention','sessions-dark-classic-unsent-more','sessions-light-runtime-unsent-more',
  'sessions-dark-runtime-zero-message','sessions-dark-recovery-menu','sessions-light-recovery-confirm','sessions-light-recovery-discarded',
].includes(id);

if (!process.argv.some(arg => ['--headers','--sessions','--all'].includes(arg))) {
  console.error('Opt-in only: node tests/dec22-bugs-electron.cjs --headers | --sessions | --all'); process.exitCode = 2;
} else if (!process.versions.electron) launch();
else main().catch(error => { console.error(error); require('electron').app.exit(1); });

function launch() {
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'dec22-bugs-ui-'));
  const out = path.join(world, 'evidence'); fs.mkdirSync(out);
  if (process.platform === 'win32') execFileSync('icacls.exe', [world, '/setintegritylevel', '(OI)(CI)L'], { windowsHide: true, stdio: 'ignore' });
  const binary = process.env.DEC22_ELECTRON || require('electron');
  const started = new Date().toISOString();
  const env = { ...process.env, DEC22_WORLD: world };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'PI_GUI_TOKEN', 'PI_GUI_PORT', 'PI_CODING_AGENT_DIR']) delete env[key];
  env.USERPROFILE = path.join(world, 'home');
  env.APPDATA = path.join(world, 'appdata'); env.LOCALAPPDATA = path.join(world, 'localappdata');
  for (const dir of [env.USERPROFILE, env.APPDATA, env.LOCALAPPDATA]) fs.mkdirSync(dir);
  const child = spawn(binary, [__filename, ...process.argv.slice(2)], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const output = [];
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output.push(bytes); process.stdout.write(bytes); });
  let spawnError = null;
  child.on('error', error => { spawnError = { code: error.code, message: error.message }; });
  const watchdog = setTimeout(() => child.kill(), 180000);
  child.on('close', (code, signal) => {
    clearTimeout(watchdog);
    json(path.join(out, 'launch.json'), { started, ended: new Date().toISOString(), binary, binarySha256: sha(fs.readFileSync(binary)),
      code, signal, spawnError, world, sandboxFallback: false, driverSha256: sha(fs.readFileSync(__filename)) });
    fs.writeFileSync(path.join(out, 'run.log'), Buffer.concat(output));
    let archive=null;
    if(code===0&&process.argv.includes('--retain-success')){
      archive=path.join(EVIDENCE,'final');fs.mkdirSync(EVIDENCE,{recursive:true});fs.mkdirSync(archive);
      for(const file of fs.readdirSync(out))if(['summary.json','launch.json'].includes(file)||(file.endsWith('.png')&&retainCapture(file.slice(0,-4))))fs.copyFileSync(path.join(out,file),path.join(archive,file));
    }
    console.log(JSON.stringify({ code, world, evidence: archive||out })); process.exitCode = code === 0 ? 0 : 1;
  });
}

async function main() {
  const { app, BrowserWindow } = require('electron');
  const world = process.env.DEC22_WORLD;
  assert.ok(world && path.resolve(world).startsWith(path.resolve(os.tmpdir()) + path.sep), 'unique TEMP world required');
  const out = path.join(world, 'evidence');
  app.setPath('userData', path.join(world, 'user-data')); app.setPath('sessionData', path.join(world, 'session-data'));
  app.on('window-all-closed', () => {});
  const report = { schemaVersion: 1, started: new Date().toISOString(), kind: 'production-native-esm-css-api-doubles',
    head: git(['rev-parse', 'HEAD']), branch: git(['branch', '--show-current']), dirtyStatus: git(['--no-optional-locks', 'status', '--short']),
    platform: process.platform, versions: process.versions, world, checks: [], captures: [], scenarios: [], failures: [],
    doubles: ['provider snapshot/cache/draft/commit APIs', 'fixture host replaces app.js bootstrap'],
    real: ['Electron BrowserWindow', 'normal Chromium sandbox', 'production ESM/CSS', 'trusted keyboard/pointer input'],
    unverified: ['real Pi/auth/user data', 'real supplier requests and transmitted headers', 'backend persistence', 'packaged executable/installer',
      'native credential bridge/storage', 'full npm test/CI', 'other bugs pending driver extension', 'OS DPI beyond recorded DPR'],
    fixture: { language: 'Chinese UI and long English synthetic values', secrets: 'none' },
    productionDiffSha256: sha(git(['diff','--binary','--','public','lib','server'])),
    command: 'node tests/dec22-bugs-electron.cjs '+process.argv.slice(2).join(' '),
    steps: ['pointer opens provider advanced settings','trusted Tab checks focus-visible','type invalid headers and attempt save','correct via Ctrl+A/input','save and reopen via snapshot double',
      'Classic Chinese punctuation @ candidates accepted with Enter/Tab','pointer opens More for unsent/live Runtime cases','pointer opens sidebar discard confirmation; Escape cancels; explicit danger button confirms'] };
  const checkpoint = () => json(path.join(out, 'summary.json'), report); checkpoint();
  await app.whenReady();
  let win; let server;
  const served = new Map(); const pub = path.join(ROOT, 'public');
  const serveFile = file => { if (!served.has(file)) served.set(file, fs.readFileSync(file)); return served.get(file); };
  const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/provider-management-scenarios.json'), 'utf8')).live.snapshot;
  snapshot.readbackFresh = true; snapshot.auth.readbackFresh = true; snapshot.capabilities.discoveryModes = ['none'];
  snapshot.services = [{ serviceId: 'dec22-relay', providerId: 'dec22-relay', catalogId: 'custom',
    displayName: '验收中转 Dec22 Synthetic Relay With A Long English Name',
    connection: { baseUrl: 'https://relay.example.invalid/v1', api: 'openai-completions' },
    credentialState: { state: 'none', source: 'none' }, authMode: 'none', enabled: true,
    models: [{ modelId: 'fixture-model', configSource: 'configured', effectiveValues: { name: '合成模型 Synthetic Model', contextWindow: 32768, maxTokens: 1024 }, editableOverrides: {} }],
    selectedModelIds: ['fixture-model'], modelOrder: ['fixture-model'] }];
  const fixtureModule = [
    "import { openProviderDialog } from '/provider-management/dialog.js';",
    'window.__snapshot = ' + JSON.stringify(snapshot) + '; window.__calls=[]; window.__revision=0; window.__saved=0;',
    'const copy=value=>JSON.parse(JSON.stringify(value)); let savedDraft=null;',
    'const api={fetchProviderManagement:async()=>copy(window.__snapshot),fetchProviderServiceCache:async()=>({ok:true,serviceId:"dec22-relay",cachedModels:[]}),',
    'saveProviderDraft:async request=>{window.__calls.push({kind:"draft",request:copy(request)});savedDraft=copy(request.draft);return {ok:true,draftId:"synthetic-draft",draftRevision:++window.__revision,connectionRevision:1,targetFingerprint:"synthetic"};},',
    'commitProviderDraft:async request=>{window.__calls.push({kind:"commit",request:copy(request)});window.__snapshot.services[0].connection=copy(savedDraft.connection);window.__snapshot.revision="config-rev-"+window.__revision;return {ok:true,saved:true,serviceId:"dec22-relay",revision:window.__snapshot.revision,sync:{state:"applied"}};},',
    'revokeProviderDiscovery:async()=>({ok:true}),cancelProviderOperation:async()=>({ok:true})};',
    'window.__open=()=>openProviderDialog({snapshot:copy(window.__snapshot),mode:"edit",service:copy(window.__snapshot.services[0]),api,onSaved:()=>window.__saved++});',
    'const launch=document.createElement("button");launch.id="dec22-open";launch.className="ds-button";launch.textContent="打开合成供应商";launch.style.cssText="position:fixed;left:20px;top:60px;z-index:1";launch.addEventListener("click",window.__open);document.body.append(launch);',
    'window.__trusted=[];for(const name of ["pointerdown","keydown","input"])document.addEventListener(name,event=>{if(event.isTrusted)window.__trusted.push({type:name,key:event.key||null});},true);window.__ready=true;',
  ].join(String.fromCharCode(10));
  const check = (condition, name, detail) => {
    const entry = { name, passed: !!condition, ...(detail === undefined ? {} : { detail }) };
    report.checks.push(entry); if (!condition) report.failures.push(entry); checkpoint();
  };
  let appScript = null;
  const appFixture = () => {
    if (appScript) return appScript;
    const linked = require('./esm-bundle.cjs').bundle(path.join(pub, 'app.js'));
    for (const file of linked.files) serveFile(file);
    report.appBundle = { sha256: sha(linked.code), modules: linked.files.length, transformer: 'tests/esm-bundle.cjs' };
    appScript = '(' + browserAppBoot.toString() + ')();' + String.fromCharCode(10) + linked.code + String.fromCharCode(10) + 'window.__appReady=true;';
    return appScript;
  };
  try {
    assert.equal(app.commandLine.hasSwitch('no-sandbox'), false); assert.equal(app.commandLine.hasSwitch('disable-gpu-sandbox'), false);
    server = http.createServer((req, res) => {
      const pathname = new URL(req.url, 'http://fixture').pathname;
      if (pathname === '/dec22-fixture.js') { res.setHeader('content-type', 'text/javascript'); res.end(fixtureModule); return; }
      if (pathname === '/dec22-app.js') { res.setHeader('content-type', 'text/javascript'); res.end(appFixture()); return; }
      if (pathname === '/app-fixture') {
        res.setHeader('content-type', 'text/html'); res.end(serveFile(path.join(pub,'index.html')).toString('utf8').replace('<script type="module" src="/app.js"></script>','<script src="/dec22-app.js"></script>')); return;
      }
      if (pathname.startsWith('/api/')) { res.setHeader('content-type', 'application/json'); res.end('{}'); return; }
      const file = path.resolve(pub, '.' + (pathname === '/' ? '/index.html' : pathname));
      if (!file.startsWith(pub + path.sep)) { res.writeHead(403).end(); return; }
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
      const bytes = serveFile(file);
      res.setHeader('content-type', ({'.css':'text/css','.js':'text/javascript','.html':'text/html','.woff2':'font/woff2','.svg':'image/svg+xml'})[path.extname(file)] || 'application/octet-stream');
      res.end(pathname === '/' ? bytes.toString('utf8').replace('<script type="module" src="/app.js"></script>', '<script type="module" src="/dec22-fixture.js"></script>') : bytes);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    win = new BrowserWindow({ show:false, width:1320, height:820, useContentSize:true,
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,offscreen:true,backgroundThrottling:false} });
    win.webContents.setWindowOpenHandler(() => ({action:'deny'})); win.webContents.on('will-navigate', event => event.preventDefault());
    const blocked = [];
    win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.url.startsWith(origin + '/') || details.url.startsWith('data:');
      if (!allowed) blocked.push(details.url.split('?')[0]); callback({cancel:!allowed});
    });
    const evaluate = code => win.webContents.executeJavaScript(code, true);
    const wait = async (code, label, timeout = 6000) => {
      const deadline=Date.now()+timeout;
      while(Date.now()<deadline){if(await evaluate(code))return;await tick(35);} throw new Error('Timeout: '+label);
    };
    const key = async (keyCode, modifiers=[]) => {
      win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers}); win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});await tick(40);
    };
    const point = async (selector, type='click') => {
      const p=await evaluate('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');if(!el)return null;el.scrollIntoView({block:"center",inline:"nearest"});const r=el.getBoundingClientRect();const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);return {x,y,hit:el===document.elementFromPoint(x,y)||el.contains(document.elementFromPoint(x,y)),disabled:!!el.disabled};})()');
      assert.ok(p && p.hit && !p.disabled, 'pointer target reachable: '+selector+' '+JSON.stringify(p));
      win.webContents.sendInputEvent({type:'mouseMove',x:p.x,y:p.y}); if(type==='hover') {await tick(80);return;}
      win.webContents.sendInputEvent({type:'mouseDown',x:p.x,y:p.y,button:'left',clickCount:1}); if(type==='pressed')return p;
      win.webContents.sendInputEvent({type:'mouseUp',x:p.x,y:p.y,button:'left',clickCount:1});await tick(80);return p;
    };
    const fill = async (selector, value) => {await point(selector);await key('A',['control']);await win.webContents.insertText(value);await tick(90);};
    const capture = async id => {
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      await tick(250);
      const bytes=await new Promise((resolve,reject)=>{
        const painted=(_event,_dirty,frame)=>{clearTimeout(timer);resolve(frame.toPNG());};
        const timer=setTimeout(()=>{win.webContents.removeListener('paint',painted);reject(new Error('No fresh offscreen paint: '+id));},6000);
        win.webContents.once('paint',painted);win.webContents.invalidate();
      });
      fs.writeFileSync(path.join(out,id+'.png'),bytes);
      const geometry=await evaluate('(()=>{const rect=el=>{if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};const style=el=>{const s=getComputedStyle(el);return {fontSize:s.fontSize,lineHeight:s.lineHeight,borderRadius:s.borderRadius,borderColor:s.borderColor,color:s.color,backgroundColor:s.backgroundColor,outline:s.outline};};const card=document.querySelector(".pm-dialog-card");return {viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},theme:document.documentElement.dataset.theme,fontScale:getComputedStyle(document.documentElement).getPropertyValue("--font-scale").trim(),card:rect(card),cardOverflow:!!card&&card.scrollWidth>card.clientWidth+1,pageOverflow:document.documentElement.scrollWidth>innerWidth,save:rect(document.querySelector(".pm-primary")),fields:[...document.querySelectorAll("[data-advanced-field]")].map(el=>({field:el.dataset.advancedField,rect:rect(el),style:style(el),shared:el.classList.contains("ds-input"),invalid:el.getAttribute("aria-invalid"),describedby:el.getAttribute("aria-describedby")})),active:document.activeElement?.dataset?.advancedField||document.activeElement?.className,focusVisible:document.activeElement?.matches(":focus-visible"),errors:[...document.querySelectorAll(".pm-field-error")].map(el=>({text:el.textContent,rect:rect(el)})),stylesheets:[...document.styleSheets].map(sheet=>new URL(sheet.href).pathname)};})()');
      geometry.overlays=await evaluate('(()=>{const result=[];for(const selector of ["#modalCard","#confirmCard","#actionMenu",".ui3-inline-menu"]){const el=document.querySelector(selector);if(!el||el.closest("[hidden]"))continue;const r=el.getBoundingClientRect();result.push({selector,x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height,horizontalOverflow:el.scrollWidth>el.clientWidth+1});}return result;})()');
      report.captures.push({id,file:id+'.png',sha256:sha(bytes),method:'offscreen-paint-after-animation-frames',geometry});checkpoint();
      check(!geometry.cardOverflow&&!geometry.pageOverflow,id+': no horizontal overflow');
      if(geometry.save)check(geometry.save.y>=0&&geometry.save.bottom<=geometry.viewport.height,id+': save reachable');
      for(const f of geometry.fields.filter(f=>['userAgent','originator'].includes(f.field)))check(f.shared&&f.rect.width>0&&f.rect.x>=geometry.card.x&&f.rect.right<=geometry.card.right,id+': '+f.field+' shared input fits');
      for(const overlay of geometry.overlays)check(overlay.x>=-1&&overlay.y>=-1&&overlay.right<=geometry.viewport.width+1&&overlay.bottom<=geometry.viewport.height+1&&!overlay.horizontalOverflow,id+': '+overlay.selector+' overlay fits viewport');
      return geometry;
    };
    const buttonText = async (root, text) => {
      const selector = await evaluate('(()=>{const el=[...document.querySelectorAll('+JSON.stringify(root+' button')+')].find(el=>el.textContent.trim()==='+JSON.stringify(text)+');if(!el)return null;el.dataset.dec22Target="true";return "[data-dec22-target]";})()');
      assert.ok(selector,'button exists: '+text);await point(selector);await evaluate('document.querySelector("[data-dec22-target]")?.removeAttribute("data-dec22-target")');
    };
    await win.loadURL(origin+'/');await wait('window.__ready===true','production modules loaded');win.show();win.focus();win.webContents.focus();await tick(100);
    const prefs=win.webContents.getLastWebPreferences();
    report.sandbox={sandbox:prefs.sandbox,contextIsolation:prefs.contextIsolation,nodeIntegration:prefs.nodeIntegration,noSandboxSwitch:app.commandLine.hasSwitch('no-sandbox'),offscreen:prefs.offscreen};
    check(prefs.sandbox&&prefs.contextIsolation&&!prefs.nodeIntegration&&!report.sandbox.noSandboxSwitch,'normal sandbox preferences');
    if(!process.argv.includes('--sessions'))for(const theme of ['dark','light']) for(const [width,height,fontScale] of [[1320,820,1],[700,600,1],[700,600,1.5]]) {
      const id='headers-'+(width===700?'narrow':'wide')+'-'+theme+(fontScale===1.5?'-font150':'');const start=report.checks.length;
      try {
        win.setContentSize(width,height);await evaluate('document.documentElement.dataset.theme='+JSON.stringify(theme)+';document.documentElement.style.setProperty("--font-scale",'+JSON.stringify(String(fontScale))+');window.__calls=[];');
        await point('#dec22-open');await wait('!!document.querySelector(".pm-advanced-entry")','dialog open');await point('.pm-advanced-entry');await wait('!!document.querySelector("[data-advanced-field=userAgent]")','advanced input');
        check(await evaluate('document.querySelector("[data-advanced-field=userAgent]").maxLength===256&&document.querySelector("[data-advanced-field=originator]").maxLength===256'),id+': bounded fields');
        await point('[data-advanced-field=userAgent]','hover');await capture(id+'-default-hover');
        await point('[data-advanced-field=userAgent]');await key('Tab');
        check(await evaluate('document.activeElement===document.querySelector("[data-advanced-field=originator]")&&document.activeElement.matches(":focus-visible")'),id+': trusted Tab focus-visible',await evaluate('({active:document.activeElement?.outerHTML,focused:document.hasFocus()})'));
        await fill('[data-advanced-field=userAgent]','Invalid-中文');await fill('[data-advanced-field=originator]','!invalid-originator');
        const p=await point('.pm-primary','pressed');win.webContents.sendInputEvent({type:'mouseUp',x:p.x,y:p.y,button:'left',clickCount:1});
        await wait('document.querySelectorAll(".pm-field-error").length>=1','header error');
        check(await evaluate('window.__calls.length===0'),id+': invalid headers block API');
        check(await evaluate('document.activeElement===document.querySelector("[data-advanced-field=userAgent]")&&document.activeElement.getAttribute("aria-invalid")==="true"'),id+': error focuses User-Agent');
        await capture(id+'-invalid');
        const ua='Dec22-Synthetic-Client/1.0 (Windows; UI-Acceptance; Long-English-Header-For-Layout)';const org='dec22-synthetic-ui-acceptance-long-originator-identifier';
        await fill('[data-advanced-field=userAgent]',ua);await fill('[data-advanced-field=originator]',org);await key('Tab');await capture(id+'-corrected');
        await point('.pm-primary');await wait('window.__calls.some(c=>c.kind==="commit")&&!document.querySelector(".pm-dialog-card")','save completes');
        const payload=await evaluate('window.__calls.filter(c=>c.kind==="draft").at(-1)?.request.draft');
        check(payload?.connection?.headers?.['User-Agent']===ua&&payload?.connection?.headers?.Originator===org,id+': saveProviderDraft connection.headers payload');
        check(await evaluate('window.__calls.filter(c=>c.kind==="commit").length===1'),id+': one commit after correction');
        await point('#dec22-open');await wait('!!document.querySelector(".pm-advanced-entry")','reopen dialog');await point('.pm-advanced-entry');
        check(await evaluate('document.querySelector("[data-advanced-field=userAgent]").value==='+JSON.stringify(ua)+'&&document.querySelector("[data-advanced-field=originator]").value==='+JSON.stringify(org)),id+': reopened values via snapshot double');
        await capture(id+'-reopened');await key('Escape');await wait('!document.querySelector("[data-advanced-view]")','Escape returns to configuration');
        check(await evaluate('!document.querySelector("#modal").hidden'),id+': Escape returns to setup');
        await key('Escape');await wait('document.querySelector("#modal").hidden','second Escape closes clean reopened dialog');
        report.scenarios.push({id,passed:report.checks.slice(start).every(c=>c.passed),checks:report.checks.length-start});
      } catch(error) {
        report.failures.push({scenario:id,message:error.message,stack:error.stack});report.scenarios.push({id,passed:false,checks:report.checks.length-start});
        try {await capture(id+'-failure');} catch {}
        await win.loadURL(origin+'/');await wait('window.__ready===true','reset fixture after recorded failure');win.focus();win.webContents.focus();
      }
    }
    report.trustedInput=await evaluate('({pointer:window.__trusted.filter(e=>e.type==="pointerdown").length,keyboard:window.__trusted.filter(e=>e.type==="keydown").length,input:window.__trusted.filter(e=>e.type==="input").length})');
    if(!process.argv.includes('--sessions'))check(report.trustedInput.pointer>0&&report.trustedInput.keyboard>0&&report.trustedInput.input>0,'trusted header input events observed',report.trustedInput);
    if(process.argv.includes('--all')||process.argv.includes('--sessions')) {
      report.doubles.push('production app.js linked with existing test bundler; fetch/EventSource offline doubles; downloads intercepted');
      report.unverified=report.unverified.filter(item=>item!=='other bugs pending driver extension');
      for(const theme of ['dark','light']) {
        const start=report.checks.length;const id='sessions-'+theme;
        try {
          win.setContentSize(theme==='dark'?1320:700,theme==='dark'?820:600);
          await win.loadURL(origin+'/app-fixture');await wait('window.__appReady===true','production app bundle');
          win.focus();win.webContents.focus();await tick(250);
          await evaluate('document.documentElement.dataset.theme='+JSON.stringify(theme)+';S.hasProject=true;S.cwd="/fixture/project";S.bridgeState="ready";S.restoring=false;showChat();applyProjectState();setRuntimeTransport({online:true,recovering:false});');
          for(const [prefix,accept] of [['请看：','Enter'],['请看（','Tab'],['请看，','Enter'],['请看、','Tab']]) {
            await fill('#input',prefix+'@hel');await wait('[...document.querySelectorAll(".ui3-inline-title")].some(el=>el.textContent==="docs/hello.md")','Chinese punctuation file candidate');
            if(prefix==='请看：')await capture(id+'-chinese-mention');
            await key(accept);
            check(await evaluate('document.querySelector("#input").value==='+JSON.stringify(prefix+'docs/hello.md ')),id+': '+prefix+' @ mention '+accept+' preserves punctuation and inserts plain path');
            check(await evaluate('!window.__appCalls.some(c=>c.body?.type==="prompt"||c.body?.command?.type==="prompt")'),id+': mention acceptance never sends');
          }
          await fill('#input','');await evaluate('S.state={sessionId:"unsent-classic",sessionFileName:"unsent.jsonl",messageCount:0};');
          await point('#btnMore');check(await evaluate('!document.querySelector("#modalCard #btnShare")'),id+': unsent Classic hides export');
          await capture(id+'-classic-unsent-more');await key('Escape');
          await evaluate('window.__items=[__item("A"),__item("B"),{...__item("Draft"),owner:null,nativeSessionId:null,lifecycle:"draft"}];seedRuntimeSnapshot({backendInstance:"app-fixture",items:__items});focusRuntimeById(__ids.Draft);');await tick(180);
          await point('#btnMore');check(await evaluate('!document.querySelector("#modalCard #btnShare")'),id+': ownerless Runtime hides export');await capture(id+'-runtime-unsent-more');await key('Escape');
          await evaluate('focusRuntimeById(__ids.A);window.__messageCount=0;window.__appCalls=[];');await tick(180);
          await point('#btnMore');check(await evaluate('!!document.querySelector("#modalCard #btnShare")'),id+': live owner can request export eligibility');
          await point('#btnShare');await wait('document.querySelector("#toasts").textContent.includes("先发送")','zero native message notice');
          check(await evaluate('!window.__appCalls.some(c=>c.path==="/api/session-export")'),id+': zero-message Runtime never calls session-export');await capture(id+'-runtime-zero-message');
          while(await evaluate('!!document.querySelector("#toasts .ui4-feedback-toast-close")'))await point('#toasts .ui4-feedback-toast-close');
          await evaluate('window.__messageCount=2;window.__appCalls=[];');await point('#btnMore');await point('#btnShare');
          await wait('window.__appCalls.some(c=>c.path==="/api/session-export")','Runtime export request');
          check(await evaluate('JSON.parse(window.__appCalls.find(c=>c.path==="/api/session-export").headers["X-Pi-Gui-Runtime-Owner"]).conversationId===__ids.A'),id+': sent Runtime export carries captured owner');
          await evaluate('window.__setupRecovery=()=>{const item=__item("Recovery"),old={...item.owner,backendInstance:"old-backend"};item.owner=old;window.__origin={item,owner:old};if(!markPendingRun(__origin,"<synthetic saved input> 合成暂存输入","old-request-"+document.documentElement.dataset.theme))throw Error("cannot create recovery fixture");item.owner={...old,backendInstance:"app-fixture"};__items=[item,__item("B")];seedRuntimeSnapshot({backendInstance:"app-fixture",items:__items});focusRuntimeById(item.conversationId);setSelectedSession(item.conversationId);document.querySelector("#dec22-sidebar-row")?.remove();const row=createSidebarPreviewRow({conversationId:item.conversationId,sessionId:item.nativeSessionId,title:"恢复暂存验收"},()=>{},"/fixture/project");row.id="dec22-sidebar-row";document.querySelector("#projects").append(row);};__setupRecovery();');
          await wait('!!document.querySelector(".rtc-recovery-record")','recovery card');
          while(await evaluate('!!document.querySelector("#toasts .ui4-feedback-toast-close")'))await point('#toasts .ui4-feedback-toast-close');
          await fill('#runtimeView textarea','独立输入框草稿 keep composer');
          await point('#dec22-sidebar-row .pj-sess-menu-trigger');await capture(id+'-recovery-menu');await buttonText('#actionMenu','丢弃暂存输入');
          await wait('!document.querySelector("#confirmLayer").hidden','discard confirmation');
          check(await evaluate('document.querySelector("#confirmCard").textContent.includes("<synthetic saved input>")&&!document.querySelector("#confirmCard synthetic")'),id+': confirmation shows saved text safely');
          check(await evaluate('document.querySelector("#confirmCard").textContent.includes("标记为已丢弃")&&document.querySelector("#confirmCard").textContent.includes("原始本地记录可能继续保留")'),id+': confirmation describes logical discard');
          await capture(id+'-recovery-confirm');await key('Escape');
          check(await evaluate('!!document.querySelector(".rtc-recovery-record")'),id+': cancel preserves recovery card');
          await point('#dec22-sidebar-row .pj-sess-menu-trigger');await buttonText('#actionMenu','丢弃暂存输入');await wait('!document.querySelector("#confirmLayer").hidden','second discard confirmation');
          await evaluate('window.__rawUnsettledBefore=Object.fromEntries(Object.keys(localStorage).filter(key=>key.endsWith(":unsettled")).map(key=>[key,localStorage.getItem(key)]));');
          await point('#confirmCard button.danger');await wait('!document.querySelector(".rtc-recovery-record")','confirmed recovery discarded');
          await wait('document.querySelector("#confirmLayer").hidden','discard confirmation completes');
          check(await evaluate('getComputedStyle(document.querySelector("#confirmLayer")).display==="none"'),id+': completed confirmation is visually hidden');
          check(await evaluate('Object.entries(window.__rawUnsettledBefore).every(([key,value])=>localStorage.getItem(key)===value)&&Object.keys(localStorage).some(key=>key.includes(":discarded:"))'),id+': logical discard preserves shared unsettled bytes and writes a separate marker');
          check(await evaluate('document.querySelector("#runtimeView textarea").value==="独立输入框草稿 keep composer"'),id+': discard preserves composer draft');
          await capture(id+'-recovery-discarded');
          await point('#dec22-sidebar-row .pj-sess-menu-trigger');check(await evaluate('![...document.querySelectorAll("#actionMenu button")].some(el=>el.textContent==="丢弃暂存输入")'),id+': discarded entry disappears');await key('Escape');
          check(await evaluate('!window.__appCalls.some(c=>c.body?.type==="prompt"||c.body?.command?.type==="prompt")'),id+': discard sends no prompts');
          check(await evaluate('window.__appErrors.length===0'),id+': no uncaught app errors',await evaluate('window.__appErrors'));
          const trusted=await evaluate('window.__appTrusted');check(trusted.pointer>0&&trusted.keyboard>0&&trusted.input>0,id+': trusted app interactions observed',trusted);
          report.scenarios.push({id,passed:report.checks.slice(start).every(c=>c.passed),checks:report.checks.length-start});
        }catch(error){report.failures.push({scenario:id,message:error.message,stack:error.stack});report.scenarios.push({id,passed:false,checks:report.checks.length-start});try{await capture(id+'-failure');}catch{}}
      }
    }
    report.blockedNetwork=blocked;check(blocked.length===0,'no external network attempted');
  } catch(error) {report.failures.push({phase:'driver',message:error.message,stack:error.stack});}
  finally {
    report.sources=[...served].map(([file,bytes])=>({file:path.relative(ROOT,file).split(path.sep).join('/'),sha256:sha(bytes),bytes:bytes.length,unchangedAtEnd:fs.existsSync(file)&&sha(fs.readFileSync(file))===sha(bytes)}));
    report.sources.push({file:'tests/dec22-bugs-electron.cjs',sha256:sha(fs.readFileSync(__filename))});
    report.sources.push({file:'tests/esm-bundle.cjs',sha256:sha(fs.readFileSync(path.join(ROOT,'tests/esm-bundle.cjs')))});
    for(const capture of report.captures){capture.retained=retainCapture(capture.id);capture.temporaryPath=path.join(out,capture.file);}
    report.sourceChangedDuringRun=report.sources.filter(source=>source.unchangedAtEnd===false).map(source=>source.file);report.ended=new Date().toISOString();
    if(report.sourceChangedDuringRun.length)report.failures.push({phase:'identity',message:'Sources changed during acceptance',files:report.sourceChangedDuringRun});
    report.result={passed:report.checks.filter(c=>c.passed).length,failed:report.checks.filter(c=>!c.passed).length,errors:report.failures.filter(f=>!('passed' in f)).length,scenarios:report.scenarios.length,captures:report.captures.length};checkpoint();
    if(win&&!win.isDestroyed())win.destroy();if(server)await new Promise(resolve=>server.close(resolve));
    console.log(JSON.stringify({result:report.result,failures:report.failures,evidence:out}));app.exit(report.failures.length?1:0);
  }
}

function browserAppBoot() {
  window.__appCalls=[];window.__appErrors=[];window.__messageCount=2;window.__downloads=[];
  window.__appTrusted={pointer:0,keyboard:0,input:0};for(const [name,counter] of [['pointerdown','pointer'],['keydown','keyboard'],['input','input']])document.addEventListener(name,event=>{if(event.isTrusted)window.__appTrusted[counter]++;},true);
  addEventListener('error',event=>window.__appErrors.push(event.message));
  window.EventSource=class {addEventListener(){} removeEventListener(){} close(){}};
  HTMLAnchorElement.prototype.click=function(){window.__downloads.push(this.download);};
  const response=value=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
  window.__ids={A:'11111111-1111-4111-8111-111111111111',B:'22222222-2222-4222-8222-222222222222',Draft:'33333333-3333-4333-8333-333333333333',Recovery:'44444444-4444-4444-8444-444444444444'};
  window.__owner=id=>({backendInstance:'app-fixture',projectId:'project',repoId:null,workspaceId:'project-fixture',workspaceEpoch:'epoch',conversationId:__ids[id],runtimeId:'runtime-'+id,runtimeGeneration:'generation-1',sessionId:'native-'+id});
  window.__item=id=>({conversationId:__ids[id],kind:'project',title:'验收会话 '+id,titleRevision:1,nativeSessionId:'native-'+id,hasHistory:false,revision:1,lifecycle:'ready',activity:'idle',workspace:{projectId:'project',repoId:null,workspaceId:'project-fixture',workspaceEpoch:'epoch',cwd:'/fixture/project'},owner:__owner(id)});
  window.fetch=async(input,options={})=>{
    const url=new URL(input,location.href),body=options.body?JSON.parse(options.body):null;
    const headers=Object.fromEntries(new Headers(options.headers||{}));
    // Preserve the production spelling for inspection while normalizing actual Headers.
    if(headers['x-pi-gui-runtime-owner'])headers['X-Pi-Gui-Runtime-Owner']=headers['x-pi-gui-runtime-owner'];
    window.__appCalls.push({path:url.pathname,body,headers});
    if(url.pathname==='/api/status')return response({ok:true,cwd:'',hasProject:false});
    if(url.pathname==='/api/projects')return response({ok:true,active:'',items:[]});
    if(url.pathname==='/api/runtime-sessions'){
      if(!body)return response({ok:true,backendInstance:'app-fixture',items:window.__items||[]});
      if(body.action==='read')return response({ok:true,data:body.command?.type==='get_state'?{sessionId:body.owner.sessionId,sessionFileName:'runtime.jsonl',messageCount:window.__messageCount,model:{provider:'fixture',id:'fixture',name:'fixture',input:['text']}}:body.command?.type==='get_messages'?{messages:[]}:{models:[]}});
      return response({ok:true});
    }
    if(url.pathname==='/api/plans/relations')return response({ok:true,matches:[]});
    if(url.pathname==='/api/session-export')return new Response('<html>synthetic export</html>',{headers:{'content-type':'text/html'}});
    if(url.pathname==='/api/files')return response({ok:true,workspace:{id:'fixture',generation:1},files:[]});
    if(url.pathname==='/api/files/search')return response({ok:true,matches:[{path:'docs/hello.md',type:'file'}]});
    if(url.pathname==='/api/session-titles')return response({ok:true,settings:{enabled:false},capability:{supported:false}});
    return response({ok:true,items:[],sessions:[],files:[],providers:[],models:[],isRepo:false,capabilities:{}});
  };
}
