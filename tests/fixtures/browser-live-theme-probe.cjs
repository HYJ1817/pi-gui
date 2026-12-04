'use strict';
// Isolated style diagnostic; does not qualify Runtime or frame behavior.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
if(!process.versions.electron){
  const {spawnSync}=require('node:child_process');
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(env.PI_GUI_BROWSER_P3_ELECTRON||require('electron'),[__filename],{cwd:path.resolve(__dirname,'../..'),env,stdio:'inherit',windowsHide:true});
  process.exit(result.status??1);
}
const {app,BrowserWindow}=require('electron');
(async()=>{
  const root=path.resolve(__dirname,'../..'),pub=path.join(root,'public'),out=fs.mkdtempSync(path.join(os.tmpdir(),'pi-gui-p3-theme-'));
  app.setPath('userData',path.join(out,'profile'));await app.whenReady();
  const server=http.createServer((req,res)=>{
    const route=new URL(req.url,'http://fixture').pathname;
    if(route==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><link rel="stylesheet" href="/tokens.css"><link rel="stylesheet" href="/ui/primitives.css"><link rel="stylesheet" href="/browser-live-preview.css"><section class="browser-live-preview"><div class="browser-live-preview-footer"><span>Browser preview</span><button class="btn ghost micro">接管</button></div></section>');return;}
    const file=path.resolve(pub,'.'+route);if(!file.startsWith(pub+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type','text/css');res.end(fs.readFileSync(file));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const win=new BrowserWindow({show:true,width:700,height:600,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  try{
    await win.loadURL('http://127.0.0.1:'+server.address().port);win.focus();win.webContents.focus();
    const result=[];
    for(const theme of ['dark','light']){
      await win.webContents.executeJavaScript('document.documentElement.dataset.theme='+JSON.stringify(theme)+';getComputedStyle(document.querySelector("button")).color');
      await new Promise(resolve=>setTimeout(resolve,500));
      result.push(await win.webContents.executeJavaScript('(()=>{const button=document.querySelector("button"),style=getComputedStyle(button);return {theme:document.documentElement.dataset.theme,color:style.color,token:style.getPropertyValue("--ds-button-ghost-ink"),background:getComputedStyle(document.querySelector("section")).backgroundColor}})()'));
      fs.writeFileSync(path.join(out,theme+'.png'),(await win.webContents.capturePage()).toPNG());
    }
    fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({out,result},null,2));
  }finally{win.destroy();server.closeAllConnections();server.close();}
})().then(()=>app.quit(),error=>{console.error(error);app.exit(1);});
