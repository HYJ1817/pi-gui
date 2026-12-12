// TEMP-only packaged acceptance entry. No production environment switch loads it.
// The real updater, preload, main, backend and renderer run unchanged except for
// the fixture executable/uninstaller identity applied to the copied package.
const fs=require('node:fs'),path=require('node:path');
const {app,BrowserWindow,dialog,net}=require('electron');
const world=process.env.PI_UPDATE_E2E_WORLD;
if(!world||!path.isAbsolute(world))throw Error('missing isolated acceptance directory');
// Per-run state (window markers, fault injection, quit log) may live in a
// scenario directory while the shared release fixture stays in the world.
const runDir=process.env.PI_UPDATE_E2E_RUN_DIR||world;
if(!path.isAbsolute(runDir))throw Error('missing isolated run directory');
app.commandLine.appendSwitch('remote-debugging-port',process.env.PI_UPDATE_E2E_CDP);
app.commandLine.appendSwitch('disable-background-networking');
app.on('session-created',session=>session.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!loopback(details.url)})));
const release=JSON.parse(fs.readFileSync(path.join(world,'release.json'),'utf8'));
function info(){return {...release,currentVersion:app.getVersion(),updateAvailable:app.getVersion()!==release.latestVersion};}
const mode=require('./app-update.cjs'),detect=mode.detectMode;
// The installer copy omits global HKCU/shortcut writes. Reuse the exact realpath
// and uninstaller checks with this explicitly owned installation directory.
mode.detectMode=options=>detect({...options,readInstall:()=>path.dirname(process.execPath)});
const originalFetch=globalThis.fetch;
globalThis.fetch=async(url,options)=>{
  if(String(url).includes('/api/update'))return new Response(JSON.stringify(info()));
  if(!loopback(url))throw Error('fixture_external_fetch_blocked');
  return originalFetch(url,options);
};
function loopback(value){try{return ['127.0.0.1','localhost','[::1]'].includes(new URL(String(value)).hostname);}catch{return false;}}
// The product downloader uses its dedicated Electron Session. Serve real bytes
// through that request transport; a global fetch override cannot intercept it.
// No official host is contacted, including on an unexpected fixture request.
const originalRequest=net.request.bind(net);
const installerServer=require('node:http').createServer(async(req,res)=>{
  if(req.url!=='/installer'){res.writeHead(404).end();return;}
  const file=path.join(world,'target-setup.exe');
  const stream=fs.createReadStream(file,{highWaterMark:256*1024});
  const corrupt=fs.existsSync(path.join(runDir,'corrupt-download'));let first=true;
  res.writeHead(200,{'content-length':String(fs.statSync(file).size),'content-type':'application/octet-stream'});
  res.once('close',()=>stream.destroy());
  try{
    for await(const chunk of stream){
      if(corrupt&&first)chunk[0]^=1;first=false;
      if(res.destroyed)break;
      if(!res.write(chunk))await new Promise(resolve=>{
        const done=()=>{res.removeListener('drain',done);res.removeListener('close',done);resolve();};
        res.once('drain',done);res.once('close',done);
      });
      await new Promise(resolve=>setTimeout(resolve,4));
    }
    res.end();
  }catch{res.destroy();}
});
net.request=options=>{
  const url=typeof options==='string'?options:options.url;
  const asset=url===release.release.assets[0].url;
  const target=asset?`http://127.0.0.1:${installerServer.address().port}/installer`:url;
  if(!loopback(target))throw Error('fixture_external_request_blocked');
  if(asset)fs.appendFileSync(path.join(runDir,'download-transport.jsonl'),JSON.stringify({
    route:'loopback',session:Boolean(options.session),credentials:options.credentials,useSessionCookies:options.useSessionCookies,
  })+'\n');
  return originalRequest(typeof options==='string'?target:{...options,url:target});
};
const originalDialog=dialog.showMessageBox.bind(dialog);
const originalQuit=app.quit.bind(app);
app.quit=()=>{
  const failure=path.join(runDir,'fail-quit');
  if(fs.existsSync(failure)){fs.unlinkSync(failure);throw Error('injected post-shutdown quit failure');}
  return originalQuit();
};
dialog.showMessageBox=(...args)=>{
  if(args.at(-1)?.message==='重启以安装已验证的更新？'){
    fs.writeFileSync(path.join(runDir,'native-confirm-ready'),'ready');
    if(process.env.PI_UPDATE_E2E_AUTOMATED_CONFIRM==='1'){
      fs.appendFileSync(path.join(runDir,'confirmation-fixture.jsonl'),JSON.stringify({buttons:args.at(-1).buttons,response:1})+'\n');
      return Promise.resolve({response:1});
    }
  }
  return originalDialog(...args);
};
// Observation only: lets the external harness prove the quit sequence without
// touching production code or the updater's own markers.
for(const event of ['before-quit','will-quit']){
  app.on(event,()=>{try{fs.appendFileSync(path.join(runDir,'quit-events.jsonl'),JSON.stringify({event,time:Date.now(),pid:process.pid})+'\n');}catch{}});
}
app.on('browser-window-created',(_event,win)=>{
  win.webContents.once('did-finish-load',async()=>{
    const value=info();
    await win.webContents.executeJavaScript(`(async()=>{
      const original=window.fetch;
      window.fetch=(url,options)=>String(url).includes('/api/update')?Promise.resolve(new Response(${JSON.stringify(JSON.stringify(value))},{headers:{'content-type':'application/json'}})):original(url,options);
      const update=await import('/update.js');update.cancelUpdateAuto();await update.checkForUpdate();
      const about=await import('/about.js');about.openAboutSettings();
    })()`);
    win.show();win.focus();
    fs.writeFileSync(path.join(runDir,'window-'+app.getVersion()+'.json'),JSON.stringify({version:app.getVersion(),pid:process.pid,sandbox:!app.commandLine.hasSwitch('no-sandbox')}));
  });
});
installerServer.listen(0,'127.0.0.1',()=>{installerServer.unref();require('./main.cjs');});
app.once('will-quit',()=>installerServer.close());
