const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
(async()=>{
  let checks=0;const ok=(name,value)=>{assert.ok(value,name);checks++;console.log('PASS '+name);};
  const dom=new JSDOM(fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8'),{url:'http://localhost/'});
  global.document=dom.window.document;global.window=dom.window;global.localStorage=dom.window.localStorage;global.MutationObserver=dom.window.MutationObserver;global.CustomEvent=dom.window.CustomEvent;global.requestAnimationFrame=fn=>setTimeout(fn,0);global.cancelAnimationFrame=clearTimeout;
  const {configureSecondaryPane}=await import('../public/ui/secondary-surface.js');
  const {setGitConversationScope,gitConversationScope,restoreGitPath}=await import('../public/api.js');
  const {initRightPane}=await import('../public/right-pane.js');
  const {openChangesPanel,refreshGitNow}=await import('../public/git.js');
  const {S}=await import('../public/state.js');S.hasProject=true;
  const pane=initRightPane();configureSecondaryPane(pane,{getScope:()=>JSON.stringify([S.workspaceGeneration,gitConversationScope()])});
  const requests=[];let pendingStatus, edited=false;
  let unsupported=false, lostAck=false;
  global.fetch=async(url,opts={})=>({json:async()=>{
    requests.push({url,opts});const scope=opts.headers?.['X-Pi-Gui-Conversation'];
    if(String(url).endsWith('status')){
      if(scope==='A'&&pendingStatus)return new Promise(r=>{pendingStatus=r;});
      if(['C','D'].includes(scope))return {ok:true,isRepo:true,projectRoot:'/fixture/shared',
        sessionEditCount:scope==='C'&&edited?1:0,files:[
          {path:'src/shared.js',status:'M',sessionEdited:scope==='C'&&edited},
          {path:'other/shared.js',status:'M'}]};
      return {ok:true,isRepo:true,projectRoot:'/fixture/'+scope,files:[{path:scope+'.txt',status:'M',staged:false,untracked:false,additions:1,deletions:1}]};
    }
    if(lostAck && (String(url).endsWith('/restore') || String(url).endsWith('/restore-all') && JSON.parse(opts.body).planned))
      throw Error('lost response after sending');
    if(unsupported&&/restore(-all)?$/.test(String(url)))return {ok:false,code:'secure_files_unsupported',error:'PRIVATE_DETAIL'};
    if(String(url).endsWith('restore-all'))return {ok:false,needsPlan:true,plan:{plain:['A.txt'],staged:[],untracked:[],skipped:[]}};
    return {ok:true,action:'restored'};
  }});
  const tick=async()=>{for(let i=0;i<6;i++)await new Promise(r=>setImmediate(r));};
  setGitConversationScope('A');await refreshGitNow();openChangesPanel();await tick();
  [...document.querySelectorAll('.chg-row button')].find(b=>b.textContent==='撤销').click();await tick();
  ok('restore shows actual confirmation',!document.querySelector('#confirmLayer').hidden);
  setGitConversationScope('B');document.querySelector('#confirmCard .danger').click();await tick();
  ok('A confirmation after switch cannot restore B',!requests.some(r=>String(r.url).endsWith('/restore')));
  setGitConversationScope('A');await refreshGitNow();openChangesPanel();await tick();
  [...document.querySelectorAll('.chg-head button')].find(b=>b.textContent==='全部撤销').click();await tick();
  ok('restore-all plan targets captured A',requests.filter(r=>String(r.url).endsWith('restore-all')).at(-1).opts.headers['X-Pi-Gui-Conversation']==='A');
  setGitConversationScope('B');document.querySelector('#confirmCard .danger').click();await tick();
  ok('switch during restore-all confirmation executes no write',requests.filter(r=>String(r.url).endsWith('restore-all')).length===1);
  await restoreGitPath('A.txt',{},'A');ok('explicit captured API identity survives current B',requests.at(-1).opts.headers['X-Pi-Gui-Conversation']==='A');
  unsupported=true;
  setGitConversationScope('A');await refreshGitNow();openChangesPanel();await tick();
  [...document.querySelectorAll('.chg-row button')].find(b=>b.textContent==='撤销').click();await tick();
  document.querySelector('#confirmCard .danger').click();await tick();
  const feedback=()=>document.getElementById('toasts').textContent;
  ok('BUG-V100-15: unsupported restore gets platform guidance, not raw detail',
    /当前平台.*安全撤销.*Windows/.test(feedback())&&!feedback().includes('PRIVATE_DETAIL'));
  const prior=requests.filter(r=>String(r.url).endsWith('restore-all')).length;
  [...document.querySelectorAll('.chg-head button')].find(b=>b.textContent==='全部撤销').click();await tick();
  ok('BUG-V100-15: failed plan shows the same safe message and never submits restore-all',
    document.querySelector('#confirmLayer').hidden&&!feedback().includes('PRIVATE_DETAIL')
      &&requests.filter(r=>String(r.url).endsWith('restore-all')).length===prior+1);
  const {setUiLanguage}=await import('../public/ui-language.js');
  setUiLanguage('en');
  [...document.querySelectorAll('.chg-head button')].find(b=>b.textContent==='全部撤销').click();await tick();
  ok('BUG-V100-15: English UI gets English guidance for an unsupported restore',
    /platform.*safely revert.*Windows/i.test(document.querySelector('#toasts .ui4-feedback-toast:last-child').textContent)
      &&!feedback().includes('PRIVATE_DETAIL'));
  setUiLanguage('zh-CN');
  unsupported=false;
  lostAck=true;
  for(const all of [false,true]){
    const start=requests.length;
    [...document.querySelectorAll(all?'.chg-head button':'.chg-row button')].find(b=>b.textContent===(all?'全部撤销':'撤销')).click();await tick();
    document.querySelector('#confirmCard .danger').click();await tick();
    const sent=requests.slice(start);
    const writes=sent.filter(({url,opts})=>String(url).endsWith('/restore') || String(url).endsWith('/restore-all') && JSON.parse(opts.body).planned);
    const notice=document.querySelector('#toasts .ui4-feedback-toast:last-child').textContent;
    ok((all?'batch':'single')+' lost acknowledgment is unknown, not a definite rejection',
      /结果未知/.test(notice)&&!/未执行/.test(notice));
    ok('only one write; re-read the same conversation after the ambiguous response',
      writes.length===1 && sent.slice(sent.indexOf(writes[0])+1).some(r=>String(r.url).endsWith('status')&&r.opts.headers['X-Pi-Gui-Conversation']==='A'));
  }
  lostAck=false;
  setGitConversationScope('A');pendingStatus=true;const old=refreshGitNow();await tick();setGitConversationScope('B');await refreshGitNow();
  pendingStatus({ok:true,isRepo:true,files:[{path:'OLD_A.txt'}]});await old;
  ok('late A Changes status does not overwrite B',S.changes.files[0].path==='B.txt');
  const {seedRuntimeSnapshot,observeRuntimeFrame}=await import('../public/runtime-state.js');
  const owner=id=>({backendInstance:'backend',projectId:'project',repoId:'repo',workspaceId:'shared',workspaceEpoch:'epoch',
    conversationId:id,runtimeId:'rt-'+id,runtimeGeneration:'one',sessionId:'session-'+id});
  const item=id=>({conversationId:id,owner:owner(id),lifecycle:'ready',activity:'idle',revision:1,eventSequence:0});
  seedRuntimeSnapshot({backendInstance:'backend',items:[item('C'),item('D')]});
  setGitConversationScope('C');openChangesPanel();await refreshGitNow();await tick();
  const count=()=>document.querySelector('#chgFilterSession .chg-tab-n')?.textContent;
  const paths=()=>[...document.querySelectorAll('.chg-list .chg-path')].map(node=>node.textContent);
  const finish=id=>observeRuntimeFrame({type:'runtime_event',owner:owner(id),eventSequence:1,
    event:{type:'tool_execution_end',toolCallId:'same',toolName:'write',isError:false}});
  const {recordToolChange}=await import('../public/changes.js');
  recordToolChange('write',{path:'other/shared.js'});
  ok('Runtime ignores Classic ledger even in the same directory',count()==='0'&&paths().length===2);
  edited=true;finish('C');
  const deadline=Date.now()+5000;
  while(count()!=='1'&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
  ok('successful active Runtime completion refreshes the panel without reopening',count()==='1'&&document.querySelectorAll('.chg-sess').length===1);
  document.querySelector('#chgFilterSession').click();
  ok('session filter uses the exact marked path and keeps the Git total',paths().join()==='src/shared.js'
    &&document.querySelector('#chgFilterAll .chg-tab-n').textContent==='2');
  ok('filtering the inventory does not imply a session-only bulk revert',
    /全部撤销.*整个工作区/.test(document.querySelector('.chg-filter-note').textContent));
  setGitConversationScope('D');openChangesPanel();await refreshGitNow();await tick();
  ok('peer on same workspace sees all changes but none of C’s marks',paths().length===2&&count()==='0');
  setGitConversationScope('C');openChangesPanel();await refreshGitNow();
  ok('returning to C recovers the live ledger',count()==='1');
  const next={...owner('C'),runtimeGeneration:'two'};
  edited=false;
  observeRuntimeFrame({type:'runtime_state',owner:next,item:{...item('C'),owner:next,revision:2}});
  ok('restart immediately retires old marks and rejects stale completion',!document.querySelector('.chg-sess')&&!finish('C'));
  setGitConversationScope(null);
  pane.close();dom.window.close();console.log(`Runtime Git UI: ${checks}/${checks}`);
})().catch(e=>{console.error(e);process.exitCode=1;});
