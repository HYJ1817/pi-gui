const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
let checks=0;const check=(name,fn)=>{assert.ok(fn(),name);checks++;console.log('  ok '+name);};
const tick=()=>new Promise(r=>setTimeout(r,15));
async function until(fn){for(let i=0;i<200;i++){if(fn())return;await tick();}throw Error('UI timeout');}
(async()=>{
 const dom=new JSDOM(fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8'),{url:'http://127.0.0.1/'});
 global.Event=dom.window.Event;
 Object.assign(global,{window:dom.window,document:dom.window.document,localStorage:dom.window.localStorage,CustomEvent:dom.window.CustomEvent,MutationObserver:dom.window.MutationObserver,requestAnimationFrame:fn=>setTimeout(fn,0),cancelAnimationFrame:clearTimeout});
 const {S}=await import('../public/state.js');const {initRightPane}=await import('../public/right-pane.js');
 const {configureSecondaryPane}=await import('../public/ui/secondary-surface.js');
 const git=await import('../public/git.js'),model=await import('../public/diff-comments.js');
 Object.assign(S,{cwd:'C:\\range-fixture',state:{sessionId:'range-session'},workspaceGeneration:1,switching:false,bridgeState:'ready',hasProject:true,submitting:false,stopping:false});
 configureSecondaryPane(initRightPane());
 const backend=require('./fixtures/review-comment-backend.cjs')(()=>S.cwd+'|'+S.state.sessionId);
 let diff='@@ -1,4 +1,5 @@\n before\n-old\n+new\n+extra\n after\n tail\n', staged='',truncated=false;
 const writes=[];let holdDiff=false,releaseDiff;
 global.fetch=async(url,options={})=>{
   if(String(url).endsWith('/api/review-comments'))return backend.response(options);
   if(options.method==='POST')writes.push(String(url));
   const body=String(url).endsWith('/api/git/status')?{ok:true,isRepo:true,projectRoot:S.cwd,files:[{path:'a.js',status:'M',additions:2,deletions:1}]}:{ok:true,working:diff,staged,binary:false,truncated};
   if(holdDiff&&String(url).endsWith('/api/git/diff')){holdDiff=false;return new Promise(resolve=>{releaseDiff=()=>resolve({json:async()=>body});});}
   return {json:async()=>body};
 };
 const rows=()=>[...document.querySelectorAll('.chg-block[data-review-section=working] .d-row')];
 const click=(i,shift=false)=>rows()[i].querySelector('.d-gutter').dispatchEvent(new window.MouseEvent('click',{bubbles:true,shiftKey:shift}));
 const editors=()=>[...document.querySelectorAll('.d-review-editor')];
 const rangeEditor=()=>editors().find(e=>JSON.parse(e.dataset.anchor).range);
 const input=(editor,text)=>{const t=editor.querySelector('textarea');t.value=text;t.dispatchEvent(new window.Event('input',{bubbles:true}));};
 const action=(editor,text)=>[...editor.querySelectorAll('button')].find(b=>b.textContent===text);
 const refresh=async()=>{await git.refreshGitNow();if(document.querySelector('.chg-diff').hidden)document.querySelector('.chg-main').click();await until(()=>rows().length>0);};
 git.openChangesPanel();await until(()=>document.querySelector('#btnReviewStorage')?.textContent==='评论已同步');await refresh();
 click(0);input(editors()[0],'original single draft');
 click(4,true);
 check('Shift click selects five code rows with a lightweight action',()=>document.querySelectorAll('.d-row.range-selected').length===5&&document.querySelector('.d-review-range-action button'));
 check('selection does not overwrite a single-line draft',()=>editors()[0].querySelector('textarea').value==='original single draft');
 check('selected gutters expose an accessible pressed state',()=>rows().slice(0,5).every(r=>r.querySelector('.d-gutter').getAttribute('aria-pressed')==='true'));
 document.querySelector('#input').value='已有对话草稿';
 const quote=document.querySelector('.d-review-range-action button[aria-label^="引用 Diff 选区"]');
 const code=rows()[2].querySelector('.dl'), originalCode=code.textContent;
 code.textContent='+replaced';quote.click();
 check('中间行文本改变但原标签还在时拒绝引用并保留选区',()=>document.querySelector('#input').value==='已有对话草稿'
   && document.querySelector('.d-review-range-status').textContent.includes('重新选择') && quote.isConnected);
 code.textContent=originalCode;
 const root=rows()[2].closest('.diff'), fingerprint=root.dataset.fingerprint;
 root.dataset.fingerprint='changed';quote.click();
 check('指纹变化时拒绝引用',()=>document.querySelector('#input').value==='已有对话草稿');
 root.dataset.fingerprint=fingerprint;
 document.querySelector('#input').readOnly=true;quote.click();
 check('只读输入框不被修改，允许重试',()=>document.querySelector('#input').value==='已有对话草稿'
   && document.querySelector('.d-review-range-status').textContent.includes('不可写入') && quote.isConnected);
 document.querySelector('#input').readOnly=false;
 quote.click();await tick();
 check('Diff 选区按原始加减标记追加到当前对话草稿且不自动发送',()=>document.querySelector('#input').value.startsWith('已有对话草稿\n\n')
   && document.querySelector('#input').value.includes('\n before\n-old\n+new\n+extra\n after\n')
   && document.querySelector('#input').value.includes('```diff') && writes.every(url=>url.endsWith('/api/git/diff')));
 check('引用成功后仍保留选区，可继续添加区间评论',()=>document.querySelectorAll('.d-row.range-selected').length===5
   && document.querySelector('.d-review-range-action button').textContent==='添加区间评论');
 document.querySelector('.d-review-range-action button[aria-label^="解释这段改动"]').click();await tick();
 check('解释选区只追加问题和原文，不发送',()=>document.querySelector('#input').value.includes('请解释以下 Diff 选区')
   && document.querySelector('#input').value.split('```diff').length===3 && writes.every(url=>url.endsWith('/api/git/diff')));
 document.querySelector('.d-review-range-action button').click();
 check('range editor keeps the other draft and receives focus',()=>rangeEditor()&&editors().length===2&&document.activeElement===rangeEditor().querySelector('textarea'));
 await refresh();
 check('a blank range editor and its focus survive an asynchronous list refresh',()=>rangeEditor()&&rangeEditor().querySelector('textarea').value===''&&document.activeElement===rangeEditor().querySelector('textarea'));
 input(rangeEditor(),'range review');backend.error='comment_storage_write_failed';action(rangeEditor(),'保存评论').click();await tick();
 check('failed range save preserves both drafts',()=>rangeEditor().querySelector('textarea').value==='range review'&&editors()[0].querySelector('textarea').value==='original single draft'&&model.commentsForScope().length===0);
 backend.error=null;action(rangeEditor(),'保存评论').click();await until(()=>model.commentsForScope().length===1);
 check('range saves once and leaves the single-line draft intact',()=>!rangeEditor()&&editors().length===1&&document.querySelectorAll('.d-review-range-marker').length===1);
 check('every selected row receives a saved range marker background',()=>document.querySelectorAll('.d-row.has-range-comment').length===5);
 action(editors()[0],'保存评论').click();await until(()=>model.commentsForScope().length===2);
 check('single line and range can share their first coordinate',()=>model.commentsForScope().some(c=>!c.anchor.range)&&model.commentsForScope().some(c=>c.anchor.range));
 click(1);click(5,true);document.querySelector('.d-review-range-action button').click();input(rangeEditor(),'overlap');action(rangeEditor(),'保存评论').click();await tick();
 check('overlapping range refuses saving with an explicit error',()=>model.commentsForScope().length===2&&rangeEditor().querySelector('.err')?.textContent.includes('重叠'));
 action(rangeEditor(),'取消').click();
 document.querySelector('.d-review-range-marker').click();input(rangeEditor(),'edited range');
 await refresh();
 check('refresh restores a valid range draft and retains its full anchor',()=>rangeEditor()?.querySelector('textarea').value==='edited range'&&JSON.parse(rangeEditor().dataset.anchor).range.lines.length===5);
 action(rangeEditor(),'保存修改').click();await until(()=>!rangeEditor());
 check('editing from range marker updates only that comment',()=>model.commentsForScope().find(c=>c.anchor.range).text==='edited range'&&model.commentsForScope().find(c=>!c.anchor.range).text==='original single draft');
 click(0);rows()[2].querySelector('.d-gutter').dispatchEvent(new window.KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true,cancelable:true}));
 check('Shift Enter offers the same keyboard range',()=>document.querySelectorAll('.range-selected').length===3);
 rows()[2].querySelector('.d-gutter').dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 check('Esc cancels selection without closing existing editor or panel',()=>!document.querySelector('.d-review-range-action')&&!document.querySelector('.range-selected')&&editors().length===1&&document.querySelector('.chg-diff').hidden===false);
 action(editors()[0],'取消').click();
 document.querySelector('#btnChangesReview').click();await tick();
 check('summary includes range and single line feedback',()=>document.querySelectorAll('.review-item').length===2&&document.querySelector('.review-feedback-preview').value.includes('含增删，5 个 Diff 行'));
 document.querySelector('#input').disabled=false;document.querySelector('#input').value='keep draft  ';
 [...document.querySelectorAll('#modalCard button')].find(b=>b.textContent==='填入当前会话').click();await tick();
 check('fill appends without sending or changing user draft prefix',()=>document.querySelector('#input').value.startsWith('keep draft  \n\n')&&writes.every(url=>url.endsWith('/api/git/diff')));
 // Hold an older context response, then replace the list on the same surface.
 holdDiff=true;[...document.querySelectorAll('.chg-ctx')].find(b=>b.textContent==='20 行').click();await until(()=>releaseDiff);
 diff=diff.replace('+new','+changed');await refresh();document.querySelector('#btnChangesReview').click();await tick();
 check('interior changes mark range stale while its single remains live',()=>document.querySelectorAll('.review-stale').length===1&&model.commentsForScope().find(c=>!c.anchor.range).stale===false);
 releaseDiff();await tick();
 check('an older detached Diff response cannot revalidate a changed range',()=>model.commentsForScope().find(c=>c.anchor.range).stale===true);
 check('an older detached response cannot clear newer confirmation evidence',()=>model.commentsForScope().every(c=>c.verified===true));
 const rangeItem=[...document.querySelectorAll('.review-item')].find(i=>i.textContent.includes('edited range'));
 action(rangeItem,'删除').click();await until(()=>model.commentsForScope().length===1);
 check('stale ranges remain deletable from summary',()=>model.commentsForScope().every(c=>!c.anchor.range));
 [...document.querySelectorAll('#modalCard button')].find(b=>b.textContent==='关闭').click();
 diff='@@ -0,0 +1,21 @@\n'+Array.from({length:21},(_,i)=>'+'+i).join('\n');await refresh();click(0);click(20,true);
 check('oversized selection is refused with a live explanation',()=>!document.querySelector('.range-selected')&&document.querySelector('.d-review-range-status').textContent.includes('20'));
 staged=diff;await refresh();click(0);document.querySelector('.chg-block[data-review-section=staged] .d-gutter').dispatchEvent(new window.MouseEvent('click',{bubbles:true,shiftKey:true}));
 check('cross-section Shift click cannot create a range',()=>!document.querySelector('.range-selected'));
 const quoteButton=()=>document.querySelector('.d-review-range-action button[aria-label^="引用 Diff 选区"]');
 const marker='\\ No newline at end of file';
 staged='';
 for(const [label,body] of [['增加','-foo\n'+marker+'\n+foo'],['删除','-foo\n+foo\n'+marker]]) {
   diff='@@ -1 +1 @@\n'+body+'\n';await refresh();click(0);click(1,true);
   document.querySelector('#input').value='';quoteButton().click();
   check('仅'+label+'文件末尾换行时，原位保留换行标记',()=>document.querySelector('#input').value.includes('\n'+body+'\n'));
 }
 diff='@@ -1,2 +1,2 @@\n ```\n-old\n+new\n';await refresh();click(2);click(0,true);
 const classic=document.querySelector('#input');
 classic.value='';quoteButton().click();
 check('逆向选择含 Markdown 围栏的代码时按原顺序安全引用',()=>classic.value.includes('````diff\n ```\n-old\n+new\n````'));
 const classicDraft=classic.value, oldQuote=quoteButton();
 const {setGitConversationScope}=await import('../public/api.js');
 const {seedRuntimeSnapshot}=await import('../public/runtime-state.js');
 const {showRuntimeConversation,runtimeViewElement}=await import('../public/ui/workspace-surface.js');
 const draft={conversationId:'draft-a',kind:'project',projectDraft:true,provisional:true,hasHistory:false,
   nativeSessionId:null,owner:null,lifecycle:'dormant',activity:'idle',revision:1,
   workspace:{cwd:S.cwd,projectId:'project',workspaceId:'workspace',workspaceEpoch:'epoch'}};
 const seedDraft=item=>seedRuntimeSnapshot({backendInstance:'range-backend',items:[item]});
 seedDraft(draft);setGitConversationScope(draft.conversationId);showRuntimeConversation();
 runtimeViewElement().innerHTML='<div class="runtime-conversation" data-conversation-id="draft-a"><div class="rtc-composer"><textarea></textarea></div></div>';
 const runtime=runtimeViewElement().querySelector('textarea');
 let edits=0;runtime.addEventListener('input',()=>edits++);
 runtime.value='未发送的首条消息';
 await refresh();click(0);click(2,true);
 oldQuote.click();
 check('切到项目草稿后旧引用入口不能写入任何输入框',()=>!oldQuote.isConnected&&edits===0&&classic.value===classicDraft);
 quoteButton().click();
 check('新建项目首条草稿可引用，不要求启动 Agent',()=>runtime.value.startsWith('未发送的首条消息\n\n')
   &&runtime.value.includes('+new')&&edits===1&&classic.value===classicDraft&&document.activeElement===runtime);
 const saved=runtime.value, firstQuote=quoteButton();
 seedDraft({...draft,revision:2,workspace:{...draft.workspace,workspaceEpoch:'replacement'}});
 firstQuote.click();
 check('同名项目草稿的工作区换代后拒绝旧引用',()=>runtime.value===saved&&edits===1);
 seedDraft({...draft,revision:3,projectDraft:false,provisional:false,hasHistory:true});
 await refresh();click(0);click(2,true);quoteButton().click();
 check('未启动的历史会话不冒充新建项目草稿',()=>runtime.value===saved&&edits===1);
 console.log(`Diff range UI: ${checks}/${checks}; failed=0; skipped=0`);
 dom.window.close();
})().catch(e=>{console.error(e);process.exitCode=1;});
