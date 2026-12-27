const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
let checks=0;const check=async(name,fn)=>{await fn();checks++;console.log('  ok  '+name);};
(async()=>{
  let createSessionChangeBridge;try{({createSessionChangeBridge}=await import('../server/session-change-bridge.js'));}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
  await check('private evidence bridge exists',()=>assert.equal(typeof createSessionChangeBridge,'function'));
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'p33-bridge-')),workspace=path.join(root,'workspace');fs.mkdirSync(workspace);
  // Public package entry/declarations match the reviewed installed Pi 1.2.0
  // shape. Every package below is a TEMP fixture, never the global installation.
  async function defaultCapability({version='1.2.0',api=['createWriteToolDefinition','createEditToolDefinition'],entry='./dist/index.js',missingTypes=false,invalidPackage=false}={}){
    const pkgRoot=fs.mkdtempSync(path.join(root,'package-'));fs.mkdirSync(path.join(pkgRoot,'dist'));
    fs.writeFileSync(path.join(pkgRoot,'package.json'),invalidPackage?'invalid json':JSON.stringify({name:'@earendil-works/pi-coding-agent',version,type:'module',exports:{'.':{types:'./dist/index.d.ts',import:entry}}}));
    if(!missingTypes)fs.writeFileSync(path.join(pkgRoot,'dist/index.d.ts'),'export { '+api.join(', ')+' } from "./core/tools/index.ts";\n');
    const probe=createSessionChangeBridge({launch:{packageDir:()=>pkgRoot},extensionPath:path.resolve('extensions/pi-gui-revert/index.js')});
    try{const prepared=await probe.prepare();return {prepared,report:probe.report(),pkgRoot};}finally{await probe.dispose();}
  }
  try{
    await check('default capture qualification preserves exact verified Pi 1.0.4',async()=>assert.ok((await defaultCapability({version:'1.0.4'})).prepared));
    for(const version of ['1.2.1','1.2.0-rc.1','1.0.5','unknown'])await check('default capture rejects unverified Pi '+version,async()=>{const r=await defaultCapability({version});assert.equal(r.prepared,null);assert.equal(r.report.reason,'pi_api_unverified');});
    for(const name of ['createWriteToolDefinition','createEditToolDefinition'])await check('default capture rejects missing '+name,async()=>{const r=await defaultCapability({api:[name==='createWriteToolDefinition'?'createEditToolDefinition':'createWriteToolDefinition']});assert.equal(r.prepared,null);assert.equal(r.report.reason,'pi_api_unverified');});
    for(const [name,options] of [['missing declarations',{missingTypes:true}],['invalid package',{invalidPackage:true}],['different public entry',{entry:'./dist/private.js'}]])await check('default capture rejects '+name,async()=>{const r=await defaultCapability(options);assert.equal(r.prepared,null);assert.equal(r.report.reason,'pi_api_unverified');});
    await check('default capture accepts reviewed exact Pi 1.2.0 public API without source certification',async()=>{const r=await defaultCapability();assert.ok(r.prepared);assert.equal(r.prepared.env.PI_GUI_SESSION_CHANGE_API,require('node:url').pathToFileURL(path.join(r.pkgRoot,'dist/index.js')).href);assert.equal(r.report.sourceVerified,false);assert.equal(r.report.bridgeReady,true);});
  }catch(e){fs.rmSync(root,{recursive:true,force:true});throw e;}
  const native='11111111-1111-4111-8111-111111111111';let current=true,enabled=false,failPrepare=false,revision=0;
  const scope={runtimeOwner:{backendInstance:'backend',projectId:'project',repoId:'repo',workspaceId:'workspace',workspaceEpoch:'epoch',conversationId:'conversation',runtimeId:'runtime',runtimeGeneration:'generation',sessionId:native},conversationId:'conversation',workspaceId:'workspace',workspaceEpoch:'epoch',nativeSessionId:native};
  const records=new Map(),notifications=[],store={settings:async()=>({enabled,exclusions:['private'],noticeVersion:1}),configure:async(_s,v)=>{enabled=v.enabled;return {enabled,exclusions:[]};},captureBefore:async(s,v)=>{records.set(v.operationId,{...v,scope:s});revision++;},prepare:async(s,v)=>{if(failPrepare)throw Error('disk secret');records.set(v.operationId,{...v,scope:s});revision++;},settle:async(s,id,v)=>{assert.deepEqual(records.get(id).scope,s);Object.assign(records.get(id),v);revision++;},amendOutcome:async(s,id,v)=>{assert.deepEqual(records.get(id).scope,s);Object.assign(records.get(id),v,{toolResultObserved:true});revision++;},gap:async()=>++revision,summary:async()=>({operationCount:records.size,journalRevision:revision,paths:[...records.values()].map(v=>v.path),levels:{incomplete:records.size},attributionGap:true})};
  const {createSessionRevertAdmission}=await import('../server/session-revert-admission.js');
  const admission=createSessionRevertAdmission();
  const bridge=createSessionChangeBridge({store,admission,notify:event=>notifications.push(event),launch:{packageDir:()=>root},supported:true,resolveScope:async()=>{if(!current)throw Error('stale');return scope;},withAuthority:async fn=>fn({root:workspace}),extensionPath:path.resolve('extensions/pi-gui-revert/index.js')});
  let launch;const call=async(endpoint,body={},token=launch.env.PI_GUI_SESSION_CHANGE_TOKEN,origin)=>{const r=await fetch(launch.env.PI_GUI_SESSION_CHANGE_URL+endpoint,{method:'POST',headers:{'content-type':'application/json','x-pi-session-change-token':token,...(origin?{origin}:{})},body:JSON.stringify({nativeSessionId:native,...body})});return {status:r.status,...await r.json()};};
  try{
    launch=await bridge.prepare();
    await check('explicit extension launch and private capability',()=>{assert.ok(launch.args.includes('--extension'));assert.ok(!JSON.stringify(bridge.report()).includes(launch.env.PI_GUI_SESSION_CHANGE_TOKEN));});
    await check('no origin or foreign token admitted',async()=>{assert.equal((await call('/state',{},'wrong')).status,403);assert.equal((await call('/state',{},undefined,'http://localhost')).status,403);});
    await check('startup source verified only by own tools',async()=>{assert.equal((await call('/hello',{sources:{write:'own',edit:'own'},version:1})).ok,true);assert.equal((await call('/state')).sourceVerified,true);});
    await check('consent required for enabling',async()=>{assert.equal((await call('/configure',{enabled:true,acknowledged:false,exclusions:[]})).ok,false);assert.equal(enabled,false);assert.equal((await call('/configure',{enabled:true,acknowledged:true,exclusions:[]})).ok,true);});
    const file=path.join(workspace,'dirty.txt');fs.writeFileSync(file,'B');const operationId='22222222-2222-4222-8222-222222222222';const prepared={operationId,parentOperationId:null,toolCallId:'call',path:file,before:Buffer.from('B').toString('base64'),intendedAfter:Buffer.from('A').toString('base64'),effectiveToolSource:'pi-gui-revert'};
    await check('actual authority scopes bytes and relative path',async()=>{assert.equal((await call('/prepare',prepared)).ok,true);assert.equal(records.get(operationId).path,'dirty.txt');assert.deepEqual(records.get(operationId).before,Buffer.from('B'));});
    await check('client object profile claims are rejected before capture',async()=>{assert.equal((await call('/prepare',{...prepared,objectEvidenceVersion:1,beforeObjectEvidence:{supported:true}})).code,'invalid_request');assert.equal(records.size,1);});
    await check('out of workspace refused without recording',async()=>{assert.equal((await call('/prepare',{...prepared,operationId:'33333333-3333-4333-8333-333333333333',path:path.join(root,'outside')})).ok,false);assert.equal(records.size,1);});
    await check('sensitive exclusion refused',async()=>{fs.mkdirSync(path.join(workspace,'private'));assert.equal((await call('/prepare',{...prepared,path:path.join(workspace,'private','key')})).ok,false);});
    await check('excluded preflight admits no raw bytes',async()=>{assert.equal((await call('/policy',{path:path.join(workspace,'private','key')})).ok,false);assert.equal((await call('/policy',{path:file})).ok,true);});
    await check('path ADS and git data refused',async()=>{assert.equal((await call('/prepare',{...prepared,path:file+':stream'})).ok,false);assert.equal((await call('/prepare',{...prepared,path:path.join(workspace,'.git','config')})).ok,false);});
    await check('native session mismatch refused',async()=>assert.equal((await call('/prepare',{...prepared,nativeSessionId:'other'})).ok,false));
    await check('prewrite store failure sanitized',async()=>{failPrepare=true;const result=await call('/prepare',prepared);assert.equal(result.ok,false);assert.ok(!JSON.stringify(result).includes('secret'));failPrepare=false;});
    await check('post observation cannot claim source is exclusive',async()=>{assert.equal((await call('/settle',{operationId,observedAfter:Buffer.from('A').toString('base64'),toolOutcome:'error',mutationOutcome:'written',evidenceLevel:'exclusive_verified'})).ok,false);});
    await check('tool outcome and mutation outcome independent',async()=>{assert.equal((await call('/settle',{operationId,observedAfter:Buffer.from('A').toString('base64'),toolOutcome:'aborted',mutationOutcome:'written',evidenceLevel:'intent_verified'})).ok,true);assert.equal(records.get(operationId).toolOutcome,'aborted');});
    await check('final Pi result has its own private amendment',async()=>{assert.equal((await call('/outcome',{operationId,toolOutcome:'error'})).ok,true);assert.equal(records.get(operationId).toolResultObserved,true);assert.equal(records.get(operationId).mutationOutcome,'written');});
    await check('public summary never includes raw content or token',async()=>{const result=await bridge.summary();assert.equal(result.operationCount,1);assert.ok(!JSON.stringify(result).includes(launch.env.PI_GUI_SESSION_CHANGE_TOKEN));assert.ok(!JSON.stringify(result).includes(workspace));assert.ok(!Object.hasOwn(result,'before'));});
    await check('dynamic source drift loses qualification',async()=>{await call('/hello',{sources:{write:'conflict',edit:'own'},version:1});assert.equal((await call('/state')).sourceVerified,false);assert.equal((await call('/prepare',prepared)).ok,false);});
    await check('stale owner and rotated token rejected',async()=>{current=false;assert.equal((await call('/state')).ok,false);current=true;const old=launch.env.PI_GUI_SESSION_CHANGE_TOKEN;launch=await bridge.prepare();assert.equal((await call('/state',{},old)).status,403);});
    await check('explicit disable survives a failed evidence store in this launch',async()=>{const original=store.configure;store.configure=async()=>{throw Error('corrupt secret');};const result=await call('/configure',{enabled:false});assert.equal(result.ok,true);assert.equal(result.persisted,false);assert.equal((await call('/state')).enabled,false);await bridge.assertReady();store.configure=original;});
    await check('failed disable persistence uses existing fixed warning notification',()=>{assert.equal(notifications.length,1);assert.equal(notifications[0].notifyType,'warning');assert.ok(notifications[0].message.includes('重启'));assert.ok(!JSON.stringify(notifications).includes('secret'));});
    await check('disable override is bound to native session and cleared on launch',async()=>{scope.nativeSessionId='44444444-4444-4444-8444-444444444444';scope.runtimeOwner.sessionId=scope.nativeSessionId;assert.equal((await call('/state',{nativeSessionId:scope.nativeSessionId})).enabled,true);scope.nativeSessionId=native;scope.runtimeOwner.sessionId=native;launch=await bridge.prepare();assert.equal((await call('/state')).enabled,true);});
    await check('extension errors require durable gap before renewed certification',async()=>{const previous=revision;bridge.observe({type:'extension_error'});await call('/hello',{sources:{write:'own',edit:'own'},version:1});assert.ok(revision>previous);assert.equal((await call('/state')).sourceVerified,true);});
    await check('restartWrites reports only live IO leases and keeps revoked writers until confirmed cleanup',async()=>{
      const ioId='55555555-5555-4555-8555-555555555555';
      assert.deepEqual(bridge.restartWrites(),[]);
      assert.equal((await call('/begin-io',{ioId})).ok,true);
      const snapshot=bridge.restartWrites();assert.equal(snapshot.length,1);
      const first=snapshot.pop();assert.doesNotThrow(()=>new WeakMap([[first,1]]));
      assert.equal((await call('/begin-io',{ioId})).ok,false);
      assert.equal(bridge.restartWrites()[0],first);assert.equal(admission.busy(),true);
      assert.equal((await call('/end-io',{ioId})).ok,true);
      assert.deepEqual(bridge.restartWrites(),[]);assert.equal(admission.busy(),false);
      assert.equal((await call('/begin-io',{ioId})).ok,true);
      const [next]=bridge.restartWrites();assert.ok(next);assert.notEqual(next,first);
      await bridge.invalidate();assert.equal(bridge.restartWrites()[0],next);assert.equal(admission.busy(),true);
      bridge.confirmWritersStopped();assert.deepEqual(bridge.restartWrites(),[]);assert.equal(admission.busy(),false);
    });
    await check('backend disable remains usable without a compatible extension',async()=>{await bridge.invalidate();const result=await bridge.disable();assert.equal(result.enabled,false);await bridge.assertReady();});
    console.log(`Session change bridge: ${checks}/${checks}`);
  }finally{await bridge.dispose();fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
