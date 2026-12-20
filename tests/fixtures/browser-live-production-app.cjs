'use strict';
// Actual production main, spawned production backend, production renderer and
// Runtime Registry. Only external Pi is replaced with an offline TEMP fixture.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),net=require('node:net'),{execFileSync}=require('node:child_process'),{randomUUID}=require('node:crypto');
const {app,BrowserWindow}=require('electron');
const ROOT=path.resolve(__dirname,'../..'),world=process.env.PI_GUI_P3_ROOT,out=process.env.PI_GUI_P3_EVIDENCE;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,name,timeout=35000){const end=Date.now()+timeout;while(Date.now()<end){const result=await fn();if(result)return result;await delay(70);}throw Error('Timed out: '+name);}
async function listen(server){await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return server.address().port;}
exports.run=async()=>{
  const restarting=process.env.PI_GUI_P3_RESTART_ONLY==='1',settingsOnly=restarting||process.env.PI_GUI_P3_SETTINGS_ONLY==='1';
  if(process.env.PI_GUI_P3_REPEAT_TOOLS==='1')fs.writeFileSync(path.join(world,'repeat-tools.flag'),'explicit evidence-queue stress producer');
  const repo=path.join(world,'repo'),data=path.join(world,'data'),home=path.join(world,'home'),profile=path.join(world,'production-profile'),pkg=path.join(world,'node_modules/@earendil-works/pi-coding-agent');
  for(const dir of [repo,data,home,profile,path.join(pkg,'dist/core/extensions'),path.join(pkg,'dist/cli')])fs.mkdirSync(dir,{recursive:true});
  const git=(...args)=>execFileSync('git',args,{cwd:repo,stdio:'ignore',windowsHide:true,env:{...process.env,GIT_CONFIG_GLOBAL:path.join(world,'gitconfig'),GIT_CONFIG_NOSYSTEM:'1'}});
  if(!fs.existsSync(path.join(repo,'.git'))){git('init','-b','main');git('config','user.name','Offline Fixture');git('config','user.email','fixture@example.invalid');fs.writeFileSync(path.join(repo,'fixture.txt'),'TEMP browser acceptance\n');git('add','.');git('commit','-m','fixture');}
  fs.writeFileSync(path.join(data,'projects.json'),JSON.stringify({active:repo,items:[{path:repo,name:'Offline Browser Acceptance'}]}));
  if(!restarting)fs.writeFileSync(path.join(data,'browser-access.json'),JSON.stringify({version:1,global:true,projects:{},preferences:{autoShowAgent:false,livePreviewAutoShow:true}}));
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'@earendil-works/pi-coding-agent',version:'1.6.0',bin:{pi:'cli.cjs'}}));
  fs.writeFileSync(path.join(pkg,'dist/core/extensions/types.d.ts'),['type ExtensionHandler<T,U = void> = (event:T) => Promise<U>;','interface ToolCallEventResult { block?: boolean }','getAllTools(): ToolInfo[];','registerTool<T>(tool: T): void;',...['session_start','tool_call','tool_result','tool_execution_end','agent_settled'].map(name=>'on(event: "'+name+'", handler: ExtensionHandler<'+(name==='tool_call'?'ToolCallEvent, ToolCallEventResult':'unknown')+'>): void;')].join('\n'));
  fs.writeFileSync(path.join(pkg,'dist/core/session-manager.d.ts'),'export declare class SessionManager { getSessionId(): string; getLeafId(): string | null; getBranch(): SessionEntry[]; }');
  fs.writeFileSync(path.join(pkg,'dist/cli/args.js'),'if (arg === "--extension") {}');
  fs.copyFileSync(path.join(__dirname,'browser-live-pi.cjs'),path.join(pkg,'cli.cjs'));
  // Production verifies the npm launcher and its bin.pi target before probing
  // the package's extension hooks. Use the same launcher shape as a real install.
  const shim=path.join(world,'pi.cmd');
  fs.writeFileSync(shim,require('./pi-npm-shim.cjs').npmShim('cli.cjs'));
  process.env.PATH=path.dirname(process.env.PI_GUI_P3_NODE)+path.delimiter+process.env.PATH;
  // A local refusing proxy is the saved production policy for all external
  // requests, including automatic registry checks. Loopback stays available.
  let proxyRequests=0;
  const proxy=http.createServer((_req,res)=>{proxyRequests++;res.writeHead(502).end();});proxy.on('connect',(_req,socket)=>{proxyRequests++;socket.end('HTTP/1.1 502 Offline fixture\r\n\r\n');});
  const proxyPort=await listen(proxy);fs.writeFileSync(path.join(profile,'system-network.json'),JSON.stringify({schemaVersion:1,mode:'custom',proxy:'http://127.0.0.1:'+proxyPort,bypass:'',relaxed:false}));
  const reserve=net.createServer(),port=await listen(reserve);await new Promise(resolve=>reserve.close(resolve));
  const site=http.createServer((req,res)=>{const id=new URL(req.url,'http://127.0.0.1').searchParams.get('id');res.setHeader('Content-Type','text/html; charset=utf-8');res.end(require('./browser-live-page.cjs')(/^[A-D]$/.test(id)?id:'A'));});
  const sitePort=await listen(site);
  Object.assign(process.env,{HOME:home,USERPROFILE:home,APPDATA:path.join(home,'AppData/Roaming'),LOCALAPPDATA:path.join(home,'AppData/Local'),PI_GUI_DATA:data,PI_GUI_RUNTIME_DIR:path.join(world,'runtime'),PI_CODING_AGENT_DIR:path.join(home,'agent'),PI_CWD:repo,PI_BIN:shim,PI_GUI_OPEN:'0',PI_GUI_OFFLINE:'1',PI_OFFLINE:'1',PORT:String(port)});
  for(const key of ['PI_GUI_TOKEN','PI_PROVIDER','PI_MODEL','NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE'])delete process.env[key];
  app.setPath('userData',profile);app.setPath('logs',path.join(world,'logs'));app.commandLine.appendSwitch('disable-background-networking');
  const main=process.env.PI_GUI_P3_MODULE_ROOT?path.join(process.env.PI_GUI_P3_MODULE_ROOT,'main.cjs'):path.join(ROOT,'electron/main.cjs');
  const passed=[],report={checks:0,passed,frames:[],scope:'Actual unmodified production main, backend, renderer, Registry, Runtime host/preload/Chromium; TEMP fake Pi invokes official browser extension; native sidebar input; no real model, no synthetic API/SSE/Registry.',main,proxyRequests:0,focus:[],owners:[],errors:[]};
  const check=(name,value)=>{if(!value)throw Error(name);passed.push(name);console.log('PASS '+name);};
  let win,failed=false;
  require(main);
  const read=code=>win.webContents.executeJavaScript(code,true);
  const api=(body,route='/api/runtime-sessions')=>read('(async()=>{const response=await fetch('+JSON.stringify(route)+','+JSON.stringify(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})+');return response.json();})()');
  const click=async selector=>{const rect=await read('(()=>{const element=document.querySelector('+JSON.stringify(selector)+');element?.scrollIntoView({block:"center"});return element?.getBoundingClientRect().toJSON();})()');if(!rect?.width||!rect.height)throw Error('invisible production input '+selector);const x=Math.round(rect.x+rect.width/2),y=Math.round(rect.y+rect.height/2);win.webContents.sendInputEvent({type:'mouseMove',x,y});win.webContents.sendInputEvent({type:'mouseDown',x,y,button:'left',clickCount:1});win.webContents.sendInputEvent({type:'mouseUp',x,y,button:'left',clickCount:1});await delay(80);};
  try{
    await app.whenReady();await until(()=>{win=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().startsWith('http://127.0.0.1:'+port));return win;},'actual production window',65000);
    if(win.webContents.isLoading())await new Promise(resolve=>win.webContents.once('did-finish-load',resolve));win.show();win.focus();win.webContents.focus();
    const prefs=win.webContents.getLastWebPreferences();check('actual main retains normal sandbox and context isolation',prefs.sandbox&&prefs.contextIsolation&&!prefs.nodeIntegration&&!app.commandLine.hasSwitch('no-sandbox'));
    await until(()=>read('document.querySelector("#connText")?.textContent.includes("已连接")'),'production renderer connects to spawned backend');
    check('production preload is active',await read('window.piGuiDesktop?.isDesktop===true'));
    await read('window.__p3Inputs=[];document.addEventListener("click",event=>{if(event.target.closest?.(".rtc-send"))window.__p3Inputs.push({type:"send-click",id:document.querySelector("#runtimeView .runtime-conversation")?.dataset.conversationId,length:document.querySelector("#runtimeView textarea")?.value.length});},true);const originalFetch=window.fetch;window.fetch=async(...args)=>{let command;try{command=JSON.parse(args[1]?.body);}catch{}const response=await originalFetch(...args);if(command?.action==="command"&&command.command?.type==="prompt")window.__p3Inputs.push({type:"prompt-post",id:command.owner?.conversationId,status:response.status});return response;};void 0;');
    await read('window.__p3Frames=[];window.__p3Focus=[];window.piGuiDesktop.runtimeBrowser.onPreviewFrame(frame=>{if(window.__p3Frames.length<1500)window.__p3Frames.push({scope:frame.scope,tabId:frame.tabId,subscriptionId:frame.subscriptionId,sequence:frame.sequence,bytes:frame.data?.length||0,code:frame.code,at:Date.now()});});window.piGuiDesktop.runtimeBrowser.onFocus(frame=>window.__p3Focus.push({scope:frame.scope,rendererId:document.querySelector("#runtimeView .runtime-conversation")?.dataset.conversationId,at:Date.now()}));void 0;');
    const expectedPreferences={livePreviewAutoShow:false,livePreviewDefaultExpanded:false,livePreviewSize:'large',livePreviewRetainLastFrame:false,livePreviewReopen:'never'};
    if(restarting){const saved=await read('window.piGuiDesktop.runtimeBrowser.preferences()');report.persistedPreferences=saved;check('actual restarted Electron restores all five saved preview preferences',saved.ok&&Object.entries(expectedPreferences).every(([key,value])=>saved[key]===value));}
    for(const label of settingsOnly?['A']:['A','B','C','D']){
      const payload={action:'open-session',args:{project:repo,requestId:randomUUID()}};
      const created=await read('import("/runtime-resources.js").then(module=>module.launchRuntimeSession('+JSON.stringify(payload)+'))');if(!created.ok)report.openFailure=created;check('production Registry opens TEMP Runtime '+label,created.ok&&created.conversationId);
      const item=await until(async()=>{const item=(await api()).items?.find(item=>item.conversationId===created.conversationId);return item?.lifecycle==='ready'&&item.owner?.sessionId&&item;},'native fake Pi ready '+label,55000);
      report.owners.push({label,id:item.conversationId,owner:item.owner});
      const selector='.pj-sess[data-conversation-id='+JSON.stringify(item.conversationId)+'] .pj-sess-primary';
      await until(()=>read('!!document.querySelector('+JSON.stringify(selector)+')?.getClientRects().length'),'production sidebar row '+label);await click(selector);
      await until(()=>read('document.querySelector("#runtimeView .runtime-conversation")?.dataset.conversationId==='+JSON.stringify(item.conversationId)),'precise renderer selection '+label);
      const text=JSON.stringify({label,url:'http://127.0.0.1:'+sitePort+'/?id='+label});
      await read('(()=>{const input=document.querySelector("#runtimeView .rtc-composer textarea");input.value='+JSON.stringify(text)+';input.dispatchEvent(new Event("input",{bubbles:true}));})()');
      await until(()=>read('!!document.querySelector("#runtimeView .rtc-send:enabled")'),'production composer accepts fixture '+label);await click('#runtimeView .rtc-send');
      report.inputDiagnostics=await read('({events:window.__p3Inputs,rendererId:document.querySelector("#runtimeView .runtime-conversation")?.dataset.conversationId,length:document.querySelector("#runtimeView textarea")?.value.length,button:document.querySelector("#runtimeView .rtc-send")?.getBoundingClientRect().toJSON(),disabled:document.querySelector("#runtimeView .rtc-send")?.disabled})');
      await until(async()=>{const result=await api({action:'read',owner:item.owner,command:{type:'get_state'}});report.lastState={label,result};return result.ok&&result.data?.isStreaming===true;},'prompt reached selected TEMP Pi '+label);
      if(restarting){
        await until(async()=>{const result=await api({action:'read',owner:item.owner,command:{type:'get_state'}});return result.ok&&result.data?.isStreaming===true;},'restarted task running');await delay(1200);
        check('saved auto=false suppresses preview after real restart',await read('!document.querySelector(".browser-live-preview:not([hidden])")&&window.__p3Frames.length===0'));
        check('enable preview in real restarted application',(await read('window.piGuiDesktop.runtimeBrowser.preferences({key:"livePreviewAutoShow",value:true})')).ok);
        await until(()=>read('(()=>{const card=document.querySelector(".browser-live-preview:not([hidden])");return card?.dataset.collapsed==="true"&&card.dataset.size==="large";})()'),'persisted large collapsed consumer');
        check('restarted consumer applies saved large size and collapsed default',true);
        report.restarted=true;break;
      }
      await until(()=>read('window.__p3Frames.some(frame=>frame.scope.conversationId==='+JSON.stringify(item.conversationId)+'&&frame.bytes>100)'),'real Browser frames '+label,45000);
      check('real official browser extension delivers preview '+label,true);
    }
    if(settingsOnly){
      if(!restarting){for(const [key,value]of Object.entries(expectedPreferences))check('save real production preference '+key,(await read('window.piGuiDesktop.runtimeBrowser.preferences('+JSON.stringify({key,value})+')')).ok);report.persistedPreferences=await read('window.piGuiDesktop.runtimeBrowser.preferences()');report.savedForRestart=true;}
      if(restarting){
        report.cardBeforeScroll=await read('(()=>{const card=document.querySelector(".browser-live-preview:not([hidden])");return card?{rect:card.getBoundingClientRect().toJSON(),connected:card.isConnected,display:getComputedStyle(card).display,visibility:getComputedStyle(card).visibility}:null;})()');
        await read('(async()=>{document.querySelector(".browser-live-preview:not([hidden])")?.scrollIntoView({block:"center",inline:"nearest"});await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);})()');
        report.visibleCollapsedCard=await read('(()=>{const card=document.querySelector(".browser-live-preview:not([hidden])");if(!card)return null;const rect=card.getBoundingClientRect(),style=getComputedStyle(card),hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);return{rect:rect.toJSON(),connected:card.isConnected,display:style.display,visibility:style.visibility,opacity:style.opacity,collapsed:card.dataset.collapsed,size:card.dataset.size,inViewport:rect.width>0&&rect.height>0&&rect.top>=0&&rect.bottom<=innerHeight&&rect.left>=0&&rect.right<=innerWidth,hitInside:!!hit&&card.contains(hit)};})()');
        const card=report.visibleCollapsedCard;
        check('restarted collapsed card is actually visible for screenshot',card?.connected&&card.display!=='none'&&card.visibility==='visible'&&card.opacity!=='0'&&card.inViewport&&card.hitInside&&card.collapsed==='true'&&card.size==='large');
      }
      fs.writeFileSync(path.join(out,restarting?'production-restarted-settings.png':'production-saved-settings.png'),(await win.webContents.capturePage()).toPNG());
    }else{
    fs.writeFileSync(path.join(world,'pause-tools.flag'),'no fresh tools while testing focus recovery');
    for(const label of ['A','B','C','D','A']){
      const owner=report.owners.find(item=>item.label===label),before=await read('window.__p3Frames.length');
      await click('.pj-sess[data-conversation-id='+JSON.stringify(owner.id)+'] .pj-sess-primary');
      await until(()=>read('(()=>{const card=document.querySelector(".browser-live-preview:not([hidden])"),image=card?.querySelector("img");return card?.dataset.conversationId==='+JSON.stringify(owner.id)+'&&image?.naturalWidth>0&&window.__p3Frames.slice('+before+').filter(frame=>frame.scope.conversationId==='+JSON.stringify(owner.id)+'&&frame.bytes>100).length>=4;})()'),'native sidebar continuous preview '+label);
      report.focus.push({label,frames:await read('window.__p3Frames.slice('+before+')'),state:await read('(()=>{const card=document.querySelector(".browser-live-preview:not([hidden])"),image=card?.querySelector("img");return{id:card?.dataset.conversationId,width:image?.naturalWidth,height:image?.naturalHeight,rect:card?.getBoundingClientRect().toJSON()};})()')});
      check('production sidebar A B C D A restores without new tool '+label,true);
    }
    const running=(await api()).items.filter(item=>report.owners.some(owner=>owner.id===item.conversationId));
    check('four TEMP fake Pi tasks remain running',running.length===4&&running.every(item=>item.activity==='running'));
    report.frames=await read('window.__p3Frames');report.focusEvents=await read('window.__p3Focus');report.backend=await api(null,'/api/health');
    check('production focus confirmation observes already selected renderer',report.focusEvents.length>=4&&report.focusEvents.every(event=>event.scope?.conversationId===event.rendererId));
    check('production backend reports actual application health',report.backend.app==='pi-gui');
    const browserStep=await read(`Array.from(document.querySelectorAll('#runtimeView .tl-item')).some(row =>
      row.querySelector('.tl-label')?.textContent === '打开内置浏览器' &&
      row.querySelector('.tl-status')?.textContent === '调用结束，结果不可用' &&
      row.querySelector('.tl-detail-note')?.hidden === false &&
      !row.textContent.includes('Built-in browser result unavailable'))`);
    check('restricted browser step identifies the action separately from the live preview',browserStep);
    fs.writeFileSync(path.join(out,'production-app-sidebar.png'),(await win.webContents.capturePage()).toPNG());
    }
  }catch(error){failed=true;report.failure={message:error.message,stack:error.stack};console.error(error);if(win&&!win.isDestroyed()){try{report.failureDom=await read('({connection:document.querySelector("#connText")?.textContent,body:document.body.innerText.slice(-2000),frames:window.__p3Frames,focus:window.__p3Focus})');report.failureRegistry=await api();report.failureBrowser=await read('import("/runtime-state.js").then(async({runtimeStore})=>Promise.all(runtimeStore.values().filter(record=>record.owner).map(async record=>({id:record.item.conversationId,browser:await window.piGuiDesktop.runtimeBrowser.status(record.owner)}))))');fs.writeFileSync(path.join(out,'production-app-failure.png'),(await win.webContents.capturePage()).toPNG());}catch{}}}
  finally{
    report.cleanup=[];if(win&&!win.isDestroyed())for(const item of report.owners){try{const result=await api({action:'close',owner:item.owner});report.cleanup.push({label:item.label,ok:result.ok});}catch{report.cleanup.push({label:item.label,ok:false});}}
    report.checks=passed.length;report.failed=failed?1:0;report.proxyRequests=proxyRequests;report.environment={electron:process.versions.electron,chrome:process.versions.chrome,node:process.versions.node,sandbox:win?.webContents.getLastWebPreferences().sandbox,contextIsolation:win?.webContents.getLastWebPreferences().contextIsolation,noSandboxSwitch:app.commandLine.hasSwitch('no-sandbox'),packagedHost:Boolean(process.env.PI_GUI_P3_MODULE_ROOT)};
    report.unverified=['Real Pi/model, OS permission prompts, installer, long soak and other platforms.',...(report.restarted?[]:['Persistence across a separate application restart is outside this single process report.'])];
    report.taskMode=process.env.PI_GUI_P3_REPEAT_TOOLS==='1'?'explicit 800ms snapshot stress':'one official open per active task; real Chromium page animation; no tool producer during focus recovery';
    fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));fs.writeFileSync(path.join(out,restarting?'production-restarted-report.json':'production-first-report.json'),JSON.stringify(report,null,2));site.closeAllConnections();site.close();proxy.closeAllConnections();proxy.close();
    console.log('Browser P3 actual production app: '+passed.length+' passed, '+report.failed+' failed');process.exitCode=failed?1:0;
    // main.cjs owns the normal before-quit backend/RPC/Browser teardown.
    app.quit();setTimeout(()=>app.exit(failed?1:0),15000).unref();
  }
  if(failed)throw Error('Production app acceptance failed; see report.json');
};
