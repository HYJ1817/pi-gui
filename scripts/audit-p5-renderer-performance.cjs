/* Offline production-renderer audit. Normal Electron sandbox, actual index/CSS
 * and native ES modules; deterministic loopback API fixtures, no Pi/model.
 * Each timed sample reloads the page, rebuilds the same initial fixture, and
 * receives one native mouse click. Video capture runs outside timed samples. */
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const http = require('node:http'), crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const RUNNER_ROOT = path.resolve(__dirname, '..');
function option(name, fallback) { const at = process.argv.indexOf(name); return at >= 0 ? process.argv[at + 1] : fallback; }
const sourceRoot = path.resolve(option('--source-root', RUNNER_ROOT));
const output = path.resolve(option('--output', path.join(os.tmpdir(), `pi-p5-renderer-${Date.now()}`, 'report.json')));
const iterations = Number(option('--iterations', '30'));
const scales = option('--scales', '1,100,399,400,401,1000').split(',').map(Number);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
if (!Number.isInteger(iterations) || iterations < 1 || scales.some(n => !Number.isInteger(n) || n < 1)) throw Error('invalid_sample_configuration');

if (!process.versions.electron) {
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-p5-renderer-'));
  fs.mkdirSync(path.join(world, 'profile'));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  // Only writable fixture/profile paths get a low integrity label. Applying
  // that label to the runtime itself reproduces the known Windows pre-JS crash.
  if (process.platform === 'win32') for (const dir of [path.join(world, 'profile'), path.dirname(output)]) {
    execFileSync('icacls.exe', [dir, '/setintegritylevel', '(OI)(CI)L'], { windowsHide: true, stdio: 'ignore' });
  }
  const env = { ...process.env, PI_P5_RENDERER_WORLD: world };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const original = require('electron');
  let executable = original;
  if (process.argv.includes('--copy-electron')) {
    const copy = path.join(world, 'electron'); fs.cpSync(path.dirname(original), copy, { recursive: true });
    executable = path.join(copy, path.basename(original));
  }
  const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const runtimeIdentity = { sourceExecutable: original, executable, sourceSha256: digest(original), copiedSha256: digest(executable) };
  assert.equal(runtimeIdentity.sourceSha256, runtimeIdentity.copiedSha256);
  fs.writeFileSync(path.join(world, 'runtime-identity.json'), JSON.stringify(runtimeIdentity));
  const child = spawn(executable, [__filename, ...process.argv.slice(2)], { env, stdio: 'inherit', windowsHide: true });
  child.on('error', error => { console.error(error); process.exitCode = 1; });
  child.on('exit', (code, signal) => {
    if (code !== 0) console.error(`renderer audit exited code=${code} signal=${signal || 'none'} fixture=${world}`);
    process.exitCode = code ?? 1;
  });
} else main().then(() => require('electron').app.exit(0)).catch(error => { console.error(error); require('electron').app.exit(1); });

function fixture(count, revision) {
  return Array.from({ length: count }, (_, i) => ({ id: `history-${i}`, conversationId: `conversation-${i}`,
    sessionId: `native-${i}`, title: `Fixture session ${String(i + 1).padStart(4, '0')}${revision ? ' refreshed' : ''}`,
    archived: false, lifecycle: 'ready', activity: i === count - 1 ? 'running' : 'idle',
    messageCount: 2 + revision, createdAt: new Date(1700000000000 + i * 1000).toISOString(), updatedAt: 1700000000000 + i * 1000 })).reverse();
}

const driver = `
import { renderProjectPreviewRows } from '/sessions.js';
import { fetchSessions } from '/api.js';
import { S } from '/state.js';
S.hasProject=true; S.restoring=false; S.bridgeState='ready';
const params=new URL(location.href).searchParams,count=Number(params.get('count'));
const project='C:/fixture/p5-renderer';
document.documentElement.dataset.theme='dark';
document.getElementById('title').textContent='Renderer performance fixture';
const host=document.getElementById('projects');
host.replaceChildren();
const header=document.createElement('div');header.className='pj-item is-active';
header.textContent='Fixture project';host.append(header);
const box=document.createElement('div');box.className='pj-sessions';host.append(box);
const area=document.createElement('div');area.className='pj-sess-list';box.append(area);
const button=document.createElement('button');button.id='p5Refresh';button.type='button';button.className='nav-item';
button.textContent='Refresh fixture sessions';document.querySelector('.rail-nav').append(button);
const motionButton=document.createElement('button');motionButton.id='p5Motion';motionButton.type='button';
motionButton.className='nav-item';motionButton.textContent='Add fixture session';document.querySelector('.rail-nav').append(motionButton);
const paint=rows=>renderProjectPreviewRows(area,rows,project,()=>{},null,null,{animate:true});
const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
const longtasks=[];new PerformanceObserver(list=>longtasks.push(...list.getEntries().map(e=>({startTime:e.startTime,duration:e.duration}))))
 .observe({entryTypes:['longtask']});
window.__p5={ready:false,result:null,error:null};
let revision=0,oldRows;
const initial=await fetchSessions(project+'?count='+count+'&revision=0');
// Fixture parameters are part of the opaque project hint only in this local
// harness; the fixture service parses them and never resolves a filesystem path.
paint(initial.sessions);await Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));
await document.fonts.ready;await frame();await frame();
oldRows=[...area.children];
button.addEventListener('click',async event=>{
 try {
  const started=performance.now(),eventStarted=event.timeStamp;
  const frameGaps=[];let lastFrame=started,tracking=true;
  const heartbeat=now=>{frameGaps.push(now-lastFrame);lastFrame=now;if(tracking)requestAnimationFrame(heartbeat)};
  requestAnimationFrame(heartbeat);
  const data=await fetchSessions(project+'?count='+count+'&revision='+(++revision));
  const responseReady=performance.now(),renderStart=performance.now();paint(data.sessions);
  const renderEnd=performance.now();
  const identity=[...area.children].every((row,i)=>row===oldRows[i]);
  const keys=[...area.children].map(row=>row.dataset.rowKey);
  await frame();await frame();const ended=performance.now();tracking=false;frameGaps.push(ended-lastFrame);
  const tasks=longtasks.filter(e=>e.startTime>=started&&e.startTime<ended);
  window.__p5.result={count,revision,eventToPaintMs:ended-eventStarted,clickToPaintMs:ended-started,
   responseMs:responseReady-started,renderMs:renderEnd-renderStart,afterRenderFramesMs:ended-renderEnd,
   maxFrameGapMs:Math.max(0,...frameGaps),
   longTaskCount:tasks.length,longTaskTotalMs:tasks.reduce((s,e)=>s+e.duration,0),longTaskMaxMs:Math.max(0,...tasks.map(e=>e.duration)),
   identity,rowCount:area.querySelectorAll(':scope > .pj-sess').length,uniqueKeys:new Set(keys).size,
   firstKey:keys[0],lastKey:keys.at(-1),orbitCount:area.querySelectorAll('.session-orbit').length,
   activeAnimations:document.getAnimations().filter(a=>a.playState==='running').length,
   viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},documentHidden:document.hidden,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches};
 } catch(error){window.__p5.error=String(error?.stack||error)}
});
motionButton.addEventListener('click',()=>{
 paint([...initial.sessions,{...initial.sessions[0],id:'new-history',conversationId:'new-conversation',sessionId:'new-native',
  title:'New fixture session',activity:'idle',createdAt:new Date(1800000000000).toISOString(),updatedAt:1800000000000}]);
 window.__p5.motionStarted=true;
});
window.__p5.ready=true;
`;

async function main() {
  const { app, BrowserWindow } = require('electron');
  const world = process.env.PI_P5_RENDERER_WORLD;
  assert.ok(world && path.basename(world).startsWith('pi-p5-renderer-'));
  app.setPath('userData', path.join(world, 'profile')); app.setPath('sessionData', path.join(world, 'profile'));
  app.on('window-all-closed', () => {}); await app.whenReady();
  assert.equal(app.commandLine.hasSwitch('no-sandbox'), false);
  const pub = path.join(sourceRoot, 'public'), requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture');
    if (url.pathname === '/p5-driver.js') { res.setHeader('content-type', 'text/javascript'); res.end(driver); return; }
    if (url.pathname.startsWith('/api/')) {
      let data = { ok: true };
      if (url.pathname === '/api/sessions') {
        const hint = new URL(url.searchParams.get('project') || 'C:/fixture', 'http://fixture');
        const count = Number(hint.searchParams.get('count')), revision = Number(hint.searchParams.get('revision'));
        data = { ok: true, hasProject: true, sessions: fixture(count, revision) };
        requests.push({ route: url.pathname, count, revision });
      }
      res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(data)); return;
    }
    const file = path.resolve(pub, `.${url.pathname === '/' ? '/index.html' : url.pathname}`);
    if (!file.startsWith(path.resolve(pub) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
    res.setHeader('content-type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' })[path.extname(file)] || 'application/octet-stream');
    if (url.pathname === '/') res.end(fs.readFileSync(file, 'utf8').replace('<script type="module" src="/app.js"></script>', '<script type="module" src="/p5-driver.js"></script>'));
    else fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({ show: false, width: 1320, height: 820, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.debugger.attach('1.3');
  const read = code => win.webContents.executeJavaScript(code, true);
  const until = async (predicate, label) => {
    const end = Date.now() + 60000;
    while (Date.now() < end) { const value = await predicate(); if (value) return value; await sleep(10); }
    throw Error('timeout:' + label);
  };
  const load = async count => {
    await win.loadURL(`http://127.0.0.1:${server.address().port}/?count=${count}`);
    await until(() => read('window.__p5?.ready||window.__p5?.error'), 'fixture-ready');
    assert.equal(await read('window.__p5.error'), null);
  };
  const click = async (selector = '#p5Refresh') => {
    const point = await read(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
  };
  const validate = (result, count) => {
    assert.equal(result.count, count); assert.equal(result.rowCount, count); assert.equal(result.uniqueKeys, count);
    assert.equal(result.identity, true); assert.equal(result.firstKey, `conversation-${count - 1}`); assert.equal(result.lastKey, 'conversation-0');
    assert.equal(result.documentHidden, false, 'motion qualification needs a visible document');
    assert.equal(result.reducedMotion, false, 'audit must preserve motion'); assert.equal(result.orbitCount, 1);
  };
  const report = { schemaVersion: 1, sourceRoot, sourceHead: null, iterations, scales, createdAt: new Date().toISOString(),
    layer: 'production renderer and CSS with deterministic loopback API fixture; native mouse input',
    sandbox: { enabled: true, nodeIntegration: false, contextIsolation: true }, versions: process.versions,
    runtimeIdentity: JSON.parse(fs.readFileSync(path.join(world, 'runtime-identity.json'), 'utf8')),
    fixtureSha256: crypto.createHash('sha256').update(JSON.stringify(scales.map(n => [fixture(n, 0), fixture(n, 1)]))).digest('hex'),
    driverSha256: crypto.createHash('sha256').update(driver).digest('hex'),
    independence: 'Each action reloads the page and rebuilds initial DOM/module state; one Electron process and warm OS cache. Not process-cold or disk-cold.',
    io: 'No session JSONL disk I/O in this renderer layer. HTTP response bytes are fixture transport bytes; scanned.bytes is not physical I/O.',
    p99: 'Not estimated: 30 samples per cell are statistically insufficient for a stable P99.',
    quantiles: 'median and nearest-rank empirical P95; P95 is exploratory with n=30', samples: [], summary: [], sources: [], videos: [], shots: [] };
  try {
    if (fs.existsSync(path.join(sourceRoot, 'SOURCE_HEAD'))) report.sourceHead = fs.readFileSync(path.join(sourceRoot, 'SOURCE_HEAD'), 'utf8').trim();
    else try { report.sourceHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot, encoding: 'utf8', windowsHide: true }).trim(); } catch { /* archive snapshot */ }
    for (const file of ['public/sessions.js', 'public/session-search.js', 'public/api.js', 'public/index.html', 'public/ui/layout-motion.js', 'public/tokens.css']) {
      report.sources.push({ file, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(sourceRoot, file))).digest('hex') });
    }
    for (const count of scales) {
      for (let iteration = 0; iteration < iterations; iteration++) {
        const offset = requests.length; await load(count); await click();
        const result = await until(() => read('window.__p5?.result||window.__p5?.error'), 'painted');
        if (typeof result === 'string') throw Error(result);
        validate(result, count); assert.equal(requests.length - offset, 2, 'initial and refresh use exactly two fixture reads');
        report.samples.push({ iteration, ...result });
      }
      const samples = report.samples.filter(s => s.count === count), metrics = {};
      for (const key of ['eventToPaintMs', 'clickToPaintMs', 'responseMs', 'renderMs', 'afterRenderFramesMs', 'maxFrameGapMs', 'longTaskMaxMs']) {
        const sorted = samples.map(s => s[key]).sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
        metrics[key] = { median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
          p95: sorted[Math.ceil(sorted.length * 0.95) - 1], min: sorted[0], max: sorted.at(-1) };
      }
      report.summary.push({ count, samples: samples.length, metrics });
      fs.writeFileSync(output, JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ count, samples: samples.length, render: metrics.renderMs, clickToPaint: metrics.clickToPaintMs }));
    }
    if (!process.argv.includes('--no-video')) await recordRepresentative({ app, BrowserWindow, world, win, read, load, click, until, report, count: scales.at(-1) });
    report.requestCount = requests.length;
    fs.writeFileSync(output, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ report: output, samples: report.samples.length, videos: report.videos.length }));
  } finally { win.destroy(); await new Promise(resolve => server.close(resolve)); }
}

async function recordRepresentative({ BrowserWindow, world, win, read, load, click, until, report, count }) {
  await load(count);
  const recorderFile = path.join(world, 'recorder.html');
  fs.writeFileSync(recorderFile, '<!doctype html><canvas id="canvas"></canvas><script>let recorder,chunks,context;window.begin=(w,h)=>{canvas.width=w;canvas.height=h;context=canvas.getContext("2d");chunks=[];recorder=new MediaRecorder(canvas.captureStream(20),{mimeType:"video/webm;codecs=vp9",videoBitsPerSecond:2500000});recorder.ondataavailable=e=>chunks.push(e.data);recorder.start(100)};window.frame=async data=>{const image=new Image;image.src=data;await image.decode();context.drawImage(image,0,0)};window.end=()=>new Promise(resolve=>{recorder.onstop=async()=>{const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer());let value="";for(let i=0;i<bytes.length;i+=8192)value+=String.fromCharCode(...bytes.subarray(i,i+8192));resolve(btoa(value))};recorder.stop()})</script>');
  const recorder = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  try {
    await recorder.loadFile(recorderFile); const size = (await win.webContents.capturePage()).getSize();
    await recorder.webContents.executeJavaScript(`begin(${size.width},${size.height})`);
    let running = true, frames = 0; const started = Date.now();
    const capture = async name => { const file = path.join(path.dirname(output), name); fs.writeFileSync(file, (await win.webContents.capturePage()).toPNG()); report.shots.push(file); };
    const loop = (async () => { while (running) {
      const tick = Date.now(), image = await win.webContents.capturePage();
      await recorder.webContents.executeJavaScript(`frame(${JSON.stringify('data:image/jpeg;base64,' + image.toJPEG(78).toString('base64'))})`);
      frames++; await sleep(Math.max(1, 50 - (Date.now() - tick)));
    } })();
    try {
      await capture('renderer-first.png'); await sleep(150); await click('#p5Motion');
      await sleep(90); await capture('renderer-mid.png');
      report.recordedMotion = await read(`({started:window.__p5.motionStarted, finiteAnimations:document.getAnimations().filter(a=>a.playState==='running'&&a.effect?.getTiming().iterations!==Infinity).length,orbitAnimations:document.querySelector('.session-orbit')?.getAnimations({subtree:true}).filter(a=>a.playState==='running').length||0})`);
      assert.equal(report.recordedMotion.started, true); assert.ok(report.recordedMotion.finiteAnimations > 0, 'recorded production list motion is running');
      await until(() => read('window.__p5.motionStarted'), 'video-motion');
      await sleep(450); await capture('renderer-end.png');
    } finally { running = false; await loop; }
    const file = path.join(path.dirname(output), 'renderer-refresh.webm');
    const bytes = Buffer.from(await recorder.webContents.executeJavaScript('end()'), 'base64'); fs.writeFileSync(file, bytes);
    report.videos.push({ file, bytes: bytes.length, frames, elapsedMs: Date.now() - started, count, viewport: size,
      timingIncluded: false, note: 'Real-speed separate run; capturePage load excluded from 30 samples. Existing CSS orbit and production list motion remain enabled.' });
  } finally { recorder.destroy(); }
}
