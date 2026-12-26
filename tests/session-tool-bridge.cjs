const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
let passed=0;async function check(name,run){await run();passed++;console.log('PASS '+name);}
(async()=>{
 let createSessionToolBridge;try{({createSessionToolBridge}=await import('../server/session-tool-bridge.js'));}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
 assert.equal(typeof createSessionToolBridge,'function','private per-launch tool guard is required');
 const {createToolApprovalSettings}=await import('../server/tool-approval-settings.js');
 const {createSessionToolScheduler}=await import('../server/session-tool-scheduler.js');
 const world=fs.mkdtempSync(path.join(os.tmpdir(),'pi-tool-private-')),scheduler=createSessionToolScheduler();let native='native-A';
 const a=createSessionToolBridge({scheduler,launch:{},getCwd:()=>world,readState:async()=>({sessionId:native}),supported:true});
 const b=createSessionToolBridge({scheduler,launch:{},getCwd:()=>world,readState:async()=>({sessionId:'native-B'}),supported:true});
 // Match the extension's Node HTTP transport: fetch applies browser forbidden-
 // port rules even to an OS-assigned loopback port (e.g. 6667 on Windows).
 const send=(spec,action,body={},token=spec.env.PI_GUI_TOOL_TOKEN,origin)=>new Promise((resolve,reject)=>{
  const request=require('node:http').request(spec.env.PI_GUI_TOOL_URL+'/'+action,{method:'POST',headers:{'content-type':'application/json','x-pi-gui-tool-token':token,...(origin?{origin}:{})}},response=>{
    let data='';response.on('data',chunk=>{data+=chunk;});response.on('end',()=>{try{resolve({status:response.statusCode,...JSON.parse(data)});}catch(error){reject(error);}});
  });request.on('error',reject);request.end(JSON.stringify(body));
 });
 try{
  await check('tool approval settings fail closed when persistence is corrupt',async()=>{
    const settingsDir=fs.mkdtempSync(path.join(os.tmpdir(),'pi-tool-approval-'));
    try {
      const settings=createToolApprovalSettings({dataDir:settingsDir});
      assert.deepEqual(settings.get(),{ok:true,enabled:false});
      assert.deepEqual(settings.set(true),{ok:true,enabled:true});
      assert.equal(settings.requireApproval(),true);
      const revision = settings.revision();
      assert.equal(settings.set(false).ok,true);
      assert.equal(settings.set(true).ok,true);
      assert.notEqual(settings.revision(),revision);
      fs.writeFileSync(path.join(settingsDir,'tool-approval-settings.json'),'{}');
      assert.deepEqual(settings.get(),{ok:false,code:'approval_settings_unavailable'});
      assert.throws(()=>settings.requireApproval(),error=>error.code==='approval_settings_unavailable');
    } finally { fs.rmSync(settingsDir,{recursive:true,force:true}); }
  });
  const sa=await a.prepare(),sb=await b.prepare();
  // Contract excerpts from Pi 1.6.0's public declarations. No installed Pi,
  // credentials, global npm directory or external model is used by this suite.
  const types=`export interface ExtensionAPI {
    on(event: "session_start", handler: ExtensionHandler<SessionStartEvent>): () => void;
    on(event: "tool_call", handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>): () => void;
    on(event: "tool_result", handler: ExtensionHandler<ToolResultEvent, ToolResultEventResult>): () => void;
    on(event: "tool_execution_end", handler: ExtensionHandler<ToolExecutionEndEvent>): () => void;
    on(event: "agent_settled", handler: ExtensionHandler<AgentSettledEvent>): () => void;
    getAllTools(): ToolInfo[];
  }
  export interface ToolCallEventResult { block?: boolean; reason?: string; }
  export type ExtensionHandler<E, R = undefined> = (event: E, ctx: ExtensionContext) => Promise<R | void> | R | void;`;
  const pkg=path.join(world,'pi-package'),typeFile=path.join(pkg,'dist/core/extensions/types.d.ts'),managerFile=path.join(pkg,'dist/core/session-manager.d.ts');
  fs.mkdirSync(path.dirname(typeFile),{recursive:true});fs.writeFileSync(typeFile,types);fs.writeFileSync(managerFile,'export declare class SessionManager { getSessionId(): string; }');
  const {probeSessionToolGuard,createPiProbes}=await import('../server/pi-probes.js');
  const production=()=>createSessionToolBridge({scheduler,launch:{packageDir:()=>pkg},getCwd:()=>world,readState:async()=>({sessionId:'native-contract'})});
  await check('Pi 1.6 contract is installed without a version bypass but still requires a real session handshake',async()=>{
    fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'@earendil-works/pi-coding-agent',version:'1.6.0'}));
    const guard=production();try{const spec=await guard.prepare();assert.ok(spec,'compatible 1.6 package was incorrectly rejected');assert.deepEqual(guard.status(),{installed:true,verified:false});assert.equal(guard.ready(),false);
      assert.equal((await send(spec,'hello',{sessionId:'foreign'})).ok,false);assert.equal(guard.ready(),false);
      assert.equal((await send(spec,'hello',{sessionId:'native-contract'})).ok,true);await guard.assertReady();assert.equal(guard.ready(),true);
    }finally{await guard.dispose();guard.confirmCleanup();}
  });
  await check('contract probe is version independent and diagnostics reuse the exact admission verdict',async()=>{
    fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({version:'99.0.0-fork'}));
    assert.equal(probeSessionToolGuard(pkg).state,true);
    assert.equal(createPiProbes({resolvePackageDir:()=>pkg}).report().probes.find(p=>p.id==='session-tool-guard').state,true);
    const guard=production();try{assert.ok(await guard.prepare());assert.equal(guard.ready(),false);}finally{await guard.dispose();guard.confirmCleanup();}
  });
  await check('each required hook, blocking result and identity API is mandatory even for formerly allowlisted versions',async()=>{
    fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({version:'1.2.0'}));
    for(const part of ['session_start','tool_call','tool_result','tool_execution_end','agent_settled','getAllTools','block?','Promise']){
      fs.writeFileSync(typeFile,types.replaceAll(part,'missing_contract'));assert.equal(probeSessionToolGuard(pkg).state,false,part);
      const guard=production();try{assert.equal(await guard.prepare(),null,part);await assert.rejects(()=>guard.assertReady(),e=>e.code==='tool_guard_unavailable');}finally{await guard.dispose();guard.confirmCleanup();}
    }
    fs.writeFileSync(typeFile,types);fs.writeFileSync(managerFile,'export declare class SessionManager {}');assert.equal(probeSessionToolGuard(pkg).state,false);
    fs.writeFileSync(managerFile,'export declare class SessionManager { getSessionId(): string; }');
  });
  await check('unreadable, oversized and absent capability evidence stays unknown, not ready',async()=>{
    fs.writeFileSync(typeFile,'x'.repeat(512*1024+1));assert.equal(probeSessionToolGuard(pkg).state,null);
    fs.rmSync(typeFile);fs.mkdirSync(typeFile);assert.equal(probeSessionToolGuard(pkg).state,null);fs.rmdirSync(typeFile);
    assert.equal(probeSessionToolGuard(pkg).state,null);assert.equal(probeSessionToolGuard(null).state,null);
    const guard=production();try{assert.equal(await guard.prepare(),null);assert.equal(guard.ready(),false);}finally{await guard.dispose();guard.confirmCleanup();}
    fs.writeFileSync(typeFile,types);
  });
  await check('readiness awaits native hello and rejects invalidation instead of declaring success',async()=>{
    const guard=production();try{const spec=await guard.prepare();let complete=false;const pending=guard.assertReady().then(()=>{complete=true;});
      await new Promise(r=>setTimeout(r,30));assert.equal(complete,false);await send(spec,'hello',{sessionId:'native-contract'});await pending;assert.equal(complete,true);
      guard.invalidate();assert.equal(guard.ready(),false);await assert.rejects(()=>guard.assertReady(),e=>e.code==='tool_guard_unavailable');
    }finally{await guard.dispose();guard.confirmCleanup();}
  });
  await check('post-Stop edit hello waits for this exact acceptance; it cannot authorize a tool, another native, or a later Stop', async()=>{
    const sessionId='native-edit';
    let pending, entered, sameOwner=true;
    const guard=createSessionToolBridge({ scheduler, launch:{}, getCwd:()=>world, supported:true, isCurrent:()=>sameOwner,
      readState:async()=>({sessionId}), readTimeoutMs:5000, requireToolApproval:()=>true,
      getPendingEditAcceptance:()=>{ entered.resolve(true); return pending.promise; } });
    try {
      const spec=await guard.prepare();
      assert.equal((await send(spec,'hello',{sessionId})).ok,true);
      for(const outcome of ['started','rejected','stopped','replaced']) {
        guard.pause();
        pending=Promise.withResolvers(); entered=Promise.withResolvers();
        const hello=send(spec,'hello',{sessionId});
        assert.equal(await Promise.race([entered.promise,hello.then(()=>false)]),true);
        assert.equal((await send(spec,'hello',{sessionId:'other'})).code,'stale_runtime');
        assert.equal((await send(spec,'begin',{sessionId,callId:'edit-id',toolCallId:'edit-tool',readOnly:false})).code,'tool_wait_cancelled');
        if(outcome==='stopped') guard.pause();
        // Even an unrelated resume cannot bless a rejected or revoked edit.
        assert.equal(guard.resume(),true);
        if(outcome==='replaced') sameOwner=false;
        pending.resolve(outcome!=='rejected');
        const result=await hello;
        if(outcome==='started') {
          assert.equal(result.ok,true); assert.equal(result.approvalRequired,true);
          assert.equal((await send(spec,'begin',{sessionId,callId:'edit-id',toolCallId:'edit-tool',readOnly:false})).code,'tool_approval_required');
        } else assert.equal(result.code,outcome==='replaced'?'stale_runtime':'tool_edit_interrupted');
      }
    } finally { pending?.resolve(false); await guard.dispose(); guard.confirmCleanup(); }
  });
  await check('private endpoint refuses browser origins, foreign tokens and claimed paths',async()=>{
   assert.equal((await send(sa,'hello',{sessionId:'native-A'},'wrong')).status,403);
   assert.equal((await send(sa,'hello',{sessionId:'native-A'},undefined,'http://localhost')).status,403);
   assert.equal((await send(sa,'hello',{sessionId:'native-A',root:world})).ok,false);
  });
  await check('handshake binds authoritative native session and never exposes capability',async()=>{
   assert.equal((await send(sa,'hello',{sessionId:'wrong'})).ok,false);
   assert.equal((await send(sa,'hello',{sessionId:'native-A'})).ok,true);assert.equal(a.ready(world,'native-A'),true);
   assert.equal((await send(sb,'hello',{sessionId:'native-B'})).ok,true);assert.ok(!JSON.stringify(a.status()).includes(sa.env.PI_GUI_TOOL_TOKEN));
  });
  await check('same-directory private calls queue and Stop cancels only waiting B',async()=>{
   assert.equal((await send(sa,'begin',{sessionId:'native-A',callId:'lease-A',toolCallId:'shared-id',readOnly:false})).ok,true);
   let done=false;const waiting=send(sb,'begin',{sessionId:'native-B',callId:'lease-B',toolCallId:'shared-id',readOnly:false}).then(v=>{done=true;return v;});
   await new Promise(r=>setTimeout(r,20));assert.equal(done,false);b.pause();assert.equal((await waiting).ok,false);
   assert.equal((await send(sa,'end',{sessionId:'native-A',callId:'lease-A'})).ok,true);b.resume();
  });
  await check('native session drift and rotated capability reject stale requests',async()=>{
   native='new-A';assert.equal((await send(sa,'begin',{sessionId:'native-A',callId:'late',toolCallId:'x',readOnly:false})).ok,false);
   const next=await a.prepare();assert.equal((await send(sa,'hello',{sessionId:'new-A'})).status,403);
   assert.equal((await send(next,'hello',{sessionId:'new-A'})).ok,true);
  });
  await check('candidate evidence hook is awaited and never creates approval decisions',async()=>{
    const seen=[];let release;const gate=new Promise(r=>{release=r;});
    const audit=createSessionToolBridge({scheduler,launch:{},getCwd:()=>world,readState:async()=>({sessionId:'audit-native'}),supported:true,
      audit:async event=>{seen.push(event.phase);if(event.phase==='begin')await gate;}});
    try{
      const spec=await audit.prepare();await send(spec,'hello',{sessionId:'audit-native'});
      let accepted=false;const begin=send(spec,'begin',{sessionId:'audit-native',callId:'audited',toolCallId:'write-1',readOnly:false,audit:{kind:'write',path:'file.txt',expectedHash:'a'.repeat(64)}}).then(v=>{accepted=true;return v;});
      await new Promise(r=>setTimeout(r,20));assert.equal(accepted,false);release();assert.equal((await begin).ok,true);
      assert.equal((await send(spec,'end',{sessionId:'audit-native',callId:'audited'})).ok,true);assert.deepEqual(seen,['begin','end']);
    }finally{await audit.dispose();audit.confirmCleanup();}
  });
  await check('bundled write wrapper file URL retains intended-byte evidence',async()=>{
    const {installToolGuard}=await import('../extensions/pi-gui-tool-guard/index.js');const hooks=new Map(),sent=[];
    const source=path.join(world,'bundled-revert.js');
    const pi={on:(name,fn)=>hooks.set(name,fn),getAllTools:()=>[{name:'write',sourceInfo:{source:'extension',path:require('node:url').pathToFileURL(source).href}}]};
    installToolGuard(pi,{audit:true,revertSource:source,post:async(action,body)=>{sent.push({action,body});return{ok:true};}});
    await hooks.get('tool_call')({toolName:'write',toolCallId:'wrapper',input:{path:'file.txt',content:'fixture bytes'}},{cwd:world,sessionManager:{getSessionId:()=> 'native-wrapper'}});
    const begin=sent.find(v=>v.action==='begin');assert.equal(begin.body.audit.kind,'write');assert.equal(begin.body.audit.path,'file.txt');assert.match(begin.body.audit.expectedHash,/^[a-f0-9]{64}$/);assert(!JSON.stringify(sent).includes('fixture bytes'));
  });
  await check('proven unrelated extension_error does not revoke the current guard, even with the same basename',async()=>{
    const foreign=path.join(world,'unrelated','index.js');fs.mkdirSync(path.dirname(foreign));fs.writeFileSync(foreign,'// fixture extension');
    const guard=production();try{const spec=await guard.prepare();await send(spec,'hello',{sessionId:'native-contract'});
      guard.observe({type:'extension_error',extensionPath:foreign,event:'agent_start',error:'must not be recorded'});
      assert.equal(guard.ready(),true,'an unrelated extension must not revoke this capability');await guard.assertReady();
    }finally{await guard.dispose();guard.confirmCleanup();}
  });
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const until=async fn=>{const deadline=Date.now()+3000;while(!fn()){assert.ok(Date.now()<deadline,'bounded fixture timeout');await wait(5);}};
  async function fixture(options,run){const guard=createSessionToolBridge({scheduler,launch:{},getCwd:()=>world,readState:async()=>({sessionId:'native-fixture'}),supported:true,retryDelayMs:1,...options});
    try{const spec=await guard.prepare();await run(guard,spec);}finally{await guard.dispose();guard.confirmCleanup();}}
  await check('restartWrites follows queued and granted writes across revocation without probing the owner',async()=>{
    const sessionId='native-fixture',write={sessionId,callId:'same',toolCallId:'tool',readOnly:false};
    let probes=0,waiting=false;
    await fixture({getCwd:()=>{probes++;return world;},readState:async()=>{probes++;return {sessionId};},
      onEvent:event=>{waiting=event.waiting;}},async(guard,spec)=>{
      assert.deepEqual(guard.restartWrites(),[]);
      await send(spec,'hello',{sessionId});
      assert.equal((await send(spec,'begin',{...write,callId:'read',readOnly:true})).ok,true);
      assert.deepEqual(guard.restartWrites(),[]);
      await send(spec,'end',{sessionId,callId:'read'});
      const other=scheduler.channel(world);
      await other.acquire('hold');
      try {
        const cancelled=send(spec,'begin',write);
        await until(()=>waiting);
        const [first]=guard.restartWrites();
        guard.pause();assert.equal((await cancelled).ok,false);assert.deepEqual(guard.restartWrites(),[]);
        assert.equal(guard.resume(),true);
        const queued=send(spec,'begin',write);
        await until(()=>waiting);
        const snapshot=guard.restartWrites();assert.equal(snapshot.length,1);
        const ref=snapshot.pop();assert.notEqual(ref,first);assert.doesNotThrow(()=>new WeakMap([[ref,1]]));
        other.release('hold');assert.equal((await queued).ok,true);
        const before=probes;assert.equal(guard.restartWrites()[0],ref);assert.equal(probes,before);
        guard.invalidate();const next=await guard.prepare();
        assert.equal(guard.restartWrites()[0],ref);
        assert.equal((await send(spec,'end',{sessionId,callId:'same'})).ok,true);
        assert.deepEqual(guard.restartWrites(),[]);
        await send(next,'hello',{sessionId});assert.equal((await send(next,'begin',write)).ok,true);
        assert.notEqual(guard.restartWrites()[0],ref);
        guard.observe({type:'agent_settled'});assert.deepEqual(guard.restartWrites(),[]);
      } finally {other.close(true);}
    });
  });
  for(const kind of ['guard-path','guard-url','missing','relative','synthetic','nonexistent'])await check('guard/unknown extension_error remains terminal: '+kind,()=>fixture({},async(guard,spec)=>{
    await send(spec,'hello',{sessionId:'native-fixture'});
    const source=kind==='guard-path'?spec.args[1]:kind==='guard-url'?require('node:url').pathToFileURL(spec.args[1]).href:kind==='relative'?'index.js':kind==='synthetic'?'command:example':kind==='nonexistent'?path.join(world,'absent.js'):undefined;
    guard.observe({type:'extension_error',extensionPath:source,event:'agent_start',error:'raw-secret-path-must-not-escape'});
    assert.equal(guard.ready(),false);assert.equal(guard.resume(),false);
    assert.equal((await send(spec,'hello',{sessionId:'native-fixture'})).ok,false);
    await assert.rejects(()=>guard.assertReady(),error=>error.code==='tool_guard_unavailable'&&!error.message.includes('raw-secret'));
  }));
  const {installToolGuard,toolTransport}=await import('../extensions/pi-gui-tool-guard/index.js');
  function extension(spec,post){const hooks=new Map();const installed=installToolGuard({on:(type,fn)=>hooks.set(type,fn),getAllTools:()=>[{name:'write',sourceInfo:{source:'builtin',path:'builtin:write',scope:'temporary',origin:'top-level'}}]},
    {url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN,retryDelayMs:1,...(post?{post}:{})});
    const ctx={cwd:world,sessionManager:{getSessionId:()=> 'native-fixture'}};return{hooks,installed,ctx};}
  await check('Stop interrupts verified spawn hello only; same parent can dispatch twice after explicit resume',async()=>{
    const policyFixture=require('./native-subagent-tool-policy.cjs');
    const {createNativeToolPolicy,bindNativeToolPolicy}=await import('../server/subagents/tool-policy.js');
    const root=fs.mkdtempSync(path.join(world,'parent-')),source=policyFixture.writePackage(root);
    const sessionId='native-parent',toolName='gui_subagent_spawn';
    let stopping=false,gate;
    await fixture({launch:source.launch,getCwd:()=>root,resolveCoordination:async()=>({commonDir:root}),
      toolPolicy:createNativeToolPolicy({role:'parent',assets:source.assets}),bindToolPolicy:bindNativeToolPolicy,
      capture:id=>({id}),isCurrent:w=>!stopping&&w.id===sessionId,isStoppingEdit:w=>stopping&&w.id===sessionId,
      readState:async()=>{if(gate){gate.entered=true;await gate.promise;}return {sessionId};},
    },async(guard,spec)=>{
      const hooks=new Map(),actions=[],ctx={cwd:root,sessionManager:{getSessionId:()=>sessionId}};
      const tools=[policyFixture.control(toolName,source.control),policyFixture.builtin('read')];
      const installed=installToolGuard({on:(name,fn)=>hooks.set(name,fn),getActiveTools:()=>tools.map(t=>t.name),
        getAllTools:()=>tools.map(({name,source})=>({name,sourceInfo:source}))},
        {policyProof:spec.env.PI_GUI_TOOL_POLICY_PROOF,post:(action,body,options)=>{
          actions.push(action);
          return toolTransport({url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN},action,body,options);
        }});
      const spawn=toolCallId=>hooks.get('tool_call')({toolCallId,toolName,input:{}},ctx);
      try {
        hooks.get('session_start')({},ctx);
        await until(()=>installed.status().verified);
        for(const when of ['during-read','already-paused','resumed-before-reply','call-aborted']){
          actions.length=0;
          const proof=await guard.assertReady();
          const controller=new AbortController();
          ctx.signal=controller.signal;
          if(when==='already-paused'){stopping=true;guard.pause();}
          else gate=Promise.withResolvers();
          const interrupted=spawn(when).catch(error=>({code:error.code}));
          if(gate)await until(()=>gate.entered);
          if(when==='call-aborted'){
            controller.abort();gate.resolve();
          }else{
            if(!stopping){stopping=true;guard.pause();}
            assert.equal(guard.coordinationReady(),false);
            assert.equal(guard.resume(),false);
            if(when==='resumed-before-reply'){stopping=false;assert.equal(guard.resume(),true);}
          }
          const result=await interrupted;
          assert.deepEqual(actions,['hello'],JSON.stringify({when,result,actions}));
          assert.equal(result.block,true);
          assert.deepEqual(installed.status(),{failed:false,verified:true,leases:0});
          gate?.resolve();gate=null;stopping=false;delete ctx.signal;
          assert.equal(proof(),when==='call-aborted');
          if(when!=='call-aborted'){
            await guard.assertReady();
            assert.equal(guard.resume(),true);
          }
          assert.equal(guard.coordinationReady(),true);
          for(const id of [when+'-next',when+'-again']){
            assert.equal(await spawn(id),undefined);
            assert.deepEqual(guard.captureParentBuiltins(id),['read']);
            await hooks.get('tool_execution_end')({toolCallId:id});
          }
          assert.deepEqual(actions,['hello','hello','begin','end','hello','begin','end']);
        }
      } finally {gate?.resolve();installed.dispose();}
    });
  });
  await check('interrupted edit hello blocks one tool without poisoning the next explicit call or skipping its approval', async()=>{
    let entered, acceptance, verifying, releaseRead, stopping = false;
    const state = {sessionId:'native-fixture'};
    await fixture({ requireToolApproval:()=>true,
      readState:async()=>{ if(verifying){ verifying.resolve(true); await releaseRead.promise; } return state; },
      isCurrent:()=>!stopping, isStoppingEdit:()=>stopping,
      getPendingEditAcceptance:()=>{ entered.resolve(true); return acceptance.promise; },
    },async(guard,spec)=>{
      const actions=[];
      const x=extension(spec,(action,body,options)=>{
        actions.push(action);
        return toolTransport({url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN},action,body,options);
      });
      const call=toolCallId=>x.hooks.get('tool_call')({toolName:'write',toolCallId,input:{}},x.ctx);
      let approvals=0;
      x.ctx.ui={confirm:async()=>{ approvals++; return false; }};
      try {
        x.hooks.get('session_start')({},x.ctx);
        await until(()=>x.installed.status().verified);
        for(const outcome of ['stopped','rejected','timeout','stopped-during-proof']) {
          guard.pause();
          entered=Promise.withResolvers(); acceptance=Promise.withResolvers();
          actions.length=0;
          const blocked=call('blocked-'+outcome);
          assert.equal(await Promise.race([entered.promise,blocked.then(()=>false)]),true);
          if(outcome==='stopped-during-proof'){
            verifying=Promise.withResolvers(); releaseRead=Promise.withResolvers();
            assert.equal(guard.resume(),true);
            acceptance.resolve(true);
            assert.equal(await Promise.race([verifying.promise,blocked.then(()=>false)]),true);
          }
          if(outcome.startsWith('stopped')){ stopping=true; guard.pause(); }
          if(outcome==='rejected') acceptance.resolve(false);
          assert.equal((await blocked).block,true);
          assert.deepEqual(actions,['hello']);
          assert.equal(x.installed.status().failed,false);
          assert.equal(x.installed.status().leases,0);
          stopping=false;
          releaseRead?.resolve(); verifying=null;
          acceptance.resolve(true);
          await guard.assertReady();
          assert.equal(guard.resume(),true);
          assert.equal((await call('explicit-next-'+outcome)).block,true);
          assert.deepEqual(actions,['hello','hello']);
        }
        assert.equal(approvals,4);
      } finally { releaseRead?.resolve(); acceptance?.resolve(false); x.installed.dispose(); }
    });
  });
  await check('tool approval is fail-closed when UI is unavailable or declines',()=>fixture({},async(guard,spec)=>{
    let begins=0;
    const x=extension(spec,async(action)=>{if(action==='begin')begins++;return action==='hello'?{ok:true,approvalRequired:true}:{ok:true};});
    try {
      const blocked=await x.hooks.get('tool_call')({toolName:'write',toolCallId:'approval-none',input:{}},x.ctx);
      assert.deepEqual(blocked,{block:true,reason:'Tool approval is unavailable.'});
      let dialog;
      x.ctx.ui={confirm:async(title,message,options)=>{dialog={title,message,options};return false;}};
      const marker='private-fixture-marker';
      const declined=await x.hooks.get('tool_call')({toolName:'write',toolCallId:'approval-no',input:{path:'demo.txt',content:marker}},x.ctx);
      assert.match(dialog.title,/确认工具执行/);
      assert.match(dialog.message,/write/);
      assert.match(dialog.message,/不会展示.*参数/);
      assert.ok(!dialog.message.includes(marker) && !dialog.message.includes('demo.txt'));
      assert.equal(dialog.options.timeout,120000);
      assert.deepEqual(declined,{block:true,reason:'Tool call was not approved.'});
      assert.equal(begins,0);
      assert.equal(x.installed.status().leases,0);
    } finally { x.installed.dispose(); }
  }));
  await check('tool approval accepts only an explicit true and submits one lease',()=>fixture({},async(guard,spec)=>{
    let begins=0;
    const x=extension(spec,async(action)=>{if(action==='begin')begins++;return action==='hello'?{ok:true,approvalRequired:true}:{ok:true};});
    x.ctx.ui={confirm:async()=>true};
    try {
      const allowed=await x.hooks.get('tool_call')({toolName:'write',toolCallId:'approval-yes',input:{}},x.ctx);
      assert.equal(allowed,undefined); assert.equal(begins,1);
      await x.hooks.get('tool_execution_end')({toolCallId:'approval-yes'});
    } finally { x.installed.dispose(); }
  }));
  await check('a settings change invalidates a session grant between hello and lease admission',async()=>{
    let revision=1;
    await fixture({requireToolApproval:()=>true,approvalRevision:()=>revision},async(_guard,spec)=>{
      const sessionId='native-fixture';
      const hello=await send(spec,'hello',{sessionId});
      assert.equal(hello.approvalRevision,1);
      revision++;
      const rejected=await send(spec,'begin',{sessionId,callId:'old',toolCallId:'old',readOnly:true,
        approvalApproved:true,approvalRevision:hello.approvalRevision});
      assert.equal(rejected.code,'tool_approval_required');
    });
  });
  await check('next tool call uses the live approval setting, even in the same native session',async()=>{
    let enabled=true, confirms=0;
    await fixture({requireToolApproval:()=>enabled},async(_guard,spec)=>{
      const x=extension(spec);
      x.ctx.ui={confirm:async()=>{confirms++;return false;}};
      try {
        const call=toolCallId=>x.hooks.get('tool_call')({toolName:'write',toolCallId,input:{path:'demo.txt',content:'fixture'}},x.ctx);
        assert.equal((await call('enabled')).block,true);
        enabled=false;
        assert.equal(await call('disabled'),undefined);
        assert.equal(confirms,1);
        await x.hooks.get('tool_execution_end')({toolCallId:'disabled'});
      } finally {x.installed.dispose();}
    });
  });
  await check('approval enabled after hello blocks the stale unapproved call with an accurate reason',async()=>{
    let enabled=false, confirms=0;
    await fixture({requireToolApproval:()=>enabled},async(guard,spec)=>{
      const connection={url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN};
      const x=extension(spec,async(action,body,options)=>{
        if(action==='begin') enabled=true;
        return toolTransport(connection,action,body,options);
      });
      x.ctx.ui={confirm:async()=>{confirms++;return false;}};
      try {
        const call=toolCallId=>x.hooks.get('tool_call')({toolName:'write',toolCallId,input:{path:'demo.txt',content:'fixture'}},x.ctx);
        await assert.rejects(()=>call('policy-switch'),err=>err.code==='tool_approval_required' && /审批/.test(err.message));
        assert.equal(confirms,0);
        assert.equal(guard.ready(),true);
        assert.equal((await call('fresh-policy')).block,true);
        assert.equal(confirms,1);
      } finally {x.installed.dispose();}
    });
  });
  await check('verified child blocks a transient state read outage without poisoning the next prompt',async()=>{
    let offline=false;
    await fixture({readState:async()=>offline?null:{sessionId:'native-fixture'}},async(guard,spec)=>{
      const x=extension(spec);
      const call=toolCallId=>x.hooks.get('tool_call')({toolName:'write',toolCallId,input:{}},x.ctx);
      try {
        await call('before');await x.hooks.get('tool_execution_end')({toolCallId:'before'});
        const old=await guard.assertReady();
        offline=true;
        assert.equal((await call('unverified')).block,true);
        assert.equal(old(),false);
        assert.equal(guard.ready(),false);
        await assert.rejects(()=>guard.assertReady(),{code:'tool_guard_unavailable'});
        assert.equal(x.installed.status().leases,0);
        offline=false;
        assert.equal((await guard.assertReady())(),true);
        assert.equal(old(),false);
        assert.equal(await call('after'),undefined);
        await x.hooks.get('tool_execution_end')({toolCallId:'after'});
      } finally {x.installed.dispose();}
    });
  });
  await check('state read outage during an active lease blocks only the new call and recovers',async()=>{
    let offline=false;
    await fixture({readState:async()=>offline?null:{sessionId:'native-fixture'}},async(guard,spec)=>{
      await send(spec,'hello',{sessionId:'native-fixture'});
      assert.equal((await send(spec,'begin',{sessionId:'native-fixture',callId:'active-outage',toolCallId:'active-outage',readOnly:false})).ok,true);
      offline=true;
      const blocked=await send(spec,'begin',{sessionId:'native-fixture',callId:'new-outage',toolCallId:'new-outage',readOnly:false});
      assert.equal(blocked.code,'tool_state_unavailable');
      assert.equal(guard.ready(),false);
      assert.equal((await send(spec,'end',{sessionId:'native-fixture',callId:'active-outage'})).ok,true);
      offline=false;
      assert.equal((await guard.assertReady())(),true);
      assert.equal(guard.ready(),true);
      assert.equal((await send(spec,'begin',{sessionId:'native-fixture',callId:'after-outage',toolCallId:'after-outage',readOnly:false})).ok,true);
      await send(spec,'end',{sessionId:'native-fixture',callId:'after-outage'});
    });
  });
  await check('stale queued writes drain on state outage and Classic can revalidate before approval',async()=>{
    const waiting=Promise.withResolvers(),sessionId='native-fixture';
    let offline=false;
    await fixture({requireToolApproval:()=>true,readState:async()=>offline?null:{sessionId},
      onEvent:e=>{if(e.waiting)waiting.resolve();}},async(guard,spec)=>{
      await send(spec,'hello',{sessionId});
      const other=scheduler.channel(world);
      await other.acquire('hold');
      try {
        const queued=send(spec,'begin',{sessionId,callId:'waiting',toolCallId:'waiting',readOnly:false,approvalApproved:true});
        await waiting.promise;
        offline=true;
        await assert.rejects(()=>guard.assertReady(),{code:'tool_guard_unavailable'});
        assert.equal((await queued).code,'tool_state_unavailable');
        assert.throws(()=>guard.assertApprovalReady(),{code:'tool_guard_unavailable'});
        offline=false;
        await guard.recoverState();
        guard.assertApprovalReady();
        assert.equal(scheduler.busy(),true);
      } finally { other.close(true); }
      assert.equal(scheduler.busy(),false);
    });
  });
  await check('a verified session survives lost hello replies without a fault or replay',()=>fixture({},async(guard,spec)=>{
    let offline=false;
    const actions=[];
    const x=extension(spec,async(action,body,options)=>{
      actions.push(action);
      if(offline && action==='hello') throw Error('lost reply');
      return toolTransport({url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN},action,body,options);
    });
    const call=toolCallId=>x.hooks.get('tool_call')({toolName:'write',toolCallId,input:{}},x.ctx);
    try {
      await call('ok');await x.hooks.get('tool_execution_end')({toolCallId:'ok'});
      actions.length=0;offline=true;
      assert.equal((await call('lost')).block,true);
      assert.deepEqual(actions,['hello','hello','hello']);
      assert.equal(x.installed.status().failed,false);
      offline=false;
      assert.equal(await call('fresh'),undefined);
      await x.hooks.get('tool_execution_end')({toolCallId:'fresh'});
      assert.deepEqual(actions.slice(3),['hello','begin','end']);
    } finally { x.installed.dispose(); }
  }));
  await check('first hello transport failure recovers without a prompt and tool_call joins the same initialization',()=>fixture({},async(guard,spec)=>{
    let hellos=0,begins=0,release;const gate=new Promise(resolve=>{release=resolve;});
    const x=extension(spec,async(action,body,options)=>{if(action==='hello'&&++hellos===1){await gate;throw Error('synthetic transient');}if(action==='begin')begins++;return toolTransport({url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN},action,body,options);});
    try{const returned=x.hooks.get('session_start')({},x.ctx);assert.equal(returned,undefined,'must not block Pi stdin binding');const initialized=guard.assertReady();
      const call=x.hooks.get('tool_call')({toolName:'write',toolCallId:'once',input:{}},x.ctx);release();await Promise.all([initialized,call]);
      assert.equal(hellos,2);assert.equal(begins,1);assert.equal(guard.ready(world,'native-fixture'),true);assert.equal(x.installed.status().failed,false);
      await x.hooks.get('tool_execution_end')({toolCallId:'once'});
    }finally{x.installed.dispose();}
  }));
  await check('initial hello retry exhaustion is finite and terminal; ordinary tool retry cannot fabricate hello',()=>fixture({},async(guard,spec)=>{
    let hellos=0,faults=0,begins=0;
    const x=extension(spec,async(action,body,options)=>{if(action==='hello'){hellos++;throw Error('opaque private transport failure');}if(action==='fault')faults++;if(action==='begin')begins++;return toolTransport({url:spec.env.PI_GUI_TOOL_URL,token:spec.env.PI_GUI_TOOL_TOKEN},action,body,options);});
    try{x.hooks.get('session_start')({},x.ctx);await assert.rejects(()=>guard.assertReady(),error=>error.code==='tool_guard_unavailable');
      await until(()=>x.installed.status().failed);assert.equal(hellos,3);assert.equal(faults,1);
      await assert.rejects(()=>x.hooks.get('tool_call')({toolName:'write',toolCallId:'never',input:{}},x.ctx));assert.equal(hellos,3);assert.equal(begins,0);assert.equal(guard.ready(),false);
    }finally{x.installed.dispose();}
  }));
  await check('concurrent readiness checks share bounded transient read recovery and keep the real hello binding',async()=>{
    let failing=0,reads=0;
    await fixture({readState:async()=>{reads++;return failing-- >0?null:{sessionId:'native-fixture'};}},async(guard,spec)=>{
      await send(spec,'hello',{sessionId:'native-fixture'});reads=0;failing=2;
      await Promise.all([guard.assertReady(),guard.assertReady(),guard.assertReady()]);assert.equal(reads,3);assert.equal(guard.ready(),true);
    });
  });
  for(const field of ['owner','native','sessionEpoch','bridge','cwd','stop'])await check('full witness rejects identity change across hello readback: '+field,async()=>{
    let release,entered=false;const gate=new Promise(resolve=>{release=resolve;});
    const identity={owner:'generation-one',native:null,sessionEpoch:0,bridge:'process-one',cwd:world,stop:false};
    const capture=sessionId=>({...identity,sessionId});
    const isCurrent=w=>!identity.stop&&Object.entries(w).every(([key,value])=>key==='sessionId'||key==='native'&&value===null?(identity.native===null||identity.native===w.sessionId):identity[key]===value);
    await fixture({capture,isCurrent,readState:async()=>{entered=true;await gate;return{sessionId:'native-fixture'};}},async(guard,spec)=>{
      const hello=send(spec,'hello',{sessionId:'native-fixture'});await until(()=>entered);
      identity[field]=field==='stop'?true:field==='sessionEpoch'?1:'replacement';release();assert.equal((await hello).ok,false);assert.equal(guard.ready(),false);
    });
  });
  await check('initial null owner binds only the actual native and refuses wrong-native readiness',async()=>{
    let owned=null;
    await fixture({capture:sessionId=>({sessionId,owned}),isCurrent:w=>(w.owned===null||w.owned===w.sessionId)&&(owned===null||owned===w.sessionId)},async(guard,spec)=>{
      assert.equal((await send(spec,'hello',{sessionId:'wrong-native'})).ok,false);
      assert.equal((await send(spec,'hello',{sessionId:'native-fixture'})).ok,true);owned='native-fixture';await guard.assertReady();
      assert.equal(guard.ready(world,'wrong-native'),false);assert.equal(guard.ready(world,'native-fixture'),true);owned='replacement';assert.equal(guard.ready(),false);
    });
  });
  await check('Stop pause invalidates an in-flight hello; late success cannot resume the scheduler',async()=>{
    let release,entered=false,stopping=false;const gate=new Promise(resolve=>{release=resolve;});
    await fixture({capture:sessionId=>({sessionId}),isCurrent:()=>!stopping,readState:async()=>{entered=true;await gate;return{sessionId:'native-fixture'};}},async(guard,spec)=>{
      const hello=send(spec,'hello',{sessionId:'native-fixture'});await until(()=>entered);stopping=true;guard.pause();release();
      assert.equal((await hello).ok,false);assert.equal(guard.resume(),false);assert.equal(guard.ready(),false);
      stopping=false;assert.equal(guard.resume(),false,'late hello did not establish a native binding');
    });
  });
  await check('initialization deadline rejects late hello and cancels readiness timers',async()=>{
    let release,entered=false;const gate=new Promise(resolve=>{release=resolve;});
    await fixture({initializationMs:30,readTimeoutMs:1000,readState:async()=>{entered=true;await gate;return{sessionId:'native-fixture'};}},async(guard,spec)=>{
      const initial=guard.assertReady();const hello=send(spec,'hello',{sessionId:'native-fixture'});await until(()=>entered);
      await assert.rejects(()=>initial,error=>error.code==='tool_guard_unavailable');release();assert.equal((await hello).ok,false);assert.equal(guard.ready(),false);
    });
  });
  await check('rotated process token rejects old late hello/tool and cannot touch a new writer',async()=>{
    let held=false,entered=false,release;const gate=new Promise(resolve=>{release=resolve;});
    await fixture({readState:async()=>{if(held){entered=true;await gate;}return{sessionId:'native-fixture'};}},async(guard,spec)=>{
      held=true;const oldHello=send(spec,'hello',{sessionId:'native-fixture'});await until(()=>entered);const next=await guard.prepare();held=false;release();
      assert.equal((await oldHello).ok,false);assert.equal((await send(next,'hello',{sessionId:'native-fixture'})).ok,true);
      assert.equal((await send(spec,'begin',{sessionId:'native-fixture',callId:'old',toolCallId:'old',readOnly:false})).ok,false);
      assert.equal((await send(next,'begin',{sessionId:'native-fixture',callId:'new',toolCallId:'new',readOnly:false})).ok,true);
      assert.equal((await send(spec,'end',{sessionId:'native-fixture',callId:'new'})).ok,false);assert.equal(scheduler.busy(),true);
      await send(next,'end',{sessionId:'native-fixture',callId:'new'});
    });
  });
  await check('revocation retains an unconfirmed active writer until its own execution_end; B waits safely',()=>fixture({},async(a,sa)=>fixture({readState:async()=>({sessionId:'native-B2'})},async(b,sb)=>{
    await send(sa,'hello',{sessionId:'native-fixture'});await send(sb,'hello',{sessionId:'native-B2'});
    await send(sa,'begin',{sessionId:'native-fixture',callId:'active',toolCallId:'same',readOnly:false});let finished=false;
    const waiting=send(sb,'begin',{sessionId:'native-B2',callId:'waiting',toolCallId:'same',readOnly:false}).then(result=>{finished=true;return result;});
    a.invalidate();assert.equal(a.resume(),false);await wait(20);assert.equal(finished,false);assert.equal(scheduler.busy(),true);
    assert.equal((await send(sa,'hello',{sessionId:'native-fixture'})).ok,false);
    assert.equal((await send(sa,'end',{sessionId:'native-fixture',callId:'active'})).ok,true);assert.equal((await waiting).ok,true);
    await send(sb,'end',{sessionId:'native-B2',callId:'waiting'});
  })));
  await check('duplicate begin cannot release the existing active writer',()=>fixture({},async(a,sa)=>fixture({readState:async()=>({sessionId:'native-B3'})},async(b,sb)=>{
    await send(sa,'hello',{sessionId:'native-fixture'});await send(sb,'hello',{sessionId:'native-B3'});
    const begin={sessionId:'native-fixture',callId:'duplicate',toolCallId:'same',readOnly:false};await send(sa,'begin',begin);
    assert.equal((await send(sa,'begin',begin)).ok,false);let done=false;
    const pending=send(sb,'begin',{sessionId:'native-B3',callId:'other',toolCallId:'same',readOnly:false}).then(result=>{done=true;return result;});await wait(20);assert.equal(done,false);
    await send(sa,'end',{sessionId:'native-fixture',callId:'duplicate'});assert.equal((await pending).ok,true);await send(sb,'end',{sessionId:'native-B3',callId:'other'});
  })));
  await check('granted lease survives revocation during audit and only confirmed cleanup releases it',async()=>{
    let release,entered=false;const gate=new Promise(resolve=>{release=resolve;});
    await fixture({audit:async event=>{if(event.phase==='begin'){entered=true;await gate;}}},async(a,sa)=>fixture({readState:async()=>({sessionId:'native-B4'})},async(b,sb)=>{
      await send(sa,'hello',{sessionId:'native-fixture'});await send(sb,'hello',{sessionId:'native-B4'});
      const pending=send(sa,'begin',{sessionId:'native-fixture',callId:'unconfirmed',toolCallId:'same',readOnly:false});await until(()=>entered);a.invalidate();release();assert.equal((await pending).ok,false);
      let done=false;const next=send(sb,'begin',{sessionId:'native-B4',callId:'next',toolCallId:'same',readOnly:false}).then(result=>{done=true;return result;});await wait(20);assert.equal(done,false);
      await a.dispose();assert.equal(done,false);a.confirmCleanup();assert.equal((await next).ok,true);await send(sb,'end',{sessionId:'native-B4',callId:'next'});
    }));
  });
  await check('extension session_start does not clear outstanding leases and old native end retains its owner',async()=>{
    const hooks=new Map(),sent=[];let native='first';
    const installed=installToolGuard({on:(type,fn)=>hooks.set(type,fn),getAllTools:()=>[{name:'write',sourceInfo:{source:'builtin'}}]}, {post:async(action,body)=>{sent.push({action,body});return{ok:true};}});
    const ctx={cwd:world,sessionManager:{getSessionId:()=>native}};
    try{await hooks.get('tool_call')({toolName:'write',toolCallId:'owned',input:{}},ctx);native='second';hooks.get('session_start')({},ctx);
      assert.equal(installed.status().leases,1);await hooks.get('tool_execution_end')({toolCallId:'owned'});
      assert.equal(sent.find(item=>item.action==='end').body.sessionId,'first');assert.equal(installed.status().leases,0);
    }finally{installed.dispose();}
  });
  await check('extension source drift after an awaited begin rejects execution but retains the unknown lease',async()=>{
    const hooks=new Map();let source='builtin';const installed=installToolGuard({on:(type,fn)=>hooks.set(type,fn),getAllTools:()=>[{name:'read',sourceInfo:{source,path:source}}]},
      {post:async action=>{if(action==='begin')source='extension';return{ok:true};}});
    try{await assert.rejects(()=>hooks.get('tool_call')({toolName:'read',toolCallId:'source',input:{}},{cwd:world,sessionManager:{getSessionId:()=> 'native-source'}}),error=>error.code==='stale_runtime');
      assert.equal(installed.status().leases,1);await hooks.get('agent_settled')();assert.equal(installed.status().leases,0);
    }finally{installed.dispose();}
  });
  await check('a completed Stop invalidates both the old readiness proof and an in-flight read, not the next explicit attempt',async()=>{
    let entered=false,release,hold=false;const gate=new Promise(resolve=>{release=resolve;});
    await fixture({readState:async()=>{if(hold){entered=true;await gate;}return{sessionId:'native-fixture'};}},async(guard,spec)=>{
      await send(spec,'hello',{sessionId:'native-fixture'});const proof=await guard.assertReady(),before=guard.revision();
      assert.equal(proof(),true);hold=true;const pending=guard.assertReady();await until(()=>entered);
      guard.pause();assert.equal(guard.resume(),true);hold=false;release();
      await assert.rejects(()=>pending,error=>error.code==='stale_runtime');
      assert.ok(guard.revision()>before);assert.equal(proof(),false);assert.equal(guard.ready(),true);
      const fresh=await guard.assertReady();assert.equal(fresh(),true);
    });
  });
  // Exercise the real Classic owner assembly and original RPC mutation ledger.
  // Only the external Pi child is a fixture; no parallel mutation bookkeeping.
  const {createRpcBridge}=await import('../server/rpc-bridge.js');
  const {createRuntime}=await import('../server/runtime.js');
  const {EventEmitter}=require('node:events'),vm=require('node:vm');
  const serverSource=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
  const classicAssembly=serverSource.slice(serverSource.indexOf('function primaryToolOwner('),serverSource.indexOf('const processAdmission ='));
  assert.ok(classicAssembly.includes('const primaryToolGuard ='),'test must execute actual Classic guard assembly');
  async function classic(run,{approval=false}={}){
    let guard,cache='A',native='A',source='pi-fixture',cwd=world,heldReads=false,child;
    const writes=[],reads=[];
    const identity={backendInstance:'fixture',projectId:'P',repoId:'P',workspaceId:'P',workspaceEpoch:'one',conversationId:'classic-chat',runtimeId:'classic',runtimeGeneration:'one'};
    const runtime={...createRuntime({initialCwd:world}),getCurrentCwd:()=>cwd};
    const scope={primarySessionWitnessEpoch:0};
    const reply=(cmd,success=true,data={})=>child.stdout.emit('data',JSON.stringify({type:'response',id:cmd.id,command:cmd.type,success,...(success?{data}:{error:'fixture rejection'})})+'\n');
    const state=()=>({sessionId:native,isStreaming:false,isCompacting:false,pendingMessageCount:0});
    const rpc=createRpcBridge({runtime,isWin:false,piBin:'fixture',autoRestart:false,env:{PI_NO_CONTINUE:'1'},
      toolLaunch:{available:()=>false,pause:()=>guard?.pause(),invalidate:()=>guard?.invalidate(),
        assertApprovalReady:()=>guard.assertApprovalReady()},
      publish:event=>{if(event.type==='response'&&event.command==='get_state'&&event.success===true){cache=event.data.sessionId;scope.primarySessionWitnessEpoch=rpc.providerSessionEpoch();}},
      spawnProcess(){child=new EventEmitter();child.pid=42042;child.stdout=new EventEmitter();child.stderr=new EventEmitter();
        child.stdout.setEncoding=child.stderr.setEncoding=()=>{};child.stdin=new EventEmitter();child.stdin.end=()=>{};
        child.stdin.write=line=>{const cmd=JSON.parse(line);writes.push(cmd);
          if(['switch_session','new_session','fork'].includes(cmd.type))return;
          if(cmd.type==='get_state'&&heldReads){reads.push({cmd,data:state()});return;}
          queueMicrotask(()=>reply(cmd,true,cmd.type==='get_state'?state():cmd.type==='clear_queue'?{steering:[],followUp:[]}:{}));};
        child.kill=()=>{queueMicrotask(()=>child.emit('exit',0,null));return true;};queueMicrotask(()=>child.emit('spawn'));return child;}});
    Object.assign(scope,{rpc,runtime,toolScheduler:scheduler,piLaunch:{identityKey:()=>source},toolWorkspaceRoot:()=>world,
      primaryOwner:()=>({...identity,sessionId:cache}),sameClassicOwner:(a,b)=>a&&Object.keys(a).length===Object.keys(b).length&&Object.keys(b).every(k=>a[k]===b[k]),
      // This fixture exercises the existing mutation ledger, not native policy
      // source probing or orchestration. Keep those collaborators explicit.
      nativeParentPolicy:null,bindRuntimeToolPolicy:null,resolveToolCommonDir:async()=>({commonDir:null}),
      createSubagentParent:()=>({}),sessions:{},nativeSubagentsRef:null,
      createSessionToolBridge:options=>createSessionToolBridge({...options,resolveCoordination:null,supported:true,initializationMs:1000,readTimeoutMs:80,retryDelayMs:1}),publishClassicExecution:()=>{},
      toolApprovalSettings:{requireApproval:()=>approval}});
    guard=vm.runInNewContext(classicAssembly+'\nprimaryToolGuard',scope);
    try{rpc.start();await until(()=>rpc.getState().state==='ready');scope.primarySessionWitnessEpoch=rpc.providerSessionEpoch();
      const spec=await guard.prepare();
      const f={guard,spec,rpc,writes,identity,scope,cache:()=>cache,native:value=>{native=value;},source:value=>{source=value;},cwd:value=>{cwd=value;},child:()=>child,
        mutation:success=>reply(writes.findLast(cmd=>['switch_session','new_session','fork'].includes(cmd.type)),success),
        hold:()=>{heldReads=true;},waiting:()=>reads.length,release:()=>{heldReads=false;for(const read of reads.splice(0))reply(read.cmd,true,read.data);},
        reads:()=>writes.filter(cmd=>cmd.type==='get_state').length};
      await run(f);
    }finally{runtime.setShuttingDown(true);rpc.stop();await guard.dispose();guard.confirmCleanup();}
  }
  await check('restartWrites counts a private session mutation once through timeout and late reply',()=>classic(async f=>{
    const pending=f.rpc.request({type:'switch_session',sessionPath:'fixture'},{timeoutMs:10});
    const snapshot=f.rpc.restartWrites();assert.equal(snapshot.length,1);
    assert.equal(await pending,null);assert.equal(f.rpc.providerSessionPending(),false);
    assert.equal(f.rpc.restartWrites()[0],snapshot[0]);
    f.mutation(false);assert.deepEqual(f.rpc.restartWrites(),[]);
  }));
  await check('restartWrites ignores reads, turns, approvals and stop and matches only outstanding setting receipts',()=>classic(async f=>{
    const rpc=f.rpc,child=f.child(),commands=[];
    child.stdin.write=line=>{commands.push(JSON.parse(line));return true;};
    const emit=event=>child.stdout.emit('data',JSON.stringify(event)+'\n');
    const reply=(cmd,success=true)=>emit({type:'response',command:cmd.type,id:cmd.id,success,
      ...(success?{data:cmd.type==='get_state'?{sessionId:'A'}:cmd.type==='clear_queue'?{steering:[],followUp:[]}:{}}:{error:'fixture rejection'})});
    for(const type of ['get_state','get_entries','get_commands','prompt','steer','follow_up','compact'])rpc.send({type,id:type,message:'fixture'});
    emit({type:'extension_ui_request',id:'approval',method:'confirm',title:'fixture'});
    const stop=rpc.abortAndWait({type:'abort'});
    await until(()=>commands.some(c=>c.type==='clear_queue'));
    assert.equal(rpc.updateBusy(),true);assert.deepEqual(rpc.restartWrites(),[]);
    reply(commands.at(-1));await until(()=>commands.some(c=>c.type==='abort'));
    assert.deepEqual(rpc.restartWrites(),[]);reply(commands.at(-1));await stop;
    const epoch=rpc.providerSessionEpoch();
    for(const cmd of [{type:'set_model',provider:'fixture',modelId:'model'},{type:'cycle_model'},
      {type:'set_thinking_level',level:'high'},{type:'cycle_thinking_level'},{type:'set_session_name',name:'fixture'}]){
      rpc.send({...cmd,id:'reuse'});const first=commands.at(-1),snapshot=rpc.restartWrites();
      assert.equal(snapshot.length,1);assert.doesNotThrow(()=>new WeakMap([[snapshot[0],1]]));
      reply({...first,type:'get_state'});assert.equal(rpc.restartWrites()[0],snapshot[0]);
      reply(first,false);assert.deepEqual(rpc.restartWrites(),[]);
      rpc.send({...cmd,id:'reuse'});assert.equal(rpc.restartWrites().length,1);
      assert.notEqual(rpc.restartWrites()[0],snapshot[0]);reply(commands.at(-1));assert.deepEqual(rpc.restartWrites(),[]);
    }
    assert.equal(rpc.providerSessionEpoch(),epoch);assert.equal(rpc.providerSessionChanging(),false);
  }));
  await check('restartWrites keeps distinct identities for overlapping settings with the same caller ID',()=>classic(async f=>{
    const callbacks=[];
    f.child().stdin.write=(_line,callback)=>{callbacks.push(callback);return true;};
    const cmd={type:'set_session_name',id:'same-name',name:'one'};
    const reply=()=>f.child().stdout.emit('data',JSON.stringify({type:'response',command:cmd.type,id:cmd.id,success:true})+'\n');
    f.rpc.send(cmd);const [first]=f.rpc.restartWrites();
    f.rpc.send({...cmd,name:'two'});const both=f.rpc.restartWrites();
    assert.equal(both.length,2);assert.ok(both.includes(first));assert.notEqual(both[0],both[1]);
    f.rpc.send({...cmd,name:'never queued'});
    callbacks[2]({code:'ERR_STREAM_WRITE_AFTER_END'});
    assert.equal(f.rpc.restartWrites().length,2);
    reply();assert.equal(f.rpc.restartWrites().length,1);assert.equal(f.rpc.restartWrites()[0],both[1]);
    reply();assert.deepEqual(f.rpc.restartWrites(),[]);assert.equal(f.rpc.updateBusy(),false);
    f.rpc.send(cmd);const [next]=f.rpc.restartWrites();assert.ok(next);assert.ok(!both.includes(next));
    callbacks[0]({code:'ERR_STREAM_WRITE_AFTER_END'});assert.equal(f.rpc.restartWrites()[0],next);
    reply();assert.deepEqual(f.rpc.restartWrites(),[]);
  }));
  // Drive the real Classic admission, HTTP router, branch writer and RPC stop
  // barrier. Only the external Pi process and unrelated services are fixtures.
  const {createRouter}=await import('../server/router.js');
  const {createClassicBranch}=await import('../server/classic-branch.js');
  const {Readable}=require('node:stream');
  const admissionSource=serverSource.slice(serverSource.indexOf('  commandAdmission: async cmd =>'),
    serverSource.indexOf('  restartGuard: async () =>'));
  function classicCommand(f,type){
    const branch=createClassicBranch({rpc:f.rpc,owner:f.scope.primaryOwner});
    const {commandAdmission}=vm.runInNewContext('({'+admissionSource+'})',{
      runtime:f.scope.runtime,primaryToolGuard:f.guard,candidateRuns:{busy:()=>false},
      sessionChanges:{assertReady:()=>assert.fail('compact and clone must not require capture')},
    });
    const route=createRouter({auth:{denyRequest:()=>null},legacyScope:f.scope.primaryOwner,classicEpoch:()=>1,
      commandAdmission,rpc:{...f.rpc,send:branch.send}});
    return async()=>{
      const cmd={type,id:'first-'+type,...(type==='compact'?{branchEpoch:1}:{__cloneRevision:branch.revision()})};
      const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(cmd))]),{
        method:'POST',url:'/api/command',headers:{'x-pi-gui-owner':JSON.stringify(f.scope.primaryOwner())}});
      let result;
      await route(req,{setHeader(){},writeHead(){},end(text){result=JSON.parse(text);}});
      return result;
    };
  }
  for(const type of ['compact','clone']){
    for(const outcome of ['recover','offline','approval-off','stop','replace'])await check('Classic first '+type+' after outage: '+outcome,()=>classic(async f=>{
      await send(f.spec,'hello',{sessionId:'A'});
      f.hold();
      await assert.rejects(f.guard.assertReady(),{code:'tool_guard_unavailable'});
      f.release();
      if(outcome!=='approval-off')assert.throws(()=>f.guard.assertApprovalReady(),{code:'tool_guard_unavailable'});
      const run=classicCommand(f,type);
      const sent=()=>f.writes.filter(cmd=>cmd.type===type).length;
      if(outcome==='recover'||outcome==='approval-off'){
        const before=f.reads();
        assert.deepEqual(await run(),{ok:true});
        assert.equal(f.reads(),before+(outcome==='recover'?1:0));
        assert.equal(sent(),1);
      }else if(outcome==='offline'){
        f.hold();
        assert.equal((await run()).code,'tool_guard_unavailable');
        f.release();
        assert.equal(sent(),0);
      }else{
        f.hold();
        const pending=run();
        await until(()=>f.waiting());
        assert.equal(sent(),0);
        if(outcome==='stop')assert.equal((await f.rpc.abortAndWait()).ok,true);
        else f.identity.runtimeGeneration='replaced';
        f.release();
        const result=await pending;
        assert.equal(result.ok,false);
        assert.ok(['stale_runtime','tool_guard_unavailable','stop_in_progress'].includes(result.code),result.code);
        assert.equal(sent(),0);
      }
      assert.equal(f.writes.some(cmd=>cmd.type==='prompt'),false);
    },{approval:outcome!=='approval-off'}));
  }
  function classicExtension(f,onInitializing=()=>{}){
    const hooks=new Map(),helloCodes=[],timeouts=[],signals=[];let hellos=0;
    const connection={url:f.spec.env.PI_GUI_TOOL_URL,token:f.spec.env.PI_GUI_TOOL_TOKEN};
    let current='A';const ctx={cwd:world,sessionManager:{getSessionId:()=>current}};
    const installed=installToolGuard({on:(type,fn)=>hooks.set(type,fn),getAllTools:()=>[{name:'write',sourceInfo:{source:'builtin'}}]},
      {...connection,retryDelayMs:1,post:async(action,body,options)=>{
        if(action==='hello'){hellos++;timeouts.push(options.timeoutMs);signals.push(options.signal);}
        try{return await toolTransport(connection,action,body,options);}catch(error){
          if(action==='hello'){helloCodes.push(error.code);if(error.code==='tool_guard_initializing')await onInitializing();}throw error;}
      }});
    return {hooks,ctx,installed,helloCodes,timeouts,signals,hellos:()=>hellos,start:value=>{current=value;hooks.get('session_start')({},ctx);},
      call:id=>hooks.get('tool_call')({toolName:'write',toolCallId:id,input:{}},ctx),end:id=>hooks.get('tool_execution_end')({toolCallId:id})};
  }
  for(const replaced of [false,true])await check('Classic Stop pending during verified hello, owner replaced='+replaced,()=>classic(async f=>{
    const x=classicExtension(f);
    try{
      x.start('A');await until(()=>x.installed.status().verified);
      f.hold();
      const pending=x.call('during-stop').catch(error=>({code:error.code}));
      await until(()=>f.waiting());
      // Hold the actual abort response so primaryToolCurrent sees a pending Stop.
      const child=f.child(),write=child.stdin.write;
      let finishAbort;
      child.stdin.write=line=>{
        if(JSON.parse(line).type!=='abort')return write(line);
        finishAbort=()=>write(line);
      };
      const stop=f.rpc.abortAndWait();
      if(replaced)f.identity.runtimeGeneration='other';
      await until(()=>finishAbort);
      const result=await pending;
      assert.equal(f.guard.resume(),false);
      finishAbort();f.release();assert.equal((await stop).ok,true);
      if(replaced){
        assert.equal(result.code,'stale_runtime');
        assert.equal(x.installed.status().failed,true);
        assert.equal(f.guard.resume(),false);
      }else{
        assert.equal(result.block,true,JSON.stringify(result));
        assert.equal(x.installed.status().failed,false);
        assert.equal(f.guard.resume(),true);
        await x.call('after-stop');await x.end('after-stop');
      }
    }finally{x.installed.dispose();}
  }));
  await check('Classic rejected mutation permits a fresh strict same-native proof, never the old proof/input',()=>classic(async f=>{
    await send(f.spec,'hello',{sessionId:'A'});const old=await f.guard.assertReady(),input=f.rpc.captureCommandGuard({type:'prompt'});
    f.rpc.send({type:'switch_session',id:'reject'});assert.equal(f.rpc.providerSessionChanging(),true);assert.equal(old(),false);
    f.mutation(false);assert.equal(f.rpc.providerSessionChanging(),false);const before=f.reads(),fresh=await f.guard.assertReady();
    assert.ok(f.reads()>before);assert.equal(fresh(),true);assert.equal(old(),false);assert.throws(input,error=>error.code==='stale_runtime');
    assert.equal((await send(f.spec,'begin',{sessionId:'A',callId:'fresh-A',toolCallId:'fresh-A',readOnly:false})).ok,true);
    await send(f.spec,'end',{sessionId:'A',callId:'fresh-A'});assert.equal(f.writes.some(cmd=>cmd.type==='prompt'),false);
  }));
  await check('Classic old awaited readiness cannot be washed clean by a rejected mutation and fresh capture',()=>classic(async f=>{
    await send(f.spec,'hello',{sessionId:'A'});f.hold();const old=f.guard.assertReady();await until(()=>f.waiting());
    f.rpc.send({type:'switch_session'});f.mutation(false);f.release();await assert.rejects(()=>old,error=>error.code==='stale_runtime');
    assert.equal((await f.guard.assertReady())(),true);
  }));
  await check('Classic real B session_start before mutation response retries without authority or cache B',()=>classic(async f=>{
    let hints=0;const x=classicExtension(f,async()=>{hints++;assert.equal(f.guard.ready(world,'B'),false);assert.equal(f.rpc.providerSessionChanging(),true);f.mutation(true);assert.equal(f.cache(),'A');
      await assert.rejects(()=>f.guard.assertReady(),error=>error.code==='stale_runtime','old-native shared admission must fail without poisoning the pending real B hello');
      assert.equal(f.guard.ready(world,'B'),false);
    });
    try{x.start('A');await f.guard.assertReady();await until(()=>x.installed.status().verified);const old=await f.guard.assertReady();
      f.rpc.send({type:'switch_session'});assert.equal(f.rpc.providerSessionPending(),true);f.native('B');const before=x.hellos();x.start('B');await x.call('B-after-transition');
      assert.equal(hints,1);assert.equal(x.hellos()-before,2);assert.equal(x.helloCodes.at(-1),'tool_guard_initializing');
      assert.equal(x.signals.at(-1),x.signals.at(-2));assert.ok(x.timeouts.at(-1)<=x.timeouts.at(-2));
      assert.equal(x.installed.status().failed,false);assert.equal(f.guard.ready(world,'B'),true);assert.equal(f.cache(),'A');assert.equal(old(),false);
      await x.end('B-after-transition');assert.equal(f.writes.some(cmd=>cmd.type==='prompt'),false);
      f.rpc.send({type:'get_state',id:'cache-B'});await until(()=>f.cache()==='B');assert.equal((await f.guard.assertReady())(),true);
    }finally{x.installed.dispose();}
  }));
  await check('Classic B hello after mutation completion does not depend on delayed public owner readback',()=>classic(async f=>{
    const x=classicExtension(f);try{x.start('A');await f.guard.assertReady();await until(()=>x.installed.status().verified);
      f.rpc.send({type:'switch_session'});f.native('B');f.mutation(true);assert.equal(f.rpc.providerSessionChanging(),false);assert.equal(f.rpc.providerSessionPending(),false);assert.equal(f.cache(),'A');const before=x.hellos();x.start('B');await x.call('B-cache-lag');
      assert.equal(x.hellos()-before,1);assert.equal(x.installed.status().failed,false);assert.equal(f.guard.ready(world,'B'),true);await x.end('B-cache-lag');
    }finally{x.installed.dispose();}
  }));
  await check('unknown mutation timeout never obtains initializing and fails the new native terminally',()=>classic(async f=>{
    const x=classicExtension(f);try{x.start('A');await f.guard.assertReady();await until(()=>x.installed.status().verified);
      assert.equal(await f.rpc.request({type:'switch_session'},{timeoutMs:5}),null);
      assert.equal(f.rpc.providerSessionChanging(),true);assert.equal(f.rpc.providerSessionPending(),false);
      f.native('B');const before=x.hellos();x.start('B');await until(()=>x.installed.status().failed);
      assert.equal(x.hellos()-before,1);assert.equal(x.helloCodes.at(-1),'stale_runtime');
      assert.equal(f.guard.ready(world,'B'),false);assert.equal(f.rpc.providerSessionChanging(),true);
      f.mutation(true);await assert.rejects(()=>x.call('never-revive'));assert.equal(x.hellos()-before,1);
      await assert.rejects(()=>f.guard.assertReady(),error=>error.code==='stale_runtime');assert.equal(f.writes.some(cmd=>cmd.type==='prompt'),false);
    }finally{x.installed.dispose();}
  }));
  await check('a real hello cannot move a known binding without an advanced settled epoch, even with null cache authority',()=>classic(async f=>{
    f.scope.primarySessionWitnessEpoch=-1;await send(f.spec,'hello',{sessionId:'A'});assert.equal(f.guard.ready(world,'A'),true);
    f.native('B');assert.equal((await send(f.spec,'hello',{sessionId:'B'})).code,'stale_runtime');assert.equal(f.guard.ready(world,'B'),false);
  }));
  await check('a current-epoch known Classic native cannot be erased as if it were a lagging cache',()=>classic(async f=>{
    await send(f.spec,'hello',{sessionId:'A'});f.rpc.send({type:'switch_session'});f.native('B');f.mutation(true);
    f.scope.primarySessionWitnessEpoch=f.rpc.providerSessionEpoch();assert.equal((await send(f.spec,'hello',{sessionId:'B'})).code,'stale_runtime');
    assert.equal(f.guard.ready(world,'B'),false);
  }));
  await check('same-native unknown mutation cannot obtain the rejected-mutation revalidation exception',()=>classic(async f=>{
    await send(f.spec,'hello',{sessionId:'A'});const old=await f.guard.assertReady();
    assert.equal(await f.rpc.request({type:'switch_session'},{timeoutMs:5}),null);
    await assert.rejects(()=>f.guard.assertReady(),error=>error.code==='stale_runtime');assert.equal(old(),false);
    assert.equal((await send(f.spec,'begin',{sessionId:'A',callId:'unknown',toolCallId:'unknown',readOnly:false})).ok,false);
    assert.equal(f.rpc.providerSessionChanging(),true);
  }));
  for(const field of ['child','generation','cwd','source','stop'])await check('new epoch cannot revalidate across awaited '+field+' drift',()=>classic(async f=>{
    await send(f.spec,'hello',{sessionId:'A'});const proof=await f.guard.assertReady();f.rpc.send({type:'switch_session'});f.mutation(false);
    f.hold();const pending=f.guard.assertReady();await until(()=>f.waiting());
    if(field==='child')f.child().pid++;
    if(field==='generation')f.identity.runtimeGeneration='replacement';
    if(field==='cwd')f.cwd(pkg);
    if(field==='source')f.source('replacement');
    if(field==='stop'){f.guard.pause();assert.equal(f.guard.resume(),false);}
    f.release();await assert.rejects(()=>pending);assert.equal(proof(),false);assert.equal(f.guard.ready(),false);
  }));
  await check('Stop during a transition retry is terminal for that initialization, never a new budget',()=>classic(async f=>{
    let hints=0;const x=classicExtension(f,()=>{if(++hints===1){f.guard.pause();f.mutation(true);}});
    try{x.start('A');await f.guard.assertReady();await until(()=>x.installed.status().verified);f.rpc.send({type:'switch_session'});f.native('B');
      const before=x.hellos();x.start('B');await until(()=>x.installed.status().failed);assert.equal(x.hellos()-before,2);
      assert.equal(x.helloCodes.at(-1),'stale_runtime');await assert.rejects(()=>x.call('stopped'));assert.equal(x.hellos()-before,2);assert.equal(f.guard.resume(),false);
    }finally{x.installed.dispose();}
  }));
  await check('active old writer forbids transition hints/rebinding and stays held until its own end',()=>classic(async f=>fixture({readState:async()=>({sessionId:'native-B5'})},async(b,sb)=>{
    await send(f.spec,'hello',{sessionId:'A'});await send(sb,'hello',{sessionId:'native-B5'});
    await send(f.spec,'begin',{sessionId:'A',callId:'active-native-A',toolCallId:'same',readOnly:false});
    f.rpc.send({type:'switch_session'});f.native('B');const early=await send(f.spec,'hello',{sessionId:'B'});
    assert.equal(early.code,'stale_runtime');f.mutation(true);assert.equal((await send(f.spec,'hello',{sessionId:'B'})).code,'stale_runtime');
    let done=false;const next=send(sb,'begin',{sessionId:'native-B5',callId:'waiting-B5',toolCallId:'same',readOnly:false}).then(v=>{done=true;return v;});
    await wait(20);assert.equal(done,false);assert.equal(scheduler.busy(),true);f.guard.invalidate();await wait(10);assert.equal(done,false);
    assert.equal((await send(f.spec,'end',{sessionId:'A',callId:'active-native-A'})).ok,true);assert.equal((await next).ok,true);
    await send(sb,'end',{sessionId:'native-B5',callId:'waiting-B5'});
  })));
  console.log(`Session tool bridge: ${passed}/${passed}`);
 }finally{await a.dispose();await b.dispose();a.confirmCleanup();b.confirmCleanup();scheduler.dispose();fs.rmSync(world,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
