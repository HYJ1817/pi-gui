'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),Module=require('node:module'),path=require('node:path'),os=require('node:os'),{pathToFileURL}=require('node:url'),{EventEmitter}=require('node:events');
const {createRuntimeBrowserHost}=require('../electron/browser-runtime-host.cjs');
const fs = require('node:fs');
const {createBrowserAccessStore}=require('../electron/browser-access-store.cjs');
let checks=0;const ok=v=>{assert.ok(v);checks++;};
function request(url,token,body,header='X-Pi-Runtime-Browser-Token',origin){return new Promise((resolve,reject)=>{
  const req=http.request(new URL('/action',url),{method:'POST',headers:{'Content-Type':'application/json',[header]:token,...(origin?{Origin:origin}:{})}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(text)}));});req.on('error',reject);req.end(JSON.stringify(body));
});}
function browserRequest(connection,path,body,token=connection.token){return new Promise((resolve,reject)=>{
  const req=http.request(new URL(path,connection.url),{method:'POST',headers:{'Content-Type':'application/json','X-Pi-Browser-Token':token}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(text)}));});req.on('error',reject);req.end(JSON.stringify(body));
});}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
(async()=>{
  const handlers=new Map(),sent=[],controllers=[],agents=[],focused=[];
  const attached=new Set(),sessions=new Map();
  const sender={mainFrame:{},getZoomFactor:()=>1,send:(channel,payload)=>sent.push({channel,payload})},window={webContents:sender,isDestroyed:()=>false,
    getContentBounds:()=>({width:1440,height:900}),contentView:{addChildView:view=>attached.add(view),removeChildView:view=>attached.delete(view)}};
  const originalLoad=Module._load;
  let createBrowserController;
  try{
    Module._load=function(name,...args){
      if(name==='electron')return {shell:{openExternal:async()=>{}},session:{fromPartition:partition=>{
        if(!sessions.has(partition)){const s=new EventEmitter();s.setPermissionRequestHandler=()=>{};s.setPermissionCheckHandler=()=>{};sessions.set(partition,s);}return sessions.get(partition);
      }},WebContentsView:class{
        constructor(opts) {
          const wc = this.webContents = new EventEmitter();
          let destroyed = false;
          wc.session = sessions.get(opts.webPreferences.partition);
          wc.loadURL = async () => {};
          wc.setWindowOpenHandler = () => {};
          wc.isDestroyed = () => destroyed;
          wc.close = () => { destroyed = true; wc.emit('destroyed'); };
        }
        setBackgroundColor(){}setBounds(bounds){this.bounds=bounds;}getBounds(){return this.bounds;}setVisible(visible){this.visible=visible;}
      }};
      return originalLoad.call(this,name,...args);
    };
    ({createBrowserController}=require('../electron/browser-view.cjs'));
  }finally{Module._load=originalLoad;}
  const native = createBrowserController({ origin:'http://127.0.0.1:7788', getWindow:()=>window,
    ipcMain:{}, send:()=>{}, runtime:true, isVisible:()=>false });
  ok(native.open().ok);
  ok(attached.size === 1);
  const nativeWc = native.getWebContents();
  const nativeClose = nativeWc.close;
  nativeWc.close = () => { throw Error('Chromium has not acknowledged close'); };
  await assert.rejects(native.destroy(), /browser_close_unconfirmed/);
  checks++;
  ok(native.getWebContents() === null && !native.open().ok && !nativeWc.isDestroyed());
  nativeWc.close = () => queueMicrotask(nativeClose);
  const nativeClosing = native.destroy();
  ok(nativeClosing === native.destroy());
  await nativeClosing;
  ok(nativeWc.isDestroyed() && native.open().ok && native.getWebContents() !== nativeWc);
  await native.destroy();
  ok(attached.size === 0);
  let host;
  const legacy=createBrowserController({origin:'http://127.0.0.1:7788',getWindow:()=>window,ipcMain:{},send:()=>{},isVisible:()=>!host||host.isLegacyVisible()});
  const bindLegacyViewport=()=>legacy.setBounds({x:1000,y:100,width:400,height:600});
  const event={sender,senderFrame:sender.mainFrame};
  let approval;
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-browser-access-'));
  const accessFile = path.join(fixture, 'access.json');
  const access = createBrowserAccessStore(accessFile);
  host=createRuntimeBrowserHost({origin:'http://127.0.0.1:7788',getWindow:()=>window,ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},extensionPath:'PRIVATE_EXTENSION_PATH',access,captureTimeoutMs:30,onFocus:flag=>{focused.push(flag);legacy.setOccluded(flag);},
    authorize: async (scope, tabId, action, details, signal) => {
      const pending = approval;
      pending.entered.resolve({ scope, tabId, action, details, signal });
      return pending.answer.promise;
    },
    createController: opts => {
      const wc = {}, lifecycle = new EventEmitter();
      const c = {
        opts, wc, document: 0, closed:false, hidden:true, opened:false,
        setOccluded:v=>{c.hidden=v;}, destroy:()=>{c.closed=true;},
        open:()=>{c.opened=true;return {ok:true};}, getState:()=>({open:c.opened}),
        getWebContents:()=>c.opened ? c.wc : null, getDocumentGeneration:()=>c.document,
        navigate() { c.document++; lifecycle.emit('change', {type:'document'}); return {ok:true}; },
        subscribeLifecycle(fn) { lifecycle.on('change', fn); return () => lifecycle.off('change', fn); },
        command:()=>({ok:true}),setBounds(){},syncBounds(){},
      };
      controllers.push(c);
      return c;
    },
    createAgent: ({onState, authorize}) => {
      let enabled=false,disposed=false,invalidations=0;
      const a = {
        status:()=>({available:!disposed,enabled,generation:1}),
        setEnabled:v=>{enabled=v&&!disposed;onState();return a.status();},
        invalidate:()=>{invalidations++;},
        async execute(request, {signal}) {
          if (request.args.operation?.name === 'download') {
            const grant = await authorize('download', {origin:'https://fixture.example'}, signal);
            return {ok:grant?.current?.() === true};
          }
          return {ok:true,owner:agents.indexOf(a),action:request.action};
        },
        dispose:()=>{disposed=true;enabled=false;},invalidations:()=>invalidations,
      };
      agents.push(a);
      return a;
    },
  });
  const scope=id=>({backendInstance:'backend',runtimeId:id,runtimeGeneration:'generation-'+id,projectId:'project',workspaceId:'workspace-'+id,workspaceEpoch:'epoch-'+id,conversationId:'conversation-'+id});
  const A=scope('A'),B=scope('B');
  try{
    await host.start();const env=host.environment(),url=env.PI_GUI_RUNTIME_BROWSER_URL,token=env.PI_GUI_RUNTIME_BROWSER_TOKEN;
    legacy.open();bindLegacyViewport();ok(attached.size===1&&host.isLegacyVisible());
    const act=body=>request(url,token,body);
    ok((await request(url,'wrong',{action:'allocate',scope:A})).status===403);
    ok((await request(url,token,{action:'allocate',scope:A},undefined,'http://localhost')).status===403);
    const a=await act({action:'allocate',scope:A}),b=await act({action:'allocate',scope:B});ok(a.ok&&b.ok);
    ok(a.connection.token!==b.connection.token&&a.connection.url!==b.connection.url);
    ok(controllers.length===0);
    ok(host.records.size===2);
    const c=await act({action:'allocate',scope:scope('C')});ok(c.ok&&c.connection.token!==a.connection.token&&c.connection.url!==a.connection.url);
    ok(host.records.size===3&&controllers.length===0);
    // A schema-valid opaque identity is a key, never a path; there is no
    // two-scope admission cap to turn it into browser_limit.
    ok((await act({action:'allocate',scope:{...A,runtimeId:'../escape'}})).ok===true);
    ok((await act({action:'allocate',scope:{...A,runtimeId:''}})).code==='invalid_scope');
    ok((await act({action:'allocate',scope:{...A,extra:'unknown'}})).code==='invalid_scope');
    ok((await act({action:'allocate',scope:{...A}})).connection.token===a.connection.token);
    const enable=handlers.get('pi-gui:runtime-browser-enable'),status=handlers.get('pi-gui:runtime-browser-status'),open=handlers.get('pi-gui:runtime-browser-open');
    ok((await enable(event,{scope:A,enabled:true})).code==='cdp_unavailable');
    const as=await browserRequest(a.connection,'/session',{requestId:'session-A'}),bs=await browserRequest(b.connection,'/session',{requestId:'session-B'});ok(as.ok&&bs.ok);
    ok((await enable({...event,sender:{}},{scope:A,enabled:true})).code==='desktop_required');
    ok((await enable({...event,senderFrame:{}},{scope:A,enabled:true})).code==='desktop_required');
    ok((await enable(event,{scope:A,enabled:true})).enabled===true);ok((await enable(event,{scope:B,enabled:true})).enabled===true);
    ok((await open(event,{scope:A})).code==='not_focused');
    await act({action:'focus',scope:A});ok(focused.at(-1)===true);
    ok((await open(event,{scope:A})).ok===true);
    const capture = handlers.get('pi-gui:runtime-browser-capture');
    let finishCapture;
    const captureWc = controllers[0].wc;
    captureWc.capturePage = () => new Promise(resolve => { finishCapture = resolve; });
    const captureStarted = performance.now();
    ok((await capture(event,{scope:A})).code === 'timeout');
    ok(performance.now() - captureStarted < 250);
    ok((await capture(event,{scope:A})).code === 'busy');
    finishCapture({toPNG:() => Buffer.from('png')});
    await new Promise(resolve => setImmediate(resolve));
    captureWc.capturePage = async () => ({toPNG:() => Buffer.from('png')});
    ok((await capture(event,{scope:A})).ok === true);
    captureWc.capturePage = () => new Promise(resolve => { finishCapture = resolve; });
    const cancelledCapture = capture(event,{scope:A});
    await new Promise(resolve => setImmediate(resolve));
    await act({action:'focus',scope:B});
    ok((await cancelledCapture).code === 'cancelled');
    finishCapture({toPNG:() => { throw Error('late capture must not serialize'); }});
    ok((await open(event,{scope:B})).ok===true);
    ok(controllers[0].hidden===true&&controllers[1].hidden===true);
    ok(controllers[0].opts.partition!==controllers[1].opts.partition);
    ok(!controllers[0].closed&&!controllers[1].closed);
    const setOccluded=handlers.get('pi-gui:runtime-browser-occluded');
    ok((await setOccluded(event,{scope:B,occluded:false,presentationRevision:1})).ok===true);
    ok(controllers[1].hidden===false&&controllers[0].hidden===true);
    ok((await setOccluded(event,{scope:B,occluded:true,presentationRevision:1})).code==='stale_presentation');
    ok(controllers[1].hidden===false&&controllers[0].hidden===true);
    await act({action:'focus',scope:B});
    ok(controllers[1].hidden===false&&controllers[0].hidden===true);
    ok(attached.size===0&&!host.isLegacyVisible());
    legacy.destroy();legacy.open();bindLegacyViewport();ok(attached.size===0&&!host.isLegacyVisible());
    legacy.setOccluded(false);legacy.syncBounds();legacy.open();ok(attached.size===0);
    ok((await open(event,{scope:A})).code==='not_focused');
    const args={requestId:'same-id',action:'status',args:{}};
    async function state(connection, token) {
      const {ok,status,...witness}=await browserRequest(connection,'/state',{requestId:args.requestId},token);
      return witness;
    }
    const ar=await browserRequest(a.connection,'/action',{...args,...await state(a.connection,as.token)},as.token);
    const br=await browserRequest(b.connection,'/action',{...args,...await state(b.connection,bs.token)},bs.token);
    ok(ar.ok&&br.ok&&ar.activeTabId!==br.activeTabId&&ar.tabs.length===1&&br.tabs.length===1);
    ok((await browserRequest(b.connection,'/action',{...args,requestId:'cross',epoch:bs.epoch},as.token)).status===403);
    const actionOn = async (connection, token, requestId, action, args) => {
      const {ok, status, ...binding} = await browserRequest(connection,'/state',
        {requestId,...(args.tabId ? {tabId:args.tabId} : {})},token);
      return {requestId,action,args,...binding};
    };
    const popup = await actionOn(a.connection,as.token,'tab-new','create_tab',{activate:false});
    const created = await browserRequest(a.connection,'/action',popup,as.token);
    ok(created.ok&&created.tabId!==ar.activeTabId);
    ok((await browserRequest(a.connection,'/action',popup,as.token)).status===409);
    const foreign = await actionOn(b.connection,bs.token,'tab-foreign','snapshot',{tabId:created.tabId});
    ok((await browserRequest(b.connection,'/action',foreign,bs.token)).code==='tab_not_found');
    const stable = await actionOn(a.connection,as.token,'tab-stable','snapshot',{});
    const select = handlers.get('pi-gui:runtime-browser-select-tab');
    await act({action:'focus',scope:A});
    ok((await select(event,{scope:A,tabId:created.tabId})).ok);
    ok((await browserRequest(a.connection,'/action',stable,as.token)).code==='stale_browser_generation');
    await browserRequest(a.connection,'/invalidate',{requestId:'disable-only',disable:true,revoke:false});
    ok((await status(event,{scope:A})).enabled===false);
    ok((await status(event,{scope:A})).access.effective===false);
    ok((await enable(event,{scope:A,enabled:true})).enabled===true);
    const control = handlers.get('pi-gui:runtime-browser-control');
    const tabId = created.tabId;
    let requestCount = 0;
    async function call(connection, session, action, args) {
      const body = await actionOn(connection,session.token,'operation-'+ ++requestCount,action,args);
      return browserRequest(connection,'/action',body,session.token);
    }
    async function confirmWhile(change) {
      approval = { entered: deferred(), answer: deferred() };
      const work = call(a.connection,as,'act',{tabId,operation:{name:'download',url:'https://fixture.example/file'}});
      const witness = await Promise.race([
        approval.entered.promise,
        work.then(result => { throw Error('permission request ended before dialog: ' + result.code); }),
      ]);
      ok(witness.scope.runtimeId === A.runtimeId && witness.tabId === tabId && witness.action === 'download');
      await change?.(witness);
      approval.answer.resolve({file:'fixture'});
      return work;
    }
    ok((await confirmWhile()).ok);
    ok(!(await confirmWhile(async witness => {
      await act({action:'focus',scope:B});
      ok((await call(b.connection,bs,'snapshot',{})).ok);
      ok((await call(a.connection,as,'snapshot',{tabId:ar.activeTabId})).ok);
      await act({action:'focus',scope:A});
      ok(witness.signal.aborted);
    })).ok);
    ok(!(await confirmWhile(async witness => {
      await select(event,{scope:A,tabId:ar.activeTabId});
      await select(event,{scope:A,tabId});
      ok(witness.signal.aborted);
    })).ok);
    ok(!(await confirmWhile(async witness => {
      await handlers.get('pi-gui:runtime-browser-navigate')(event,{scope:A,tabId,url:'https://fixture.example/changed'});
      ok(witness.signal.aborted);
    })).ok);
    ok(!(await confirmWhile(async witness => {
      await control(event,{scope:A,tabId,control:'user'});
      await control(event,{scope:A,tabId,control:'idle'});
      ok(witness.signal.aborted);
    })).ok);
    ok(!(await confirmWhile(async witness => {
      await enable(event,{scope:A,enabled:false});
      await enable(event,{scope:A,enabled:true});
      ok(witness.signal.aborted);
    })).ok);
    ok((await confirmWhile()).ok);
    await act({action:'focus',scope:B});
    await browserRequest(a.connection,'/invalidate',{requestId:'invalidate',revoke:true});ok((await status(event,{scope:A})).enabled===false);
    ok((await browserRequest(a.connection,'/state',{requestId:'old-token'},as.token)).status===403);
    const setAccess = (scope, level, enabled) => handlers.get('pi-gui:runtime-browser-set-access')(event,{scope,level,enabled});
    let restartCount = 0;
    async function restart(connection) {
      await browserRequest(connection,'/invalidate',{requestId:'exit-'+restartCount,revoke:true,disable:true});
      return browserRequest(connection,'/session',{requestId:'restart-'+ ++restartCount});
    }
    const temporaryEnded = await restart(a.connection);
    ok(!(await call(a.connection,temporaryEnded,'snapshot',{})).ok);
    ok((await status(event,{scope:A})).access.session === null);
    // Equivalent to the backend's ordered /invalidate and /session on Pi restart.
    ok((await setAccess(A,'global',true)).ok);
    let newAgent = await restart(a.connection);
    assert.equal((await call(a.connection,newAgent,'snapshot',{})).ok, true,
      'A valid new Agent can browse under the persisted global grant');
    checks++;
    ok(newAgent.token !== temporaryEnded.token);
    ok((await browserRequest(a.connection,'/state',{requestId:'retired-permit'},temporaryEnded.token)).status === 403);
    const pendingCreate = await actionOn(a.connection,newAgent.token,'before-revoke','create_tab',{});
    ok((await setAccess(A,'session',false)).ok && (await setAccess(A,'session',null)).enabled);
    ok((await browserRequest(a.connection,'/action',pendingCreate,newAgent.token)).code === 'cancelled');
    ok((await setAccess(A,'project',false)).ok);
    ok((await call(a.connection,newAgent,'snapshot',{})).code === 'agent_control_disabled');
    newAgent = await restart(a.connection);
    ok((await call(a.connection,newAgent,'snapshot',{})).code === 'agent_control_disabled');
    ok((await setAccess(A,'session',true)).enabled);
    ok((await call(a.connection,newAgent,'snapshot',{})).ok);
    newAgent = await restart(a.connection);
    ok((await call(a.connection,newAgent,'snapshot',{})).code === 'agent_control_disabled');
    ok((await setAccess(A,'global',false)).ok);
    ok((await setAccess(A,'project',true)).enabled);
    newAgent = await restart(a.connection);
    ok((await call(a.connection,newAgent,'snapshot',{})).ok);
    ok((await setAccess(A,'session',false)).access.session === false);
    ok((await setAccess(A,'global',false)).ok);
    newAgent = await restart(a.connection);
    ok((await call(a.connection,newAgent,'snapshot',{})).code === 'agent_control_disabled');
    ok((await setAccess(A,'session',null)).enabled);
    ok((await call(a.connection,newAgent,'snapshot',{})).ok);
    const saved = createBrowserAccessStore(accessFile);
    ok(saved.read(A.projectId).global === false && saved.read(A.projectId).project === true);
    ok((await status(event,{scope:B})).enabled===true);
    ok(!JSON.stringify(sent).includes(token)&&!JSON.stringify(sent).includes(a.connection.token)&&!JSON.stringify(sent).includes(as.token)&&!JSON.stringify(sent).includes('PRIVATE_EXTENSION_PATH'));
    ok(sent.every(e=>e.channel.startsWith('pi-gui:runtime-browser-')));
    const originalDestroy = controllers[0].destroy;
    controllers[0].destroy = () => Promise.reject(Error('unconfirmed close'));
    ok((await act({action:'dispose',scope:A})).code === 'browser_cleanup_failed');
    ok((await call(b.connection,bs,'snapshot',{})).ok);
    ok((await status(event,{scope:A})).code === 'stale_runtime');
    controllers[0].destroy = originalDestroy;
    ok((await act({action:'dispose',scope:A})).ok && controllers[0].closed);
    ok((await act({action:'dispose',scope:A})).ok);
    ok((await status(event,{scope:A})).code==='stale_runtime');
    ok((await act({action:'allocate',scope:A})).code==='stale_runtime');
    // Retained tombstones must not become a lifetime scope/admission budget.
    let reopened=true;
    for(let i=0;i<300;i++){const s=scope('retired-'+i);const r=await act({action:'allocate',scope:s});
      if(!r.ok)reopened=false;await act({action:'dispose',scope:s});}
    ok(reopened);
    ok((await status(event,{scope:B})).enabled===true);
    await act({action:'focus',scope:null});ok(focused.at(-1)===false&&controllers[1].hidden===true);
    bindLegacyViewport();
    ok(host.isLegacyVisible()&&attached.size===1);
    await act({action:'focus',scope:B});ok(!host.isLegacyVisible()&&attached.size===0);
    await act({action:'dispose',scope:B});bindLegacyViewport();ok(host.isLegacyVisible()&&attached.size===1);
    const b2={...B,runtimeGeneration:'new-generation-B'};await act({action:'allocate',scope:b2});await act({action:'focus',scope:b2});
    ok(!host.isLegacyVisible()&&attached.size===0);
    // Distinct owners can allocate concurrently without gating other sessions.
    const {createRuntimeBrowserGateway}=await import(pathToFileURL(path.join(__dirname,'..','server','runtime-browser-launch.js')).href);
    const gateway=createRuntimeBrowserGateway({env:{PI_GUI_RUNTIME_BROWSER_URL:url,PI_GUI_RUNTIME_BROWSER_TOKEN:token}});
    const launch={packageDir:()=>path.join(os.tmpdir(),'pi-gui-browser-gateway-no-pi')};
    const retained = { ...scope('retained'), projectId: 'project' };
    const allocatedRetained = await gateway.allocate(launch,retained);
    await gateway.focus(retained);
    ok((await open(event,{scope:retained})).ok);
    const oldTab = (await status(event,{scope:retained})).activeTabId;
    const intermediate = { ...retained, runtimeGeneration: 'intermediate' };
    const rotated = { ...retained, runtimeGeneration: 'replacement' };
    await Promise.all([allocatedRetained.prepare(intermediate), allocatedRetained.prepare(rotated)]);
    await gateway.focus(rotated);
    ok((await status(event,{scope:retained})).code === 'stale_runtime');
    ok((await status(event,{scope:intermediate})).code === 'stale_runtime');
    ok((await status(event,{scope:rotated})).activeTabId === oldTab && !host.isLegacyVisible());
    ok((await setAccess(rotated,'session',false)).access.session === false);
    await allocatedRetained.dispose();
    const resumed = { ...rotated, runtimeId: 'new-runtime' };
    const allocatedResumed = await gateway.allocate(launch,resumed);
    const newConnection = (await act({action:'allocate',scope:resumed})).connection;
    const resumedAgent = await browserRequest(newConnection,'/session',{requestId:'after-runtime-restart'});
    ok(resumedAgent.ok && (await status(event,{scope:resumed})).access.session === false);
    ok((await call(newConnection,resumedAgent,'create_tab',{})).code === 'agent_control_disabled');
    await allocatedResumed.dispose();
    const burst=Array.from({length:40},(_,i)=>scope('burst-'+i));
    const activeBeforeBurst=host.records.size;
    const allocated=await Promise.all(burst.map(item=>gateway.allocate(launch,item)));
    ok(allocated.length===40&&allocated.every(adapter=>adapter&&typeof adapter.dispose==='function'));
    const disposed=await Promise.allSettled(allocated.map(adapter=>adapter.dispose()));
    ok(disposed.every(result=>result.status==='fulfilled'));
    ok(host.records.size===activeBeforeBurst&&(await status(event,{scope:b2})).ok===true);
    const stopping=host.stop();ok((await status(event,{scope:b2})).code==='stale_runtime');
    ok(host.stop()===stopping);await stopping;ok(controllers[1].closed);
    ok((await status(event,{scope:b2})).code==='stale_runtime');console.log(`Runtime Browser scope HTTP/IPC isolation: ${checks}/${checks}`);
  }finally{await host.stop();legacy.destroy();fs.rmSync(fixture,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
