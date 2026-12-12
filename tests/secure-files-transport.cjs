'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const fixture = String.raw`
const readline = require('node:readline');
readline.createInterface({input:process.stdin}).on('line', line => {
 const frame=JSON.parse(line), q=frame.request;
 if(q.op==='hang') return;
 if(q.op==='exit') return process.exit(7);
 if(q.op==='overflow') return process.stdout.write('x'.repeat(8192));
 if(q.op==='stderr') return process.stderr.write('x'.repeat(8192));
 if(q.op==='unknown') return console.log(JSON.stringify({version:1,id:frame.id,response:{ok:false,code:'secure_files_commit_unknown',commitState:'unknown',stage:'post_commit',reason:'secure_files_stale'}}));
 const reply=()=>console.log(JSON.stringify({version:1,id:q.op==='wrong'?'wrong':frame.id,response:{ok:true,value:{pid:process.pid,op:q.op,witness:q.witness}}}));
 if(q.op==='late') return setTimeout(reply,300);
 reply();
});`;
// The short protocol deadlines below must exercise an actual request, even
// when Windows takes longer than the deadline just to load node.exe.
async function readyHelper(script,args=[]) {
 const child=require('node:child_process').spawn(process.execPath,
  ['-e',script+'\nprocess.send("ready");process.disconnect();',...args],
  {stdio:['pipe','pipe','pipe','ipc'],windowsHide:true});
 try {
  await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{reject(Error('fixture startup'));},1000);
   const fail=error=>{clearTimeout(timer);reject(error);};
   const exited=()=>fail(Error('fixture exited before readiness'));
   child.once('error',fail).once('exit',exited).once('message',message=>{
    clearTimeout(timer);
    child.off('exit',exited);
    child.off('error',fail);
    if(message==='ready') resolve();else reject(Error('invalid readiness'));
   });
  });
  return child;
 } catch(error){child.kill();throw error;}
}
async function make(options={}) {
 const { createNativeTransport }=await import('../lib/secure-files-transport.js');
 let launches=0;
 const transport=createNativeTransport({launch:()=>{launches++;return spawn(process.execPath,['-e',fixture],{stdio:['pipe','pipe','pipe'],windowsHide:true});},
  timeoutMs:1000,queueTimeoutMs:1500,idleMs:50,maxLifetimeMs:5000,maxRequests:20,maxConcurrent:2,maxQueue:3,maxRequestBytes:4096,maxResponseBytes:4096,maxStderrBytes:4096,...options});
 return {transport,launches:()=>launches};
}

test('idle leases allow natural parent exit; busy, close and unknown writers retain cleanup ownership', async () => {
 const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
 const { pathToFileURL } = require('node:url');
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-transport-refs-'));
 const moduleUrl = pathToFileURL(path.resolve(__dirname, '../lib/secure-files-transport.js')).href;
 const helper = String.raw`
 const fs=require('node:fs'), readline=require('node:readline');
 const [marker,mode]=process.argv.slice(1);
 if(mode==='writer'||mode==='close')setInterval(()=>{},10000);
 process.stdin.on('end',()=>fs.writeFileSync(marker,'EOF'));
 readline.createInterface({input:process.stdin}).on('line',line=>{
  const q=JSON.parse(line);if(q.request.op==='hang')return;
  console.log(JSON.stringify({version:1,id:q.id,response:{ok:true,value:true}}));
 });`;
 const parent = String.raw`
 (async()=>{
 const assert=require('node:assert/strict'), {spawn}=require('node:child_process');
 const [moduleUrl,helper,marker,mode]=process.argv.slice(1);
 const {createNativeTransport}=await import(moduleUrl);let closeSeen=false;
 const ready=await readyHelper(helper,[marker,mode]);
 const t=createNativeTransport({timeoutMs:120,launch:()=>{
  const child=ready;
  child.on('close',()=>{closeSeen=true;});
  if(mode==='writer'||mode==='close'){
   const kill=child.kill.bind(child);child.kill=()=>{setTimeout(kill,80);return true;};
  }
  return child;
 }});
 let error;try{await t.request({op:mode==='busy'||mode==='writer'?'hang':'echo'},{writer:mode==='writer'});}
 catch(e){error=e;}
 if(mode==='busy')assert.equal(error?.code,'secure_files_timeout');
 else if(mode==='writer'){
  assert.equal(error?.code,'secure_files_commit_unknown');assert.equal(error.reason,'secure_files_timeout');
  assert.equal(closeSeen,true,'an unknown writer waits for the actual child close');
 }else assert.equal(error,undefined);
 if(mode==='close'){await t.close();assert.equal(closeSeen,true,'explicit close waits for the actual child close');}
 console.log(JSON.stringify({mode,completed:true,closeSeen}));
 })().catch(e=>{console.error(e);process.exitCode=1;});`;
 try {
  for (const mode of ['idle','busy','writer','close']) {
   const marker=path.join(root,`${mode}.txt`);
   const result=await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['-e',readyHelper.toString()+'\n'+parent,moduleUrl,helper,marker,mode],{stdio:['ignore','pipe','pipe'],windowsHide:true});
    let stdout='',stderr='',expired=false;
    const watchdog=setTimeout(()=>{expired=true;child.kill();},5000);
    child.stdout.on('data',x=>{stdout+=x;if(stdout.length>4096)child.kill();});
    child.stderr.on('data',x=>{stderr+=x;if(stderr.length>4096)child.kill();});
    child.on('error',reject);child.on('close',code=>{clearTimeout(watchdog);resolve({code,stdout,stderr,expired});});
   });
   assert.equal(result.expired,false,`${mode}: parent held open by an idle lease`);
   assert.equal(result.code,0,result.stderr);
   assert.equal(JSON.parse(result.stdout).completed,true);
   if(mode==='idle'){
    const deadline=Date.now()+5000;
    while((!fs.existsSync(marker)||fs.statSync(marker).size===0)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(fs.readFileSync(marker,'utf8'),'EOF','natural parent exit closes native stdin');
   }
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

async function binaryTransport(mode, options = {}) {
 const {createNativeTransport}=await import('../lib/secure-files-transport.js');
 const {EventEmitter}=require('node:events'),{PassThrough,Writable}=require('node:stream');
 const body=Buffer.from([0,10,13,34,92,255,240,159,152,128]);let launches=0;
 const t=createNativeTransport({timeoutMs:100, maxResponseBytes:4096,maxMetadataBytes:2048,maxRawBytes:1024,...options,launch:()=>{
  launches++;const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
  child.kill=()=>{queueMicrotask(()=>child.emit('close',0));return true;};
  child.stdin=new Writable({write(chunk,encoding,done){
   const frame=JSON.parse(String(chunk));
   if(frame.request.op==='fresh'){queueMicrotask(()=>child.stdout.write(JSON.stringify({version:1,id:frame.id,response:{ok:true,value:'recovered'}})+'\n'));done();return;}
   const row={bytesRead:body.length,rawOffset:0,rawLength:body.length,truncated:true,offset:17,witness:{target:{size:30}}};
   const value=frame.request.op==='readMany'?[row,{path:'missing',failed:true,code:'secure_files_not_found'},{...row,bytesRead:0,rawLength:0,rawOffset:body.length}]:row;
   const header={version:1,id:frame.id,format:'raw-v1',rawByteCount:body.length,response:{ok:true,value}};
   if(mode==='negative')row.rawLength=-1;
   if(mode==='overlap')row.rawOffset=1;
   if(mode==='fraction')row.rawLength=1.5;
   if(mode==='unsafe')header.rawByteCount=Number.MAX_SAFE_INTEGER+1;
   if(mode==='mismatch')row.bytesRead++;
   if(mode==='sum')header.rawByteCount++;
   if(mode==='wrong-id')header.id='wrong';
   if(mode==='unnegotiated')header.format='other';
   if(mode==='oversize')header.rawByteCount=1025;
   if(mode==='metadata')header.padding='x'.repeat(2048);
   if(mode==='encoded')row.bytes='injected';
   const prefix=Buffer.from(JSON.stringify(header)+'\n');
   let wire=Buffer.concat([prefix,body]);
   if(mode==='extra')wire=Buffer.concat([wire,Buffer.from('\n')]);
   if(mode==='sum')wire=Buffer.concat([wire,Buffer.from([0])]);
   if(mode==='truncated')wire=wire.subarray(0,wire.length-1);
   if(mode==='hang-body')wire=prefix;
   queueMicrotask(()=>{
    if(mode==='fragmented'){
     // Every header delimiter and every raw control/UTF-8 byte crosses a chunk.
     for(const byte of wire)child.stdout.write(Buffer.from([byte]));
    }else child.stdout.write(wire);
    if(mode==='truncated')child.emit('close',7);
   });done();
  }});return child;
 }});
 return {t,body,launches:()=>launches};
}
test('negotiated binary reads preserve exact bytes, offsets, empty rows and mixed failures across fragmented chunks',async()=>{
 const {t,body}=await binaryTransport('fragmented');
 try {
  const rows=await t.request({op:'readMany',items:[{},{},{}]});
  assert.deepEqual(rows[0].bytes,body);assert.equal(rows[0].offset,17);assert.equal(rows[0].truncated,true);
  assert.equal(rows[1].failed,true);assert.equal(rows[2].bytes.length,0);
  assert.equal(rows[0].rawOffset,undefined);assert.equal(rows[0].rawLength,undefined);
  assert.equal((await t.request({op:'read'})).bytes.length,body.length);
 }finally{await t.close();}
});
for(const mode of ['negative','overlap','fraction','unsafe','mismatch','sum','wrong-id','unnegotiated','oversize','metadata','encoded','extra','truncated','hang-body']){
 test(`binary ${mode} refuses without exposing partial bytes and the next request recovers`,async()=>{
  const {t,launches}=await binaryTransport(mode);
  try{
   await assert.rejects(t.request({op:'read'}),error=>['secure_files_protocol_invalid','secure_files_output_budget','secure_files_communication_lost','secure_files_timeout'].includes(error.code));
   assert.equal(await t.request({op:'fresh'}),'recovered');assert.equal(launches(),2);
  }finally{await t.close();}
 });
}
test('binary cancellation and close clean incomplete bodies without replay or a late response',async()=>{
 for(const closing of [false,true]){
  const {t,launches}=await binaryTransport('hang-body',{timeoutMs:1000});const controller=new AbortController();
  const pending=t.request({op:'read'},{signal:controller.signal});
  await new Promise(resolve=>setImmediate(resolve));
  const rejection=assert.rejects(pending,error=>error.code===(closing?'secure_files_closed':'secure_files_cancelled'));
  if(closing)await t.close();else controller.abort();await rejection;
  assert.equal(launches(),1);if(!closing)assert.equal(await t.request({op:'fresh'}),'recovered');await t.close();
 }
});
async function scopedTransport(mode='valid') {
 const {createNativeTransport}=await import('../lib/secure-files-transport.js');
 const {EventEmitter}=require('node:events'),{PassThrough,Writable}=require('node:stream');let sent;
 const scope={root:{name:'root',type:'dir',identity:'root'},rootChain:[{name:'root',type:'dir',identity:'root'}],parents:[]};
 const witness={version:1,path:'a',...scope,target:{name:'a',type:'file',identity:'a',size:1}};
 const t=createNativeTransport({launch:()=>{
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{queueMicrotask(()=>child.emit('close'));return true;};
  child.stdin=new Writable({write(chunk,encoding,done){
   sent=JSON.parse(String(chunk));const compact={version:1,path:'a',scopeIndex:0,target:witness.target};
   if(mode==='negative')compact.scopeIndex=-1;if(mode==='fraction')compact.scopeIndex=0.5;if(mode==='outside')compact.scopeIndex=1;
   if(mode==='conflict')compact.root=scope.root;
   const response={ok:true,witnessFormat:'scopes-v1',witnessScopes:[scope],value:{entries:[{witness:compact}],witness:compact}};
   if(mode==='bad-scope')response.witnessScopes=[{...scope,parents:{}}];
   if(mode==='unknown')response.witnessFormat='other';
   queueMicrotask(()=>child.stdout.write(JSON.stringify({version:1,id:sent.id,response})+'\n'));done();
  }});return child;
 }});return {t,scope,witness,sent:()=>sent};
}
test('message-local witness scopes preserve full values while deduplicating request metadata',async()=>{
 const {t,witness,sent}=await scopedTransport();
 try{
  const result=await t.request({op:'list',rootWitness:witness,witness});
  assert.deepEqual(result.witness,witness);assert.deepEqual(result.entries[0].witness,witness);
  assert.equal(sent().witnessFormat,'scopes-v1');assert.equal(sent().witnessScopes.length,1);
  assert.equal(sent().request.witness.scopeIndex,0);assert.equal(sent().request.rootWitness.scopeIndex,0);
  assert.equal(sent().request.witness.root,undefined);
  const many=Array.from({length:1000},(_,index)=>({path:String(index),witness:{...witness,path:String(index)}}));
  const result2=await t.request({op:'list',items:many});assert.deepEqual(result2.witness,witness);
  assert.equal(sent().witnessScopes.length,1);assert.equal(sent().request.items[999].witness.scopeIndex,0);
 }finally{await t.close();}
});
for(const mode of ['negative','fraction','outside','conflict','bad-scope','unknown'])test(`invalid message-local witness scope ${mode} refuses`,async()=>{
 const {t}=await scopedTransport(mode);
 try{await assert.rejects(t.request({op:'list'}),error=>error.code==='secure_files_protocol_invalid');}finally{await t.close();}
});
async function clockedLease(context, options = {}) {
 const {createNativeTransport}=await import('../lib/secure-files-transport.js');
 const {EventEmitter}=require('node:events');
 context.mock.timers.enable({apis:['Date','setTimeout'],now:1_000_000});
 const children=[];
 const transport=createNativeTransport({maxConcurrent:1,...options,launch:()=>{
  const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();
  child.stdin=new EventEmitter();child.stdin.destroy=()=>{};child.frames=[];child.kills=0;children.push(child);
  child.reply=frame=>child.stdout.emit('data',Buffer.from(JSON.stringify({version:1,id:frame.id,
   response:{ok:true,value:{child:children.indexOf(child),witness:frame.request.witness}}})+'\n'));
  child.stdin.write=(bytes,done)=>{const frame=JSON.parse(bytes);child.frames.push(frame);
   if(frame.request.op!=='hang')queueMicrotask(()=>child.reply(frame));done?.();return true;};
  child.kill=()=>{child.kills++;queueMicrotask(()=>child.emit('close',0));return true;};return child;
 }});
 return {transport,children};
}
test('default native lease survives ordinary pauses but retires after thirty seconds idle',async context=>{
 const {transport:t,children}=await clockedLease(context);
 try{
  await t.request({op:'echo'});context.mock.timers.tick(2100);
  assert.equal((await t.request({op:'echo'})).child,0);
  context.mock.timers.tick(29_999);assert.equal(children[0].kills,0);
  context.mock.timers.tick(1);await Promise.resolve();assert.equal(children[0].kills,1);
  assert.equal((await t.request({op:'echo'})).child,1);
 }finally{await t.close();}
});
test('native lease retires at 1024 requests without reusing request witnesses',async context=>{
 const {transport:t,children}=await clockedLease(context);
 try{
  for(let sequence=0;sequence<1025;sequence++){
   const response=await t.request({op:'echo',witness:{sequence}});
   assert.equal(response.child,sequence<1024?0:1);assert.deepEqual(response.witness,{sequence});
  }
  assert.equal(children.length,2);assert.equal(children[0].frames.length,1024);assert.equal(children[0].kills,1);
 }finally{await t.close();}
});
test('native idle timer uses remaining lifetime rather than extending an expiring lease',async context=>{
 const {transport:t,children}=await clockedLease(context);
 try{
  await t.request({op:'echo'});
  // Advance wall clock without running the previously queued idle timer.
  context.mock.timers.setTime(1_119_000);assert.equal((await t.request({op:'echo'})).child,0);
  context.mock.timers.tick(999);assert.equal(children[0].kills,0);
  context.mock.timers.tick(1);await Promise.resolve();assert.equal(children[0].kills,1);
 }finally{await t.close();}
});
test('native dispatch refuses an expired lease even when its timer has not run',async context=>{
 const {transport:t,children}=await clockedLease(context);
 try{
  await t.request({op:'echo'});context.mock.timers.setTime(1_120_001);
  assert.equal((await t.request({op:'echo'})).child,1);
  assert.equal(children[0].frames.length,1);assert.equal(children[0].kills,1);
 }finally{await t.close();}
});
test('native busy lease may finish one request beyond lifetime and then retires',async context=>{
 const {transport:t,children}=await clockedLease(context);
 try{
  await t.request({op:'echo'});context.mock.timers.setTime(1_119_999);
  const pending=t.request({op:'hang'});context.mock.timers.setTime(1_120_001);
  children[0].reply(children[0].frames[1]);assert.equal((await pending).child,0);
  assert.equal(children[0].kills,1);assert.equal((await t.request({op:'echo'})).child,1);
  assert.equal(children[0].frames.length,2);
 }finally{await t.close();}
});
test('native lease reuses compilation process, isolates responses and recycles idle leases',async()=>{
 const {transport:t,launches}=await make();
 try {
  const a=await t.request({op:'a'}),b=await t.request({op:'b'});
  assert.equal(a.pid,b.pid);assert.equal(b.op,'b');assert.equal(launches(),1);
  await new Promise(r=>setTimeout(r,150));
  assert.notEqual((await t.request({op:'c'})).pid,a.pid);assert.equal(launches(),2);
 } finally {await t.close();}
});
for(const [op,code] of [['hang','secure_files_timeout'],['exit','secure_files_communication_lost'],['overflow','secure_files_output_budget'],['stderr','secure_files_stderr_budget'],['wrong','secure_files_protocol_invalid']]) {
 test(`native ${op} is bounded and a subsequent request recovers`,async()=>{
  const helpers=[];
  try {
   helpers.push(await readyHelper(fixture));
   helpers.push(await readyHelper(fixture));
   let index=0;
   const {transport:t}=await make({timeoutMs:150,launch:()=>helpers[index++]});
   try {
    await assert.rejects(t.request({op}),e=>e.code===code);
    assert.equal((await t.request({op:'ok'})).op,'ok');
    assert.equal(index,2);
   } finally {await t.close();}
  } finally {for(const child of helpers)child.kill();}
 });
}
test('native cold launch without a first frame hits the request deadline',async()=>{
 const {transport:t,launches}=await make({timeoutMs:120});
 try {
  await assert.rejects(t.request({op:'hang'}),e=>e.code==='secure_files_timeout');
  assert.equal(launches(),1);
 } finally {await t.close();}
});
test('native bounded queue applies backpressure without replaying writer requests',async()=>{
 const {transport:t,launches}=await make({timeoutMs:250,maxConcurrent:1,maxQueue:1});
 try {
  const a=t.request({op:'hang'},{writer:true});
  const b=t.request({op:'hang'});
  await assert.rejects(t.request({op:'extra'}),e=>e.code==='secure_files_busy');
  await assert.rejects(a,e=>e.code==='secure_files_commit_unknown'&&e.commitState==='unknown'&&e.reason==='secure_files_timeout');
  await assert.rejects(b,e=>e.code==='secure_files_timeout');
  assert.equal(launches(),2);
 } finally {await t.close();}
});
test('native cancellation rejects queued work and kills active work; late responses cannot satisfy another request',async()=>{
 const {transport:t}=await make({maxConcurrent:1});
 try {
  const active=new AbortController(), queued=new AbortController();
  const a=t.request({op:'late'},{signal:active.signal}),b=t.request({op:'never_sent'},{signal:queued.signal});
  queued.abort(); await assert.rejects(b,e=>e.code==='secure_files_cancelled');
  active.abort(); await assert.rejects(a,e=>e.code==='secure_files_cancelled');
  assert.equal((await t.request({op:'fresh'})).op,'fresh');
 } finally {await t.close();}
});
test('native close settles active/queued requests and prevents further starts',async()=>{
 const {transport:t}=await make({maxConcurrent:1});
 const a=t.request({op:'hang'},{writer:true}),b=t.request({op:'queued'});
 const settled=Promise.allSettled([a,b]);await t.close();
 const results=await settled;assert.ok(results.every(r=>r.status==='rejected'));
 await assert.rejects(t.request({op:'new'}),e=>e.code==='secure_files_closed');
});
test('native writer cancellation reports uncertain commit and never replays',async()=>{
 const {transport:t,launches}=await make();const controller=new AbortController();
 try {
  const pending=t.request({op:'hang'},{writer:true,signal:controller.signal});controller.abort();
  await assert.rejects(pending,e=>e.code==='secure_files_commit_unknown'&&e.commitState==='unknown'&&e.reason==='secure_files_cancelled');
  assert.equal(launches(),1);
 } finally {await t.close();}
});
test('native queue is bounded by actual encoded bytes as well as count',async()=>{
 const {transport:t}=await make({maxConcurrent:1,maxQueue:10,maxQueuedBytes:500});
 try {
  const active=t.request({op:'hang'}),queued=t.request({op:'hang',data:'q'.repeat(180)});
  const settled=Promise.allSettled([active,queued]);
  await assert.rejects(t.request({op:'hang',data:'r'.repeat(180)}),e=>e.code==='secure_files_busy');
  await t.close();await settled;
 } finally {await t.close();}
});
test('native EPIPE is handled and an interrupted writer remains uncertain',async()=>{
 const {EventEmitter}=require('node:events'),{PassThrough,Writable}=require('node:stream');
 const {createNativeTransport}=await import('../lib/secure-files-transport.js');
 let starts=0;
 const t=createNativeTransport({launch:()=>{
  starts++;const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
  child.stdin=new Writable({write(chunk,encoding,done){done(Object.assign(new Error('closed pipe'),{code:'EPIPE'}));}});
  child.kill=()=>{queueMicrotask(()=>child.emit('close',1));return true;};return child;
 }});
 try {await assert.rejects(t.request({op:'write'},{writer:true}),e=>e.code==='secure_files_commit_unknown'&&e.reason==='secure_files_communication_lost');assert.equal(starts,1);}
 finally {await t.close();}
});
test('native writer rechecks owner after queue delay and refuses before sending stale work',async()=>{
 const {transport:t}=await make({maxConcurrent:1});let current=true,dispatches=0;
 try {
  const first=t.request({op:'late'});
  const writer=t.request({op:'write'},{writer:true,beforeDispatch:()=>{
   dispatches++;if(!current)throw Object.assign(new Error('stale owner'),{code:'stale_owner'});
  }});
  const settled=Promise.allSettled([first,writer]);current=false;
  const results=await settled;assert.equal(results[0].status,'fulfilled');
  assert.equal(results[1].reason.code,'stale_owner');assert.equal(results[1].reason.commitState,undefined);assert.equal(dispatches,1);
  assert.equal((await t.request({op:'fresh'})).op,'fresh');
 } finally {await t.close();}
});
test('native repeated crashes open a bounded circuit and do not restart without a new request',async()=>{
 const {transport:t,launches}=await make({failureLimit:2,cooldownMs:1000});
 try {
  for(let attempt=0;attempt<2;attempt++)await assert.rejects(t.request({op:'exit'}),e=>e.code==='secure_files_communication_lost');
  await assert.rejects(t.request({op:'ok'}),e=>e.code==='secure_files_unavailable');assert.equal(launches(),2);
 } finally {await t.close();}
});
test('native uncertain publication retains its controlled stage and refusal reason',async()=>{
 const {transport:t}=await make();
 try {
  await assert.rejects(t.request({op:'unknown'},{writer:true}),error=>error.code==='secure_files_commit_unknown'
   &&error.commitState==='unknown'&&error.stage==='post_commit'&&error.reason==='secure_files_stale');
 } finally {await t.close();}
});
test('native dispatch sends the bounded authorization snapshot captured at enqueue',async()=>{
 const {transport:t}=await make({maxConcurrent:1,maxRequestBytes:1000,maxQueuedBytes:1000});
 try {
  const first=t.request({op:'late'}),request={op:'snapshot',witness:{identity:'original'}};
  const queued=t.request(request);request.witness.identity='replacement'.repeat(200);
  await first;assert.equal((await queued).witness.identity,'original');
  assert.equal(t.stats().queuedBytes,0);
 } finally {await t.close();}
});

test('uncertain native publications observe both move endpoints and authorized partial directories without replay', {skip:process.platform!=='win32'},async()=>{
 const cp=require('node:child_process'),{syncBuiltinESMExports}=require('node:module');
 const {EventEmitter}=require('node:events'),{PassThrough,Writable}=require('node:stream');
 const path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
 const original=cp.spawn,root=path.join(os.tmpdir(),'pi-recovery-observation');
 const directory=(name,identity)=>({name,type:'dir',identity});
 const base=directory('root','root-original'),dst=directory('dst','dst-original'),newParent=directory('new','new-parent');
 const witness=(name,target,parents=[])=>({version:1,path:name,root:base,rootChain:[base],parents,target});
 const rootWitness=witness('.',base),destParentWitness=witness('dst',dst);
 const bytes=Buffer.from('moved exact bytes'),hash=createHash('sha256').update(bytes).digest('hex');
 const sourceWitness=witness('source',{name:'source',type:'file',identity:'old-source',size:bytes.length,lastWrite:'1',contentHash:hash});
 let mode='moved',writers=0;const probes=[];
 cp.spawn=()=>{
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
  child.kill=()=>{queueMicrotask(()=>child.emit('close',0));return true;};
  child.stdin=new Writable({write(chunk,encoding,done){
   let frame;try{frame=JSON.parse(String(chunk));}catch{done();return;}
   const q=frame.request;let response;
   if(q.op!=='capture'){writers++;response={ok:false,code:'secure_files_commit_unknown',commitState:'unknown'};}
   else {
    probes.push(q);assert.equal(q.rootWitness.root.identity,'root-original');
    let value;
    if(q.path==='source')value=witness('source',{name:'source',type:'missing',identity:null,size:0,lastWrite:null});
    else if(q.path==='dst/result')value=witness('dst/result',{...sourceWitness.target,name:'result',identity:'new-copy',...(mode==='hashless'?{contentHash:undefined}:{})},[dst]);
    else value=witness('new/nested',{name:'nested',type:'missing',identity:null,size:0,lastWrite:null},[newParent]);
    if(mode==='replaced-parent'&&q.path==='dst/result')value.parents=[directory('dst','replacement')];
    response={ok:true,value};
   }
   queueMicrotask(()=>child.stdout.write(JSON.stringify({version:1,id:frame.id,response})+'\n'));done();
  }});return child;
 };syncBuiltinESMExports();
 const secure=await import('../lib/secure-files.js?recovery-observation');
 const move=async source=>{
  let error;try{await secure.move(root,'source','dst/result',{rootWitness,destRootWitness:rootWitness,sourceWitness:source,destParentWitness});}catch(caught){error=caught;}
  assert.equal(error?.code,'secure_files_commit_unknown');assert.equal(error.commitState,'unknown');return error.verification[0];
 };
 try {
  const committed=await move(sourceWitness);
  assert.deepEqual(committed,{state:'unknown',source:{state:'matches_intended_state'},destination:{state:'matches_intended_state'}});
  mode='replaced-parent';assert.equal((await move(sourceWitness)).destination.state,'changed');
  mode='hashless';const hashless=structuredClone(sourceWitness);delete hashless.target.contentHash;
  assert.deepEqual((await move(hashless)).destination,{state:'unknown',bytes:'unverified'});
  mode='partial';let error;
  try{await secure.ensureDir(root,'new/nested',{rootWitness,parentAuthorization:{path:'.',witness:rootWitness,missingParents:['new','nested']}});}catch(caught){error=caught;}
  assert.equal(error?.code,'secure_files_commit_unknown');assert.deepEqual(error.verification,[{state:'partially_created'}]);
  assert.equal(writers,4,'one dispatch for each publication, no replay');assert.equal(probes.length,7);
 } finally {await secure.closeNativeFiles();cp.spawn=original;syncBuiltinESMExports();}
});

test('uncertain recovery has one total asynchronous deadline including queue wait and one synchronous deadline', {skip:process.platform!=='win32'},async()=>{
 const cp=require('node:child_process'),{syncBuiltinESMExports}=require('node:module');
 const {EventEmitter}=require('node:events'),{PassThrough,Writable}=require('node:stream');
 const path=require('node:path'),os=require('node:os');
 const originalSpawn=cp.spawn,originalSync=cp.spawnSync,originalTimeout=global.setTimeout;
 const root=path.join(os.tmpdir(),'pi-recovery-deadline'),base={name:'root',type:'dir',identity:'root-original'};
 const witness=(name,target)=>({version:1,path:name,root:base,rootChain:[base],parents:[],target});
 const rootWitness=witness('.',base),missing=name=>witness(name,{name,type:'missing',identity:null,size:0,lastWrite:null});
 const items=Array.from({length:4},(_,index)=>({op:'write',root,path:'target'+index,bytes:Buffer.from('bytes'),expected:missing('target'+index)}));
 let secure,writerDispatches=0,recoveryDispatches=0;const blockers=[],controller=new AbortController();
 cp.spawn=()=>{
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
  child.kill=()=>{queueMicrotask(()=>child.emit('close',0));return true;};
  child.stdin=new Writable({write(chunk,encoding,done){
   let frame;try{frame=JSON.parse(String(chunk));}catch{done();return;}
   const q=frame.request;
   if(q.op==='mutate'){
    writerDispatches++;
    queueMicrotask(()=>{
     child.stdout.write(JSON.stringify({version:1,id:frame.id,response:{ok:false,code:'secure_files_commit_unknown',commitState:'unknown'}})+'\n');
     // Occupy both slots before the rejected writer's recovery continuation.
     blockers.push(secure.capture(root,'blocker-a',{rootWitness,signal:controller.signal}).catch(()=>{}));
     blockers.push(secure.capture(root,'blocker-b',{rootWitness,signal:controller.signal}).catch(()=>{}));
    });
   }else if(q.path.startsWith('target'))recoveryDispatches++;
   done();
  }});return child;
 };
 // Accelerate only the fixed recovery deadline. Transport execution and
 // queue timers retain their real limits; no public product knob is added.
 global.setTimeout=(fn,delay,...args)=>originalTimeout(fn,delay===5000?50:delay,...args);
 syncBuiltinESMExports();secure=await import('../lib/secure-files.js?recovery-deadline');
 try {
  let error;try{await secure.mutate(items,{authorizations:[{root,witness:rootWitness}]});}catch(caught){error=caught;}
  assert.equal(error?.code,'secure_files_commit_unknown');assert.equal(error.commitState,'unknown');
  assert.deepEqual(error.verification,items.map(()=>({state:'unavailable',reason:'secure_files_verification_timeout'})));
  assert.equal(writerDispatches,1);assert.equal(recoveryDispatches,0,'deadline expires while the probe is queued');
  controller.abort();await Promise.all(blockers);await secure.closeNativeFiles();
  global.setTimeout=originalTimeout;
  let clock=0,reads=0,syncWriters=0;const timeouts=[];
  Object.defineProperty(performance,'now',{value:()=>clock,configurable:true});
  cp.spawnSync=(command,args,options)=>{
   const q=JSON.parse(String(options.input).split('\n')[1]);
   if(q.op==='mutate'){syncWriters++;return {status:0,stdout:JSON.stringify({ok:false,code:'secure_files_commit_unknown'}),stderr:''};}
   reads++;timeouts.push(options.timeout);clock+=2500;
   return {status:0,stdout:JSON.stringify({ok:true,value:missing(q.path)}),stderr:''};
  };syncBuiltinESMExports();
  assert.throws(()=>secure.mutateSync(items,{authorizations:[{root,witness:rootWitness}]}),error=>{
   assert.equal(error.code,'secure_files_commit_unknown');assert.equal(error.commitState,'unknown');
   assert.deepEqual(error.verification.slice(0,2),[{state:'unchanged'},{state:'unchanged'}]);
   assert.deepEqual(error.verification.slice(2),items.slice(2).map(()=>({state:'unavailable',reason:'secure_files_verification_timeout'})));return true;
  });
  assert.equal(syncWriters,1);assert.equal(reads,2);assert.deepEqual(timeouts,[5000,2500]);
 } finally {
  controller.abort();await Promise.all(blockers);await secure.closeNativeFiles();
  delete performance.now;global.setTimeout=originalTimeout;cp.spawn=originalSpawn;cp.spawnSync=originalSync;syncBuiltinESMExports();
 }
});
