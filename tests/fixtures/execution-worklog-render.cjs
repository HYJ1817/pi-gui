'use strict';

// Opt-in offscreen Chromium evidence, using the installed Electron and actual
// production styles/components. It does not launch Pi, contact a model, or
// use the user's project. Linux headless/offscreen is not sandboxed desktop proof.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '../../public');
const out = path.resolve(process.env.EXECUTION_RENDER_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-worklog-render-')));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-execution-visual-'));
fs.mkdirSync(out, { recursive: true });
app.commandLine.appendSwitch('ozone-platform', 'headless');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');
app.commandLine.appendSwitch('disable-background-networking');
app.setPath('userData', profile);

const styles = [...fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(match => match[0]).join('');
const html = `<!doctype html><html data-theme="dark"><head><meta charset="utf-8">${styles}
<style>body{margin:0;padding:24px;display:block;overflow:auto}#fixture{max-width:760px;margin:auto}</style>
</head><body><main id="fixture"></main><script type="module">
import { createExecutionTurnView } from '/execution-timeline-view.js';
const now = Date.now();
const turn = { id:'fixture', status:'running', position:{domain:'live'},
  timing:{startedAt:now-9000,evidence:'observed'} };
const group = {id:'activity',turnId:'fixture',status:'running'};
const item = (id,sequence,status,title,summary) => ({
  id,turnId:'fixture',parentId:'activity',position:{domain:'live',sequence,part:0},
  status,title,summary,kind:'tool',toolName:sequence===1?'read':'bash',
  timing:{startedAt:now-3000,evidence:'observed'},
});
const a = item('a',1,'completed','读取文件',{fileName:'index.js'});
a.timing.endedAt = now-2200;
const b = item('b',3,'running','运行命令',{command:'npm'});
function user(text) {
  const article = document.createElement('article');
  article.className = 'msg user';
  const body = document.createElement('div');
  body.className = 'msg-body';
  body.textContent = text;
  article.append(body);
  return article;
}
const input = user('检查会话执行步骤');
const steer = user('补充：保留当前执行动画');
const view = createExecutionTurnView({document});
document.querySelector('#fixture').append(view.node);
view.update({turn,group,input,items:[a,b],steers:[steer],workOrder:[
  {activityId:'a'}, {node:steer,steer:true,steerKey:'s',startedAt:now-2500}, {activityId:'b'},
]});
window.fixture = view;
window.ready = true;
</script></body></html>`;

const types = { '.js':'text/javascript', '.css':'text/css', '.woff2':'font/woff2' };
const server = http.createServer((req, res) => {
  if (req.url === '/') {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(html);
    return;
  }
  try {
    const file = path.resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
    if (!file.startsWith(root + path.sep)) throw Error('outside fixture');
    res.setHeader('content-type', types[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch {
    res.statusCode = 404;
    res.end();
  }
});

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const win = new BrowserWindow({ width:1000, height:340, show:false,
    webPreferences:{offscreen:true,sandbox:false,backgroundThrottling:false} });
  await win.loadURL('http://127.0.0.1:' + server.address().port);
  const cdp = win.webContents.debugger;
  cdp.attach('1.3');
  const resize = width => cdp.sendCommand('Emulation.setDeviceMetricsOverride',
    {width,height:340,deviceScaleFactor:1,mobile:false});
  await resize(1000);
  const evaluate = expression => win.webContents.executeJavaScript(expression);
  for (let i=0; i<50 && !await evaluate('Boolean(window.ready)'); i++) await wait(100);
  const info = await evaluate(`({ready:window.ready,folds:[...document.querySelectorAll('.execution-activity-group')].map(n=>({
    status:n.dataset.turnStatus,height:n.getBoundingClientRect().height,
    title:n.querySelector('.execution-head-title').textContent
  })),animations:document.querySelectorAll('[data-tf-active=true]').length})`);
  assert.equal(info.ready, true);
  assert.deepEqual(info.folds.map(fold => fold.status), ['completed','running']);
  assert.equal(info.animations, 2);
  console.log(JSON.stringify(info));

  async function shot(name) {
    await evaluate('document.fonts.ready.then(()=>true)');
    await wait(500);
    const { data } = await cdp.sendCommand('Page.captureScreenshot',
      {format:'png',captureBeyondViewport:true,fromSurface:true});
    const png = Buffer.from(data,'base64');
    assert.ok(png.readUInt32BE(16) >= 700 && png.readUInt32BE(20) >= 300);
    fs.writeFileSync(path.join(out,name),png);
  }
  await shot('expanded-dark.png');
  await evaluate('document.querySelectorAll(".execution-activity-group > button")[1].click()');
  await shot('collapsed-dark.png');
  const collapsed = await evaluate(`(()=>{
    const head = document.querySelectorAll('.execution-activity-group > button')[1];
    const step = head.querySelector('.execution-current-step');
    const arrow = head.querySelector('.execution-chevron');
    const title = head.querySelector('.execution-head-title');
    return { step:step.textContent, active:step.dataset.tfActive,
      gap:step.getBoundingClientRect().left-title.getBoundingClientRect().right,
      marker:arrow.querySelector('svg').getBoundingClientRect().width,
      transform:getComputedStyle(arrow).transform };
  })()`);
  assert.equal(collapsed.step,'运行命令 · npm');
  assert.equal(collapsed.active,'true');
  assert.ok(collapsed.gap >= 0 && collapsed.gap < 20);
  assert.ok(collapsed.marker >= 12);
  assert.equal(collapsed.transform,'none');
  console.log(JSON.stringify(collapsed));
  await resize(700);
  await evaluate('document.documentElement.dataset.theme="light"');
  await shot('collapsed-light-700.png');
  await evaluate('window.fixture.release()');
  console.log('rendered ' + out);
  win.destroy();
  server.close();
  app.quit();
}

app.whenReady().then(main).catch(error => {
  console.error(error);
  server.close();
  app.exit(1);
});
