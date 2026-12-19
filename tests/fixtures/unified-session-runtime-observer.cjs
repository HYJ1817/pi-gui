/* Read-only observation bootstrap around production main. No fetch replacement,
 * synthetic SSE or registry factory. Public HTTP and trusted CDP input only. */
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {app,BrowserWindow,nativeImage}=require('electron');
const world=process.env.UNIFIED_WORLD,ROOT=process.env.UNIFIED_ROOT,phase=process.env.UNIFIED_PHASE;
if(!world||!path.basename(world).startsWith('pi-unified-runtime-'))process.exit(2);
const out=path.join(world,'evidence'),projects=JSON.parse(process.env.UNIFIED_PROJECTS);
const soakMs=Number(process.env.UNIFIED_SOAK_MS)||0;
app.setPath('userData',path.join(world,'profile'));app.setPath('logs',path.join(world,'logs'));
require(path.join(ROOT,'tests/fixtures/z4-offline-network.cjs'));
require('node:module').syncBuiltinESMExports();
require(process.env.UNIFIED_APP_MAIN);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let win,stage='startup',expired=false;
const report={phase,startedAt:new Date().toISOString(),checks:[],shots:[],facts:{},unverified:['external AI model','native OS/DPI beyond this machine']};
const save=()=>fs.writeFileSync(path.join(out,phase+'.json'),JSON.stringify(report,null,2));
const check=(pass,name,detail)=>{report.checks.push({name,pass:!!pass,...(detail===undefined?{}:{detail})});save();console.log((pass?'PASS ':'FAIL ')+name);return !!pass;};
const requireCheck=(pass,name,detail)=>{if(!check(pass,name,detail))throw Error('check_failed');};
async function until(fn,name,timeout=60000){const end=Date.now()+timeout;while(Date.now()<end&&!expired){if(await fn())return;await sleep(100);}report.timeout=name;throw Error('condition_timeout');}
async function read(source){let timer;try{const value=await Promise.race([win.webContents.executeJavaScript(`(async()=>{try{return {value:await (${source})};}catch(e){return {failure:{name:e?.name||'Error',code:['missing_target','target_hidden','missing_project_target','project_target_hidden'].includes(e?.message)?e.message:'renderer_evaluation_failed'}};}})()`,true),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('renderer_read_deadline')),20000);timer.unref();})]);if(value?.failure){report.evalErrors=(report.evalErrors||[]).concat({stage,...value.failure});save();throw Error(value.failure.code);}return value.value;}finally{clearTimeout(timer);}}
async function recordFact(){return read(`(async()=>{const {runtimeStore}=await import('./runtime-state.js');const id=document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId;const r=runtimeStore.get(id);return r?{conversationId:id,needsNativeHistory:r.needsNativeHistory,cursor:r.cursor,revision:r.item.revision,branchEpoch:r.item.execution?.branchEpoch,settled:r.settled,approvals:r.approvals.length,lifecycle:r.item.lifecycle,activity:r.item.activity,hasOwner:!!r.owner}:null;})()`);}
async function traceHistory(){
 report.historyTrace=[];report.uploadTrace=[];const pending=new Map();const uploads=new Map();await win.webContents.debugger.sendCommand('Network.enable');
 win.webContents.debugger.on('message',async(_event,method,p)=>{try{
  const pathname=(()=>{try{return new URL(p.request.url).pathname;}catch{return '';}})();
  if(method==='Network.requestWillBeSent'&&['/api/upload','/api/upload/rehydrate','/api/upload/content'].includes(pathname)){
   /* P0 诊断：附件上传的服务端耗时（含会话守卫的工作区解析循环）。
    * 只记录时序与结果码，不记录文件名或内容。 */
   uploads.set(p.requestId,{at:Date.now(),route:pathname});
  }else if(method==='Network.responseReceived'&&uploads.has(p.requestId)){
   uploads.get(p.requestId).httpStatus=p.response.status;
  }else if(method==='Network.loadingFinished'&&uploads.has(p.requestId)){
   const u=uploads.get(p.requestId);uploads.delete(p.requestId);u.finishedAt=Date.now();u.durationMs=u.finishedAt-u.at;
   if(u.route!=='/api/upload/content'){
    try{const raw=await win.webContents.debugger.sendCommand('Network.getResponseBody',{requestId:p.requestId});const b=JSON.parse(raw.base64Encoded?Buffer.from(raw.body,'base64').toString():raw.body);u.ok=b.ok===true;u.code=typeof b.code==='string'?b.code:null;u.kind=typeof b.kind==='string'?b.kind:null;}catch(e){u.readError=e.name;}
   }
   report.uploadTrace.push(u);save();
  }else if(method==='Network.loadingFailed'&&uploads.has(p.requestId)){
   const u=uploads.get(p.requestId);uploads.delete(p.requestId);u.finishedAt=Date.now();u.durationMs=u.finishedAt-u.at;u.failed=p.errorText||'loading_failed';report.uploadTrace.push(u);save();
  }else if(method==='Network.requestWillBeSent'&&pathname==='/api/runtime-sessions'&&p.request.method==='POST'){
   let b;try{b=JSON.parse(p.request.postData||'{}');}catch{return;}
   if(!['events','execution-history','read','resume','branch'].includes(b.action))return;
   const fact={at:Date.now(),action:b.action,command:b.command?.type||null,requestCursor:b.cursor??null,before:await recordFact()};pending.set(p.requestId,fact);report.historyTrace.push(fact);
  }else if(method==='Network.loadingFinished'&&pending.has(p.requestId)){
   const fact=pending.get(p.requestId);pending.delete(p.requestId);const raw=await win.webContents.debugger.sendCommand('Network.getResponseBody',{requestId:p.requestId});const b=JSON.parse(raw.base64Encoded?Buffer.from(raw.body,'base64').toString():raw.body);
   fact.response={ok:b.ok===true,code:typeof b.code==='string'?b.code:null,cursor:b.cursor??null,branchEpoch:b.item?.execution?.branchEpoch??b.execution?.branchEpoch??null,revision:b.item?.revision??null,lifecycle:b.item?.lifecycle??null,activity:b.item?.activity??null,keys:Object.keys(b),messageTypes:Array.isArray(b.data?.messages)?[...new Set(b.data.messages.map(m=>m.role))]:null};fact.after=await recordFact();save();
  }
 }catch(e){report.traceError=e.name;}});
}
async function api(body,route='/api/runtime-sessions',headers={}){
 const options=body?{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body)}:{headers};
 return read(`(async()=>{const r=await fetch(${JSON.stringify(route)},${JSON.stringify(options)});return r.json();})()`);
}
async function clickAt(source){const p=await read(source);for(const type of ['mousePressed','mouseReleased'])await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent',{type,...p,button:'left',clickCount:1});}
async function click(selector){await until(()=>visible(selector),'click_target_visible',10000);await clickAt(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('missing_target');e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect();if(r.width<1||r.height<1)throw Error('target_hidden');return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);}
async function clickText(selector,text){
 const target=`[...document.querySelectorAll(${JSON.stringify(selector)})].find(el=>el.getClientRects().length&&el.textContent.trim()===${JSON.stringify(text)})`;
 await until(()=>read(`Boolean(${target})`),'labeled_control_visible',10000);
 await clickAt(`(()=>{const e=${target};e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
}
async function clickProject(cwd,selector){await clickAt(`(()=>{const p=[...document.querySelectorAll('.project')].find(e=>e.dataset.projectPath===${JSON.stringify(cwd)});const e=p?.querySelector(${JSON.stringify(selector)});if(!e)throw Error('missing_project_target');e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect();if(r.width<1||r.height<1)throw Error('project_target_hidden');return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);}
function key(keyCode,modifiers=[]){for(const type of ['keyDown','keyUp'])win.webContents.sendInputEvent({type,keyCode,modifiers});}
const input='#runtimeView .rtc-composer textarea',send='#runtimeView .rtc-send',row=id=>'.pj-sess[data-conversation-id='+JSON.stringify(id)+']';
async function visible(s){return read(`!!document.querySelector(${JSON.stringify(s)})?.getClientRects().length`);}
async function typeText(s,text){stage='type-wait-input';await until(()=>visible(s),'input_visible');stage='type-click-input';await click(s);stage='type-select-all';key('A',['control']);await sleep(50);stage='type-insert-text';await win.webContents.debugger.sendCommand('Input.insertText',{text});}
async function sendText(text){await typeText(input,text);await until(()=>visible(send+':enabled'),'send_enabled');await click(send);}
const sessionSelected = id => read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId===${JSON.stringify(id)}`);
async function focus(id) {
 const sel = row(id) + ' .pj-sess-primary';
 if (!await visible(sel)) {
  const item = (await api()).items.find(x => x.conversationId === id);
  const collapsed = await read(`(()=>{const p=[...document.querySelectorAll('.project')].find(e=>e.dataset.projectPath===${JSON.stringify(item.workspace.cwd)});return p?.querySelector('.pj-select[aria-expanded="false"]')!=null;})()`);
  if (collapsed) await clickProject(item.workspace.cwd, '.pj-select[aria-expanded="false"]');
 }
 stage = 'sidebar-row';
 await until(() => visible(sel), 'sidebar_row');
 // A newly registered row can be visible while the old rows are still sliding
 // over it. Never type into a conversation selected by a stale hit point.
 const selector = JSON.stringify(sel);
 let misses = 0;
 await until(async () => {
  const ready = await read(`(async()=>{
   const row=document.querySelector(${selector});
   if(!row)return false;
   row.scrollIntoView({block:'nearest',inline:'nearest'});
   const box=row.getBoundingClientRect();
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   const now=row.getBoundingClientRect();
   return row.isConnected && Math.abs(now.y-box.y)<.5 && Math.abs(now.x-box.x)<.5
    && row.contains(document.elementFromPoint(now.x+now.width/2,now.y+now.height/2));
  })()`);
  if (!ready) misses++;
  return ready;
 }, 'sidebar_row_stable');
 if (misses) report.facts.unstableRowSamples = (report.facts.unstableRowSamples || 0) + misses;
 stage = 'select-sidebar-row';
 await click(sel);
 await until(() => sessionSelected(id), 'selected');
}
async function ready(id,old){let item;await until(async()=>{item=(await api()).items.find(x=>x.conversationId===id);return item?.lifecycle==='ready'&&!!item.owner?.sessionId&&(!old||item.owner.runtimeId!==old.runtimeId);},'owner_ready');return item.owner;}
async function state(owner){return api({action:'read',owner,command:{type:'get_state'}});}
async function newOrdinary(cwd) {
 stage = 'new-session';
 const before = new Set((await api()).items.map(x => x.conversationId));
 if (cwd) await clickProject(cwd, '.pj-header-action');
 else await click('#navNew');
 let item;
 await until(async () => {
  if (await visible('#confirmLayer:not([hidden])')) throw Error('unexpected_quota_confirmation');
  item = (await api()).items.find(x => !before.has(x.conversationId) && x.kind === 'project');
  return !!item;
 }, 'new_session');
 // Let the production draft action complete its own selection before testing
 // another explicit sidebar click. Registration can precede presentation.
 stage = 'new-session-selected';
 await until(() => sessionSelected(item.conversationId), 'new_session_selected');
 await focus(item.conversationId);
 return item;
}
async function menu(id,label){stage='menu-click-'+label;await click(row(id)+' .pj-sess-menu-trigger');let s;stage='menu-find-'+label;await until(async()=>{s=await read(`(()=>{const m=document.querySelector('#actionMenu[role="menu"]');if(!m?.getClientRects().length)return null;const i=[...m.querySelectorAll('button')].findIndex(b=>b.querySelector('.action-menu-label')?.textContent===${JSON.stringify(label)}&&!b.disabled);return i<0?null:'#actionMenu button:nth-of-type('+(i+1)+')';})()`);return !!s;},'menu_item');stage='menu-select-'+label;await click(s);}
async function shot(name,w=1320,h=820,theme='dark',{preserveWindow=false}={}){
 if(!preserveWindow)win.setContentSize(w,h);await read(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);await sleep(200);
 const metrics=await read(`({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,theme:document.documentElement.dataset.theme,scrollWidth:document.documentElement.scrollWidth})`),file=path.join(out,name+'.png');
 fs.writeFileSync(file,(await win.webContents.capturePage()).toPNG());report.shots.push({file,metrics});check(metrics.scrollWidth<=metrics.width+1,name+' no horizontal page overflow',metrics);save();
}
async function observer(){await read(`(()=>{window.__unifiedEvents=[];window.__unifiedOnline=false;window.__unifiedStream=new EventSource('/api/events');__unifiedStream.onopen=()=>{__unifiedOnline=true;};__unifiedStream.onmessage=m=>{let f;try{f=JSON.parse(m.data);}catch{return;}const e=f.type==='runtime_event'?f.event:f;const known=['agent_start','agent_end','agent_settled','tool_execution_start','tool_execution_end','runtime_state','runtime_closed'];if(known.includes(e?.type)||known.includes(f.type))__unifiedEvents.push({seq:f._seq,type:e.type,kind:f.type,owner:f.owner||null,tool:e.toolName||null,isError:e.isError===true,at:Date.now()});};})()`);await until(()=>read('window.__unifiedOnline===true'),'observer_open');}
async function appReady(){
 stage='production-app-ready';await until(async()=>{try{return (await api()).ok&&await visible('#navNew')&&await visible(input);}catch{return false;}},'production_app_ready');
 const status=await api(null,'/api/status'),snapshot=await api();report.facts.initial={bridgeState:status.bridgeState,hasProject:status.hasProject,piRunning:status.piRunning,totalCount:snapshot.totalCount,liveCount:snapshot.liveCount};
 requireCheck(await read('window.piGuiDesktop?.isDesktop===true'),'production preload is active');
 requireCheck(snapshot.ok&&snapshot.items.every(x=>x.kind==='project'),'production ordinary runtime API responds');
 const prefs=win.webContents.getLastWebPreferences(),diagnostic=process.env.UNIFIED_SANDBOX!=='normal';
 requireCheck(app.commandLine.hasSwitch('no-sandbox')===diagnostic&&prefs.contextIsolation&&!prefs.nodeIntegration&&(diagnostic||prefs.sandbox),'sandbox mode matches the explicit launch choice',{diagnostic,contextIsolation:prefs.contextIsolation,nodeIntegration:prefs.nodeIntegration,sandbox:prefs.sandbox});
}
async function preflight(){
 await appReady();stage='preflight-seeded-history';const seed=JSON.parse(fs.readFileSync(path.join(world,'seed.json')));await until(()=>read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('SEEDED_NATIVE_HISTORY_ONLY')`),'automatic_native_history');
 const selected=await awaitSelected(),item=(await api()).items.find(x=>x.conversationId===selected);
 requireCheck(item?.lifecycle==='dormant'&&!item.owner&&(await api()).liveCount===0,'registered PI_CWD auto-opens native history without starting an ordinary writer');
 stage='preflight-first-send';await sendText('UNIFIED_ONCE_PREFLIGHT');const owner=await ready(item.conversationId);await until(()=>read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('PREFLIGHT_DONE')`),'real_pi_fixture_roundtrip');
 requireCheck((await state(owner)).data?.model?.provider==='unified-local-fixture','real installed Pi roundtrip uses only the explicit local fixture provider');
 requireCheck(owner.sessionId===seed.sessionId&&(await api()).items.filter(x=>x.owner?.sessionId===seed.sessionId).length===1,'first send resumes the seeded native session with exactly one ordinary owner');
 stage='preflight-context-stats';
 const stats=await api({action:'read',owner,command:{type:'get_session_stats'}});
 const context=stats.data?.contextUsage;
 requireCheck(stats.ok&&context?.tokens>0&&context.contextWindow===128000,'native session reports its context usage',context);
 await click('#btnMore');await click('#btnStats');
 await until(()=>visible('#modal .stat-rows'),'scoped_stats_visible');
 const rendered=await read(`(async()=>{const {fmt}=await import('./util.js');const row=[...document.querySelectorAll('#modal .stat-rows > div')].find(el=>el.firstChild.textContent==='上下文占用');return row?.lastChild.textContent===fmt(${context.tokens})+' / '+fmt(${context.contextWindow});})()`);
 requireCheck(rendered,'stats panel uses the selected Runtime native context usage');
 await click('#modal .modal-actions button');
 report.facts.preflightOwner=owner;await shot('preflight-production-entry');
}
// The selected DOM identity is authoritative; no injected state changes.
async function awaitSelected(){return read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId`);}
async function control(route){return new Promise((resolve,reject)=>{const u=new URL(route,process.env.UNIFIED_MODEL_ORIGIN);const req=require('node:http').request(u,{method:route.includes('/release/')?'POST':'GET'},res=>{let b='';res.on('data',c=>b+=c);res.on('end',()=>{try{resolve(JSON.parse(b));}catch(e){reject(e);}});});req.on('error',reject);req.end();});}
async function hasOutput(text){return read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes(${JSON.stringify(text)})===true`);}
async function openTree(){
 if(!await visible('#rightPane:not([hidden])'))await click('#btnWorkPanel');
 if(!await visible('.tree-surface')){await click('#workPanelNew');await clickText('button','分支树');}
 await until(()=>visible('.tree-surface .tree-node'),'native_branch_tree');
}
const attachmentTray='#runtimeView .rtc-attachment-tray';
async function trayItems(){
 return read(`[...document.querySelectorAll(${JSON.stringify(attachmentTray+' .att')})].map(el=>({name:el.querySelector('.att-name')?.textContent,type:el.dataset.fileType,state:el.dataset.state}))`);
}
async function dropAttachments(names){
 const cdp=win.webContents.debugger;
 await until(()=>visible(input),'attachment_drop_target');
 const point=await read(`(()=>{const e=document.querySelector(${JSON.stringify(input)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
 const data={items:[],files:names.map(name=>path.join(world,name)),dragOperationsMask:1};
 const at=Date.now(),samples=[];
 const attempt={at,count:names.length,samples};(report.facts.attachmentDrops||=[]).push(attempt);
 for(const type of ['dragEnter','dragOver','drop'])await cdp.sendCommand('Input.dispatchDragEvent',{type,...point,data});
 await until(async()=>{
  const items=await trayItems(),ms=Date.now()-at;
  if(!samples.length||ms-samples.at(-1).ms>=1000){samples.push({ms,states:items.map(item=>item.state)});save();}
  return items.length===names.length&&names.every(name=>items.some(item=>item.name===name&&['ready','reference'].includes(item.state)));
 },names.length===1?'image_attachment_ready':'attachment_draft_ready',names.length===1?20000:90000);
 attempt.readyMs=Date.now()-at;
}
function imageFact(bytes,mimeType){return {bytes:bytes.length,mimeType,sha256:createHash('sha256').update(bytes).digest('hex')};}
function observedPiTurn(owner,marker){
 const dir=path.join(world,'agent/sessions');
 const candidates=fs.readdirSync(dir,{recursive:true,withFileTypes:true})
  .filter(file=>file.isFile()&&file.name.endsWith('_'+owner.sessionId+'.jsonl'));
 if(candidates.length!==1)return null;
 const file=candidates[0],lines=fs.readFileSync(path.join(file.parentPath,file.name),'utf8').trimEnd().split('\n');
 let header;try{header=JSON.parse(lines[0]);}catch{return null;}
 if(header.type!=='session'||header.id!==owner.sessionId)return null;
 const matching=lines.slice(1).flatMap(line=>{
  if(!line.includes(marker))return [];
  let row;try{row=JSON.parse(line);}catch{return [];}
  const content=row?.message?.content;
  if(row.type!=='message'||row.message.role!=='user'||!Array.isArray(content))return [];
  const message=content.filter(part=>part.type==='text').map(part=>part.text).join('\n');
  if(!message.startsWith(marker))return [];
  const images=content.filter(part=>part.type==='image').map(part=>imageFact(Buffer.from(part.data,'base64'),part.mimeType));
  return [{message,images}];
 });
 return matching.length?matching:null;
}
async function verifyNativeImage(label,owner,expected,documentMarkers=[]){
 const marker='UNIFIED_ONCE_'+label;
 await until(()=>hasOutput(label+'_DONE'),'attachment_answer');
 const requests=(await control('/control/status')).requests.filter(request=>request.label===label);
 requireCheck(requests.length===1&&requests[0].finishedAt&&!requests[0].aborted&&requests[0].images===1&&isDeepStrictEqual(requests[0].imageFacts,[expected]),
  'real Pi submits one native image with the original bytes to the loopback model',{expected,wire:requests.map(request=>request.imageFacts)});
 let native;
 await until(()=>{native=observedPiTurn(owner,marker);return native!==null;},'pi_jsonl_attachment_turn');
 requireCheck(native.length===1&&isDeepStrictEqual(native[0].images,[expected])&&documentMarkers.every(text=>native[0].message.includes(text)),
  'native Pi session records exactly one matching user turn and preserves attachment contents',
  {nativeTurns:native.length,images:native.map(turn=>turn.images),documentMarkers:documentMarkers.length});
}
async function nativeImageAttachment(owner){
 stage='native-image-attachment';
 await until(async()=>(await ordinary(owner.conversationId))?.activity==='idle','before_attachment_idle');
 const name='recovery-attachment.png',file=path.join(world,name);
 const size=nativeImage.createFromPath(file).getSize();
 requireCheck(size.width===1&&size.height===1,'original native-image fixture decodes as a 1×1 PNG',size);
 await dropAttachments([name]);
 await sendText('UNIFIED_ONCE_ATTACHMENT');stage='native-image-attachment';
 await verifyNativeImage('ATTACHMENT',owner,imageFact(fs.readFileSync(file),'image/png'));
}
async function ordinary(id){return (await api()).items.find(x=>x.conversationId===id);}
async function rename(id,title){stage='rename-open-menu';await menu(id,'重命名');stage='rename-type-title';await typeText(row(id)+' .pj-sess-input',title);stage='rename-commit-title';key('Enter');await until(()=>read(`document.querySelector(${JSON.stringify(row(id)+' .pj-sess-title')})?.textContent===${JSON.stringify(title)}`),'renamed');report.facts.renameTrace||=[];report.facts.renameTrace.push({id,titleLength:title.length,confirmed:true});save();}
async function consistency(item,label,draft){
 await focus(item.conversationId);let fact;
 const ok=await (async()=>{const end=Date.now()+15000;while(Date.now()<end){fact=await read(`(()=>{const root=document.querySelector('#runtimeView .runtime-conversation');const r=document.querySelector(${JSON.stringify(row(item.conversationId))});return {selected:root?.dataset.conversationId,rowSelected:r?.classList.contains('on'),title:document.querySelector('#title')?.textContent,rowTitle:r?.querySelector('.pj-sess-title')?.textContent,output:document.querySelector('#runtimeView .rtc-output')?.textContent,draft:root?.querySelector('textarea')?.value};})()`);if(fact.selected===item.conversationId&&fact.rowSelected&&fact.title===fact.rowTitle&&fact.output?.includes(label+'_STREAM')&&fact.draft===draft)return true;await sleep(100);}return false;})();
 (report.facts.switchFacts||=[]).push({label,ok,...fact,output:fact?.output?.slice(-100)});return ok;
}
async function layoutMenu(name,w,h,theme,id){
 win.setContentSize(w,h);await read(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);await focus(id);await click(row(id)+' .pj-sess-menu-trigger');
 await until(()=>visible('#actionMenu[role="menu"]'),'menu_visible');
 const m=await read(`(()=>{const m=document.querySelector('#actionMenu');const r=m.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:innerWidth,height:innerHeight,focusInside:m.contains(document.activeElement),role:m.getAttribute('role')};})()`);
 requireCheck(m.left>=-1&&m.top>=-1&&m.right<=m.width+1&&m.bottom<=m.height+1&&m.focusInside,name+' menu remains within viewport and receives keyboard focus',m);
 key('ArrowDown');await sleep(80);requireCheck(await read('document.querySelector("#actionMenu").contains(document.activeElement)'),name+' ArrowDown keeps focus in menu');
 await shot(name,w,h,theme);key('Escape');await until(()=>read('!document.querySelector("#actionMenu")?.getClientRects().length'),'menu_dismissed');
 requireCheck(await read(`document.activeElement===document.querySelector(${JSON.stringify(row(id)+' .pj-sess-menu-trigger')})`),name+' Escape returns focus to its session trigger');
}
async function soakSessions(sessions) {
 const samples=[];report.facts.soak=samples;
 const started=Date.now();
 async function sample() {
  const snapshot=await api(),requests=(await control('/control/status')).requests;
  const holding=requests.filter(row=>row.kind==='HOLD'&&'ABCDEFG'.includes(row.label)&&!row.finishedAt);
  const owners=Object.values(sessions).every(session=>snapshot.items.some(item=>item.conversationId===session.conversationId
    &&item.owner?.runtimeId===session.owner.runtimeId&&item.activity==='running'));
  const page=await read('({errors:window.__unifiedErrors.length,rows:document.querySelectorAll(".pj-sess[data-conversation-id]").length})');
  samples.push({ms:Date.now()-started,holding:holding.length,owners,errors:page.errors,rows:page.rows,
    privateKb:app.getAppMetrics().reduce((sum,entry)=>sum+(entry.memory?.privateBytes||0),0)});
  save();
  return holding.length===7&&owners&&page.errors===0;
 }
 let stable=await sample();
 while(stable&&Date.now()-started<soakMs){
  await sleep(Math.min(60000,soakMs-(Date.now()-started)));
  stable=await sample();
 }
 requireCheck(stable&&Date.now()-started>=soakMs,'seven packaged Pi streams keep their owners throughout the ten-minute soak',{samples:samples.length,durationMs:Date.now()-started});
}
async function historyPages(){
 await appReady();
 stage='history-pages';
 await until(()=>hasOutput('History response 130'),'recent_history');
 const seed=await awaitSelected();
 await ready(seed);
 await until(async()=>(await ordinary(seed))?.activity==='idle','seed_loaded');
 await click('#navNew');
 await until(async()=>{const id=await awaitSelected();return id&&id!==seed&&await visible(input+':enabled');},'selected_draft',12000);
 const draft=await ordinary(await awaitSelected());
 await typeText(input,'UNSENT_HISTORY_DRAFT');
 await until(()=>read('document.querySelector('+JSON.stringify(input)+').value==="UNSENT_HISTORY_DRAFT"'),'draft_typed',8000);
 await click('#navSearch');
 await until(()=>read(`(()=>{const e=document.querySelector('#projectSidebar .pj-search-input'),b=e?.getBoundingClientRect();
   return b?.height>0&&!e.closest('[inert]')&&document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===e})()`),'search_interactive');
 await click('#projectSidebar .pj-search-input');
 await until(()=>read("document.activeElement.matches('.pj-search-input')"),'search_focus');
 await win.webContents.debugger.sendCommand('Input.insertText',{text:'Seeded synthetic prior conversation'});
 await until(()=>visible('#projectSidebar .pj-sr-hit[data-match-type="user"]'),'user_hit',12000);
 const history=await api(null,'/api/runtime-sessions?conversationId='+encodeURIComponent(seed));
 requireCheck(history.ok&&history.messages.length===262&&history.messages[0].userIndex===0
   &&history.execution?.truncated&&history.execution.timeline.length===240&&history.execution.timeline[0].userIndex===11,
   'native search hit is retained outside the execution window');
 await click('#projectSidebar .pj-sr-hit[data-match-type="user"]');
 const page=key=>'#runtimeView [data-history-page="'+key+'"]';
 stage='search-history-pages';
 await until(()=>visible(page('next')),'retained_page',15000);
 const count=()=>read("document.querySelectorAll('#runtimeView .rtc-history-message').length");
 requireCheck(await count()===20&&await hasOutput('Seeded synthetic prior conversation'),'early hit opens its twenty-message page');
 await shot('history-page-first',700,600,'light');
 await click(page('next'));
 requireCheck(await count()===20&&await hasOutput('History question 11')&&await read("document.activeElement.dataset.historyPage==='next'"),
   'next page preserves navigation focus at narrow width');
 await click(page('prev'));
 requireCheck(await hasOutput('Seeded synthetic prior conversation'),'previous page restores the original question');
 await click(page('recent'));await until(()=>hasOutput('History response 130'),'latest_turn');
 requireCheck(!(await visible(page('next')))&&await read("document.activeElement.classList.contains('rtc-output')"),'return to timeline clears pagination and focuses the log');
 await shot('history-recent');
 if(await visible('#projectSidebar .pj-search-input'))await click('#navSearch');
 await focus(draft.conversationId);
 requireCheck(await read('document.querySelector('+JSON.stringify(input)+').value')==='UNSENT_HISTORY_DRAFT','history navigation retains the unsent peer draft');
 requireCheck(!(await control('/control/status')).requests.length,'history paging never sends a model request');
}
async function exercise(){
 await appReady();stage='seven-live-sessions';const sessions={};
 for(const [i,label] of [...'ABCDEFG'].entries()){
  const item=await newOrdinary(i===0?null:projects[i%2]);await sendText('UNIFIED_HOLD_'+label);const owner=await ready(item.conversationId);await until(()=>hasOutput(label+'_STREAM'),'stream_started_'+label);
  sessions[label]={...item,owner,label};await typeText(input,'DRAFT_'+label+'_独立草稿');
 }
 const all=Object.values(sessions),snap=await api();report.facts.seven=snap.items.filter(x=>all.some(s=>s.conversationId===x.conversationId)).map(x=>({conversationId:x.conversationId,workspace:x.workspace,owner:x.owner,lifecycle:x.lifecycle,activity:x.activity}));
 requireCheck(all.length===7&&new Set(all.map(x=>x.owner.runtimeId)).size===7&&new Set(all.map(x=>x.owner.sessionId)).size===7,'seven independent ordinary runtime and native session identities');
 const held=(await control('/control/status')).requests.filter(x=>x.kind==='HOLD'&&'ABCDEFG'.includes(x.label)&&!x.finishedAt);
 // The restored selection can already have an idle writer (sessions.md §18).
 // Count the seven distinct streams and account for every extra owner by identity.
 const seed=JSON.parse(fs.readFileSync(path.join(world,'seed.json')));
 const extra=snap.items.filter(x=>x.owner&&!all.some(s=>s.conversationId===x.conversationId));
 requireCheck(held.length===7&&all.every(x=>held.some(r=>r.label===x.label))&&snap.liveCount===7+extra.length
   &&extra.length<=1&&extra.every(x=>x.owner.sessionId===seed.sessionId&&x.activity==='idle'),
   'seven real Pi streams overlap without quota confirmation',{held:held.length,liveCount:snap.liveCount,totalCount:snap.totalCount,restored:extra.length});
 requireCheck(all.every((x,i)=>path.resolve(x.workspace.cwd).toLowerCase()===path.resolve(projects[i%2]).toLowerCase()),'global and per-project create entries preserve their own project cwd');
 const selections=await Promise.all(all.map(async entry=>(await state(entry.owner)).data));
 requireCheck(selections.every((value,i)=>i%2===0?value?.model?.provider==='unified-local-fixture'&&value.thinkingLevel==='off'
   :value?.model?.provider==='unified-local-fixture-alt'&&value?.model?.id==='fixture-alt'&&value.thinkingLevel==='medium'),
   'each project starts its own provider, model and thinking preferences');
 if(soakMs){stage='soak-seven-live-sessions';await soakSessions(sessions);}
 stage='switching-and-drafts';let switches=0;for(const label of 'ABGCFEDGABGCDABG')if(await consistency(sessions[label],label,'DRAFT_'+label+'_独立草稿'))switches++;report.facts.switches={attempted:16,consistent:switches};requireCheck(switches===16,'sixteen trusted sidebar switches keep row title message input identity consistent',report.facts.switches);
 await focus(sessions.A.conversationId);const before=await read(`(async()=>{const {runtimeStore}=await import('./runtime-state.js');return runtimeStore.get(${JSON.stringify(sessions.B.conversationId)}).cursor;})()`);await sleep(2300);const after=await read(`(async()=>{const {runtimeStore}=await import('./runtime-state.js');return runtimeStore.get(${JSON.stringify(sessions.B.conversationId)}).cursor;})()`);
 requireCheck(after>before&&await awaitSelected()===sessions.A.conversationId,'background streaming advances its own store without stealing selected session',{before,after});
 stage = 'background-completion';
 await control('/control/release/D');
 await until(async () => !(await control('/control/status')).requests.some(x => x.label === 'D' && !x.finishedAt), 'background_completion');
 // HTTP EOF precedes native settlement and the sidebar's unread transition.
 // Check that A still owns the screen after D has actually settled in the UI.
 await until(() => read(`(async()=>{
  const {runtimeStore}=await import('./runtime-state.js');
  const record=runtimeStore.get(${JSON.stringify(sessions.D.conversationId)});
  return record?.settled === true && record.item.activity === 'idle'
   && record.owner?.runtimeId === ${JSON.stringify(sessions.D.owner.runtimeId)};
 })()`), 'background_settled');
 requireCheck(await awaitSelected() === sessions.A.conversationId, 'background completion does not steal focus');
 await focus(sessions.D.conversationId);
 stage = 'background-completed-body';
 await until(() => hasOutput('D_DONE'), 'background_completed_body');
 requireCheck(await hasOutput('D_DONE'), 'background completed assistant body is available on return');
 stage='clone-idle-source-with-live-peers';
 await until(async()=>(await ordinary(sessions.D.conversationId))?.activity==='idle','source_idle');
 await openTree();await clickText('.tree-surface button','复制当前分支');
 await until(async()=>await awaitSelected()!==sessions.D.conversationId,'clone_selected');
 const clone=await ordinary(await awaitSelected());
 requireCheck(clone?.nativeSessionId&&clone.nativeSessionId!==sessions.D.owner.sessionId,'clone has a distinct native conversation');
 await until(()=>hasOutput('D_DONE'),'cloned_history');
 const sourceAfterClone=await ready(sessions.D.conversationId,sessions.D.owner);
 const cloneResume=await api({action:'resume',conversationId:clone.conversationId});
 const cloneOwner=await ready(clone.conversationId);
 requireCheck(cloneResume.ok&&cloneOwner.runtimeId!==sourceAfterClone.runtimeId&&sourceAfterClone.sessionId===sessions.D.owner.sessionId
   &&(await ordinary(sessions.E.conversationId)).owner.runtimeId===sessions.E.owner.runtimeId,'source and clone have independent owners while peer E keeps streaming');
 sessions.D.owner=sourceAfterClone;
 await focus(sessions.D.conversationId);await openTree();
 stage='fork-at-first-user-with-live-peers';
 await click('.tree-surface .tree-node:not(.static)');
 await until(async()=>await awaitSelected()!==sessions.D.conversationId,'fork_selected');
 const fork=await ordinary(await awaitSelected());
 requireCheck(fork?.nativeSessionId&&fork.nativeSessionId!==cloneOwner.sessionId&&fork.nativeSessionId!==sessions.D.owner.sessionId,'fork has a distinct native conversation even before history is written');
 await sendText('UNIFIED_ONCE_FORK');const forkOwner=await ready(fork.conversationId);
 await until(()=>hasOutput('FORK_DONE'),'fork_first_prompt');
 requireCheck(forkOwner.sessionId===fork.nativeSessionId&&!await hasOutput('D_DONE'),'first fork prompt retains its native identity and excludes the selected old turn');
 sessions.D.owner=await ready(sessions.D.conversationId,sessions.D.owner);
 stage='planner-scoped-ui';
 await focus(sessions.B.conversationId);
 if(!await visible('#navPlanner'))await click('#navGlobalMore');
 await click('#navPlanner');
 await clickText('.planner button','新建空计划');
 const plannerHeader=id=>({'X-Pi-Gui-Planner-Conversation':id});
 let plan;
 await until(async()=>{
  const scoped=await api(null,'/api/plans',plannerHeader(sessions.B.conversationId));
  plan=scoped.plans?.find(row=>row.title==='手工计划');
  return !!plan;
 },'project_B_plan_is_stored');
 const [unrelated,detail,relations]=await Promise.all([
  api(null,'/api/plans/'+plan.id,plannerHeader(sessions.A.conversationId)),
  api(null,'/api/plans/'+plan.id,plannerHeader(sessions.B.conversationId)),
  api(null,'/api/plans/relations?sessionId='+sessions.A.owner.sessionId,plannerHeader(sessions.B.conversationId)),
 ]);
 requireCheck(detail.ok&&!unrelated.ok&&relations.code==='stale_session','Planner creation and lookup stay in selected B while cross-owner relations are refused');
 requireCheck((await control('/control/status')).requests.some(x=>x.label==='E'&&!x.finishedAt),'Planner navigation leaves ordinary peers running');
 if(await visible('#settingsReturn'))await click('#settingsReturn');
 await focus(sessions.B.conversationId);
 stage='long-title-focus-A';await focus(sessions.A.conversationId);stage='long-title-rename-A';const cn='跨项目并发会话的超长中文标题用于验证省略与菜单边界不串会话也不挤压输入区域';await rename(sessions.A.conversationId,cn);stage='long-title-focus-B';await focus(sessions.B.conversationId);stage='long-title-rename-B';const en='Long English session title for independent background ownership and menu bounds';await rename(sessions.B.conversationId,en);
 stage='layout-matrix';for(const [w,h,theme] of [[1320,820,'dark'],[1320,820,'light'],[700,600,'dark'],[700,600,'light']])await layoutMenu('matrix-'+w+'x'+h+'-'+theme,w,h,theme,sessions[theme==='dark'?'A':'B'].conversationId);
 win.setContentSize(1320,820);await focus(sessions.A.conversationId);stage='stop-isolation';await click('#runtimeView .rtc-stop');await until(async()=>!(await control('/control/status')).requests.some(x=>x.label==='A'&&!x.finishedAt),'A_aborted');await until(async()=>(await ordinary(sessions.A.conversationId))?.activity==='idle','A_idle');requireCheck((await ordinary(sessions.B.conversationId)).owner.runtimeId===sessions.B.owner.runtimeId&&(await control('/control/status')).requests.some(x=>x.label==='B'&&!x.finishedAt),'Stop A leaves B streaming with unchanged owner');
 stage='restart-isolation';await focus(sessions.B.conversationId);await menu(sessions.B.conversationId,'重启会话');const ownerB=await ready(sessions.B.conversationId,sessions.B.owner);requireCheck(ownerB.sessionId===sessions.B.owner.sessionId&&ownerB.runtimeId!==sessions.B.owner.runtimeId&&(await ordinary(sessions.A.conversationId)).owner.runtimeId===sessions.A.owner.runtimeId,'Restart B rotates only B runtime while retaining its native identity');
 const stale=await api({action:'events',owner:sessions.B.owner,cursor:0});requireCheck(!stale.ok&&stale.code==='stale_runtime','retired B owner cannot read replacement runtime events',{ok:stale.ok,code:stale.code});sessions.B.owner=ownerB;
 const setThinking=await api({action:'command',owner:ownerB,command:{type:'set_thinking_level',level:'high'}});
 await until(async()=>(await state(ownerB)).data?.thinkingLevel==='high','explicit_thinking_applied');
 await menu(sessions.B.conversationId,'重启会话');
 const explicitOwner=await ready(sessions.B.conversationId,ownerB);
 requireCheck(setThinking.ok&&(await state(explicitOwner)).data?.thinkingLevel==='high'
   &&(await state(sessions.E.owner)).data?.thinkingLevel==='off','restart respects the existing explicit thinking setting and leaves a different project unchanged');
 sessions.B.owner=explicitOwner;
 stage='close-isolation';await menu(sessions.C.conversationId,'关闭会话');await until(async()=>{const x=await ordinary(sessions.C.conversationId);return !x.owner&&x.lifecycle==='dormant';},'C_closed');requireCheck((await ordinary(sessions.B.conversationId)).owner.runtimeId===explicitOwner.runtimeId&&(await control('/control/status')).requests.some(x=>x.label==='E'&&!x.finishedAt),'Close C preserves B identity and E stream');
 stage='native-write-read';await focus(sessions.D.conversationId);await sendText('UNIFIED_TOOLS_TOOLS');await until(()=>hasOutput('TOOLS_DONE'),'native_tools_complete');const bytes=fs.readFileSync(path.join(sessions.D.workspace.cwd,'native-TOOLS.txt'));requireCheck(bytes.toString()==='TOOLS_NATIVE_WRITE','real Pi native write creates exact TEMP bytes',{bytes:bytes.length,sha256:require('node:crypto').createHash('sha256').update(bytes).digest('hex')});const ev=await read('window.__unifiedEvents');requireCheck(['write','read'].every(tool=>ev.some(x=>x.owner?.conversationId===sessions.D.conversationId&&x.type==='tool_execution_end'&&x.tool===tool&&!x.isError)),'real Pi native write and subsequent native read both finish without tool errors');
 await nativeImageAttachment(sessions.D.owner);
 stage='two-native-parent-sessions';for(const [label,child] of [['A','UA'],['B','UB']]){await focus(sessions[label].conversationId);await sendText('UNIFIED_SUBAGENT_'+child);await until(()=>hasOutput(child+'_DONE'),'parent_spawn_complete_'+label);}
 const query=id=>api({parent:{kind:'runtime',conversationId:id},limit:100},'/api/subagents/query');let qa,qb;await until(async()=>{qa=await query(sessions.A.conversationId);qb=await query(sessions.B.conversationId);return qa.tasks?.some(t=>t.state==='running')&&qb.tasks?.some(t=>t.state==='running');},'two_children_running',90000);
 const ta=qa.tasks[0],tb=qb.tasks[0];report.facts.nativeTasks={A:ta,B:tb};requireCheck(ta.taskId!==tb.taskId&&!qa.tasks.some(t=>t.taskId===tb.taskId)&&!qb.tasks.some(t=>t.taskId===ta.taskId),'two normal parent sessions expose disjoint native child task ledgers');
 // A task becomes running before Pi reads seed.txt and opens the held SSE
 // response. Require both identified responses to be live in one observation.
 stage='child-stream-overlap';
 let streams;
 await until(async()=>{
   streams=(await control('/control/status')).requests.filter(x=>x.kind==='CHILD'&&!x.finishedAt);
   return ['UA','UB'].every(label=>streams.some(x=>x.label===label&&!x.called));
 },'both_native_children_streaming',90000);
 requireCheck(streams.length===2,'two real native child Pi processes concurrently stream through local protocol fixture',
   {labels:streams.map(x=>x.label)});
 const foreign=await api({parent:{kind:'runtime',conversationId:sessions.A.conversationId},taskIds:[tb.taskId]},'/api/subagents/cancel');requireCheck(!foreign.ok,'parent A cannot cancel parent B child',{ok:foreign.ok,code:foreign.code});
 const cancel=await api({parent:{kind:'runtime',conversationId:sessions.A.conversationId},taskIds:[ta.taskId]},'/api/subagents/cancel');await until(async()=>(await query(sessions.A.conversationId)).tasks.some(x=>x.taskId===ta.taskId&&x.state==='cancelled'),'child_A_cancelled');requireCheck(cancel.ok&&(await query(sessions.B.conversationId)).tasks.some(x=>x.taskId===tb.taskId&&x.state==='running'),'cancelling native child A leaves native child B running');await focus(sessions.B.conversationId);await shot('two-parent-native-child-isolation');await control('/control/release/UB');await until(async()=>(await query(sessions.B.conversationId)).tasks.some(x=>x.taskId===tb.taskId&&x.state==='completed'),'child_B_completed',90000);
 stage='legacy-surface-absence';requireCheck(await read(`!document.querySelector('#runtimeSessionsPanel:not([hidden]),.runtime-manager:not([hidden]),.runtime-waiting:not([hidden])')&&[...document.querySelectorAll('.pj-sess[data-conversation-id]')].map(e=>e.dataset.conversationId).filter((x,i,a)=>a.indexOf(x)!==i).length===0`),'ordinary sidebar has no duplicate runtime rows or visible legacy manager/waiting task panel');
 for(const label of 'EFG')await control('/control/release/'+label);await focus(sessions.D.conversationId);await typeText(input,'RECOVERY_DRAFT_独立恢复');fs.writeFileSync(path.join(world,'exercise-state.json'),JSON.stringify({sessions,recovery:sessions.D.conversationId}));report.facts.recoveryTarget=sessions.D.conversationId;
}
async function renameProbe(){await appReady();stage='rename-probe-create';const item=await newOrdinary(projects[0]);await sendText('UNIFIED_HOLD_RENAME');const owner=await ready(item.conversationId);await until(()=>hasOutput('RENAME_STREAM'),'rename_probe_stream');await focus(item.conversationId);stage='rename-probe-edit';const title='Long English title isolated rename probe during a live stream';await rename(item.conversationId,title);requireCheck((await ordinary(item.conversationId)).owner.runtimeId===owner.runtimeId,'live rename preserves the same runtime owner');await shot('rename-probe');}
async function recovery(){
 await appReady();stage='restart-dormant-history';const saved=JSON.parse(fs.readFileSync(path.join(world,'exercise-state.json'))),id=saved.recovery;await until(async()=>(await api()).items.some(x=>x.conversationId===id),'restored_registry');
 const snap=await api(),selected=await awaitSelected(),live=snap.items.filter(x=>x.owner);
 requireCheck(snap.liveCount===live.length&&live.length<=1&&live.every(x=>x.conversationId===selected&&x.activity==='idle'),
   'app restart restores only the selected conversation, leaving all peers dormant',{live:live.length});await focus(id);await until(()=>hasOutput('TOOLS_DONE'),'automatic_history_on_select');requireCheck(await hasOutput('TOOLS_DONE'),'dormant session automatically renders native tool turn history on selection');const draft=await read(`document.querySelector(${JSON.stringify(input)}).value`);requireCheck(draft==='RECOVERY_DRAFT_独立恢复','per-session draft survives app restart',{matches:draft==='RECOVERY_DRAFT_独立恢复'});
 await until(()=>visible('#runtimeView .rtc-output .msg-att-chip'),'restored_attachment_chip');
 requireCheck(await hasOutput('ATTACHMENT_DONE'),'cold history restores the sent image and its assistant reply before resume');
 stage='dormant-first-send';await sendText('UNIFIED_ONCE_RECOVERY');const owner=await ready(id);await until(()=>hasOutput('RECOVERY_DONE'),'resumed_turn');requireCheck(owner.sessionId===saved.sessions.D.owner.sessionId&&owner.runtimeId!==saved.sessions.D.owner.runtimeId,'first dormant send resumes same native session with a new runtime identity');requireCheck((await api()).items.filter(x=>x.owner?.sessionId===owner.sessionId).length===1,'first dormant send creates exactly one writer owner');await shot('recovery-history-and-live');
}
const attachmentPlan=()=>JSON.parse(fs.readFileSync(path.join(world,'attachment-plan.json'),'utf8'));
const draftMarker='UNIFIED_ONCE_COLDIMAGE';
async function prepareColdAttachments(){
 await appReady();
 const peer=await awaitSelected(),item=await newOrdinary(projects[0]);
 await sendText('UNIFIED_ONCE_ATTACHPREP');
 const owner=await ready(item.conversationId);
 await until(()=>hasOutput('ATTACHPREP_DONE'),'attachment_fixture_warmup');
 await nativeImageAttachment(owner);
 stage='prepare-cold-attachment-draft';
 const {names,image}=attachmentPlan();
 const imageSize=nativeImage.createFromPath(path.join(world,names[0])).getSize();
 requireCheck(image.bytes>8*1024*1024&&image.bytes<=32*1024*1024&&imageSize.width===2048&&imageSize.height===1536,
  'large upload fixture is a decodable PNG above 8 MiB and within the 32 MiB limit',{...image,...imageSize});
 await typeText(input,draftMarker);stage='prepare-cold-attachment-draft';
 await dropAttachments(names);
 await until(()=>visible(send+':enabled'),'warm_attachment_draft_sendable');
 const items=await trayItems();
 requireCheck(items.length===names.length&&items.length>8,'warm draft uploads every selected attachment',{items});
 requireCheck(!(await control('/control/status')).requests.some(request=>request.label==='COLDIMAGE'),'large image remains an unsent draft before restart');
 await shot('attachment-before-cold-restart');
 fs.writeFileSync(path.join(world,'attachment-prepare-state.json'),JSON.stringify({owner,items,electronPid:process.pid}));
 // Leave the draft in the background so recovery can reopen it after the next
 // Electron process starts and the CDP observer can pause its real request.
 requireCheck(peer!==item.conversationId,'attachment draft belongs to its own ordinary session');
 await focus(peer);
}
async function recoverColdAttachments(){
 await appReady();stage='cold-attachment-dormant';
 const saved=JSON.parse(fs.readFileSync(path.join(world,'attachment-prepare-state.json'),'utf8'));
 const id=saved.owner.conversationId,dormant=await ordinary(id);
 requireCheck(process.pid!==saved.electronPid&&dormant?.lifecycle==='dormant'&&!dormant.owner
   &&dormant.nativeSessionId===saved.owner.sessionId,'cold Electron launch finds the same ordinary native session dormant');

 const cdp=win.webContents.debugger;
 const paused=new Set();
 const pauseRequest=(_event,method,p)=>{if(method==='Fetch.requestPaused')paused.add(p.requestId);};
 cdp.on('message',pauseRequest);
 await cdp.sendCommand('Fetch.enable',{patterns:[{urlPattern:'*/api/upload/rehydrate',requestStage:'Request'}]});
 try{
  stage='cold-attachment-pending';
  await focus(id);
  await until(()=>paused.size>0,'rehydrate_http_request_paused');
  const restoredText=await read(`document.querySelector(${JSON.stringify(input)}).value`);
  const disabled=await read(`document.querySelector(${JSON.stringify(send)}).disabled`);
  requireCheck(restoredText===draftMarker&&disabled,'saved text draft stays visible while attachment restore blocks sending',{requestsPaused:paused.size});
  await click(input);key('Enter');
  const afterEnter=await read(`document.querySelector(${JSON.stringify(input)}).value`);
  const status=await control('/control/status');
  requireCheck(afterEnter===draftMarker&&!status.requests.some(request=>request.label==='COLDIMAGE'),
   'trusted Enter cannot send text by itself or clear the pending draft');
  await shot('attachment-cold-restore-pending');
 }finally{
  for(const requestId of paused)await cdp.sendCommand('Fetch.continueRequest',{requestId});
  cdp.removeListener('message',pauseRequest);
  await cdp.sendCommand('Fetch.disable');
 }

 stage='cold-attachment-restore';
 const {image}=attachmentPlan();
 let items;
 await until(async()=>{items=await trayItems();return isDeepStrictEqual(items,saved.items)&&await visible(send+':enabled');},
  'the_complete_uploaded_tray_is_restored_and_sendable');
 requireCheck(items.length>8,'cold restore preserves all attachment names, types and ready states',{items});
 await shot('attachment-cold-restore-ready');
 await shot('attachment-cold-restore-ready-light',1320,820,'light');
 stage='cold-attachment-native-send';
 // Use the existing restored text and the production Send control. Replacing
 // the draft or removing its image would invalidate this test.
 await click(send);
 const owner=await ready(id,saved.owner);
 requireCheck(owner.sessionId===saved.owner.sessionId&&owner.backendInstance!==saved.owner.backendInstance,
  'restored attachments send from the same native session under a new backend and runtime');
 await verifyNativeImage('COLDIMAGE',owner,image,[...Array.from({length:7},(_,i)=>`COLD_ATTACHMENT_MARKER_${i+1}`),
  '备忘录 & notes','Attachment fixture: keep the original file.','cold-binary.bin']);
 await until(async()=>!(await trayItems()).length,'attachment_draft_clears_after_successful_send');
 requireCheck(!(await trayItems()).length,'the accepted native image submission clears its restored attachment draft');
 await shot('attachment-cold-native-send');
}
async function main(){
 const deadline=setTimeout(()=>{expired=true;report.failure={stage,code:'total_deadline'};save();},480000+soakMs);deadline.unref();let failed=false;
 try{
  await app.whenReady();await until(()=>{win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http://127.0.0.1:'));return !!win;},'production_window');
  if(win.webContents.isLoading())await new Promise(r=>win.webContents.once('did-finish-load',r));win.show();win.focus();win.webContents.debugger.attach('1.3');
  // Network policy is test-only and does not replace production APIs.
  win.webContents.session.webRequest.onBeforeRequest((d,done)=>{let ok=false;try{const u=new URL(d.url);ok=['127.0.0.1','localhost','[::1]'].includes(u.hostname)||['devtools:','data:','blob:','file:'].includes(u.protocol);}catch{}done({cancel:!ok});});
  await traceHistory();await observer();await read(`(()=>{window.__unifiedErrors=[];const pack=e=>({name:e?.name||'unknown',frames:String(e?.stack||'').split('\\n').filter(x=>/^\\s+at /.test(x)).slice(0,8)});window.addEventListener('error',e=>window.__unifiedErrors.push(pack(e.error)));window.addEventListener('unhandledrejection',e=>window.__unifiedErrors.push(pack(e.reason)));})()`);win.webContents.on('console-message',(_e,m)=>{if(m.level>=2)report.consoleErrors=(report.consoleErrors||[]).concat({level:m.level,line:m.lineNumber,source:m.sourceId});});report.electron=process.versions.electron;
  if(phase==='history-pages')await historyPages();else if(phase==='preflight')await preflight();else if(phase==='exercise')await exercise();else if(phase==='recovery')await recovery();else if(phase==='rename-probe')await renameProbe();
  else if(phase==='model-picker')await require('./unified-model-picker-scenarios.cjs')({win,read,api,until,click,key,shot,requireCheck,report,appReady,sendText,ready,awaitSelected,newOrdinary,focus,projects,hasOutput,sleep});
  else if(phase==='conversation-polish')await require('./conversation-polish-desktop.cjs')({win,read,api,until,click,clickAt,key,shot,requireCheck,report,appReady,sendText,ready,awaitSelected,newOrdinary,focus,projects,hasOutput,sleep,world,dropAttachments,control});
  else if(phase==='attachment-prepare')await prepareColdAttachments();else if(phase==='attachment-recover')await recoverColdAttachments();else throw Error('unknown_phase');
 }catch(e){failed=true;report.failure={stage,code:e.message,name:e.name};check(false,'runner completed '+stage,report.failure);try{report.facts.failureDOM=await read(`({title:document.querySelector('#title')?.textContent,selected:document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId,body:document.body.innerText.slice(0,3500),errors:window.__unifiedErrors||[]})`);await shot('failure-'+phase);}catch{}}
 finally{
  clearTimeout(deadline);try{report.events=await read('window.__unifiedEvents||[]');}catch{}
  fs.writeFileSync(path.join(world,phase+'-cleanup-ready'),'yes');let observed=false;try{await until(()=>fs.existsSync(path.join(world,phase+'-observed')),'process_observation',30000);observed=true;}catch{}
  check(observed,'parent observed the live process identities before cleanup');
  let clean=false;try{for(const item of (await api()).items||[])if(item.owner){const r=await api({action:'close',owner:item.owner});if(!r.ok)throw Error('close_rejected');}clean=!(await api()).items.some(x=>x.owner);}catch{}
  check(clean,'cleanup closes every owned runtime through production API');report.failed=report.checks.filter(x=>!x.pass).length;report.passed=report.checks.length-report.failed;report.completed=!failed&&!report.failed;report.endedAt=new Date().toISOString();save();
  console.log('Unified phase '+phase+': '+report.passed+'/'+report.checks.length+'; failed='+report.failed);process.exitCode=report.completed?0:1;app.quit();setTimeout(()=>app.exit(process.exitCode||0),10000).unref();
 }
}
main();
