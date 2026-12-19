'use strict';
// Opt-in, offline production preview/preload/host/Chromium integration.
// Default: synthetic shell/registration replaces Pi/application composition.
// --full-renderer: unmodified renderer composition, isolated API fixtures.
// --production-app: actual main/backend/renderer, TEMP fake Pi, native sidebar.
// Browser actions, frame delivery, decoding and native input remain production.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const digest = data => createHash('sha256').update(data).digest('hex');
const shaFile = file => digest(fs.readFileSync(file));
function insideTemp(file) {
  const relative = path.relative(path.resolve(os.tmpdir()), path.resolve(file));
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'test writes must stay in TEMP');
  return path.resolve(file);
}
async function until(read, label, timeout = 14000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { const value = await read(); if (value) return value; await delay(50); }
  throw Error('Timed out: ' + label);
}
async function listen(server) {
  const blocked = new Set([1719,1720,1723,2049,3659,4045,5060,5061,6000,6566,6665,6666,6667,6668,6669,6697,10080]);
  for (let attempt=0; attempt<16; attempt++) {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    if (!blocked.has(server.address().port)) return 'http://127.0.0.1:'+server.address().port;
    await new Promise(resolve=>server.close(resolve));
  }
  throw Error('No Chromium-safe fixture port');
}
function percentile(values,p) { if(!values.length)return null;const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.min(sorted.length-1,Math.floor((sorted.length-1)*p))]; }
function summary(values) { return {n:values.length,min:values.length?Math.min(...values):null,p50:percentile(values,.5),p95:percentile(values,.95),p99:percentile(values,.99),max:values.length?Math.max(...values):null}; }
function resourceSummary(samples) {
  const average=values=>values.length?values.reduce((sum,item)=>sum+item,0)/values.length:null;
  const series=read=>{
    const first=average(samples.slice(5,15).map(read)),last=average(samples.slice(-10).map(read));
    const tail=samples.filter(item=>item.elapsedMs>=Math.max(0,(samples.at(-1)?.elapsedMs||0)-30000));
    const xs=tail.map(item=>item.elapsedMs/60000),ys=tail.map(read),mx=average(xs),my=average(ys);
    const denominator=xs.reduce((sum,x)=>sum+(x-mx)**2,0);
    return {firstStable:first,lastStable:last,growth:first===null||last===null?null:last-first,peak:samples.length?Math.max(...samples.map(read)):null,last30s:{n:tail.length,min:ys.length?Math.min(...ys):null,max:ys.length?Math.max(...ys):null,slopePerMinute:denominator?xs.reduce((sum,x,index)=>sum+(x-mx)*(ys[index]-my),0)/denominator:null}};
  };
  const types=[...new Set(samples.flatMap(item=>item.processes.map(process=>process.type)))];
  return {samples:samples.length,workingSetKiB:series(item=>item.workingSetKiB),privateBytesKiB:series(item=>item.processes.reduce((sum,process)=>sum+(process.privateBytesKiB||0),0)),mainHeapBytes:series(item=>item.mainHeapBytes),byType:Object.fromEntries(types.map(type=>[type,{workingSetKiB:series(item=>item.processes.filter(process=>process.type===type).reduce((sum,process)=>sum+(process.workingSetKiB||0),0)),privateBytesKiB:series(item=>item.processes.filter(process=>process.type===type).reduce((sum,process)=>sum+(process.privateBytesKiB||0),0))}]))};
}
function identity(moduleRoot) {
  const command = args => spawnSync('git',args,{cwd:ROOT,encoding:'utf8',windowsHide:true}).stdout?.trim();
  const source = ['electron/browser-live-stream.cjs','electron/browser-agent.cjs','electron/browser-access-store.cjs','electron/browser-runtime-host.cjs','electron/browser-runtime-tabs.cjs','electron/browser-view.cjs','electron/preload.cjs','public/browser-live-preview.js','public/browser-live-preview.css','public/browser-settings.js','public/session-selection.js','public/runtime-secondary.js','public/runtime-conversation.js','public/app.js','public/index.html','extensions/pi-gui-browser/index.js'];
  // build:app flattens electron/*.cjs into resources/app/*.cjs.
  const paths=Object.fromEntries(source.map(file=>[file,path.join(moduleRoot||ROOT,moduleRoot&&file.startsWith('electron/')?file.slice('electron/'.length):file)]));
  const compositionPaths=process.argv.includes('--production-app') ? moduleRoot
    ? {main:path.join(moduleRoot,'main.cjs'),backend:path.join(moduleRoot,'server.cjs')}
    : Object.fromEntries(['electron/main.cjs','server.js','server/runtime-registry.js','server/session-runtime.js'].map(file=>[file,path.join(ROOT,file)])) : {};
  const composition={paths:compositionPaths,files:Object.fromEntries(Object.entries(compositionPaths).map(([file,target])=>[file,shaFile(target)]))};
  const testPaths=['tests/browser-live-electron.cjs','tests/fixtures/browser-live-page.cjs','tests/fixtures/browser-live-shell.html','tests/fixtures/browser-live-full-app.js',...(process.argv.includes('--production-app')?['tests/fixtures/browser-live-production-app.cjs','tests/fixtures/browser-live-pi.cjs','tests/fixtures/pi-npm-shim.cjs']:[])];
  return {head:command(['rev-parse','HEAD']),branch:command(['branch','--show-current']),status:command(['status','--short']),moduleRoot:moduleRoot||ROOT,paths,files:Object.fromEntries(Object.entries(paths).map(([file,target])=>[file,fs.existsSync(target)?shaFile(target):null])),composition,testFiles:Object.fromEntries(testPaths.map(file=>[file,shaFile(path.join(ROOT,file))]))};
}
async function driver() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'pi-gui-browser-p3-'));
  const evidence = insideTemp(process.env.PI_GUI_BROWSER_P3_EVIDENCE || path.join(temp,'evidence'));
  fs.mkdirSync(evidence,{recursive:true});
  let binary = process.env.PI_GUI_BROWSER_P3_ELECTRON || require('electron'), moduleRoot='';
  if(process.argv.includes('--packaged-host')) {
    const packaged=path.join(ROOT,'dist-app/Pi GUI-win32-x64');
    const target=path.join(temp,'packaged-electron-host');
    fs.mkdirSync(path.join(target,'resources/app'),{recursive:true});
    for(const item of fs.readdirSync(packaged,{withFileTypes:true}).filter(item=>item.isFile()))fs.copyFileSync(path.join(packaged,item.name),path.join(target,item.name));
    fs.cpSync(path.join(packaged,'locales'),path.join(target,'locales'),{recursive:true});
    fs.writeFileSync(path.join(target,'resources/app/package.json'),JSON.stringify({name:'browser-p3-fixture',version:'1.0.0',main:'main.cjs'}));
    fs.writeFileSync(path.join(target,'resources/app/main.cjs'),'require(process.env.PI_GUI_P3_ENTRY);');
    binary=path.join(target,'Pi GUI.exe');moduleRoot=path.join(packaged,'resources/app');
  }
  const source=identity(moduleRoot);
  assert.ok(Object.values(source.files).every(Boolean),'all tested module identity paths exist');
  const env={...process.env,PI_GUI_P3_ROOT:temp,PI_GUI_P3_EVIDENCE:evidence,PI_GUI_P3_MODULE_ROOT:moduleRoot,PI_GUI_P3_ENTRY:__filename,
    PI_GUI_P3_FOCUS_REGRESSION:process.argv.includes('--focus-regression')?'1':'0',PI_GUI_P3_FULL_APP:process.argv.includes('--full-renderer')||process.argv.includes('--full-app')?'1':'0',
    PI_GUI_P3_PRODUCTION_APP:process.argv.includes('--production-app')?'1':'0',PI_GUI_P3_NODE:process.execPath};
  delete env.ELECTRON_RUN_AS_NODE;
  const launch=async executable=>new Promise((resolve,reject)=>{
    const log=fs.openSync(path.join(evidence,'electron-'+(executable===binary?'original':'temp')+'.log'),'w');
    const child=spawn(executable,[__filename,'--user-data-dir='+path.join(temp,'profile')],{env,stdio:['ignore','pipe','pipe'],windowsHide:true});
    child.stdout.on('data',data=>{fs.writeSync(log,data);process.stdout.write(data);});
    child.stderr.on('data',data=>{fs.writeSync(log,data);process.stderr.write(data);});
    const timer=setTimeout(()=>{child.kill();reject(Error('P3 Electron fixture timed out'));},Math.max(240000,Number(process.env.PI_GUI_BROWSER_P3_SOAK_MS||120000)+120000));
    child.once('error',error=>{clearTimeout(timer);fs.closeSync(log);reject(error);});
    child.once('exit',(code,signal)=>{clearTimeout(timer);fs.closeSync(log);resolve({code,signal});});
  });
  fs.writeFileSync(path.join(evidence,'source-identity.json'),JSON.stringify(source,null,2));
  const launches=[];
  let outcome=await launch(binary);launches.push({path:binary,sha256:shaFile(binary),...outcome});
  // Windows application control sometimes rejects this shared node_modules path.
  // A same-byte offline runtime copy retains normal sandbox and is explicit evidence.
  if(outcome.code===2147483651 && !moduleRoot && !process.env.PI_GUI_BROWSER_P3_ELECTRON) {
    const target=path.join(temp,'electron-runtime');fs.cpSync(path.dirname(binary),target,{recursive:true});
    const copied=path.join(target,path.basename(binary));assert.equal(shaFile(copied),shaFile(binary));
    outcome=await launch(copied);launches.push({path:copied,sha256:shaFile(copied),...outcome});
  }
  fs.writeFileSync(path.join(evidence,'launches.json'),JSON.stringify(launches,null,2));
  console.log('P3 evidence: '+evidence);
  const report=JSON.parse(fs.readFileSync(path.join(evidence,'report.json'),'utf8'));
  report.source=source;report.sourceAfter=identity(moduleRoot);report.launches=launches;
  report.identityStable=Object.entries(source.files).every(([file,hash])=>report.sourceAfter.files[file]===hash)
    &&Object.entries(source.testFiles).every(([file,hash])=>report.sourceAfter.testFiles[file]===hash)
    &&Object.entries(source.composition.files).every(([file,hash])=>report.sourceAfter.composition.files[file]===hash);
  if(process.env.PI_GUI_BROWSER_P3_PRIOR_REPORT){
    const priorPath=process.env.PI_GUI_BROWSER_P3_PRIOR_REPORT,prior=JSON.parse(fs.readFileSync(priorPath,'utf8'));
    const old=path.join(evidence,'historical');fs.mkdirSync(old,{recursive:true});fs.copyFileSync(priorPath,path.join(old,'report.json'));
    report.historical={path:priorPath,sha256:shaFile(priorPath),checks:prior.checks,failedChecks:prior.failedChecks,memory:prior.memory};
    if(prior.video?.file&&path.basename(prior.video.file)===prior.video.file){const video=path.join(path.dirname(priorPath),prior.video.file);if(fs.existsSync(video)){fs.copyFileSync(video,path.join(old,prior.video.file));report.historical.video={...prior.video,sha256:shaFile(video)};}}
  }
  fs.writeFileSync(path.join(evidence,'report.json'),JSON.stringify(report,null,2));
  assert.equal(outcome.code,0,'normal sandbox Electron fixture');
  assert.ok(report.identityStable,'tested files remain unchanged throughout verification');
  // Composition modes observe frame metadata without persisting JPEG files.
  // Only the shell manifest contains the real files used for the video.
  if(process.argv.includes('--production-app')||process.argv.includes('--full-renderer')||process.argv.includes('--full-app')||process.argv.includes('--focus-regression'))return;
  const selected=report.frames.filter(frame=>frame.scope.conversationId==='A'&&typeof frame.file==='string').slice(0,140);
  assert.ok(selected.length>=8,'video has real continuous frames');
  const ffmpeg=spawnSync('python',['-c','import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],{cwd:ROOT,encoding:'utf8',windowsHide:true});
  assert.equal(ffmpeg.status,0,'preinstalled offline ffmpeg');
  const list=path.join(evidence,'video-frames.txt');
  fs.writeFileSync(list,selected.map((frame,index)=>"file '"+path.join(evidence,frame.file).replaceAll('\\','/')+"'\nduration "+(index+1<selected.length?Math.min(1,Math.max(.04,(selected[index+1].receivedAt-frame.receivedAt)/1000)):.1)).join('\n')+'\n');
  const video=path.join(evidence,'live-preview-continuous.webm');
  const rendered=spawnSync(ffmpeg.stdout.trim(),['-y','-f','concat','-safe','0','-i',list,'-vf','scale=960:-2','-c:v','libvpx-vp9','-b:v','0','-crf','36',video],{cwd:ROOT,encoding:'utf8',windowsHide:true});
  fs.writeFileSync(path.join(evidence,'ffmpeg.log'),rendered.stderr||'');
  assert.equal(rendered.status,0,'offline real-frame video encoding');assert.ok(fs.statSync(video).size>1000);
  report.video={file:path.basename(video),bytes:fs.statSync(video).size,sha256:shaFile(video),frames:selected.length};
  fs.writeFileSync(path.join(evidence,'report.json'),JSON.stringify(report,null,2));
  console.log('Real continuous WebM: '+video+' ('+report.video.bytes+' bytes)');
}
async function electron() {
  if(process.env.PI_GUI_P3_PRODUCTION_APP==='1')return require('./fixtures/browser-live-production-app.cjs').run();
  const { app,BrowserWindow,session,ipcMain,webContents }=require('electron');
  const moduleRoot=process.env.PI_GUI_P3_MODULE_ROOT;
  const native=name=>require(path.join(moduleRoot||path.join(ROOT,'electron'),name));
  const {createRuntimeBrowserHost,scopeKey}=native('browser-runtime-host.cjs');
  const {createBrowserProfiles}=native('browser-profiles.cjs');
  const {createBrowserAccessStore}=native('browser-access-store.cjs');
  const {createBrowserNetworkBoundary}=native('browser-network-boundary.cjs');
  const extension=path.join(moduleRoot||ROOT,'extensions/pi-gui-browser/index.js');
  const temp=insideTemp(process.env.PI_GUI_P3_ROOT),out=insideTemp(process.env.PI_GUI_P3_EVIDENCE);
  app.setPath('userData',path.join(temp,'profile'));await app.whenReady();
  const pageHtml=require('./fixtures/browser-live-page.cjs');
  const page=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');const id=/^[A-D]$/.test(url.searchParams.get('id'))?url.searchParams.get('id'):'A';
    res.setHeader('Content-Type','text/html; charset=utf-8');
    if(url.pathname==='/seed')res.setHeader('Set-Cookie','p3_login=retained-'+id+'; HttpOnly; SameSite=Lax; Path=/');
    if(url.pathname==='/slow'){setTimeout(()=>res.end(pageHtml(id)),1300);return;}
    res.end(pageHtml(id));
  });
  const site=await listen(page),pub=path.join(moduleRoot||ROOT,'public');
  let focusGate=null,focusAction=null,lateLeaseGate=null,preferencesGate=null,staleBoundsGate=null,appItems=[],sseClients=new Set();
  const shell=http.createServer((req,res)=>{
    const pathname=new URL(req.url,'http://127.0.0.1').pathname;
    const json=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
    if(pathname==='/fixture-full-app.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return fs.createReadStream(path.join(__dirname,'fixtures/browser-live-full-app.js')).pipe(res);}
    if(pathname==='/api/events'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});res.write(': isolated offline backend\n\n');sseClients.add(res);req.on('close',()=>sseClients.delete(res));return;}
    if(pathname==='/api/status')return json({ok:true,hasProject:false,cwd:null,piRunning:false});
    if(pathname==='/api/projects')return json({ok:true,active:'',items:[]});
    if(pathname==='/api/runtime-sessions'&&req.method==='GET')return json({ok:true,backendInstance:'p3-fixture',items:appItems});
    if(pathname==='/api/runtime-sessions'&&req.method==='POST'){
      let text='';req.on('data',chunk=>text+=chunk);req.on('end',async()=>{
        try{const body=JSON.parse(text);if(body.action==='focus'){
          if(focusGate&&body.owner.conversationId===focusGate.id){focusGate.requested=true;await new Promise(resolve=>focusGate.release=resolve);}
          const {repoId,...scope}=body.owner;return json(await focusAction(scope));
        }
        if(body.action==='events')return json({ok:true,owner:body.owner,cursor:0,events:[],approvals:[]});
        if(body.action==='read')return json({ok:true,data:{messages:[]}});
        return json({ok:false,code:'fixture_unavailable'});
        }catch{return json({ok:false,code:'fixture_request_failed'});}
      });return;
    }
    if(pathname.startsWith('/api/'))return json({ok:false,code:'fixture_unavailable'});
    if(pathname==='/fixture/focus'&&req.method==='POST'){
      let body='';req.on('data',chunk=>body+=chunk);req.on('end',async()=>{
        try{const {owner}=JSON.parse(body);if(focusGate&&owner.conversationId===focusGate.id){focusGate.requested=true;await new Promise(resolve=>focusGate.release=resolve);}
          const {repoId,...scope}=owner,result=await focusAction(scope);res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result));
        }catch{res.writeHead(500).end(JSON.stringify({ok:false,code:'fixture_focus_failed'}));}
      });return;
    }
    if(pathname==='/'){
      if(new URL(req.url,'http://127.0.0.1').searchParams.has('full-app')){
        const html=fs.readFileSync(path.join(pub,'index.html'),'utf8').replace('</body>','<script type="module" src="/fixture-full-app.js"></script></body>');
        res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(html);
      }
      const fixture=fs.readFileSync(path.join(__dirname,'fixtures/browser-live-shell.html'),'utf8');
      const script=fixture.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
      const conversation=fixture.match(/<section id="conversation">([\s\S]*?)<\/section>/)[1];
      const mount='const stage=document.querySelector("#workspace");stage.dataset.workspaceView="runtime";stage.innerHTML='+JSON.stringify('<section id="conversation">'+conversation+'</section>')+';stage.style.padding="28px";document.querySelector("#projectSidebar").hidden=true;';
      const html=fs.readFileSync(path.join(pub,'index.html'),'utf8').replace('<script type="module" src="/app.js"></script>','<script type="module">'+script.replace('const raw=',mount+'\nconst raw=')+'</script>');
      res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(html);
    }
    const file=path.resolve(pub,'.'+pathname);
    if(!file.startsWith(pub+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return;}
    if(file.endsWith('.js'))res.setHeader('Content-Type','text/javascript; charset=utf-8');
    if(file.endsWith('.css'))res.setHeader('Content-Type','text/css');
    fs.createReadStream(file).pipe(res);
  });
  const origin=await listen(shell);
  const preload=moduleRoot?path.join(moduleRoot,'preload.cjs'):path.join(ROOT,'electron/preload.cjs');
  const win=new BrowserWindow({show:true,width:1320,height:820,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload}});
  // Full application composition sees neutral, offline answers for unrelated
  // desktop services; Runtime Browser continues through its production host.
  ipcMain.handle('pi-gui:browser-agent-status',()=>({ok:true,available:false,enabled:false}));
  ipcMain.handle('pi-gui:app-update-state',()=>({ok:true,phase:'idle',available:false}));
  const nativeSend=win.webContents.send.bind(win.webContents),lastNativeFrames=new Map(),ipcEvents=[];
  win.webContents.send=(channel,value)=>{if(channel==='pi-gui:runtime-browser-preview-frame'&&value?.data)lastNativeFrames.set(value.scope.conversationId,value);return nativeSend(channel,value);};
  win.show();win.focus();
  const profiles=createBrowserProfiles({file:path.join(temp,'profiles.json'),sessionForPartition:partition=>session.fromPartition(partition)});
  const access=createBrowserAccessStore(path.join(temp,'access.json'));access.save('global',null,true);
  const boundary=createBrowserNetworkBoundary(origin);
  const hostIpc={handle(channel,handler){ipcMain.handle(channel,async(event,...args)=>{
    if(staleBoundsGate&&channel==='pi-gui:runtime-browser-bounds'&&args[0]?.scope?.conversationId===staleBoundsGate.id){
      staleBoundsGate.captured=true;
      await new Promise(resolve=>staleBoundsGate.release=resolve);
    }
    const result=await handler(event,...args);
    if(channel.startsWith('pi-gui:runtime-browser-'))ipcEvents.push({channel,scope:args[0]?.scope,tabId:args[0]?.tabId,presentationRevision:args[0]?.presentationRevision,subscriptionId:result?.subscriptionId||args[0]?.subscriptionId,ok:result?.ok,code:result?.code,at:Date.now()});
    if(preferencesGate&&channel==='pi-gui:runtime-browser-preferences'){preferencesGate.captured=true;await new Promise(resolve=>preferencesGate.release=resolve);}
    if(lateLeaseGate&&channel==='pi-gui:runtime-browser-subscribe-preview'&&args[0]?.scope?.conversationId===lateLeaseGate.id&&result?.ok&&!lateLeaseGate.captured){lateLeaseGate.captured=true;lateLeaseGate.subscriptionId=result.subscriptionId;await new Promise(resolve=>lateLeaseGate.release=resolve);}
    if(process.env.PI_GUI_P3_FULL_APP==='1'&&focusGate&&channel==='pi-gui:runtime-browser-subscribe-preview'&&args[0]?.scope?.conversationId===focusGate.id&&result?.code==='not_focused'){
      focusGate.captured=true;if(focusGate.order==='event-before-response')await new Promise(resolve=>focusGate.releaseReply=resolve);focusGate.returned=true;
    }
    return result;
  });}};
  const host=createRuntimeBrowserHost({origin,getWindow:()=>win,ipcMain:hostIpc,extensionPath:extension,profiles,access,boundary,strictSender:true});
  const checks=[],actions=[],samples=[],commands=new Map(),layouts=[],events=[],stopCounters=[],runtimes=[];
  const report={checks:0,passed:checks,actions,samples,layouts,events,stopCounters,frames:[],scope:'Production preview ESM/CSS, preload, Runtime host/Tab, official extension HTTP actions, real Chromium screencast/JPEG decode and runtime-secondary/right-pane expansion. TEMP synthetic shell and official extension registration; no Pi/model, installed-app or full-app claim.'};
  win.webContents.on('console-message',event=>{
    const text=event.message;
    if(typeof text==='string'&&(text.includes('Error')||text.includes('Failed'))){events.push({type:'synthetic-shell-console-error',text:text.slice(0,1000),line:event.lineNumber,source:event.sourceId});console.error('Fixture shell: '+text+' '+event.sourceId+':'+event.lineNumber);}
  });
  const check=(name,value)=>{assert.ok(value,name);checks.push(name);console.log('PASS '+name);};
  const deferredCheck=(name,value)=>{if(value)return check(name,true);(report.failedChecks||=[]).push(name);console.error('FAIL '+name);};
  const evaluate=code=>win.webContents.executeJavaScript(code);
  const ui=method=>evaluate('window.fixture.'+method);
  const api=(name,...args)=>evaluate('window.piGuiDesktop.runtimeBrowser.'+name+'(...'+JSON.stringify(args)+')');
  const pointer=async selector=>{
    await evaluate('document.querySelector('+JSON.stringify(selector)+')?.scrollIntoView({block:"nearest",inline:"nearest"})');
    const rect=await evaluate('document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect().toJSON()');
    assert.ok(rect.width>0&&rect.height>0,'pointer target visible '+selector);
    const x=Math.round(rect.x+rect.width/2),y=Math.round(rect.y+rect.height/2);
    win.webContents.sendInputEvent({type:'mouseMove',x,y});win.webContents.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1});win.webContents.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1});await delay(80);
  };
  const post=(url,key,token,body)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',[key]:token},body:JSON.stringify(body)}).then(response=>response.json());
  report.resourcePhases=[];
  const resources=async(name,durationMs,targetSamples=[])=>{
    const started=Date.now(),phase={name,durationMs,samples:targetSamples,footprints:[],actionsBefore:actions.length};report.resourcePhases.push(phase);
    const sample=()=>{
      const rawAppMetrics=app.getAppMetrics(),processes=rawAppMetrics.map(item=>({pid:item.pid,type:item.type,workingSetKiB:item.memory?.workingSetSize,privateBytesKiB:item.memory?.privateBytes}));
      targetSamples.push({elapsedMs:Date.now()-started,workingSetKiB:processes.reduce((sum,item)=>sum+(item.workingSetKiB||0),0),processes,rawAppMetrics,mainHeapBytes:process.memoryUsage().heapUsed,mainMemory:process.memoryUsage(),rootFrames:Object.fromEntries([...commands].map(([id,stats])=>[id,stats.rootFrames])),webContents:webContents.getAllWebContents().map(wc=>({id:wc.id,pid:wc.getOSProcessId(),type:wc.getType(),role:wc.id===win.webContents.id?'shell':runtimes.find(runtime=>runtime.wc?.id===wc.id)?.id||'extra-tab'}))});
    };
    sample();evidenceTimer=setInterval(sample,1000);
    const footprint=async()=>{
      if(!win.webContents.debugger.isAttached())win.webContents.debugger.attach('1.3');
      phase.footprints.push({elapsedMs:Date.now()-started,shell:{...await ui('footprint()'),...await win.webContents.debugger.sendCommand('Runtime.getHeapUsage')},pages:await Promise.all(runtimes.map(async runtime=>({id:runtime.id,...await runtime.wc.debugger.sendCommand('Runtime.getHeapUsage'),animation:await runtime.wc.executeJavaScript('({driver:window.fixtureAnimation,ticks:window.fixtureTicks,visibility:document.visibilityState})')})))});
    };
    await footprint();
    console.log('P3 resources '+name+': '+durationMs+' ms');
    try{
      while(Date.now()-started<durationMs){
        await Promise.all(runtimes.map(runtime=>runtime.call('snapshot',{tabId:runtime.tabId})));
        if(Date.now()-started-phase.footprints.at(-1).elapsedMs>=14000)await footprint();
        await delay(Math.min(1500,Math.max(0,durationMs-(Date.now()-started))));
      }
    }finally{clearInterval(evidenceTimer);evidenceTimer=null;sample();await footprint();phase.elapsedMs=Date.now()-started;phase.actions=actions.length-phase.actionsBefore;phase.summary=resourceSummary(targetSamples);}
    return phase;
  };
  let evidenceTimer,failure;
  try {
    await host.start();const env=host.environment();
    report.gpuInfo=await app.getGPUInfo('complete');report.gpuFeatureStatus=app.getGPUFeatureStatus();
    const gateway=body=>post(env.PI_GUI_RUNTIME_BROWSER_URL+'/action','X-Pi-Runtime-Browser-Token',env.PI_GUI_RUNTIME_BROWSER_TOKEN,body);
    focusAction=scope=>gateway({action:'focus',scope});
    const mod=await import(pathToFileURL(extension).href);
    for(const id of ['A','B','C','D']) {
      const scope={backendInstance:'p3-fixture',runtimeId:'runtime-'+id,runtimeGeneration:'generation-'+id,projectId:'project',workspaceId:'workspace-'+id,workspaceEpoch:'epoch',conversationId:id,sessionId:'session-'+id};
      const allocated=await gateway({action:'allocate',scope});check('allocate '+id,allocated.ok);
      const bridge=allocated.connection;
      const active=await post(bridge.url+'/session','X-Pi-Browser-Token',bridge.token,{requestId:'session-'+id});check('lifecycle activates private bridge '+id,active.ok);
      const tools=new Map(),keys=['PI_GUI_BROWSER_RUNTIME','PI_GUI_BROWSER_URL','PI_GUI_BROWSER_TOKEN'],prior=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
      Object.assign(process.env,{PI_GUI_BROWSER_RUNTIME:'1',PI_GUI_BROWSER_URL:bridge.url,PI_GUI_BROWSER_TOKEN:active.token});
      try{mod.default({registerTool:tool=>tools.set(tool.name,tool),on:()=>{}});}finally{for(const key of keys){if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];}}
      check('official extension has 18 production tools '+id,tools.size===18);
      const profile=profiles.create('P3 '+id,{temporary:true});
      const runtime={id,scope,tools,profileId:profile.id,completed:0,async call(action,args={}){
        const started=Date.now(),result=(await tools.get('gui_browser_'+action).execute('fixture-'+id,args)).details;
        actions.push({runtime:id,action,elapsedMs:Date.now()-started,ok:result.ok,code:result.code});if(result.ok)runtime.completed++;return result;
      }};runtimes.push(runtime);
    }
    await win.loadURL(origin);await until(()=>evaluate('!!window.fixture'),'production preview shell ready');
    const items=runtimes.map(({id,scope})=>({conversationId:id,kind:'project',title:'Offline Runtime '+id,owner:{...scope,repoId:'fixture-repo'},lifecycle:'ready',activity:'running',revision:1,workspace:{projectId:scope.projectId,workspaceId:scope.workspaceId,workspaceEpoch:scope.workspaceEpoch,cwd:path.join(temp,'workspace-'+id)}}));appItems=items;
    await ui('seed('+JSON.stringify(items)+')');
    const a=runtimes[0];await gateway({action:'focus',scope:a.scope});await ui('show("A")');
    check('ordinary running conversation has no browser card',(await ui('state()')).hidden);
    await ui('leave()');
    const created=await Promise.all(runtimes.map(runtime=>runtime===a?api('createTab',a.scope,{profileId:a.profileId}):runtime.call('create_tab',{profileId:runtime.profileId})));
    check('four independent Runtime tabs created concurrently',created.every(result=>result.ok));
    runtimes.forEach((runtime,index)=>runtime.tabId=created[index].tabId);
    const idleOwned=host.records.get(scopeKey(a.scope)).tabs.getTab(a.tabId),idleWc=idleOwned.controller.getWebContents();
    const idleCommands=[];let idleFrames=0;
    const idleSend=idleWc.debugger.sendCommand.bind(idleWc.debugger);
    idleWc.debugger.sendCommand=(command,...args)=>{idleCommands.push(command);return idleSend(command,...args);};
    idleWc.debugger.on('message',(_event,method)=>{if(method==='Page.screencastFrame')idleFrames++;});
    check('native navigation before any Agent tool initializes idle Tab',(await api('navigate',a.scope,site+'/main?id=A')).ok);
    await until(()=>!idleOwned.controller.getState().loading,'native idle page loaded');
    const idleProbe=await ui('idleProbe('+JSON.stringify(a.scope)+','+JSON.stringify(a.tabId)+')');
    report.idleProbe={...idleProbe,commands:idleCommands,rootFrames:idleFrames};
    check('idle Tab preview initializes CDP and delivers real first JPEG',idleProbe.ok&&idleProbe.mimeType==='image/jpeg'&&idleProbe.bytes>100);
    check('return manually navigated idle Tab for Agent task',(await api('control',a.scope,a.tabId,'idle')).ok);
    await ui('show("A")');
    const opened=await Promise.all(runtimes.map(runtime=>runtime.call('open',{tabId:runtime.tabId,url:site+'/seed?id='+runtime.id})));
    check('four Runtime browsing tasks execute concurrently',opened.every(result=>result.ok));
    for(const runtime of runtimes) {
      runtime.tab=host.records.get(scopeKey(runtime.scope)).tabs.getTab(runtime.tabId);runtime.wc=runtime.tab.controller.getWebContents();
      const send=runtime.wc.debugger.sendCommand.bind(runtime.wc.debugger),stats={start:0,stop:0,ack:0,capture:0,rootFrames:0,inFlightMax:0,transitions:[],visibility:[]};commands.set(runtime.id,stats);
      runtime.wc.debugger.sendCommand=(command,...args)=>{
        if(command==='Page.startScreencast')stats.start++;if(command==='Page.stopScreencast')stats.stop++;if(command==='Page.screencastFrameAck')stats.ack++;if(command==='Page.captureScreenshot')stats.capture++;
        const work=send(command,...args);
        if(['Page.startScreencast','Page.stopScreencast'].includes(command)){const transition={command,at:Date.now()};stats.transitions.push(transition);work.then(()=>transition.ok=true,()=>transition.ok=false);}
        return work;
      };
      runtime.wc.debugger.on('message',(_event,method,params)=>{
        if(method==='Page.screencastFrame'){stats.rootFrames++;stats.inFlightMax=Math.max(stats.inFlightMax,stats.rootFrames-stats.ack);}
        if(method==='Page.screencastVisibilityChanged'&&stats.visibility.length<64)stats.visibility.push({visible:params.visible,at:Date.now()});
      });
      const capture=runtime.wc.capturePage.bind(runtime.wc);runtime.wc.capturePage=(...args)=>{stats.capture++;return capture(...args);};
      const preferences=runtime.wc.getLastWebPreferences();check('normal page sandbox/context isolation '+runtime.id,preferences.sandbox&&preferences.contextIsolation&&!preferences.nodeIntegration&&preferences.webSecurity!==false);
    }
    const timeoutBefore=JSON.parse(await evaluate('JSON.stringify(window.fixture.state())')).received;
    await ui('holdNativeDecode()');
    await until(()=>ui('nativeDecodeHeld()'),'held native decode');
    await delay(1700);
    const timeoutHeld=JSON.parse(await evaluate('JSON.stringify(window.fixture.state())'));
    report.decodeTimeout={before:timeoutBefore,held:timeoutHeld,recovered:null};
    check('aborted decode retires before the next valid frame',timeoutHeld.activeDecodes<=1&&timeoutHeld.maxDecodes===1);
    await ui('releaseNativeDecode()');
    const timeoutRecovered=await until(async()=>{
      const state=JSON.parse(await evaluate('JSON.stringify(window.fixture.state())'));
      return state.received>timeoutBefore&&state.activeDecodes===0&&state.image.width>0?state:false;
    },'decode resumes after native timeout');
    report.decodeTimeout.recovered=timeoutRecovered;
    check('decode resumes after native cleanup without overlap',timeoutRecovered.maxDecodes===1);
    check('four independent Profile sessions',new Set(runtimes.map(runtime=>runtime.wc.session)).size===4);
    check('normal shell sandbox and TLS settings',win.webContents.getLastWebPreferences().sandbox&&win.webContents.getLastWebPreferences().contextIsolation&&!app.commandLine.hasSwitch('no-sandbox')&&!app.commandLine.hasSwitch('ignore-certificate-errors'));
    // A tool after shell mount supplies a production observed start, not replayed history.
    await a.call('snapshot',{tabId:a.tabId});
    await until(async()=>{const state=await ui('state()');return state.received>=4&&state.image?.width>0;},'continuous decoded real webpage frames');
    const first=await ui('state()');check('preview displays exact Agent Tab',first.last.tabId===a.tabId&&first.last.scope.conversationId==='A');
    if(process.env.PI_GUI_P3_FULL_APP==='1'){
      report.scope='Unmodified production index/app.js/session-selection.js/runtime-conversation.js/runtime-secondary.js with isolated offline backend fixtures, production preload/Runtime host/official extension and real Chromium. No real Pi/model, installed-app or soak claim.';
      const full=method=>evaluate('window.fullAppFixture.'+method);
      report.fullApp={focusRaces:[],loaded:[],ipc:ipcEvents};
      win.webContents.on('did-finish-load',()=>report.fullApp.loaded.push(win.webContents.getURL()));
      await win.loadURL(origin+'/?full-app=1');await until(()=>evaluate('!!window.fullAppFixture'),'unmodified production app ready');
      await until(async()=>(await full('state()')).ids.length===4,'production app recovery seeds four Runtime owners');
      const loaded=await evaluate('performance.getEntriesByType("resource").map(entry=>new URL(entry.name).pathname)');
      report.fullApp.resources=loaded;
      check('full app loads production composition and selection modules',['/app.js','/session-selection.js','/runtime-conversation.js','/runtime-secondary.js','/browser-live-preview.js'].every(file=>loaded.includes(file)));
      await full('select("A")');await Promise.all(runtimes.map(runtime=>runtime.call('snapshot',{tabId:runtime.tabId})));
      await until(async()=>{const state=await full('state()');return state.card?.id==='A'&&state.image?.width>0;},'full app first real preview');
      for(const [index,target] of [runtimes[1],runtimes[2],runtimes[3],a].entries()){
        const order=index%2?'event-before-response':'response-before-event';
        focusGate={id:target.id,order,requested:false,captured:false,returned:false};
        const before=(await full('stats')).frames.length;
        await full('select('+JSON.stringify(target.id)+')');
        await until(()=>focusGate.requested&&focusGate.captured,'full app renderer before focus '+target.id);
        check('app.js presents selected Runtime before backend focus '+target.id,(await full('state()')).card?.id===target.id);
        if(order==='response-before-event')await until(()=>focusGate.returned,'full app not_focused invoke returned');
        focusGate.release();await until(async()=>(await full('stats')).focus.at(-1)?.scope.conversationId===target.id,'full app real focus IPC '+target.id);
        if(order==='event-before-response')focusGate.releaseReply();
        await until(async()=>{const state=await full('state()'),stats=await full('stats');return state.card?.id===target.id&&state.image?.width>0&&!state.image.hidden&&stats.frames.slice(before).filter(frame=>frame.scope.conversationId===target.id&&!frame.code).length>=4;},'full app four recovered real frames '+target.id);
        report.fullApp.focusRaces.push({target:target.id,order,notFocusedCaptured:focusGate.captured,state:await full('state()'),frames:(await full('stats')).frames.slice(before)});
        check('full app A B C D A restores continuous preview '+target.id,true);
      }
      focusGate=null;
      check('full app preview observes only active Runtime source',(await full('stats')).frames.filter(frame=>!frame.code).every(frame=>frame.bytes>100&&runtimes.some(runtime=>runtime.scope.runtimeGeneration===frame.scope.runtimeGeneration&&runtime.id===frame.scope.conversationId)));
      // The bridge allocates a real B subscription, but its invoke receipt is
      // held while app.js selects C. Releasing it must clean only the old lease.
      lateLeaseGate={id:'B',captured:false};await full('select("B")');
      await until(()=>lateLeaseGate.captured,'late real B subscribe receipt');
      await full('select("C")');
      await until(async()=>{const state=await full('state()');return state.card?.id==='C'&&state.image?.width>0&&!state.image.hidden;},'C real image before late B receipt');
      const lateId=lateLeaseGate.subscriptionId;lateLeaseGate.release();lateLeaseGate=null;
      await until(()=>ipcEvents.some(item=>item.channel.endsWith('unsubscribe-preview')&&item.subscriptionId===lateId),'late B lease explicitly released');
      const cStart=(await full('stats')).frames.length;await until(async()=>(await full('stats')).frames.slice(cStart).filter(frame=>frame.scope.conversationId==='C'&&!frame.code).length>=4,'C continuous after stale B lease cleanup');
      check('late subscribe receipt cannot replace current app owner',(await full('state()')).card?.id==='C');
      // Rebind the real host and official extension, preserving the native Tab.
      const c=runtimes[2],oldScope={...c.scope},oldFrame=lastNativeFrames.get('C'),oldContents=c.wc.id;
      check('real Runtime generation rebind',(await gateway({action:'rebind',scope:oldScope,generation:'generation-C-next'})).ok);
      c.scope={...oldScope,runtimeGeneration:'generation-C-next'};
      const connection=host.records.get(scopeKey(c.scope)).bridge.connection();
      const sessionNext=await post(connection.url+'/session','X-Pi-Browser-Token',connection.token,{requestId:'generation-C-next'});
      check('new Runtime generation activates isolated bridge',sessionNext.ok);
      const priorEnv={PI_GUI_BROWSER_RUNTIME:process.env.PI_GUI_BROWSER_RUNTIME,PI_GUI_BROWSER_URL:process.env.PI_GUI_BROWSER_URL,PI_GUI_BROWSER_TOKEN:process.env.PI_GUI_BROWSER_TOKEN};
      Object.assign(process.env,{PI_GUI_BROWSER_RUNTIME:'1',PI_GUI_BROWSER_URL:connection.url,PI_GUI_BROWSER_TOKEN:sessionNext.token});
      try{c.tools.clear();mod.default({registerTool:tool=>c.tools.set(tool.name,tool),on:()=>{}});}finally{for(const [key,value]of Object.entries(priorEnv)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
      appItems=appItems.map(item=>item.conversationId==='C'?{...item,revision:2,owner:{...c.scope,repoId:'fixture-repo'}}:item);
      await full('seed('+JSON.stringify({ok:true,backendInstance:'p3-fixture',items:appItems})+')');await c.call('snapshot',{tabId:c.tabId});
      await until(async()=>{const state=await full('state()'),stats=await full('stats');return state.card?.id==='C'&&state.image?.width>0&&stats.frames.some(frame=>frame.scope.runtimeGeneration===c.scope.runtimeGeneration&&!frame.code);},'new generation real preview');
      check('Runtime generation keeps original WebContents',c.wc.id===oldContents);
      check('old generation loses real IPC authority',(await api('subscribePreview',oldScope,c.tabId)).code==='stale_runtime');
      await pointer('[data-browser-preview-collapse]');const beforeOld=await full('state()');
      nativeSend('pi-gui:runtime-browser-preview-frame',oldFrame);
      nativeSend('pi-gui:runtime-browser-preview-frame',{scope:oldScope,tabId:c.tabId,subscriptionId:oldFrame.subscriptionId,code:'stale_browser_generation'});
      await delay(180);const afterOld=await full('state()');
      check('old generation frame and terminal cannot revive or replace image',afterOld.card?.id==='C'&&afterOld.card.collapsed==='true'&&afterOld.image.src===beforeOld.image.src&&afterOld.urls===beforeOld.urls);
      await pointer('[data-browser-preview-collapse]');
      // Genuine Agent onOpen for a nonselected target must route to that Tab,
      // then follow only while automatic presentation remains authoritative.
      check('enable native automatic Agent workbench',(await api('preferences',{key:'autoShowAgent',value:true})).ok);await full('select("A")');
      await until(async()=>(await full('stats')).focus.at(-1)?.scope.conversationId==='A','A focused for target presentation');
      const human=await api('createTab',a.scope,{profileId:a.profileId});check('create human-selected workbench Tab',human.ok);
      const agentTab=await a.call('create_tab',{profileId:a.profileId,activate:false});check('create nonselected Agent Tab',agentTab.ok);
      check('human Tab remains selected before Agent opening',(await api('status',a.scope)).activeTabId===human.tabId);
      check('Agent opens explicit nonselected Tab',(await a.call('open',{tabId:agentTab.tabId,url:site+'/main?id=A'})).ok);
      await until(async()=>(await api('status',a.scope)).activeTabId===agentTab.tabId&&(await full('state()')).activeTab==='runtime-browser-tab-'+agentTab.tabId,'full app autoShow exact Agent target');
      check('full app automatic workbench presents exact onOpen Tab',!((await full('state()')).paneHidden));
      const nextTab=await a.call('create_tab',{profileId:a.profileId,activate:false});await a.call('open',{tabId:nextTab.tabId,url:site+'/main?id=A'});
      await until(async()=>(await api('status',a.scope)).activeTabId===nextTab.tabId,'automatic presentation follows next Agent target');
      check('automatic workbench follows fresh Agent target',true);
      await pointer('#runtime-browser-tab-'+human.tabId);
      await until(async()=>(await api('status',a.scope)).activeTabId===human.tabId,'human explicitly selects Tab');
      const heldTab=await a.call('create_tab',{profileId:a.profileId,activate:false});await a.call('open',{tabId:heldTab.tabId,url:site+'/main?id=A'});await delay(250);
      check('human Tab choice suppresses later automatic target stealing',(await api('status',a.scope)).activeTabId===human.tabId);
      fs.writeFileSync(path.join(out,'full-app-focus.png'),(await win.webContents.capturePage()).toPNG());
      report.fullApp.final=await full('state()');report.fullApp.stats=await full('stats');report.fullAppOnly=true;return;
    }
    if(process.env.PI_GUI_P3_FOCUS_REGRESSION==='1'){
      report.focusRaces=[];
      for(const [index,order] of ['response-before-event','event-before-response'].entries()){
        const target=runtimes[index+1];focusGate={id:target.id,requested:false};
        await ui('armFocusRace('+JSON.stringify(target.id)+','+JSON.stringify(order)+')');
        await ui('select('+JSON.stringify(target.id)+')');
        await until(async()=>focusGate.requested&&(await ui('race()')).captured,'renderer intent precedes host focus '+order);
        check('production selection presents before host focus '+order,(await ui('state()')).current===target.id);
        if(order==='response-before-event')await until(async()=>(await ui('race()')).returned,'not_focused delivered before focus');
        focusGate.release();await until(async()=>(await ui('race()')).event,'real host focus event '+order);
        if(order==='event-before-response')await ui('releaseStatus()');
        await until(async()=>{const state=await ui('state()');return state.last?.scope.conversationId===target.id&&state.image?.scope===target.id&&state.image.width>0;},'focus race recovers without new tool '+order,2500);
        report.focusRaces.push({order,race:await ui('race()'),state:await ui('state()'),calls:(await ui('metrics()')).calls});
        check('focus race recovers without tool or user retry '+order,true);
      }
      report.focusRegressionOnly=true;return;
    }
    const dimensions=await a.wc.executeJavaScript('[innerWidth,innerHeight]');await delay(650);
    check('continuous frame updates between tool calls',(await ui('state()')).received>first.received);
    const snapshot=await a.call('snapshot',{tabId:a.tabId}),ref=name=>snapshot.elements?.find(element=>element.name===name)?.ref;
    check('real AX input locator',Boolean(ref('Nickname')));
    check('official fill action',(await a.call('fill',{tabId:a.tabId,ref:ref('Nickname'),text:'P3 continuous input'})).ok);
    check('official click action',(await a.call('click',{tabId:a.tabId,ref:ref('Apply')})).ok);
    check('official scroll action',(await a.call('act',{tabId:a.tabId,operation:{name:'scroll',dy:530}})).ok);
    await delay(400);check('fill click scroll changed actual DOM',await a.wc.executeJavaScript('document.querySelector("#typed").textContent==="P3 continuous input"&&document.querySelector("#result").textContent==="Click delivered"&&scrollY>0'));
    check('mini preview preserves original viewport',JSON.stringify(await a.wc.executeJavaScript('[innerWidth,innerHeight]'))===JSON.stringify(dimensions));
    // Native Tab selection and a specified nonactive target must remain distinct.
    const extra=await a.call('create_tab',{profileId:a.profileId});check('create actual second Tab',extra.ok);
    check('open second actual Tab',(await a.call('open',{tabId:extra.tabId,url:site+'/main?id=B'})).ok);
    check('tool switches actual active Tab',(await a.call('switch_tab',{tabId:a.tabId})).ok&&(await a.call('status')).activeTabId===a.tabId);
    await a.call('switch_tab',{tabId:extra.tabId});
    check('specified nonactive tool target',(await a.call('snapshot',{tabId:a.tabId})).text.includes('Browser A'));
    await until(async()=>{const state=await ui('state()');return state.last.tabId===a.tabId&&state.image.width>0;},'nonactive target preview');
    check('preview follows targeted Tab instead of selected Tab',(await a.call('status')).activeTabId===extra.tabId&&(await ui('state()')).last.tabId===a.tabId);
    const wcId=a.wc.id,profileSession=a.wc.session,cookies=await a.wc.session.cookies.get({url:site});
    await pointer('[data-browser-preview-expand]');await until(()=>evaluate('window.fixtureExpand?.result?.ok'),'fixture native workbench presentation');
    check('expand selects same WebContents and Profile',host.records.get(scopeKey(a.scope)).tabs.getTab(a.tabId).controller.getWebContents().id===wcId&&a.wc.session===profileSession&&(await a.call('status')).activeTabId===a.tabId);
    check('expand preserves HttpOnly login and local state',(await a.wc.session.cookies.get({url:site})).some(cookie=>cookie.name==='p3_login'&&cookie.value==='retained-A')&&cookies.length>0&&await a.wc.executeJavaScript('localStorage.getItem("p3-owner")==="B"'));
    // A and its second Tab intentionally share one Profile; second Tab wrote B.
    const aView=win.contentView.children.find(view=>view.webContents===a.wc);
    check('expanded runtime owns one visible native view',Boolean(aView)&&aView.getVisible()===true);
    staleBoundsGate={id:'A',captured:false};
    const staleBoundsCall=api('bounds',a.scope,{x:36,y:36,width:880,height:560});
    await until(()=>staleBoundsGate.captured,'old bounds held before host');
    const firstClose=await ui('closeWorkbench('+JSON.stringify(a.scope)+')');
    staleBoundsGate.release();staleBoundsGate=null;
    const staleBoundsResult=await staleBoundsCall;
    check('newer occlusion rejects out-of-order bounds before host mutation',staleBoundsResult.ok===false&&staleBoundsResult.code==='stale_presentation');
    await until(()=>aView.getVisible()===false,'stale bounds cannot revive hidden native owner');
    check('stale bounds leave the original WebContents detached and invisible',a.wc.id===wcId&&aView.getVisible()===false&&!a.wc.isDestroyed());
    check('production preload stamps workbench close occlusion',firstClose?.ok&&ipcEvents.some(event=>event.channel==='pi-gui:runtime-browser-occluded'&&Number.isSafeInteger(event.presentationRevision)&&event.presentationRevision>0));
    await ui('show("A")');await pointer('[data-browser-preview-expand]');
    await until(()=>evaluate('window.fixtureExpand?.result?.ok')&&aView.getVisible()===true,'fresh presentation restores original view');
    check('fresh occlusion and bounds successfully restore the same native owner',aView.webContents.id===wcId&&(await a.call('status')).activeTabId===a.tabId);
    await pointer('[data-browser-preview-take-control]');await until(async()=>(await api('status',a.scope)).control==='user','explicit user takeover');
    check('takeover denies subsequent Agent action',(await a.call('snapshot',{tabId:a.tabId})).ok===false);
    check('takeover appears in preview status',(await ui('state()')).text.includes('你正在控制'));
    await ui('closeWorkbench('+JSON.stringify(a.scope)+')');await api('control',a.scope,a.tabId,'idle');await a.call('snapshot',{tabId:a.tabId});
    check('successful expansion leaves compact recoverable card',(await ui('state()')).collapsed==='true');
    const beforeRestore=(await ui('state()')).received;await pointer('[data-browser-preview-collapse]');
    await until(async()=>(await ui('state()')).last?.tabId===a.tabId&&(await ui('state()')).received>beforeRestore,'resume Agent ownership');
    // Hold one genuinely decoded JPEG while changing owner to prove late cleanup.
    await ui('holdDecode()');await until(()=>ui('held()'),'held real-frame decode');
    const b=runtimes[1];await gateway({action:'focus',scope:b.scope});await ui('show("B")');await b.call('snapshot',{tabId:b.tabId});
    await ui('release()');await delay(20);
    check('late A decode cannot become B image',(await ui('state()')).image.scope!=='A');
    // Four pending real navigations continue while foreground changes A→B→C→D→A.
    const slow=Promise.all(runtimes.map(runtime=>runtime.call('navigate',{tabId:runtime.tabId,url:site+'/slow?id='+runtime.id})));
    await delay(120);
    check('real navigation exposes loading',runtimes.some(runtime=>runtime.tab.controller.getState().loading));
    for(const runtime of [runtimes[2],runtimes[3],a]){await gateway({action:'focus',scope:runtime.scope});await ui('show('+JSON.stringify(runtime.id)+')');await delay(160);}
    check('four pending background navigations survive focus changes',(await slow).every(result=>result.ok));
    for(const runtime of [b,runtimes[2],runtimes[3],a]){
      await gateway({action:'focus',scope:runtime.scope});await ui('show('+JSON.stringify(runtime.id)+')');await runtime.call('snapshot',{tabId:runtime.tabId});
      await until(async()=>{const state=await ui('state()');return state.last?.scope.conversationId===runtime.id&&state.last.tabId===runtime.tabId&&state.image.scope===runtime.id&&state.image.width>0;},'scoped preview '+runtime.id);
      check('isolated active preview '+runtime.id,(await ui('state()')).last.tabId===runtime.tabId);
      const progress=await until(async()=>{
        const state=await ui('state()'),sequences=await ui('continuity()'),metrics=await ui('metrics()');
        return sequences.find(item=>item.scope.conversationId===runtime.id&&item.subscriptionId===state.last?.subscriptionId&&item.maxRun>=4&&metrics.decoded.filter(decoded=>decoded.subscriptionId===item.subscriptionId).length>=4);
      },'four consecutive distinct decoded rAF frames '+runtime.id);
      (report.focusContinuity||=[]).push(progress);
      check('four consecutive distinct real frames '+runtime.id,progress.maxRun>=4&&await runtime.wc.executeJavaScript('window.fixtureAnimation==="requestAnimationFrame"'));
    }
    const quiet=async(name,action)=>{
      await action();await delay(350);const received=(await ui('state()')).received,before={...commands.get('A')};await delay(750);
      const after={...commands.get('A')};stopCounters.push({name,received,before,after});
      check(name+' stops renderer frames',(await ui('state()')).received===received);
      check(name+' stops source frame and capture counters',after.rootFrames===before.rootFrames&&after.capture===before.capture);
      check(name+' preserves background tool',(await a.call('snapshot',{tabId:a.tabId})).ok);
      return received;
    };
    await quiet('collapse',()=>pointer('[data-browser-preview-collapse]'));
    check('collapse retains compact accessible row',(await ui('state()')).collapsed==='true');
    const restoreFrames=(await ui('state()')).received;
    await pointer('[data-browser-preview-collapse]');
    await until(async()=>{const state=await ui('state()');return state.received>restoreFrames&&state.activeDecodes<=1&&state.image.width>0;},'uncollapse stream');
    const hiddenCount=await quiet('leave',()=>ui('leave()'));
    await ui('show("A")');await a.call('snapshot',{tabId:a.tabId});await until(async()=>(await ui('state()')).received>hiddenCount,'resume after leave');
    const invisibleCount=await quiet('document hidden',async()=>{win.hide();await until(()=>evaluate('document.hidden'),'real Electron document hidden');});
    win.show();win.focus();await until(async()=>(await ui('state()')).received>invisibleCount,'real Electron visibility resumes preview');
    for(const [theme,width,height,lang] of [['dark',1320,820,'zh-CN'],['light',1320,820,'en'],['dark',700,600,'zh-CN'],['light',700,600,'en']]){
      win.setContentSize(width,height);await evaluate('document.documentElement.dataset.theme='+JSON.stringify(theme)+';document.documentElement.lang='+JSON.stringify(lang)+';getComputedStyle(document.querySelector("[data-browser-preview-expand]")).color');await delay(500);
      const layout=await ui('layout()');layouts.push(layout);
      check('production layout '+theme+' '+width,layout.card.width>0&&layout.card.right<=layout.viewport[0]&&layout.buttons.every(button=>button.name&&button.rect.width>=24&&button.rect.height>=24&&button.rect.right<=layout.viewport[0]));
      fs.writeFileSync(path.join(out,`preview-${theme}-${width}.png`),(await win.webContents.capturePage()).toPNG());
    }
    // Real keyboard events, with DOM only establishing the initial navigation point.
    win.focus();win.webContents.focus();
    await evaluate('document.querySelector("[data-browser-preview-expand]").focus()');
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Tab'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Tab'});await delay(50);
    check('keyboard Tab reaches collapse control',await evaluate('document.activeElement.hasAttribute("data-browser-preview-collapse")'));
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});
    await until(async()=>(await ui('state()')).collapsed==='true','keyboard Enter collapse');
    check('keyboard Enter toggles collapse',(await ui('state()')).collapsed==='true');
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});await delay(120);
    win.setContentSize(1320,820);
    const soakMs=Math.max(65000,Number(process.env.PI_GUI_BROWSER_P3_SOAK_MS||120000));report.soakMs=soakMs;
    const control=process.env.PI_GUI_BROWSER_P3_RESOURCE_CONTROL==='1';report.resourceControl=control;
    if(control){await pointer('[data-browser-preview-collapse]');await delay(350);check('control preview is collapsed',(await ui('state()')).collapsed==='true');}
    const beforeSoak=(await ui('state()')).received,ticks=await Promise.all(runtimes.map(runtime=>runtime.wc.executeJavaScript('window.fixtureTicks')));
    console.log('P3 four-Runtime bounded-stream soak: '+soakMs+' ms');
    const soakPhase=await resources(control?'same-load-preview-collapsed-control':'preview-streaming',soakMs,samples);report.footprints=soakPhase.footprints;
    if(control){
      check('same-load control receives zero preview frames',(await ui('state()')).received===beforeSoak);
      check('same-load control stops all screencast sources',samples.every(sample=>JSON.stringify(sample.rootFrames)===JSON.stringify(samples[0].rootFrames)));
      report.controlOnly=true;report.final=await ui('state()');
      report.unrunAcceptance='Resource-control mode ends after the equal-load soak; the normal preview memory, recording, settled, history and manifest assertions are only run by the ordinary invocation.';
      return;
    }
    check('soak continues real preview frames',(await ui('state()')).received>beforeSoak+40);
    const afterTicks=await Promise.all(runtimes.map(runtime=>runtime.wc.executeJavaScript('window.fixtureTicks')));
    check('four background Chromium pages progress throughout soak',afterTicks.every((value,index)=>value>ticks[index]+100));
    check('four Runtime tool streams progress throughout soak',runtimes.every(runtime=>actions.filter(action=>action.runtime===runtime.id&&action.ok).length>=30));
    const firstSamples=samples.slice(5,15),lastSamples=samples.slice(-10),average=values=>values.reduce((sum,item)=>sum+item.workingSetKiB,0)/values.length;
    const memory={samples:samples.length,firstStableKiB:average(firstSamples),lastStableKiB:average(lastSamples),peakKiB:Math.max(...samples.map(item=>item.workingSetKiB))};memory.growthKiB=memory.lastStableKiB-memory.firstStableKiB;report.memory=memory;
    deferredCheck('soak memory samples remain bounded',samples.length>=60&&memory.growthKiB<160*1024);
    await pointer('[data-browser-preview-collapse]');await delay(350);
    const recoveryFrames=(await ui('state()')).received;
    const recovery=await resources('collapsed-after-streaming',30000);report.recovery=recovery.summary;
    check('post-soak collapse stops preview frames',(await ui('state()')).received===recoveryFrames);
    check('post-soak collapse stops source counters',recovery.samples.every(sample=>JSON.stringify(sample.rootFrames)===JSON.stringify(recovery.samples[0].rootFrames)));
    await pointer('[data-browser-preview-collapse]');await until(async()=>(await ui('state()')).received>recoveryFrames,'resume after resource recovery');
    const metrics=await ui('metrics()');report.performance={ipcLatencyMs:summary(metrics.latency),decodeMs:summary(metrics.decoded.map(item=>item.elapsedMs)),actionMs:summary(actions.map(action=>action.elapsedMs)),maxConcurrentDecode:metrics.maxDecodes};
    check('real frame decode queue stays single-flight',metrics.maxDecodes===1);
    check('frame delivery latency is bounded',report.performance.ipcLatencyMs.p95<3000);
    // Recording owns the same source while preview is collapsed.
    const starts=commands.get('A').start;
    check('official recording starts',(await a.call('act',{tabId:a.tabId,operation:{name:'recording',state:'start'}})).ok);
    await delay(600);check('recording and preview share one CDP source',commands.get('A').start===starts);
    await pointer('[data-browser-preview-collapse]');const sourceBefore=commands.get('A').rootFrames;await delay(700);
    check('recording continues while preview collapsed',commands.get('A').rootFrames>sourceBefore);
    const clip=await a.call('act',{tabId:a.tabId,operation:{name:'recording',state:'stop'}});check('official recording retains actual JPEG frames',clip.ok&&clip.frames>=2);
    await delay(300);const stoppedRecording=commands.get('A').rootFrames;await delay(400);check('last recording consumer stops source',commands.get('A').rootFrames===stoppedRecording);
    await pointer('[data-browser-preview-collapse]');await a.call('snapshot',{tabId:a.tabId});await delay(300);
    await quiet('agent settled',()=>ui('finish("A")'));
    check('settlement retains last real image',(await ui('state()')).image.width>0&&(await ui('state()')).text.includes('浏览已结束'));
    const historyBefore=(await ui('state()')).subscriptions;await ui('show("A",{history:true})');await delay(250);
    check('history cannot allocate or subscribe',(await ui('state()')).hidden&&(await ui('state()')).subscriptions===historyBefore&&host.records.size===4);
    check('ordinary dialogue and tool row unchanged',(await ui('state()')).ordinary.includes('Ordinary conversation')&&(await ui('state()')).tool==='Existing tool output · fixture');
    check('zero heavyweight page capture polling',[...commands.values()].every(stats=>stats.capture===0));
    check('CDP protocol frame acknowledgements remain bounded',[...commands.values()].every(stats=>stats.inFlightMax<=3&&stats.rootFrames-stats.ack<=1));
    check('shared recording/preview sends exactly one protocol ACK per frame',[...commands.values()].every(stats=>stats.ack===stats.rootFrames));
    report.final=await ui('state()');report.viewport=dimensions;report.runtimeProgress=runtimes.map(runtime=>({id:runtime.id,completed:runtime.completed,webContentsId:runtime.wc.id,profileId:runtime.profileId,ticks:afterTicks[runtimes.indexOf(runtime)]}));
    const frames=await ui('frames()');fs.mkdirSync(path.join(out,'frames'),{recursive:true});
    for(let index=0;index<frames.length;index++){
      const {data,...metadata}=frames[index],bytes=Buffer.from(data,'base64'),file='frames/'+String(index).padStart(4,'0')+'.jpg';
      fs.writeFileSync(path.join(out,file),bytes);report.frames.push({...metadata,file,bytes:bytes.length,sha256:digest(bytes)});
    }
    check('manifest contains continuous distinct real frames',new Set(report.frames.map(frame=>frame.sha256)).size>=20&&new Set(report.frames.map(frame=>frame.scope.conversationId)).size===4);
    report.frameContinuity=Object.fromEntries(runtimes.map(runtime=>{
      const scoped=report.frames.filter(frame=>frame.scope.conversationId===runtime.id);let run=0,maxRun=0,prior;
      for(const frame of scoped){run=prior&&frame.subscriptionId===prior.subscriptionId&&frame.sequence===prior.sequence+1&&frame.sha256!==prior.sha256?run+1:1;maxRun=Math.max(maxRun,run);prior=frame;}
      return [runtime.id,{frames:scoped.length,distinct:new Set(scoped.map(frame=>frame.sha256)).size,maxConsecutiveDistinct:maxRun}];
    }));
    check('manifest preserves four consecutive distinct frames for each Runtime',Object.values(report.frameContinuity).every(item=>item.maxConsecutiveDistinct>=4));
    check('frame manifest spans the long soak',Math.max(...report.frames.map(frame=>frame.receivedAt))-Math.min(...report.frames.map(frame=>frame.receivedAt))>=65000);
    if(report.failedChecks?.length)throw Error('Failed acceptance checks: '+report.failedChecks.join('; '));
  } catch(error) {
    failure=error;report.failure={message:error.message,stack:error.stack};try{report.failureState=await evaluate('window.fullAppFixture?.state()||window.fixture?.state()');}catch{}
    report.nativeLayers=win.contentView.children.map(view=>({webContentsId:view.webContents?.id,bounds:view.getBounds()}));
    report.pageDiagnostics=[];
    for(const runtime of runtimes){
      const tab=host.records.get(scopeKey(runtime.scope))?.tabs.getTab(runtime.tabId),wc=tab?.controller.getWebContents();
      if(wc&&!wc.isDestroyed())report.pageDiagnostics.push({id:runtime.id,webContentsId:wc.id,controller:tab.controller.getState(),page:await wc.executeJavaScript('({ticks:window.fixtureTicks,visibility:document.visibilityState,viewport:[innerWidth,innerHeight],ready:document.readyState})').catch(()=>null)});
    }
    if(error.message==='Timed out: scoped preview B'){
      // One diagnostic capture after the acceptance has already failed. It is
      // never delivered as a preview frame, never retried and never a fallback.
      const runtime=runtimes.find(runtime=>runtime.id==='B'),before=commands.get('B').rootFrames;
      const result=await runtime.wc.debugger.sendCommand('Page.captureScreenshot',{format:'jpeg',quality:65}).catch(()=>null);
      if(result?.data){const bytes=Buffer.from(result.data,'base64');fs.writeFileSync(path.join(out,'diagnostic-B-single-capture.jpg'),bytes);report.failedFrameDiagnostic={oneCaptureBytes:bytes.length,beforeRootFrames:before};await delay(700);report.failedFrameDiagnostic.afterRootFrames=commands.get('B').rootFrames;}
    }
    throw error;
  } finally {
    clearInterval(evidenceTimer);report.checks=checks.length;report.commands=Object.fromEntries(commands);
    if(!report.frames.length&&!report.fullApp){
      try{
        const frames=await ui('frames()');fs.mkdirSync(path.join(out,'frames'),{recursive:true});
        for(let index=0;index<frames.length;index++){
          const {data,...metadata}=frames[index],bytes=Buffer.from(data,'base64'),file='frames/'+String(index).padStart(4,'0')+'.jpg';
          fs.writeFileSync(path.join(out,file),bytes);report.frames.push({...metadata,file,bytes:bytes.length,sha256:digest(bytes)});
        }
        report.partialMetrics=await ui('metrics()');
        if(failure)fs.writeFileSync(path.join(out,'failure-shell.png'),(await win.webContents.capturePage()).toPNG());
      }catch{}
    }
    report.environment={electron:process.versions.electron,chrome:process.versions.chrome,node:process.versions.node,platform:process.platform,arch:process.arch,sandbox:win.webContents.getLastWebPreferences().sandbox,contextIsolation:win.webContents.getLastWebPreferences().contextIsolation,noSandboxSwitch:app.commandLine.hasSwitch('no-sandbox'),packagedHost:Boolean(moduleRoot)};
    report.unverified=[...(report.fullAppOnly?[]:['Full application composition and existing thinking animation are outside this synthetic shell; use --full-app for production app.js/session-selection integration.']),'Installed application, real Pi/model, native permission dialogs, persistence across restart and other platforms are not exercised.'];
    fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));
    try{await host.stop();}finally{for(const client of sseClients)client.end();win.destroy();shell.closeAllConnections();shell.close();page.closeAllConnections();page.close();}
    console.log('Browser P3 real Electron: '+checks.length+' passed, '+(failure?1:0)+' failed');
  }
}
if(process.versions.electron)void electron().then(()=>require('electron').app.quit(),error=>{console.error(error);require('electron').app.exit(1);});
else void driver().catch(error=>{console.error(error);process.exitCode=1;});
