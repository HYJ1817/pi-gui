/* Real production ES modules/CSS and native input; all data is offline fixture data. */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
if (!process.versions.electron) {
  // Disposable project/profile writes must stay outside the real checkout.
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-session-background-'));
  const out = process.env.BACKGROUND_OUT || path.join(world, 'evidence');
  fs.mkdirSync(out, { recursive: true });
  const env = { ...process.env, BACKGROUND_WORLD: world, BACKGROUND_OUT: out }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename, '--no-sandbox'], { env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  // The Node parent owns fixture files on Windows hosts where Electron may create a window but cannot write to TEMP.
  require('node:readline').createInterface({ input: child.stdout }).on('line', line => {
    const file = /^EVIDENCE ([\w-]+\.(?:json|png)) (\S+)$/.exec(line);
    if (file) fs.writeFileSync(path.join(out, file[1]), Buffer.from(file[2], 'base64'));
    else console.log(line);
  });
  child.on('exit', code => { process.exitCode = code === 0 ? 0 : 1; });
  child.on('error', error => { console.error(error); process.exitCode = 1; });
} else run().catch(error => { console.error(error); require('electron').app.exit(1); });

async function run() {
  const { app, BrowserWindow } = require('electron');
  const world = process.env.BACKGROUND_WORLD, out = process.env.BACKGROUND_OUT || path.join(world, 'evidence');
  app.setPath('userData', path.join(world, 'profile')); app.on('window-all-closed', () => {});
  let win, harness; const checks = [], errors = [], shots = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const read = source => win.webContents.executeJavaScript(source, true);
  function check(pass, name, detail) { checks.push({ pass: !!pass, name, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass ? '' : ' ' + JSON.stringify(detail))); }
  async function waitFor(test) { for (let i = 0; i < 80; i++) { if (await read(test)) return; await sleep(50); } throw Error('condition timed out: ' + test); }
  function writeEvidence(name, bytes) {
    return new Promise((resolve, reject) => process.stdout.write(`EVIDENCE ${name} ${Buffer.from(bytes).toString('base64')}\n`, err => err ? reject(err) : resolve()));
  }
  async function shot(name) {
    await writeEvidence(name + '.png', (await win.webContents.capturePage()).toPNG());
    shots.push(path.join(out, name + '.png'));
  }
  async function click(selector) {
    const point = await read(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('missing '+${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`);
    win.webContents.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 }); await sleep(100);
  }
  async function keyEnter() {
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await sleep(100);
  }
  const timeout = setTimeout(() => { console.error('background window timeout'); app.exit(1); }, 180000);
  try {
    await app.whenReady();
    harness = spawn(process.execPath, [path.join(ROOT, 'tests/visual-harness.cjs')], {
      cwd: world, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HARNESS_PORT: '0', VISUAL_PUBLIC_ROOT: process.env.VISUAL_ASSETS_ROOT || path.join(ROOT, 'public'), VISUAL_UPLOAD_DIR: path.join(world, 'uploads') },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    harness.stderr.on('data', data => errors.push(String(data)));
    const origin = await new Promise((resolve, reject) => {
      let output = ''; const timer = setTimeout(() => reject(Error('harness timeout')), 15000);
      harness.stdout.on('data', data => { output += data; const match = output.match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
      harness.on('error', reject);
    });
    win = new BrowserWindow({ width: 1280, height: 950, show: true, useContentSize: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    win.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      if (level >= 3) errors.push(`${message} (${String(sourceId || '').split('/').pop()}:${line})`);
    });
    await win.loadURL(origin); await sleep(1500); win.focus(); win.webContents.focus(); win.webContents.debugger.attach('1.3');
    await read(`(async()=>{
      window.ST=await import('/state.js');window.M=await import('/messages.js');window.P=await import('/projects.js');window.SESS=await import('/sessions.js');
      window.AP=await import('/approval.js');window.WS=await import('/ui/workspace-surface.js');window.RS=await import('/runtime-state.js');window.NAV=await import('/runtime-nav.js');
      window.commands=[];window.runtimeActions=[];window.otherWrites=[];window.snapshot={ok:true,backendInstance:'fixture-backend',liveCount:0,totalCount:1,limit:2,hardLimit:3,items:[
        {conversationId:'old-empty',kind:'project',title:'新会话',unstartedProjectSession:true,owner:null,revision:1,lifecycle:'dormant',activity:'idle',createdAt:'0',workspace:{projectId:'project',workspaceId:'project-project',workspaceEpoch:'epoch',cwd:'C:/fixture/project-A'}}
      ]};
      window.fixtureCwd='C:/fixture/project-A';window.fixtureOther='C:/fixture/project-B';
      window.fixtureModel={provider:'fixture-provider',id:'fixture-model',name:'Fixture Model',reasoning:true};
      Object.assign(ST.S,{cwd:fixtureCwd,hasProject:true,bridgeState:'ready',switching:false,submitting:false,stopping:false,fallbackActive:false,modelSwitchPending:false,
        state:{sessionId:'native-A',model:fixtureModel,thinkingLevel:'low'}});
      ST.el.input.disabled=false;ST.el.composerBox.classList.remove('is-locked');
      const original=window.fetch.bind(window);window.fetch=async(url,opt={})=>{
        const u=new URL(String(url),location.href),body=opt.body?JSON.parse(opt.body):null;let value;
        if(u.pathname==='/api/projects'&&!body)value={ok:true,active:fixtureCwd,items:[{path:fixtureCwd,name:'Fixture Project A'},{path:fixtureOther,name:'Fixture Project B'}]};
        else if(u.pathname==='/api/sessions')value={ok:true,hasProject:true,sessions:[{id:'aaaaaaaaaaaaaaaa',sessionId:'native-A',title:'A background task',current:true,updatedAt:Date.now()},{id:'bbbbbbbbbbbbbbbb',sessionId:'native-B',title:'B saved conversation',current:false,updatedAt:Date.now()}]};
        else if(u.pathname==='/api/sessions/history')value={ok:true,messages:[{role:'assistant',text:'B persisted result',userIndex:0}]};
        else if(u.pathname==='/api/worktrees')value={ok:true,projectId:'project',items:[]};
        else if(u.pathname==='/api/runtime-sessions'&&!body)value=snapshot;
        else if(u.pathname==='/api/runtime-sessions'){
          runtimeActions.push(body);
          if(body.action==='open-session'){
            const existing=body.args?.session==='bbbbbbbbbbbbbbbb',conversationId=existing?'B-runtime':'R-new';
            let item=snapshot.items.find(i=>i.conversationId===conversationId);
            if(!item){
              const nativeSessionId=existing?'native-B':null;
              const owner={backendInstance:'fixture-backend',projectId:'project',repoId:'repo',workspaceId:'project-project',workspaceEpoch:'epoch',conversationId,runtimeId:'runtime-'+conversationId,runtimeGeneration:'generation',sessionId:nativeSessionId};
              item={conversationId,kind:'project',title:existing?'B saved conversation':'新会话',sessionName:existing?'B saved conversation':'新会话',nativeSessionId,owner,revision:1,lifecycle:existing?'ready':'starting',activity:'idle',createdAt:String(snapshot.items.length),workspace:{projectId:'project',repoId:'repo',workspaceId:'project-project',workspaceEpoch:'epoch',cwd:body.args.project,branch:''}};
              snapshot={...snapshot,items:[...snapshot.items,item],liveCount:snapshot.liveCount+1,totalCount:snapshot.totalCount+1};
            }
            value={ok:true,conversationId,owner:item.owner,item};
          }else {
            let data={models:[fixtureModel],messages:[]};
            if(body.command?.type==='get_state') data={model:fixtureModel,thinkingLevel:'low'};
            if(body.command?.type==='get_available_thinking_levels') data={levels:['off','low','high']};
            value={ok:true,owner:body.owner,data};
          }
        }
        else if(u.pathname==='/api/command'){commands.push(body);value={ok:true};}
        else if(opt.method&&opt.method!=='GET'&&u.pathname!=='/api/logs/events'){otherWrites.push(u.pathname);return original(url,opt);}
        else return original(url,opt);
        return new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
      };
      await P.loadProjects();await SESS.refreshSidebarSessions();
      M.rebuildFromMessages([{role:'user',content:'A long task'}]);M.setStreaming(true);
      M.onMessageStart({message:{role:'assistant',content:[]}});M.onMessageUpdate({assistantMessageEvent:{type:'text_delta',contentIndex:0,delta:'A unfinished output'}});
      window.originalThread=ST.S.thread;
    })()`);
    await waitFor(`!!document.querySelector('button[aria-label="切换会话：B saved conversation"]')`);
    const other = 'button[aria-label="切换会话：B saved conversation"]', primary = 'button[aria-label="切换会话：A background task"]';
    await click(other); await waitFor(`WS.workspaceView()==='runtime'&&document.querySelector('.rtc-title').textContent.includes('B saved conversation')`);
    const bSwitch = await read(`({view:WS.workspaceView(),streaming:ST.S.streaming,sameThread:ST.S.thread===originalThread,text:ST.S.thread?.textContent||'',commands:[...commands],runtimeOutput:document.querySelector('#runtimeView .rtc-output').textContent,owner:RS.runtimeStore.get('B-runtime')?.owner})`);
    check(bSwitch.view==='runtime'&&bSwitch.streaming&&bSwitch.sameThread&&bSwitch.text.includes('A unfinished output')
      &&bSwitch.owner?.sessionId==='native-B'&&!bSwitch.runtimeOutput.includes('A unfinished output')&&bSwitch.commands.length===0,
      'A -> B opens B runtime while A keeps streaming and sends no switch/abort', bSwitch);
    await read(`M.onMessageUpdate({assistantMessageEvent:{type:'text_delta',contentIndex:0,delta:' continuing in background'}})`);
    await read(`document.querySelector(${JSON.stringify(primary)}).focus()`); await keyEnter();
    check(await read(`WS.workspaceView()==='chat'&&ST.S.thread===originalThread&&ST.S.thread.textContent.includes('continuing in background')`), 'keyboard returns to A with live output retained');
    for (let i=0;i<6;i++) {
      await click(`button[aria-label^="并行会话：B saved conversation"]`);
      await click(primary);
    }
    check(await read(`WS.workspaceView()==='chat'&&ST.S.thread===originalThread&&ST.S.streaming&&ST.S.state.sessionId==='native-A'&&commands.length===0`), 'six rapid A/B round trips preserve task identity and mounted messages');
    await click('#navNew');
    await waitFor(`!!document.querySelector('.new-session-surface textarea')`);
    for (let i=0;i<5;i++) { await click('#navNew'); await click('#btnTopbarNew'); }
    const empty = await read(`({focused:document.activeElement===document.querySelector('.new-session-surface textarea'),
      disabled:document.querySelector('.new-session-surface button[type="submit"]').disabled,
      openCount:runtimeActions.filter(c=>c.action==='open-session').length,oldEmpty:!!document.querySelector('[data-conversation-id="old-empty"]'),
      classicNew:commands.some(c=>c.type==='new_session'),streaming:ST.S.streaming,sameThread:ST.S.thread===originalThread})`);
    check(empty.focused&&empty.disabled&&empty.openCount===1&&!empty.oldEmpty&&!empty.classicNew&&empty.streaming&&empty.sameThread,
      'ten New Chat clicks reuse one empty draft with no launch or empty sidebar history', empty);
    const setDraft = text => read(`(()=>{const input=document.querySelector('.new-session-surface textarea');input.value=${JSON.stringify(text)};input.dispatchEvent(new Event('input'));})()`);
    await setDraft('比较 Parser、Renderer 和 Storage 的耗时。');
    const otherPlus = 'button[aria-label="在「Fixture Project B」中新对话"]';
    const currentPlus = 'button[aria-label="在「Fixture Project A」中新对话"]';
    await click(otherPlus);
    check(await read(`document.querySelector('.new-session-project').textContent==='Fixture Project B'
      &&document.querySelector('.new-session-surface textarea').value===''&&ST.S.cwd===fixtureCwd&&!otherWrites.includes('/api/projects/activate')`),
      'other project opens its own draft without switching the active workspace');
    await setDraft('A separate English draft for the second project');
    await click(currentPlus);
    check(await read(`document.querySelector('.new-session-surface textarea').value.startsWith('比较 Parser')`), 'project plus restores only the requested draft');
    for (const [width,height] of [[1320,820],[700,600]]) {
      win.setContentSize(width,height);
      for (const theme of ['dark','light']) {
        await read(`(async()=>{await (await import('/theme.js')).setThemePreference('${theme}')})()`);
        await sleep(160);
        const layout = await read(`(()=>{const input=document.querySelector('.new-session-surface textarea');const rect=input.getBoundingClientRect();return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,theme:document.documentElement.dataset.theme,fits:rect.width>0&&rect.left>=0&&rect.right<=innerWidth&&rect.bottom<=innerHeight}})()`);
        check(layout.width===width&&layout.height===height&&layout.theme===theme&&layout.fits, 'draft composer fits '+width+' '+theme, layout);
        await shot(`new-draft-${width}-${theme}`);
      }
    }
    win.setContentSize(1280,950);
    await keyEnter(); await keyEnter();
    await waitFor(`RS.runtimeStore.get('R-new')?.item.lifecycle==='starting'`);
    check(await read(`runtimeActions.filter(c=>c.action==='open-session'&&c.args.requestId).length===1
      &&!runtimeActions.some(c=>c.command?.type==='prompt')&&document.querySelector('.new-session-surface textarea').readOnly`),
      'one explicit send launches once and waits for the native session identity');
    await read(`(()=>{const starting=snapshot.items.find(i=>i.conversationId==='R-new');const owner={...starting.owner,sessionId:'native-new'};
      const ready={...starting,owner,nativeSessionId:'native-new',revision:2,lifecycle:'ready'};
      snapshot={...snapshot,items:snapshot.items.map(i=>i===starting?ready:i)};RS.seedRuntimeSnapshot(snapshot);})()`);
    await waitFor(`WS.workspaceView()==='runtime'&&document.querySelector('.rtc-title').textContent.includes('新会话')`);
    check(await read(`(()=>{const prompts=runtimeActions.filter(c=>c.command?.type==='prompt');return prompts.length===1&&prompts[0].owner.sessionId==='native-new'
      &&prompts[0].command.message.startsWith('比较 Parser')&&ST.S.streaming&&ST.S.thread===originalThread&&document.querySelector('.rtc-state').hidden})()`),
      'first message reaches exactly the ready owner and ready idle text is hidden');
    check(await read(`(()=>{const prompt=runtimeActions.findIndex(c=>c.command?.type==='prompt');return prompt>0
      &&runtimeActions.slice(0,prompt).some(c=>c.owner?.sessionId==='native-new'&&c.command?.type==='get_state')
      &&runtimeActions.slice(0,prompt).some(c=>c.owner?.sessionId==='native-new'&&c.command?.type==='get_available_thinking_levels')})()`),
      'the first message follows owner-bound readback of the active project model and reasoning');
    await read(`(()=>{const record=RS.runtimeStore.get('R-new');const owner=record.owner;
      RS.observeRuntimeFrame({type:'runtime_event',owner,eventSequence:1,event:{type:'message_start',message:{role:'user',content:'比较 Parser、Renderer 和 Storage 的耗时。'}}});
      RS.observeRuntimeFrame({type:'runtime_state',owner,item:{...record.item,revision:3,error:'generation_failed'}});})()`);
    await waitFor(`!!document.querySelector('.rtc-output .turn-outcome[data-state="failed"]')`);
    for (const [width,height] of [[1320,820],[700,600]]) {
      win.setContentSize(width,height);
      for (const theme of ['dark','light']) {
        await read(`(async()=>{await (await import('/theme.js')).setThemePreference('${theme}')})()`);
        await sleep(160);
        check(await read(`document.querySelector('.rtc-state').hidden&&document.querySelector('.rtc-generation-notice').textContent===''
          &&document.querySelectorAll('.rtc-output .turn-outcome[data-state="failed"]').length===1`), 'one inline failure and no header warning '+width+' '+theme);
        await shot(`failed-turn-${width}-${theme}`);
      }
    }
    win.setContentSize(1280,950);
    await click(primary);
    await read(`AP.observeApprovalEvent({type:'extension_ui_request',id:'classic-approval-A',method:'confirm',title:'A fixture approval',message:'Only A may decide'},ST.S)`);
    await waitFor(`!![...document.querySelectorAll('#confirmCard button')].find(b=>b.textContent==='稍后处理')`);
    await read(`document.querySelectorAll('#confirmCard button').forEach(b=>{if(b.textContent==='稍后处理')b.id='deferA'})`); await click('#deferA');
    // B is now a live runtime row, not the classic history row: keep A's
    // deferred approval parked while B's own workspace stays focused.
    await click(`button[aria-label^="并行会话：B saved conversation"]`);
    check(await read(`AP.approvalSnapshot().pending.length===1&&!commands.some(c=>c.type==='extension_ui_response')&&!document.querySelector('#btnPendingClassicApproval').hidden`), 'A approval is deferred while B is viewed, without cancellation or auto-approval');
    for (const theme of ['light','dark']) { await read(`document.documentElement.dataset.theme='${theme}'`); await sleep(180); await shot(theme + '-background-runtime'); }
    await click('#btnPendingClassicApproval'); await waitFor(`document.querySelector('#confirmCard').textContent.includes('A fixture approval')`);
    await read(`document.querySelectorAll('#confirmCard button').forEach(b=>{if(b.textContent==='允许一次')b.id='allowA'})`); await click('#allowA');
    check(await read(`commands.filter(c=>c.type==='extension_ui_response').length===1&&commands.find(c=>c.type==='extension_ui_response').id==='classic-approval-A'&&WS.workspaceView()==='chat'`), 'resumed approval sends exactly one response to A request');
    await click(`button[aria-label^="并行会话：B saved conversation"]`); await click('#runtimeView textarea');
    await read(`M.onSettled()`);
    check(await read(`document.activeElement===document.querySelector('#runtimeView textarea')&&WS.workspaceView()==='runtime'`), 'background completion does not steal focus from B runtime');
    await read(`(async()=>{
      window.owners={};window.seq={RA:0,RB:0};window.emit=(id,event)=>RS.observeRuntimeFrame({type:'runtime_event',owner:owners[id],eventSequence:++seq[id],event});
      snapshot={ok:true,backendInstance:'fixture-backend',liveCount:2,totalCount:2,limit:3,hardLimit:3,items:['RA','RB'].map((id,i)=>{
        const owner=owners[id]={backendInstance:'fixture-backend',projectId:'project',repoId:'repo',workspaceId:id,workspaceEpoch:'epoch',conversationId:id,runtimeId:'runtime-'+id,runtimeGeneration:'generation',sessionId:'native-'+id};
        return {conversationId:id,title:id+' independent task',owner,revision:1,lifecycle:'ready',activity:'running',createdAt:String(i),workspace:{projectId:'project',repoId:'repo',workspaceId:id,workspaceEpoch:'epoch',branch:id}};
      })};RS.seedRuntimeSnapshot(snapshot);await NAV.loadRuntimeNav({path:fixtureCwd},{parent:document.querySelector('#pjSessionsBox')});
      for(const id of ['RA','RB']){emit(id,{type:'message_update',assistantMessageEvent:{type:'text_delta',delta:id+' output'}});emit(id,{type:'message_end',message:{role:'assistant',usage:{input:id==='RA'?11:22,output:3}}});emit(id,{type:'tool_execution_start',toolCallId:'same-tool',toolName:id+' tool'});emit(id,{type:'extension_ui_request',id:'same-approval',method:'confirm',title:id+' approval'});}
    })()`);
    await click('.pj-runtime[data-conversation-id="RA"] .pj-sess-primary');
    await waitFor(`WS.workspaceView()==='runtime'&&document.querySelector('.rtc-title').textContent.includes('RA')`);
    const raScope = await read(`(async()=>{const btn=document.querySelector('.rtc-output .message-usage');btn?.click();const pop=document.querySelector('#messageUsagePopover');const usage=pop&&!pop.hidden?pop.querySelector('.usage-pop-value[data-kind="input"]')?.textContent:'';(await import('/ui/usage-popover.js')).closeUsagePopover();return {out:document.querySelector('.rtc-output')?.textContent,usage,tools:document.querySelector('.ui2-runtime-tools')?.textContent,approvals:document.querySelector('.rtc-approvals')?.textContent}})()`);
    check(raScope.out?.includes('RA output')&&raScope.out?.includes('RA tool')&&!raScope.out?.includes('RB')&&raScope.usage==='11'&&raScope.tools?.includes('RA tool')&&raScope.approvals?.includes('RA approval'), 'RA output, tokens, tool and approval are owner-scoped', raScope);
    await read(`document.querySelectorAll('.rtc-composer-actions button').forEach(b=>{if(b.textContent==='停止')b.id='stopRA'})`); await click('#stopRA');
    await click('.pj-runtime[data-conversation-id="RB"] .pj-sess-primary');
    const stopScope = await read(`(async()=>{const btn=document.querySelector('.rtc-output .message-usage');btn?.click();const pop=document.querySelector('#messageUsagePopover');const usage=pop&&!pop.hidden?pop.querySelector('.usage-pop-value[data-kind="input"]')?.textContent:'';(await import('/ui/usage-popover.js')).closeUsagePopover();return {aborts:runtimeActions.filter(a=>a.command?.type==='abort').length,owner:runtimeActions.find(a=>a.command?.type==='abort')?.owner?.conversationId,rbState:RS.runtimeStore.get('RB')?.item?.activity,out:document.querySelector('.rtc-output')?.textContent,usage}})()`);
    check(stopScope.aborts===1&&stopScope.owner==='RA'&&stopScope.rbState==='running'&&stopScope.out?.includes('RB output')&&!stopScope.out?.includes('RA output')&&stopScope.usage==='22', 'Stop RA does not stop or mix RB', stopScope);
    await read(`document.querySelectorAll('.rtc-approvals button').forEach(b=>{if(b.textContent==='确认')b.id='allowRB'})`); await click('#allowRB');
    check(await read(`runtimeActions.filter(a=>a.command?.type==='extension_ui_response').length===1&&runtimeActions.find(a=>a.command?.type==='extension_ui_response').owner.conversationId==='RB'&&RS.runtimeStore.get('RA').approvals.length===1`), 'equal approval IDs remain scoped to RB while RA stays pending');
    await shot('runtime-B-owner-isolation');
    await read(`document.querySelectorAll('.project:not(.active) .pj-select')[0]?.click()`);
    check(await read(`WS.workspaceView()==='runtime'&&ST.S.cwd===fixtureCwd&&!otherWrites.includes('/api/projects/activate')&&!document.querySelector('.project:not(.active)').nextElementSibling.hidden`), 'project title expands its preview without switching workspace or leaving the running view');
    check(await read(`!commands.some(c=>['abort','switch_session','new_session'].includes(c.type))&&!document.querySelector('#toasts').textContent.includes('正在生成回答')`), 'normal background navigation emits no destructive classic command or old restriction notice');
    const restored = await read(`(()=>{const items=snapshot.items.map(item=>({...item,revision:10,activity:'idle',nativeSessionId:item.owner.sessionId,lifecycle:item.conversationId==='RA'?'dormant':'ready',owner:item.conversationId==='RA'?null:item.owner}));return {...snapshot,items}})()`);
    // Install fixture transport before ES modules execute on a real page reload.
    // The backend snapshot is authoritative: RA has exited; RB is still reachable.
    await win.webContents.debugger.sendCommand('Page.enable');
    await win.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{
      const snapshot=${JSON.stringify(restored)},original=window.fetch.bind(window);window.recoveryActions=[];
      window.fetch=async(url,opt={})=>{const u=new URL(String(url),location.href),body=opt.body?JSON.parse(opt.body):null;let value;
        if(u.pathname==='/api/worktrees')value={ok:true,projectId:'project',items:[]};
        else if(u.pathname==='/api/runtime-sessions'&&!body&&u.searchParams.has('conversationId')){const id=u.searchParams.get('conversationId'),item=snapshot.items.find(i=>i.conversationId===id);value={ok:true,locator:{conversationId:id,projectId:'project',workspaceId:id,workspaceEpoch:'epoch',nativeSessionId:item.nativeSessionId},messages:[{role:'assistant',text:id+' persisted completion',userIndex:0}]};}
        else if(u.pathname==='/api/runtime-sessions'&&!body)value=snapshot;
        else if(u.pathname==='/api/runtime-sessions'){recoveryActions.push(body);value=body.action==='events'?{ok:true,owner:body.owner,cursor:0,events:[],approvals:[]}:{ok:true,owner:body.owner,data:body.command?.type==='get_messages'?{messages:[{role:'assistant',content:[{type:'text',text:body.owner.conversationId+' persisted completion'}]}]}:{models:[]}};}
        else return original(url,opt);
        return new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
      };
    })()` });
    win.webContents.reload(); await new Promise(resolve => win.webContents.once('did-finish-load', resolve)); await sleep(900);
    await read(`(async()=>{window.RS=await import('/runtime-state.js');window.WS=await import('/ui/workspace-surface.js')})()`);
    try { await waitFor(`RS.runtimeStore.get('RB')?.text.includes('RB persisted completion')`); }
    catch(error) { console.error(await read(`JSON.stringify({actions:window.recoveryActions,records:RS.runtimeStore.values()})`)); throw error; }
    check(await read(`RS.runtimeStore.get('RA').item.lifecycle==='dormant'&&!RS.runtimeStore.get('RA').owner&&RS.runtimeStore.get('RB').approvals.length===0&&recoveryActions.every(a=>a.action==='events'||a.action==='read')`), 'real reload reads persisted result, never resumes exited RA or replays old approvals');
    await click('.pj-runtime[data-conversation-id="RA"] .pj-sess-primary');
    await waitFor(`document.querySelector('.rtc-output').textContent.includes('RA persisted completion')`);
    check(await read(`document.querySelector('.rtc-state').textContent.includes('未被启动')&&!recoveryActions.some(a=>['start','resume'].includes(a.action))`), 'reopened dormant session reads its proven native history without spawning a task');
    await shot('reload-persisted-result');
    check(errors.length === 0, 'no renderer/harness errors', errors);
  } catch (error) { check(false, 'runner completed', error.stack); }
  finally {
    clearTimeout(timeout); const failed = checks.filter(c => !c.pass).length;
    await writeEvidence('report.json', JSON.stringify({ passed: checks.length - failed, failed, checks, shots, errors }, null, 2));
    console.log(`Session background Electron: ${checks.length - failed}/${checks.length}; failed=${failed}; evidence=${out}`);
    win?.destroy(); harness?.kill(); app.exit(failed ? 1 : 0);
  }
}
