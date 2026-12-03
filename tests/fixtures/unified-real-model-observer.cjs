/* Real-model acceptance observer: Devin swe-2-1 through the loopback magpie
 * gateway, explicitly authorized by the user. Read-only observation bootstrap
 * around production main. No fetch replacement, no synthetic SSE. Public HTTP
 * and trusted CDP input only. Model traffic is loopback-only from this app's
 * network surface (the gateway itself does any external forwarding).
 *
 * Streaming evidence is the per-owner count of message_update SSE frames
 * (pi emits one per model chunk; the server forwards them as runtime_event).
 * Native JSONL file sizes are recorded as end-of-turn output evidence only —
 * pi appends per completed entry, not per chunk, so sizes cannot prove liveness. */
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {app,BrowserWindow}=require('electron');
const world=process.env.UNIFIED_WORLD,ROOT=process.env.UNIFIED_ROOT,phase=process.env.UNIFIED_PHASE;
if(!world||!path.basename(world).startsWith('pi-unified-runtime-'))process.exit(2);
const out=path.join(world,'evidence'),projects=JSON.parse(process.env.UNIFIED_PROJECTS);
const soakMs=Number(process.env.UNIFIED_SOAK_MS)||600000;
app.setPath('userData',path.join(world,'profile'));app.setPath('logs',path.join(world,'logs'));
require(path.join(ROOT,'tests/fixtures/z4-offline-network.cjs'));
require('node:module').syncBuiltinESMExports();
require(process.env.UNIFIED_APP_MAIN);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let win,stage='startup',expired=false;
const report={phase,kind:'real-model',model:'magpie/devin/swe-2-1',startedAt:new Date().toISOString(),checks:[],shots:[],facts:{},unverified:['byte-exact memory leak proof (only bounded growth sampled)','native OS/DPI beyond this machine']};
const save=()=>fs.writeFileSync(path.join(out,phase+'.json'),JSON.stringify(report,null,2));
const check=(pass,name,detail)=>{report.checks.push({name,pass:!!pass,...(detail===undefined?{}:{detail})});save();console.log((pass?'PASS ':'FAIL ')+name);return !!pass;};
const requireCheck=(pass,name,detail)=>{if(!check(pass,name,detail))throw Error('check_failed');};
async function until(fn,name,timeout=60000){const end=Date.now()+timeout;while(Date.now()<end&&!expired){if(await fn())return;await sleep(100);}report.timeout=name;throw Error('condition_timeout');}
async function read(source){let timer;try{const value=await Promise.race([win.webContents.executeJavaScript(`(async()=>{try{return {value:await (${source})};}catch(e){return {failure:{name:e?.name||'Error',code:['missing_target','target_hidden','missing_project_target','project_target_hidden'].includes(e?.message)?e.message:'renderer_evaluation_failed'}};}})()`,true),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('renderer_read_deadline')),20000);timer.unref();})]);if(value?.failure){report.evalErrors=(report.evalErrors||[]).concat({stage,...value.failure});save();throw Error(value.failure.code);}return value.value;}finally{clearTimeout(timer);}}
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
async function focus(id){const sel=row(id)+' .pj-sess-primary';if(!await visible(sel)){const item=(await api()).items.find(x=>x.conversationId===id);const collapsed=await read(`(()=>{const p=[...document.querySelectorAll('.project')].find(e=>e.dataset.projectPath===${JSON.stringify(item.workspace.cwd)});return p?.querySelector('.pj-select[aria-expanded="false"]')!=null;})()`);if(collapsed)await clickProject(item.workspace.cwd,'.pj-select[aria-expanded="false"]');}
 /* 并行浸泡期间侧栏行随 runtime_event 高频重画，press/release 之间行位置
  * 可能位移让这次点击打空 —— 真实用户面对没点中的反应也是再点一次。
  * 两轮尝试，第二轮仍不选中才按失败上报。 */
 for(let attempt=0;attempt<2;attempt++){
  await until(()=>visible(sel),'sidebar_row');await click(sel);
  let selected=false;const end=Date.now()+12000;
  while(Date.now()<end&&!expired){if(await read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId===${JSON.stringify(id)}`)){selected=true;break;}await sleep(100);}
  if(selected)return;
 }
 report.timeout='selected';throw Error('condition_timeout');}
async function ready(id,old){let item;await until(async()=>{item=(await api()).items.find(x=>x.conversationId===id);return item?.lifecycle==='ready'&&!!item.owner?.sessionId&&(!old||item.owner.runtimeId!==old.runtimeId);},'owner_ready',120000);return item.owner;}
async function state(owner){return api({action:'read',owner,command:{type:'get_state'}});}
async function newOrdinary(cwd){const before=new Set((await api()).items.map(x=>x.conversationId));if(cwd)await clickProject(cwd,'.pj-header-action');else await click('#navNew');let item;await until(async()=>{if(await visible('#confirmLayer:not([hidden])'))throw Error('unexpected_quota_confirmation');item=(await api()).items.find(x=>!before.has(x.conversationId)&&x.kind==='project');return !!item;},'new_session');await focus(item.conversationId);return item;}
async function menu(id,label){stage='menu-click-'+label;await click(row(id)+' .pj-sess-menu-trigger');let s;stage='menu-find-'+label;await until(async()=>{s=await read(`(()=>{const m=document.querySelector('#actionMenu[role="menu"]');if(!m?.getClientRects().length)return null;const i=[...m.querySelectorAll('button')].findIndex(b=>b.querySelector('.action-menu-label')?.textContent===${JSON.stringify(label)}&&!b.disabled);return i<0?null:'#actionMenu button:nth-of-type('+(i+1)+')';})()`);return !!s;},'menu_item');stage='menu-select-'+label;await click(s);}
async function shot(name,w=1320,h=820,theme='dark'){
 win.setContentSize(w,h);await read(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);await sleep(200);
 const metrics=await read(`({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,theme:document.documentElement.dataset.theme,scrollWidth:document.documentElement.scrollWidth})`),file=path.join(out,name+'.png');
 fs.writeFileSync(file,(await win.webContents.capturePage()).toPNG());report.shots.push({file,metrics});check(metrics.scrollWidth<=metrics.width+1,name+' no horizontal page overflow',metrics);save();
}
/* 计数器而非事件数组：十分钟浸泡的 chunk 量级会溢出内存与报告体积。
 * __unifiedCounts[conversationId] = message_update 帧数（流式判据）。 */
async function observer(){await read(`(()=>{window.__unifiedCounts={};window.__unifiedOnline=false;window.__unifiedStream=new EventSource('/api/events');__unifiedStream.onopen=()=>{__unifiedOnline=true;};__unifiedStream.onmessage=m=>{let f;try{f=JSON.parse(m.data);}catch{return;}if(f.type!=='runtime_event')return;const id=f.owner?.conversationId;if(!id)return;const c=__unifiedCounts[id]||{chunks:0,agentEnd:0,agentStart:0};if(f.event?.type==='message_update')c.chunks++;else if(f.event?.type==='agent_end')c.agentEnd++;else if(f.event?.type==='agent_start')c.agentStart++;__unifiedCounts[id]=c;};})()`);await until(()=>read('window.__unifiedOnline===true'),'observer_open');}
async function counts(){return read('window.__unifiedCounts||{}');}
async function appReady(){
 stage='production-app-ready';await until(async()=>{try{return (await api()).ok&&await visible('#navNew')&&await visible(input);}catch{return false;}},'production_app_ready');
 const status=await api(null,'/api/status'),snapshot=await api();report.facts.initial={bridgeState:status.bridgeState,hasProject:status.hasProject,piRunning:status.piRunning,totalCount:snapshot.totalCount,liveCount:snapshot.liveCount};
 requireCheck(await read('window.piGuiDesktop?.isDesktop===true'),'production preload is active');
 requireCheck(snapshot.ok&&snapshot.items.every(x=>x.kind==='project'),'production ordinary runtime API responds');
 const prefs=win.webContents.getLastWebPreferences();
 requireCheck(prefs.contextIsolation&&!prefs.nodeIntegration&&prefs.sandbox,'packaged normal sandbox is active',{contextIsolation:prefs.contextIsolation,nodeIntegration:prefs.nodeIntegration,sandbox:prefs.sandbox});
}
async function awaitSelected(){return read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId`);}
async function hasOutput(text){return read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes(${JSON.stringify(text)})===true`);}
async function ordinary(id){return (await api()).items.find(x=>x.conversationId===id);}
/* JSONL 总量只作输出规模证据（pi 按完成的条目追加，不按 chunk）。 */
function jsonlBytes(){
 const base=path.join(world,'agent','sessions');let total=0;
 if(!fs.existsSync(base))return 0;
 for(const dir of fs.readdirSync(base)){
  let names=[];try{names=fs.readdirSync(path.join(base,dir));}catch{continue;}
  for(const name of names)if(name.endsWith('.jsonl')){try{total+=fs.statSync(path.join(base,dir,name)).size;}catch{}}
 }
 return total;
}
/* 冒烟（UNIFIED_REAL_SHORT=1）用 1500 词让首轮在一两分钟内写完，验证
 * keep-alive 续写机制；正式浸泡用 6000 词减少轮次与上下文重读成本。 */
const words=process.env.UNIFIED_REAL_SHORT==='1'?'1500':'6000';
/* 工作负载必须是**纯文本流**：浸泡的并行度判据是 message_update chunk 在
 * 采样窗口内增长。允许工具落盘时，模型会一次性 Write 巨型文件 —— token 全在
 * 工具调用内部，会话「运行中」却没有文本流增长，7 条并行只能测出 1-4 条活跃，
 * 断言与工作负载错位。这里明确要求全部内容写在回复正文里、不使用任何工具，
 * 让整轮生成都是连续的 chunk 流。 */
/* 各会话篇幅目标错开（±25%）：完全相同的首轮 prompt 让七条会话的完成时刻
 * 聚簇，多条同时进入串行续写间隙就会在同一个采样窗口跌破并行度下限 ——
 * 那是工作负载设计缺陷，不是并行能力不足。错开后完成时刻自然散开。 */
const wordsFor=label=>Math.round(Number(words)*(0.85+'ABCDEFG'.indexOf(label)*0.05));
const promptFor=label=>'Write an extremely detailed construction manual for building a backyard treehouse, at least '+wordsFor(label)+' words, with numbered chapters, concrete measurements, tool lists and safety notes. This is document '+label+' of a series. Output the entire manual directly as your reply text only: do not use any tools, do not write any files, do not run any commands. The first line of the manual must be exactly "TREEHOUSE MANUAL '+label+'". When the manual is fully complete, make the final line exactly "REAL_EOT_'+label+'".';
const continueFor=label=>'Continue the manual exactly where you stopped, in the same style, as reply text only without using any tools. Do not repeat earlier chapters. When the manual is fully complete, make the final line exactly "REAL_EOT_'+label+'".';
async function exercise(){
 await appReady();stage='seven-live-sessions';const sessions={};
 for(const [i,label] of [...'ABCDEFG'].entries()){
  const item=await newOrdinary(i===0?null:projects[i%2]);
  sessions[label]={...item,label,owner:null,reprompts:0};
  await sendText(promptFor(label));
  const owner=await ready(item.conversationId);
  sessions[label].owner=owner;
 }
 const all=Object.values(sessions),snap=await api();
 requireCheck(all.length===7&&new Set(all.map(x=>x.owner.runtimeId)).size===7&&new Set(all.map(x=>x.owner.sessionId)).size===7,'seven independent ordinary runtime and native session identities');
 requireCheck(snap.liveCount===7,'seven real-model Pi streams overlap without quota confirmation',{liveCount:snap.liveCount,totalCount:snap.totalCount});
 requireCheck(all.every((x,i)=>path.resolve(x.workspace.cwd).toLowerCase()===path.resolve(projects[i%2]).toLowerCase()),'global and per-project create entries preserve their own project cwd');
 const selections=await Promise.all(all.map(async entry=>(await state(entry.owner)).data));
 requireCheck(selections.every(v=>v?.model?.provider==='magpie'&&v?.model?.id==='devin/swe-2-1'),'every session runs the authorized real model',selections.map(v=>({provider:v?.model?.provider,id:v?.model?.id})));
 requireCheck(selections.every((v,i)=>i%2===0?v?.thinkingLevel==='low':v?.thinkingLevel==='medium'),'project preferences apply distinct thinking levels per project',selections.map(v=>v?.thinkingLevel));
 report.facts.seven=all.map(x=>({conversationId:x.conversationId,label:x.label,workspace:x.workspace.cwd,owner:x.owner}));
 stage='soak-ten-minutes';
 /* 十分钟纯净并行：只采样与切换，不做停止/重启。样本判定「流式中」= 该会话
  * 的 message_update 计数在窗口内增长；每窗口必须 ≥5 条在流。完成的会话由
  * keep-alive 续写（上限 8 次/会话、8 秒服务节奏）维持并行度。 */
 const started=Date.now(),samples=[];report.facts.soak=samples;
 let chunkRef={},switchDone=false,servicing=false,matrixService=null;
 /* frozen：矩阵阶段正在被断言的会话（被停止的 A、被重启的 B）必须从续写
  * 服务中排除 —— 否则驱动器会把自己要测的「停止/重启结果」再推回流式。 */
 const frozen=new Set();
 const initial=await counts();for(const s of all)chunkRef[s.label]=initial[s.conversationId]?.chunks||0;
 /* 续写保活不再只在采样窗口边界服务：以前的实现里，会话在窗口开始后不久结束，
  * 要等到下一个边界才被续写 —— 窗口内大段无 chunk，单窗口并行度跌破下限
  * （t=362 的 active=4 即三条会话同时在窗口内静默等待服务）。这是驱动器服务
  * 节奏的产物，不是产品的并行能力。现在 45 秒休眠切成 8 秒一格，每格探一遍
  * 空闲会话立刻续写；「窗口内 chunk 有增长」的测量语义不变（一轮提供的是一整段
  * 连续 chunk，跨不跨边界都会计入）。margin 截止一并移除：浸泡末尾的静默其实
  * 对浸泡后的矩阵阶段没有价值 —— reprime 本来就会把每条会话重新推回流式，尾部
  * 刻意断粮只是让最后的测量窗口必败。 */
 const service=async()=>{
  if(servicing)return;servicing=true;
  try{
   for(const s of all){
    if(s.reprompts>=12)continue;
    /* 连续两次续写失败即放弃该会话：失败不消耗成功配额时，持续的 focus/
     * sendText 失败会让驱动器在每个服务切片里反复重试同一条会话直到浸泡
     * 结束，把别的会话的服务时间也吃掉（独立复审 F4-3）。 */
    if((s.serviceFails||0)>=2)continue;
    if(frozen.has(s.conversationId))continue;
    const item=await ordinary(s.conversationId);
    if(!item)continue;
    if(item.activity==='running')continue;
    if(item.lifecycle==='error')continue;
    try{await focus(s.conversationId);await sendText(continueFor(s.label));s.reprompts++;s.serviceFails=0;}catch(e){s.serviceFails=(s.serviceFails||0)+1;s.serviceError=e.message;}
   }
  }finally{servicing=false;}
 };
 while(Date.now()-started<soakMs&&!expired){
  let remain=Math.min(45000,Math.max(1000,soakMs-(Date.now()-started)));
  while(remain>0&&!expired){
   const slice=Math.min(8000,remain);
   await sleep(slice);remain-=slice;
   if(Date.now()-started<soakMs)await service();
  }
  const now=Date.now();let active=0,errored=0,simultaneous=0;const per={};
  const current=await counts();
  for(const s of all){
   const chunks=current[s.conversationId]?.chunks||0,grew=chunks>chunkRef[s.label];chunkRef[s.label]=chunks;
   const item=await ordinary(s.conversationId);
   const running=item?.activity==='running';
   if(grew)active++;if(running)simultaneous++;per[s.label]={chunks,grew,running,activity:item?.activity};
   /* lifecycle error 一见即计：旧逻辑要求同时 !running && !grew，会话在窗口内
    * 先增长后进入 error 会被漏计（独立复审 F4-2）。 */
   if(item&&item.lifecycle==='error'){errored++;per[s.label].error=item.error;}
   if(s.serviceError){per[s.label].repromptError=s.serviceError;s.serviceError=null;}
  }
  const page=await read('({errors:window.__unifiedErrors.length,rows:document.querySelectorAll(".pj-sess[data-conversation-id]").length,forensics:(window.__orderForensics||[]).length})');
  samples.push({ms:now-started,active,simultaneous,errored,rows:page.rows,errors:page.errors,forensics:page.forensics,privateKb:app.getAppMetrics().reduce((sum,entry)=>sum+(entry.memory?.privateBytes||0),0),per});
  save();console.log('soak sample active='+active+' t='+Math.round((now-started)/1000)+'s');
  if(!switchDone&&now-started>120000){
   switchDone=true;stage='soak-switching-consistency';let ok=0;
   for(const label of 'AGBECFD'){
    const s=sessions[label];
    const good=await (async()=>{await focus(s.conversationId);const end=Date.now()+10000;let fact;while(Date.now()<end){fact=await read(`(()=>{const root=document.querySelector('#runtimeView .runtime-conversation');const r=document.querySelector(${JSON.stringify(row(s.conversationId))});return {selected:root?.dataset.conversationId,rowSelected:r?.classList.contains('on'),title:document.querySelector('#title')?.textContent,rowTitle:r?.querySelector('.pj-sess-title')?.textContent,outLen:document.querySelector('#runtimeView .rtc-output')?.textContent.length||0};})()`);if(fact.selected===s.conversationId&&fact.rowSelected&&fact.title===fact.rowTitle&&fact.outLen>200)return true;await sleep(100);}return false;})();
    if(good)ok++;
   }
   requireCheck(ok===7,'seven cross-project switches during live parallel streaming keep identity consistent',{consistent:ok});
   stage='soak-ten-minutes';
  }
 }
 requireCheck(samples.length>=Math.max(2,Math.floor(soakMs/60000)),'soak collected enough samples for its duration',{samples:samples.length});
 /* 排除窗口不足 30s 的尾部样本：采样循环在浸泡到点处收尾，最后一个窗口
  * 可能只有几秒 —— 短窗口天然抓不住几条活跃会话，是测量伪影不是并行度证据。
  * 全窗口样本必须每条都 ≥5 并行流式，没有平均化余地。 */
 const fullWindow=samples.filter((s,i)=>(i===0?s.ms:s.ms-samples[i-1].ms)>=30000);
 requireCheck(fullWindow.length>=Math.max(2,Math.floor(soakMs/60000)-1),'soak collected enough full-window samples',{full:fullWindow.length,total:samples.length});
 requireCheck(fullWindow.every(s=>s.active>=5),'at least five sessions stream concurrently in every full-window soak sample',{min:Math.min(...fullWindow.map(s=>s.active)),series:samples.map(s=>s.active)});
 /* 窗口内增长只证明「各自流过」，不证明流式区间重叠（独立复审 F4-1）。
  * simultaneous 记录采样瞬间 activity==='running' 的会话数 —— 这才是并发性
  * 的瞬时证据。8 秒服务节奏下续写间隙以秒计，采样瞬间恰好落入多条间隙的
  * 概率极低；floor 定 5 与 active 一致。 */
 requireCheck(fullWindow.every(s=>(s.simultaneous||0)>=5),'at least five sessions are simultaneously running at every full-window sample instant',{min:Math.min(...fullWindow.map(s=>s.simultaneous||0)),series:samples.map(s=>s.simultaneous)});
 requireCheck(samples.every(s=>s.errors===0),'no renderer errors during the entire soak');
 /* orderConversationNodes 的取证绊线：宿主排序输入出现「节点是列表自身或其
  * 祖先」的非法环时，产品代码跳过该次移动并把结构身份记入 __orderForensics
  * （只含标签/class/dataset 白名单，绝无文本内容）。这条检查保证浸泡期从未
  * 触发——触发即说明宿主喂了坏输入，必须连证据一起修，不允许靠跳过混过去。 */
 report.facts.orderForensics=await read('window.__orderForensics||[]');
 requireCheck((report.facts.orderForensics||[]).length===0,'no illegal ordering input reached the conversation renderer during the soak',{offenses:(report.facts.orderForensics||[]).length});
 requireCheck(samples.every(s=>s.errored===0),'no session entered error lifecycle during the soak',{errored:samples.filter(s=>s.errored).length});
 const firstKb=samples[0].privateKb,lastKb=samples[samples.length-1].privateKb;
 report.facts.memory={startKb:firstKb,endKb:lastKb,growthKb:lastKb-firstKb};
 check(lastKb-firstKb<1048576,'renderer and pi memory growth stays under 1 GiB across the soak',{growthKb:lastKb-firstKb});
 const totalChunks=Object.values(chunkRef).reduce((a,b)=>a+b,0),totalBytes=jsonlBytes();
 report.facts.streaming={totalChunks,jsonlBytes:totalBytes,perSessionChunks:{...chunkRef}};
 requireCheck(totalChunks>2000&&totalBytes>100000,'real model streamed substantial output across seven sessions',{totalChunks,totalBytes});
 const dupRows=await read(`[...document.querySelectorAll('.pj-sess[data-conversation-id]')].map(e=>e.dataset.conversationId).filter((x,i,a)=>a.indexOf(x)!==i).length`);
 requireCheck(dupRows===0,'no duplicate sidebar rows after ten parallel minutes');
 requireCheck(await read(`!document.querySelector('#runtimeSessionsPanel:not([hidden]),.runtime-manager:not([hidden]),.runtime-waiting:not([hidden])')`),'no legacy manager or waiting panel surfaces');
 await shot('real-model-parallel-soak-end');
 /* ---- 并行中的隔离矩阵。第五轮暴露两处驱动器设计缺陷，一并修正：
  * 1) 浸泡结束后 service() 停摆，矩阵期间各会话按自己的节奏写完就静默 ——
  *    「对等流在进」测的其实是模型写作耐力而非隔离性。现在服务贯穿矩阵
  *    全程（frozen 集合把正在被断言的对象排除在服务之外）。
  * 2) 「停止后 chunk 停止」的容差取自拍脑袋的 +2/5s：停止瞬间在途的 SSE
  *    排干需要几秒，第五轮实测 delta=3。改为排水曲线判定：停止后允许短暂
  *    在途排干，但 8 秒之后的 5 秒窗口内必须零增长 —— 持续产生 chunk 才是真
  *    缺陷，排干不是。 ---- */
 stage='reprime-for-matrix';
 for(const s of all){
  const item=await ordinary(s.conversationId);
  if(item?.owner&&item.activity!=='running'){
   try{await focus(s.conversationId);await sendText(continueFor(s.label));s.reprompts++;}catch{}
  }
 }
 matrixService=setInterval(()=>{void service();},8000);
 matrixService.unref();
 /* 停止目标 A 也必须在流 —— 否则「停止后 chunk 停止」的断言形同虚设。
  * 确认全员在流之后才冻结 A。 */
 await until(async()=>{
  const snap=await api();
  return 'ABCDEFG'.split('').every(l=>snap.items.find(x=>x.conversationId===sessions[l].conversationId)?.activity==='running');
 },'matrix_peers_streaming',120000);
 frozen.add(sessions.A.conversationId);
 stage='stop-isolation';await focus(sessions.A.conversationId);
 const refBeforeStop=await counts();
 const aStopRef=refBeforeStop[sessions.A.conversationId]?.chunks||0;
 const peerRef={};for(const l of ['C','E','G'])peerRef[l]=refBeforeStop[sessions[l].conversationId]?.chunks||0;
 await click('#runtimeView .rtc-stop');
 await until(async()=>{const x=await ordinary(sessions.A.conversationId);return x?.activity==='idle';},'A_idle',60000);
 /* 排水曲线：idle 后 2s 采一点（在途排干允许继续），再等 6s 采第二点、
  * 5s 后采第三点 —— 第二到第三点之间必须零增长。持续产生才是产品缺陷。 */
 await sleep(2000);
 const drain1=(await counts())[sessions.A.conversationId]?.chunks||0;
 await sleep(6000);
 const drain2=(await counts())[sessions.A.conversationId]?.chunks||0;
 await sleep(5000);
 const drain3=(await counts())[sessions.A.conversationId]?.chunks||0;
 report.facts.stopIsolation={aStopRef,drain1,drain2,drain3};
 check(drain3<=drain2,'stopping A halts its chunk stream within seconds',{drainWindow:drain3-drain2,totalAfterStop:drain3-aStopRef});
 const afterStop=await counts();
 const peersAdvanced=['C','E','G'].filter(l=>(afterStop[sessions[l].conversationId]?.chunks||0)>peerRef[l]);
 requireCheck(peersAdvanced.length>=2&&((await ordinary(sessions.B.conversationId)).owner.runtimeId===sessions.B.owner.runtimeId),'Stop A leaves peer streams advancing and B owner unchanged',{peersAdvanced});
 stage='restart-isolation';await focus(sessions.B.conversationId);
 frozen.add(sessions.B.conversationId);
 /* 行内菜单打开期间若 service() 点击侧栏行会把菜单收掉 —— 菜单交互几秒
  * 内完成，期间暂停矩阵服务，重启命令发出后恢复。 */
 if(matrixService){clearInterval(matrixService);matrixService=null;}
 await menu(sessions.B.conversationId,'重启会话');
 matrixService=setInterval(()=>{void service();},8000);
 matrixService.unref();
 const ownerB=await ready(sessions.B.conversationId,sessions.B.owner);
 requireCheck(ownerB.sessionId===sessions.B.owner.sessionId&&ownerB.runtimeId!==sessions.B.owner.runtimeId,'Restart B rotates only B runtime while retaining its native identity');
 requireCheck((await ordinary(sessions.A.conversationId)).owner.runtimeId===sessions.A.owner.runtimeId,'Restart B leaves A owner unchanged');
 const stale=await api({action:'events',owner:sessions.B.owner,cursor:0});
 requireCheck(!stale.ok&&stale.code==='stale_runtime','retired B owner cannot read replacement runtime events',{ok:stale.ok,code:stale.code});
 sessions.B.owner=ownerB;
 frozen.delete(sessions.B.conversationId);
 stage='planner-scoped-ui';
 await focus(sessions.E.conversationId);
 if(!await visible('#navPlanner'))await click('#navGlobalMore');
 await click('#navPlanner');
 await clickText('.planner button','新建空计划');
 const plannerHeader=id=>({'X-Pi-Gui-Planner-Conversation':id});
 let plan;
 await until(async()=>{const scoped=await api(null,'/api/plans',plannerHeader(sessions.E.conversationId));plan=scoped.plans?.find(row=>row.title==='手工计划');return !!plan;},'project_E_plan_is_stored');
 /* Planner 作用域按设计是**项目级**（cwd），不是会话级 —— server/planner
  * handleScoped 把会话解析到 scope.cwd，跨项目命中 403。第六轮的失败是
  * 驱动器拿同项目的 C（C/E/G 都在 projects[0]）当无关探针：它读到了计划
  * 恰恰证明作用域正确。正确的负探针是另一项目的 D（B/D/F 在 projects[1]），
  * 同项目的 C 读取成功作为正对照 —— 两个方向同时成立才证明项目边界。 */
 const sameProject=await api(null,'/api/plans/'+plan.id,plannerHeader(sessions.C.conversationId));
 const crossProject=await api(null,'/api/plans/'+plan.id,plannerHeader(sessions.D.conversationId));
 const detail=await api(null,'/api/plans/'+plan.id,plannerHeader(sessions.E.conversationId));
 report.facts.plannerScope={detailOk:detail.ok,sameProjectOk:sameProject.ok,crossProjectOk:crossProject.ok};
 requireCheck(detail.ok&&sameProject.ok&&!crossProject.ok,'Planner creation and lookup stay scoped to the owning project during real-model parallelism');
 /* 关掉 Planner 覆盖面：它覆盖整个应用表面（含侧栏行），不关它后续
  * focus() 永远等不到 sidebar_row —— 第七轮 post-matrix-state 即死于此。
  * 真实用户也是点「返回应用」回到会话，驱动器走同一条路。 */
 await clickText('button','返回应用');
 await until(()=>visible('#runtimeView .runtime-conversation'),'runtime_view_restored',15000);
 stage='post-matrix-state';
 const finalSnap=await api();
 const runningPeers=finalSnap.items.filter(x=>x.owner&&x.activity==='running').length;
 report.facts.postMatrix={runningPeers,liveCount:finalSnap.liveCount};
 check(runningPeers>=3,'peer sessions keep streaming through the isolation matrix',{runningPeers});
 await shot('real-model-post-matrix');
 await focus(sessions.D.conversationId);
 await typeText(input,'RECOVERY_DRAFT_独立恢复');
 /* 第四轮验收在此后的 span 里死过一次 check_failed，且失败时选中会话竟是
  * 刚被停掉的 A —— 选中回跳、托盘消失还是文件名断言形状问题，当时无证据。
  * 这里开始记录选择漂移与托盘/草稿状态（诊断事实，不断言）：任何一次再失败
  * 都要能直接回答「选中什么时候离开 D、托盘里到底有什么」。 */
 const track=async tag=>{report.facts['recoveryDiag.'+tag]=await read(`({selected:document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId,trayHtml:(document.querySelector('#runtimeView .rtc-attachment-tray')?.innerHTML||'').slice(0,600),trayText:(document.querySelector('#runtimeView .rtc-attachment-tray')?.textContent||'').slice(0,300),composerLen:document.querySelector('#runtimeView .rtc-composer textarea')?.value.length??-1})`);save();};
 await track('after-type');
 /* 选中粘滞 3 秒：若选中在无点击的情况下漂移离开 D，与第 4 轮失败时的 A 是
  * 同一现象 —— 那是产品缺陷证据，不是驱动器噪声。 */
 for(let i=0;i<6;i++){await sleep(500);const sel=await read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId`);if(sel!==sessions.D.conversationId){report.facts.selectionDrift={at:'post-type-'+(i+1)*500+'ms',to:sel};save();break;}}
 /* P2 附件草稿恢复：给 D 上传一个真实图片附件但不发送。上传完成时客户端
  * 已把元数据持久化进 localStorage；recovery 阶段（真实冷启动后的另一个
  * 应用进程）必须按 serverId 从服务端 rehydrate 把附件摆回托盘。 */
 const pngFile=path.join(world,'recovery-attachment.png');
 fs.writeFileSync(pngFile,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64'));
 const point=await read('(()=>{const r=document.querySelector("#runtimeView .rtc-composer").getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()');
 const dragData={items:[],files:[pngFile],dragOperationsMask:1};
 for(const type of ['dragEnter','dragOver','drop'])await win.webContents.debugger.sendCommand('Input.dispatchDragEvent',{type,...point,data:dragData});
 await track('after-drop');
 await until(()=>visible('#runtimeView .rtc-attachment-tray .att-media:not(.loading):not(.err)'),'recovery_attachment_uploaded',30000);
 await track('after-upload');
 requireCheck(await read(`document.querySelector('#runtimeView .rtc-attachment-tray')?.textContent.includes('recovery-attachment.png')===true`),'recovery attachment uploaded and visible in tray before restart');
 report.facts.recoveryAttachment={uploaded:true};
 if(matrixService){clearInterval(matrixService);matrixService=null;}
 fs.writeFileSync(path.join(world,'exercise-state.json'),JSON.stringify({sessions,recovery:sessions.D.conversationId}));
 report.facts.recoveryTarget=sessions.D.conversationId;
}
async function recovery(){
 await appReady();stage='restart-dormant-history';
 const saved=JSON.parse(fs.readFileSync(path.join(world,'exercise-state.json'))),id=saved.recovery;
 await until(async()=>(await api()).items.some(x=>x.conversationId===id),'restored_registry');
 const snap=await api();
 requireCheck(snap.liveCount===0&&snap.items.filter(x=>x.kind==='project').every(x=>!x.owner),'app restart restores ordinary records dormant without automatically starting writers');
 await focus(id);
 await until(()=>read(`(document.querySelector('#runtimeView .rtc-output')?.textContent.length||0)>2000`),'automatic_history_on_select',60000);
 requireCheck(await hasOutput('TREEHOUSE MANUAL D'),'dormant session renders the real-model manual history before resume');
 const draft=await read(`document.querySelector(${JSON.stringify(input)}).value`);
 requireCheck(draft==='RECOVERY_DRAFT_独立恢复','per-session draft survives app restart',{matches:draft==='RECOVERY_DRAFT_独立恢复'});
 /* P2：重启前的已上传附件按 serverId 从服务端恢复。恢复是异步的（rehydrate
  * 请求 + 图片字节重取），所以用 until 而不是一次读。持久元数据与托盘必须
  * 一致；降级提示不得出现（服务端文件未被清理）。随后移除附件再发恢复验证
  * 的纯文本轮 —— 发送路径的端到端语义由 synthetic 验收的图片轮覆盖，这里
  * 避免真实模型多模态成本。 */
 let restored=false;
 try{await until(async()=>{restored=await read(`[...document.querySelectorAll('#runtimeView .rtc-attachment-tray .att')].some(el=>el.textContent.includes('recovery-attachment.png')&&!el.classList.contains('loading')&&!el.classList.contains('err'))`);return restored;},'attachment_rehydrated',30000);}catch{}
 requireCheck(restored,'uploaded attachment draft restores into the tray after cold restart');
 requireCheck(await read(`!document.querySelector('#runtimeView .rtc-notice')?.textContent.includes('无法恢复')`),'attachment restore reports no degradation when server bytes exist');
 report.facts.recoveryAttachment={...(report.facts.recoveryAttachment||{}),restored};
 await click('#runtimeView .rtc-attachment-tray .att-x');
 await until(async()=>await read(`document.querySelectorAll('#runtimeView .rtc-attachment-tray .att').length===0`),'attachment_removed');
 stage='dormant-first-send';
 await sendText('Reply with exactly this token and nothing else: RECOVERY_DONE');
 const owner=await ready(id);
 await until(()=>hasOutput('RECOVERY_DONE'),'resumed_turn',180000);
 requireCheck(owner.sessionId===saved.sessions.D.owner.sessionId&&owner.runtimeId!==saved.sessions.D.owner.runtimeId,'first dormant send resumes same native session with a new runtime identity');
 requireCheck((await api()).items.filter(x=>x.owner?.sessionId===owner.sessionId).length===1,'first dormant send creates exactly one writer owner');
 const resumedState=await state(owner);
 requireCheck(resumedState.data?.model?.provider==='magpie'&&resumedState.data?.model?.id==='devin/swe-2-1','resumed session still runs the authorized real model');
 await shot('real-model-recovery-history-and-live');
}
async function main(){
 const deadline=setTimeout(()=>{expired=true;report.failure={stage,code:'total_deadline'};save();},(phase==='exercise'?1500000:780000));deadline.unref();let failed=false;
 try{
  await app.whenReady();await until(()=>{win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http://127.0.0.1:'));return !!win;},'production_window');
  if(win.webContents.isLoading())await new Promise(r=>win.webContents.once('did-finish-load',r));win.show();win.focus();win.webContents.debugger.attach('1.3');
  win.webContents.session.webRequest.onBeforeRequest((d,done)=>{let ok=false;try{const u=new URL(d.url);ok=['127.0.0.1','localhost','[::1]'].includes(u.hostname)||['devtools:','data:','blob:','file:'].includes(u.protocol);}catch{}done({cancel:!ok});});
  await observer();await read(`(()=>{window.__unifiedErrors=[];const pack=e=>({name:e?.name||'unknown',frames:String(e?.stack||'').split('\\n').filter(x=>/^\\s+at /.test(x)).slice(0,8)});window.addEventListener('error',e=>window.__unifiedErrors.push(pack(e.error)));window.addEventListener('unhandledrejection',e=>window.__unifiedErrors.push(pack(e.reason)));})()`);win.webContents.on('console-message',(_e,m)=>{if(m.level>=2)report.consoleErrors=(report.consoleErrors||[]).concat({level:m.level,line:m.lineNumber,source:m.sourceId});});report.electron=process.versions.electron;
  if(phase==='exercise')await exercise();else if(phase==='recovery')await recovery();else throw Error('unknown_phase');
 }catch(e){failed=true;report.failure={stage,code:e.message,name:e.name};check(false,'runner completed '+stage,report.failure);try{report.facts.failureDOM=await read(`({title:document.querySelector('#title')?.textContent,selected:document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId,body:document.body.innerText.slice(0,3500),errors:window.__unifiedErrors||[],forensics:window.__orderForensics||[]})`);await shot('failure-'+phase);}catch{}}
 finally{
  clearTimeout(deadline);
  fs.writeFileSync(path.join(world,phase+'-cleanup-ready'),'yes');let observed=false;try{await until(()=>fs.existsSync(path.join(world,phase+'-observed')),'process_observation',30000);observed=true;}catch{}
  check(observed,'parent observed the live process identities before cleanup');
  let clean=false;try{for(const item of (await api()).items||[])if(item.owner){const r=await api({action:'close',owner:item.owner});if(!r.ok)throw Error('close_rejected');}clean=!(await api()).items.some(x=>x.owner);}catch{}
  check(clean,'cleanup closes every owned runtime through production API');report.failed=report.checks.filter(x=>!x.pass).length;report.passed=report.checks.length-report.failed;report.completed=!failed&&!report.failed;report.endedAt=new Date().toISOString();save();
  console.log('Unified real-model phase '+phase+': '+report.passed+'/'+report.checks.length+'; failed='+report.failed);process.exitCode=report.completed?0:1;app.quit();setTimeout(()=>app.exit(process.exitCode||0),10000).unref();
 }
}
main();
