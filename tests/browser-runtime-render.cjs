'use strict';
// Opt-in real Chromium for browser chrome only. The native Electron bridge is a fixture.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const root=path.resolve(__dirname,'..');
const out=process.env.PI_GUI_BROWSER_EVIDENCE || fs.mkdtempSync(path.join(os.tmpdir(),'pi-gui-p1-render-evidence-'));
const {launchChromium}=require(path.join(root,'tests/fixtures/provider-auth-rebuild-cdp.cjs'));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'pi-gui-p1-chromium-'));
const pub=path.join(root,'public');
const html=`<!doctype html><html lang="zh-CN" data-theme="dark"><head><meta charset="utf-8">
<link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/ui/surface-materials.css"><link rel="stylesheet" href="/ui/primitives.css"><link rel="stylesheet" href="/styles.css">
</head><body><main id="fixture" style="display:flex;flex-direction:column;width:min(460px,54vw);margin:12px auto;border:1px solid var(--ds-border);height:min(500px,86vh)"></main>
<script type="module">
import {createBrowserSurface} from '/browser-pane.js';
const target = document.getElementById('fixture');
let watch;
let current={available:true,enabled:true,runtime:true,control:'agent',busy:false};
const next=control=>{current={...current,control};watch?.(current);return {ok:true};};
const noop=()=>()=>{};
const bridge={onState:noop,onNotice:noop,onAgentState: cb =>{watch=cb;return noop();},setOccluded(){},setBounds(){},
  setAgentControl:v=>{current={...current,enabled:v};watch?.(current);},takeAgentControl:()=>next('user'),returnAgentControl:()=>next('idle'),
  agentStatus:()=>current};
const pane={root:target,open(){},onViewport:noop,onOccluded:noop,refresh(){}};
const surface=createBrowserSurface({target,pane,bridge,surfaceName:'runtime-browser',onRequestClose(){}});
surface.ui.external.hidden=true;
surface.openFromAgent();
window.fixtureControl=next;
</script></body></html>`;
(async()=>{
  let browser;
  const server=http.createServer((req,res)=>{
    const pathname=new URL(req.url,'http://127.0.0.1').pathname;
    if(pathname==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(html);}
    const file=path.resolve(pub,'.'+pathname);
    if(!file.startsWith(pub+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return;}
    if(file.endsWith('.css'))res.setHeader('Content-Type','text/css');
    if(file.endsWith('.js'))res.setHeader('Content-Type','text/javascript; charset=utf-8');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl='http://127.0.0.1:'+server.address().port;
  try{
    browser=await launchChromium({baseUrl,profile:path.join(temp,'profile')});
    await browser.cdp.send('Page.navigate',{url:baseUrl});
    for(let i=0;i<75&&!await browser.evaluate('typeof window.fixtureControl === "function"');i++)await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(await browser.evaluate('typeof window.fixtureControl'), 'function');
    fs.mkdirSync(out,{recursive:true});
    for(const [theme,width,height] of [['dark',1320,820],['light',1320,820],['dark',700,600],['light',700,600]]){
      await browser.cdp.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await browser.evaluate(`document.documentElement.dataset.theme='${theme}';window.fixtureControl('agent')`);
      const button='#browserAgentControl';
      assert.equal(await browser.evaluate(`document.querySelector('${button}').getAttribute('aria-label')`),'接管此标签页');
      assert.equal(await browser.evaluate("document.querySelector('.browser-empty p').textContent"),'在上方输入网站或开发服务的地址。');
      await browser.click(button);
      assert.equal(await browser.evaluate("document.querySelector('#browserAgentStatus').textContent"),'你正在控制此标签页');
      assert.equal(await browser.evaluate("document.querySelector('#browserAgentControl').textContent"),'交还控制');
      await browser.hover('#fixture');
      const visible=await browser.evaluate(`(()=>{const r=document.querySelector('${button}').getBoundingClientRect();return r.width>0&&r.right<=innerWidth&&r.height>0})()`);
      assert.ok(visible);
      const frame=await browser.cdp.send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(out,`browser-control-${theme}-${width}.png`),Buffer.from(frame.data,'base64'));
      await browser.click(button);
      assert.equal(await browser.evaluate("document.querySelector('#browserAgentStatus').textContent"),'Agent 可操作浏览器');
    }
    console.log('Chromium renderer-only visual fixture: 24/24, 4 PNG');
    console.log(out);
  } finally {
    await browser?.close();
    server.close();
    try{fs.rmSync(temp,{recursive:true,force:true,maxRetries:5});}catch{}
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
