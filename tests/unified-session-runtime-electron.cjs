/* Optional real Electron/Pi acceptance with a loopback model protocol fixture.
 * Not external-model evidence. --preflight probes the real production entry.
 * --no-sandbox is an explicit diagnostic, never normal sandbox qualification.
 * --check-driver / --check-safety do not import Electron or Pi. */
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {spawn,execFileSync}=require('node:child_process'),{createHash,randomUUID,randomInt}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const ROOT=path.resolve(__dirname,'..'),FIXTURE=path.join(__dirname,'fixtures/unified-session-runtime-observer.cjs');
const REAL_FIXTURE=path.join(__dirname,'fixtures/unified-real-model-observer.cjs');
const PICKER_FIXTURE=path.join(__dirname,'fixtures/unified-model-picker-scenarios.cjs');
const POLISH_FIXTURE=path.join(__dirname,'fixtures/conversation-polish-desktop.cjs');
const sha=x=>createHash('sha256').update(x).digest('hex'),digest=f=>sha(fs.readFileSync(f));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const ATTACHMENT_RESTART='--attachment-restart';
const {createTracker,windowsSnapshot,stopObserved,waitForExit}=require('./fixtures/native-subagent-live-process.cjs');
const inside=(root,file)=>{const r=path.relative(root,file);return !!r&&!r.startsWith('..')&&!path.isAbsolute(r);};
function environment(world){
 const env={};for(const k of ['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','ProgramFiles','ProgramFiles(x86)'])if(process.env[k])env[k]=process.env[k];
 return {...env,HOME:path.join(world,'home'),USERPROFILE:path.join(world,'home'),APPDATA:path.join(world,'appdata'),LOCALAPPDATA:path.join(world,'localappdata'),TEMP:path.join(world,'tmp'),TMP:path.join(world,'tmp'),TMPDIR:path.join(world,'tmp'),PI_GUI_DATA:path.join(world,'data'),PI_CODING_AGENT_DIR:path.join(world,'agent'),PI_GUI_RUNTIME_DIR:path.join(world,'runtime'),PI_GUI_LOG_DIR:path.join(world,'logs'),PI_GUI_OPEN:'0',PI_OFFLINE:'1',PI_GUI_OFFLINE:'1',PI_TELEMETRY:'0',PI_THINKING:'off',Z4_NETWORK_ROLE:'backend',Z4_NETWORK_TRACE:path.join(world,'tmp/network/trace.jsonl'),NODE_OPTIONS:'--require="'+path.join(ROOT,'tests/fixtures/z4-offline-network.cjs').replaceAll('\\','/')+'"',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(world,'no-global'),GIT_TERMINAL_PROMPT:'0'};
}
function syntax() {
 const files = [__filename, FIXTURE, REAL_FIXTURE, PICKER_FIXTURE, POLISH_FIXTURE, path.join(__dirname, 'fixtures/session-row-click.cjs')];
 for (const file of files) new (require('node:vm').Script)(fs.readFileSync(file, 'utf8'), { filename: path.basename(file) });
 console.log(`Unified driver syntax: ${files.length}/${files.length}`);
}
function largePng(width=2048,height=1536){
 const {crc32,deflateSync}=require('node:zlib');
 const stride=1+3*width,header=Buffer.alloc(13),pixels=Buffer.alloc(stride*height);
 header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
 for(let y=0;y<height;y++)pixels.fill(y&255,y*stride+1,(y+1)*stride);
 const chunk=(type,data)=>{
  const bytes=Buffer.alloc(12+data.length);bytes.writeUInt32BE(data.length);bytes.write(type,4,'ascii');data.copy(bytes,8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4,-4)),bytes.length-4);return bytes;
 };
 return Buffer.concat([
  Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels,{level:0})),chunk('IEND',Buffer.alloc(0)),
 ]);
}
function seedAttachmentDraft(world){
 const image=largePng();
 if(image.length<=8*1024*1024||image.length>32*1024*1024)throw Error('large_image_fixture_outside_upload_range');
 const docs=require('./fixtures/attachment-files.cjs').documentFiles().slice(0,2);
 const files=[{name:'cold-recovery.png',body:image},...docs,
  ...Array.from({length:7},(_,i)=>({name:`cold-note-${i+1}.txt`,body:Buffer.from(`COLD_ATTACHMENT_MARKER_${i+1}`)})),
  {name:'cold-binary.bin',body:Buffer.from([0,255,127,0,1,2,3])}];
 for(const {name,body} of files)fs.writeFileSync(path.join(world,name),body,{flag:'wx'});
 fs.writeFileSync(path.join(world,'attachment-plan.json'),JSON.stringify({names:files.map(({name})=>name),image:{bytes:image.length,sha256:sha(image),mimeType:'image/png'}}));
}
function wireImageFacts(content){
 return content.filter(part=>part.type==='image_url').map(part=>{
  const url=part.image_url?.url,comma=typeof url==='string'?url.indexOf(','):-1;
  const mimeType=comma>0?/^data:(image\/[a-z0-9.+-]+);base64$/i.exec(url.slice(0,comma))?.[1]:null;
  if(!mimeType)return {mimeType:null,bytes:0,sha256:null};
  const bytes=Buffer.from(url.slice(comma+1),'base64');
  return {mimeType,bytes:bytes.length,sha256:sha(bytes)};
 });
}
if(process.argv.includes('--check-driver')){syntax();process.exit(0);}
if(process.argv.includes('--check-safety')){
 const a=require('node:assert/strict'),w=path.join(os.tmpdir(),'pi-unified-safety'),e=environment(w);
 a.equal(e.PI_GUI_TOKEN,undefined);a.ok(e.NODE_OPTIONS.includes('z4-offline-network.cjs'));a.equal(e.PI_GUI_PARALLEL_KEY,undefined);
 a.ok(['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','PI_GUI_DATA','PI_CODING_AGENT_DIR'].every(k=>inside(w,e[k])));
 a.equal(inside(w,ROOT),false);a.equal(inside(w,path.join(w,'data')),true);syntax();console.log('Unified driver safety: 6/6');process.exit(0);
}
async function freePort(){for(let i=0;i<20;i++){const s=http.createServer();try{await new Promise((r,j)=>{s.once('error',j);s.listen(randomInt(16000,40000),'127.0.0.1',r);});const p=s.address().port;await new Promise(r=>s.close(r));return p;}catch(e){if(!['EACCES','EADDRINUSE'].includes(e.code))throw e;}}throw Error('port_unavailable');}
async function main(){
 if(process.platform!=='win32')throw Error('windows_required');
 const packaged=process.argv.includes('--packaged');
 const noSandbox=process.argv.includes('--no-sandbox');
 const soak=process.argv.includes('--soak');
 /* --real-model：用户明确授权的真实模型验收（Devin swe-2-1，经本机 magpie 网关
  * 127.0.0.1:3425 转发）。请求面仍是 loopback，z4-offline-network 夹具保持生效；
  * 与合成协议夹具互斥 —— 真实模式不启动本地模型服务器、不发协议提示。 */
 const realModel=process.argv.includes('--real-model');
 const attachmentRestart=process.argv.includes(ATTACHMENT_RESTART);
 const modelPicker=process.argv.includes('--model-picker');
 const polish=process.argv.includes('--conversation-polish');
 const paging=process.argv.includes('--history-pages');
 if(paging&&(!packaged||noSandbox||attachmentRestart||modelPicker||realModel||soak||polish||['--preflight','--exercise','--rename-probe'].some(f=>process.argv.includes(f))))throw Error('history_pages_requires_offline_normal_package');
 if(polish&&(!packaged||noSandbox||attachmentRestart||modelPicker||realModel||soak||['--preflight','--exercise','--rename-probe'].some(f=>process.argv.includes(f))))throw Error('conversation_polish_requires_offline_normal_package');
 if(modelPicker&&(attachmentRestart||realModel||soak||['--preflight','--exercise','--rename-probe'].some(f=>process.argv.includes(f))))throw Error('choose_one_acceptance_mode');
 if(packaged&&noSandbox)throw Error('packaged_acceptance_requires_normal_sandbox');
 if(realModel&&!packaged)throw Error('real_model_acceptance_requires_packaged');
 if(attachmentRestart&&(realModel||soak||['--preflight','--exercise','--rename-probe'].some(flag=>process.argv.includes(flag))))throw Error('choose_one_acceptance_mode');
 const fixtureFile=realModel?REAL_FIXTURE:FIXTURE;
 const world=require('./fixtures/test-temp.cjs').testTemp('pi-unified-runtime-', { evidence: true }),out=path.join(world,'evidence');
 const summary={startedAt:new Date().toISOString(),world,kind:realModel?'real-Pi-production-package-real-model-acceptance':packaged?'real-Pi-production-package-loopback-model-protocol-fixture':'real-Pi-production-source-loopback-model-protocol-fixture',externalModel:realModel,externalModelProvider:realModel?'magpie/devin-swe-2-1 via loopback gateway 127.0.0.1:3425':null,authRead:false,phases:[],requests:[],unverified:realModel?['full canonical']:['external model inference','full canonical','normal sandbox unless a normal run completes']};
 let modelServer,child,tracker;const controls=new Map();let requestNo=0;
 const save=()=>fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify(summary,null,2));
 try{
  for(const d of ['home','appdata','localappdata','tmp','tmp/network','agent','data','runtime','logs','profile','evidence','project-one','project-two'])fs.mkdirSync(path.join(world,d),{recursive:true});
  console.log('Unified evidence: '+out);
  const {createPiLaunch}=await import(pathToFileURL(path.join(ROOT,'server/pi-launch.js')).href),launch=createPiLaunch({getCwd:()=>ROOT}),entry=launch.cliEntry();
  if(!entry.ok)throw Error('pi_entry_unavailable');
  const projects=['project-one','project-two'].map(n=>path.join(world,n));
  const env=environment(world);Object.assign(env,{UNIFIED_WORLD:world,UNIFIED_ROOT:ROOT,UNIFIED_PROJECTS:JSON.stringify(projects),UNIFIED_APP_MAIN:path.join(ROOT,'electron/main.cjs'),PI_CWD:projects[0],PI_BIN:launch.identity().bin,PI_PROVIDER:realModel?'magpie':'unified-local-fixture',PI_MODEL:realModel?'devin/swe-2-1':'fixture',UNIFIED_SANDBOX:noSandbox?'explicit-no-sandbox':'normal',UNIFIED_SOAK_MS:process.env.UNIFIED_SOAK_MS||(soak?'600000':'0')});
  for(const cwd of projects){fs.writeFileSync(path.join(cwd,'seed.txt'),'SYNTHETIC_UNIFIED_INPUT\n');execFileSync('git',['init','-b','main'],{cwd,env,stdio:'ignore',windowsHide:true});}
  fs.writeFileSync(path.join(world,'recovery-attachment.png'),require('./fixtures/attachment-files.cjs').tinyPng());
  if(attachmentRestart)seedAttachmentDraft(world);
  if(polish){fs.writeFileSync(path.join(world,'preview-fixture.png'),largePng(650,580));
   fs.writeFileSync(path.join(world,'第二张.png'),largePng(600,440));}

  fs.writeFileSync(path.join(world,'data/projects.json'),JSON.stringify({active:projects[0],items:projects.map((p,i)=>({path:p,name:i?'项目二 Long English project label for navigation isolation':'项目一 Unified session acceptance'}))}));
  fs.writeFileSync(path.join(world,'data/session-title-settings.json'),JSON.stringify({version:1,autoEnabled:false,revision:1,enabledAt:new Date().toISOString()}));
  modelServer=http.createServer(async(req,res)=>{
   if(req.method==='GET'&&req.url==='/control/status'){res.setHeader('content-type','application/json');res.end(JSON.stringify({ok:true,requests:summary.requests}));return;}
   if(req.method==='POST'&&req.url?.startsWith('/control/release/')){controls.get(decodeURIComponent(req.url.slice(17)))?.();res.end('{"ok":true}');return;}
   const chunks=[];let bytes=0;
   for await(const b of req){
    bytes+=b.length;
    if(bytes>(attachmentRestart||polish?48*1024*1024:2000000)){res.writeHead(413).end();return;}
    chunks.push(b);
   }
   let body;try{body=JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'));}catch{res.writeHead(400).end();return;}
   const text=c=>typeof c==='string'?c:Array.isArray(c)?c.filter(x=>x.type==='text').map(x=>x.text).join(''):'';
   const messages=body.messages||[],last=messages.filter(m=>m.role==='user').at(-1),prompt=text(last?.content),label=/UNIFIED_(?:HOLD|TOOLS|SUBAGENT|CHILD|ONCE)_([A-Z0-9]+)/.exec(prompt)?.[1]||'ACK';
   const kind=/UNIFIED_(HOLD|TOOLS|SUBAGENT|CHILD|ONCE)_/.exec(prompt)?.[1]||'ONCE';
   const images=Array.isArray(last?.content)?wireImageFacts(last.content):[];
   const fact={number:++requestNo,label,kind,startedAt:Date.now(),finishedAt:null,aborted:false,images:images.length,imageFacts:images,tools:Array.isArray(body.tools)?body.tools.map(t=>t.function?.name).filter(Boolean):[]};summary.requests.push(fact);save();
   req.on('error',()=>{});res.on('close',()=>{if(!fact.finishedAt){fact.aborted=true;fact.finishedAt=Date.now();}controls.delete(label);save();});
   res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
   const chunk=(delta,finish=null)=>res.write('data: '+JSON.stringify({id:'fixture-'+fact.number,object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason:finish}]})+'\n\n');
   chunk({role:'assistant'});
   const finish=()=>{
    if(res.destroyed||fact.finishedAt)return;
    const fileLink=polish&&label==='FILELINK'?'\n\n[seed.txt:1](/'+projects[1].replaceAll('\\','/')+'/seed.txt:1)':'';
    chunk({content:label+'_DONE'+fileLink});chunk({},'stop');
    res.write('data: '+JSON.stringify({id:'fixture-'+fact.number,object:'chat.completion.chunk',created:1,model:'fixture',choices:[],
      usage:{prompt_tokens:120,completion_tokens:12,total_tokens:132}})+'\n\n');
    fact.finishedAt=Date.now();res.end('data: [DONE]\n\n');save();
   };
   const tail=messages.slice(messages.lastIndexOf(last)+1),called=name=>tail.some(m=>m.role==='assistant'&&m.tool_calls?.some(t=>t.function?.name===name));
   const call=(name,args)=>{fact.called=name;chunk({tool_calls:[{index:0,id:name+'-'+fact.number,type:'function',function:{name,arguments:JSON.stringify(args)}}]});chunk({},'tool_calls');fact.finishedAt=Date.now();res.end('data: [DONE]\n\n');save();};
   if(polish&&kind==='HOLD'&&label==='POLISH'){
    chunk({reasoning_content:'**核对已发送的图片预览****Check the active reading anchor**'});
    controls.set(label,finish);const timer=setTimeout(finish,30000);timer.unref();res.on('close',()=>clearTimeout(timer));
   }else if(kind==='TOOLS'&&!called('write'))call('write',{path:'native-'+label+'.txt',content:label+'_NATIVE_WRITE'});
   else if((kind==='TOOLS'||kind==='CHILD')&&!called('read'))call('read',{path:kind==='TOOLS'?'native-'+label+'.txt':'seed.txt'});
   else if(kind==='SUBAGENT'&&!called('gui_subagent_spawn'))call('gui_subagent_spawn',{tasks:[{key:'child-'+label,name:'Offline child '+label,access:'read',workspace:'shared',task:'Authorized TEMP protocol-fixture task. Read seed.txt with the native read tool. Do not write, run a shell, or delegate. UNIFIED_CHILD_'+label}]});
   else if(kind==='HOLD'||kind==='CHILD'){chunk({content:label+'_STREAM '});controls.set(label,finish);let tick=0;const interval=setInterval(()=>{if(!res.destroyed&&!fact.finishedAt)chunk({content:label+'_T'+(++tick)+' '});},2000);interval.unref();const timer=setTimeout(finish,soak?960000:450000);timer.unref();res.on('close',()=>{clearTimeout(timer);clearInterval(interval);});}
   else finish();
  });
  await new Promise(r=>modelServer.listen(0,'127.0.0.1',r));env.UNIFIED_MODEL_ORIGIN='http://127.0.0.1:'+modelServer.address().port;
  if(realModel){
    /* 真实模型条目照抄上游目录形状（api/compat/thinkingLevelMap 对齐 ~/.pi 的
     * magpie 条目）。请求只打 loopback 网关；网关自己的外部转发不在本应用
     * 的网络面内。真实网络抖动不该制造假红 —— retry 与生产默认一致。 */
    fs.writeFileSync(path.join(world,'agent/models.json'),JSON.stringify({providers:{
      magpie:{baseUrl:'http://127.0.0.1:3425/v1',api:'openai-completions',apiKey:'magpie',name:'magpie',
        compat:{supportsDeveloperRole:false,supportsStore:false},
        models:[{id:'devin/swe-2-1',name:'SWE-2.1 · Devin',api:'openai-completions',reasoning:true,input:['text','image'],
          cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:262144,maxTokens:65536,
          thinkingLevelMap:{high:'high',low:'low',max:'max',medium:'medium',minimal:null,off:null,xhigh:'xhigh'}}]},
    }}));
    fs.mkdirSync(path.join(projects[1],'.pi-gui'));
    fs.writeFileSync(path.join(projects[1],'.pi-gui/config.json'),JSON.stringify({version:1,
      model:{provider:'magpie',id:'devin/swe-2-1'},thinking:'medium'}));
    fs.writeFileSync(path.join(world,'agent/settings.json'),JSON.stringify({defaultProvider:env.PI_PROVIDER,defaultModel:env.PI_MODEL,defaultThinkingLevel:'low',packages:[],extensions:[],skills:[],promptTemplates:[],themes:[],retry:{enabled:true},quietStartup:true}));
  }else{
  const provider=(id,reasoning,contextWindow)=>({baseUrl:env.UNIFIED_MODEL_ORIGIN+'/v1',api:'openai-completions',apiKey:'synthetic-unused',
    models:[{id,name:modelPicker?(reasoning?'超长中文推理模型 English reasoning model name for bounded chip and menu layout':'English plain model 超长模型名称用于窄窗省略和完整提示'):id,api:'openai-completions',reasoning,input:['text','image'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow,maxTokens:4096,
      compat:{supportsDeveloperRole:false,supportsStore:false}}]});
  fs.writeFileSync(path.join(world,'agent/models.json'),JSON.stringify({providers:{
    'unified-local-fixture':provider('fixture',false,128000),
    'unified-local-fixture-alt':provider('fixture-alt',true,64000),
  }}));
  fs.mkdirSync(path.join(projects[1],'.pi-gui'));
  fs.writeFileSync(path.join(projects[1],'.pi-gui/config.json'),JSON.stringify({version:1,
    model:{provider:'unified-local-fixture-alt',id:'fixture-alt'},thinking:'medium'}));
  // Native Pi normally resizes images wider than 2000 px before recording and
  // sending them. Disable that transform only in the isolated byte-witness
  // profile so the JSONL and the provider request can both prove the input.
  fs.writeFileSync(path.join(world,'agent/settings.json'),JSON.stringify({defaultProvider:env.PI_PROVIDER,defaultModel:env.PI_MODEL,defaultThinkingLevel:'off',packages:[],extensions:[],skills:[],promptTemplates:[],themes:[],retry:{enabled:false},quietStartup:true,
    ...(attachmentRestart||polish?{images:{autoResize:false}}:{})}));
  }
  const installedExe=require('electron');
  const dist=process.env.UNIFIED_ELECTRON_DIST||(packaged?path.join(ROOT,'dist-app/Pi GUI-win32-x64'):path.dirname(installedExe));
  const copy=path.join(world,'electron');
  let exe,launchArgs,packageIdentity;
  if(packaged){
   const originalApp=path.join(dist,'resources/app');
   if(!fs.existsSync(path.join(originalApp,'server.cjs')))throw Error('packaged_backend_missing');
   fs.cpSync(dist,copy,{recursive:true});
   exe=path.join(copy,'Pi GUI.exe');launchArgs=[];
   const appDir=path.join(copy,'resources/app'),manifestPath=path.join(appDir,'package.json');
   const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
   env.UNIFIED_APP_MAIN=path.join(appDir,manifest.main);
   const rendererFiles=fs.readdirSync(path.join(ROOT,'public'),{recursive:true,withFileTypes:true})
     .filter(entry=>entry.isFile()).map(entry=>path.relative(path.join(ROOT,'public'),path.join(entry.parentPath,entry.name)));
   const mainMatches=digest(env.UNIFIED_APP_MAIN)===digest(path.join(ROOT,'electron/main.cjs'));
   const rendererMatches=rendererFiles.every(file=>digest(path.join(ROOT,'public',file))===digest(path.join(appDir,'public',file)));
   const backend=digest(path.join(appDir,'server.cjs'));
   if(!mainMatches||!rendererMatches||backend!==digest(path.join(originalApp,'server.cjs'))
     ||digest(exe)!==digest(path.join(dist,'Pi GUI.exe')))throw Error('packaged_byte_mismatch');
   packageIdentity={version:manifest.version,main:digest(env.UNIFIED_APP_MAIN),backend,rendererFiles:rendererFiles.length,
     mainMatches,rendererMatches,manifestBootstrapOverride:true};
   // Observe a private copy. The packaged main, backend and renderer stay byte-identical.
   manifest.main='unified-observer.cjs';
   fs.writeFileSync(path.join(appDir,manifest.main),`require(${JSON.stringify(fixtureFile)});\n`,{flag:'wx'});
   fs.writeFileSync(manifestPath,JSON.stringify(manifest));
  }else{
   fs.cpSync(dist,copy,{recursive:true,filter:source=>!inside(path.join(dist,'resources'),source)&&source!==path.join(dist,'resources')});
   exe=[path.join(copy,'Pi GUI.exe'),path.join(copy,'electron.exe')].find(f=>fs.existsSync(f));
   if(!exe)throw Error('existing_electron_distribution_missing');
   if(digest(exe)!==digest(installedExe))throw Error('runtime_executable_digest_mismatch');
   // Source-entry launch needs Electron's built-in app loader.
   fs.mkdirSync(path.join(copy,'resources'));
   fs.copyFileSync(path.join(path.dirname(installedExe),'resources/default_app.asar'),path.join(copy,'resources/default_app.asar'));
   launchArgs=[fixtureFile];
  }
  // Create an existing native log using the public upstream SessionManager. This
  // is synthetic history, not a copied real session, and only the TEMP is written.
  const {SessionManager}=await import(pathToFileURL(path.join(entry.packageDir,'dist/index.js')).href);
  const folder=path.join(world,'agent/sessions','--'+projects[0].replace(/^[\\/]/,'').replace(/[\\/:]/g,'-')+'--');
  fs.mkdirSync(folder,{recursive:true});
  const native=SessionManager.create(projects[0],folder);
  native.appendMessage({role:'user',content:[{type:'text',text:'Seeded synthetic prior conversation'}],timestamp:Date.now()});
  native.appendMessage({role:'assistant',content:[{type:'text',text:'SEEDED_NATIVE_HISTORY_ONLY'}],api:'openai-completions',provider:env.PI_PROVIDER,model:env.PI_MODEL,stopReason:'stop',timestamp:Date.now(),usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
  if(paging){
   for(let i=1;i<=130;i++){
    native.appendMessage({role:'user',content:[{type:'text',text:'History question '+i}],timestamp:Date.now()});
    native.appendMessage({role:'assistant',content:[{type:'text',text:'History response '+i}],api:'openai-completions',provider:env.PI_PROVIDER,model:env.PI_MODEL,stopReason:'stop',timestamp:Date.now(),usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
   }
  }
  native.appendSessionInfo('原有历史 Existing native session');
  fs.writeFileSync(path.join(world,'seed.json'),JSON.stringify({sessionId:native.getSessionId(),file:native.getSessionFile()}));
  for(const key of ['PI_PROVIDER','PI_MODEL','PI_THINKING'])delete env[key];
  summary.identity={head:execFileSync('git',['rev-parse','HEAD'],{cwd:ROOT,encoding:'utf8'}).trim(),pi:entry.version,piEntrySha256:digest(entry.entryPath),executableSha256:digest(exe),...(packageIdentity?{package:packageIdentity}:{}),source:Object.fromEntries(['server.js','server/sessions.js','server/router.js','electron/main.cjs','public/api.js','public/app.js','public/sessions.js','public/runtime-resources.js','public/runtime-conversation.js','public/runtime-recovery.js','public/runtime-store.js'].map(f=>[f,digest(path.join(ROOT,f))]))};save();
  const phases=paging?['history-pages']:polish?['conversation-polish']:modelPicker?['model-picker']:attachmentRestart?['attachment-prepare','attachment-recover']:process.argv.includes('--preflight')?['preflight']:process.argv.includes('--exercise')?['exercise']:process.argv.includes('--rename-probe')?['rename-probe']:['exercise','recovery'];
  // localStorage is origin-scoped. Reusing one port keeps the selected ordinary
  // session and per-session drafts available to the restart phase; a fresh port
  // per phase would silently replace the restart premise with a fresh origin.
  const port=phases.length>1?await freePort():null;
  for(const phase of phases){
   const flags=[...launchArgs,'--user-data-dir='+path.join(world,'profile'),'--disable-background-networking'];if(noSandbox)flags.push('--no-sandbox');
   child=spawn(exe,flags,{cwd:world,env:{...env,UNIFIED_PHASE:phase,PORT:String(port??await freePort())},stdio:['ignore','pipe','pipe'],windowsHide:false});
   let exit=null,spawnError=null,stdoutBytes=0,stderrBytes=0;child.stdout.on('data',c=>{stdoutBytes+=c.length;process.stdout.write(c);});child.stderr.on('data',c=>{stderrBytes+=c.length;process.stderr.write(c);});child.on('error',e=>{spawnError=e.code;});child.on('exit',(code,signal)=>{exit={code,signal};});
   tracker=createTracker({pid:child.pid,marker:world});try{tracker.capture();}catch{summary.identityObservation='unavailable';}
   const end=Date.now()+(phase==='preflight'?150000:540000)+(phase==='exercise'&&soak?600000:0)+(realModel?300000:0);let observed=false;
   while(!exit&&!spawnError&&Date.now()<end){if(!observed&&fs.existsSync(path.join(world,phase+'-cleanup-ready'))){tracker.capture();fs.writeFileSync(path.join(world,phase+'-observed'),'yes');observed=true;}await sleep(100);}
   if(!exit)throw Error(spawnError||'total_deadline');
   const file=path.join(out,phase+'.json'),report=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)): {checks:[],failed:1,failure:'before_report'};
   Object.assign(report,{exit,stdoutBytes,stderrBytes,sandbox:env.UNIFIED_SANDBOX,processCleanup:tracker.observed.length?await waitForExit(tracker.observed):{confirmed:exit.code!==0,residual:0,unobserved:true}});
   fs.writeFileSync(file,JSON.stringify(report,null,2));summary.phases.push(report);save();
   if(exit.code!==0||report.failed||!report.processCleanup.confirmed){process.exitCode=1;break;}
  }
 }catch(e){summary.failure={code:e.safeCode||e.message,name:e.name};process.exitCode=1;console.error('Unified runner failed: '+e.message);}
 finally{
  if(child&&child.exitCode===null&&tracker?.observed.length){summary.fallback=await stopObserved(tracker.observed);process.exitCode=1;}
  if(modelServer){modelServer.closeAllConnections();await new Promise(r=>modelServer.close(r));}
  summary.endedAt=new Date().toISOString();summary.passed=summary.phases.reduce((n,p)=>n+(p.checks||[]).filter(c=>c.pass).length,0);summary.failed=summary.phases.reduce((n,p)=>n+(p.failed||0),0)+(summary.failure?1:0);summary.completed=!process.exitCode&&summary.phases.length>0;save();
  console.log('Unified Electron: '+summary.passed+' passed; '+summary.failed+' failed; evidence='+out);
 }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
