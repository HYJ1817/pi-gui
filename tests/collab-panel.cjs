const baseAssert = require('node:assert/strict');
let assertions = 0;
const assert = new Proxy(baseAssert, {
  apply(target, receiver, args) { assertions++; return Reflect.apply(target, receiver, args); },
  get(target, key) { const value = target[key]; return typeof value === 'function' ? (...args) => { assertions++; return value(...args); } : value; },
});
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
let checks=0;
const check=async(name,fn)=>{await fn();checks++;console.log('ok '+name);};
(async()=>{
  const dom=new JSDOM(fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8'),{url:'http://127.0.0.1/'});
  Object.assign(global,{window:dom.window,document:dom.window.document,localStorage:dom.window.localStorage,CustomEvent:dom.window.CustomEvent,
    sessionStorage:dom.window.sessionStorage,MutationObserver:dom.window.MutationObserver,
    requestAnimationFrame:fn=>setTimeout(fn,0),cancelAnimationFrame:clearTimeout});
  const {S}=await import('../public/state.js');
  const api=await import('../public/api.js');
  const {mountCollabPanel,openCollabPanel}=await import('../public/collab-panel.js');
  const {createCollabService,COLLAB_MESSAGES}=await import('../server/collab-service.js');
  const {validateDocument}=await import('../lib/collab-doc.js');
  S.cwd='C:\\temp-fixture';S.workspaceGeneration=1;S.bridgeRun=1;S.state={sessionId:'native-a'};S.legacyOwner={sessionId:'native-a',runtimeGeneration:'1'};
  let doc=null,hold=null,pending=null,failSave=false,openFailure=null,operationFailure=null;
  const scope={key:'a'.repeat(64),token:'b'.repeat(64),sessionId:'scope-session',assertCurrent(){}};
  const service=createCollabService({store:{read:()=>({doc}),write(_scope,base,value){assert.equal(base,doc?.revision??null);doc=validateDocument(value);return {doc};}}});
  const calls=[];
  global.fetch=async(url,options)=>{
    assert.equal(url,'/api/collab-documents');const body=JSON.parse(options.body);calls.push({body,headers:options.headers});
    let answer;
    const failure = body.action === 'open' ? openFailure : body.action === 'operations' ? operationFailure : null;
    if(failure) answer={ok:false,code:failure,error:COLLAB_MESSAGES[failure]};
    else try{answer=failSave&&body.action==='operations'?{ok:false,code:'collab_storage_write_failed',error:'保存失败'}:service.execute(scope,body);}
    catch(e){answer={ok:false,code:e.code,error:'操作未确认'};}
    if(hold===body.action){hold=null;return new Promise(resolve=>{pending=()=>resolve({json:async()=>answer});});}
    return {json:async()=>answer};
  };
  const tick=()=>new Promise(resolve=>setTimeout(resolve,15));
  const mount=()=>{
    const host=document.createElement('div');document.body.append(host);let alive=true,dispose;
    const view={isCurrent:()=>alive,onDispose:fn=>{dispose=fn;}};
    mountCollabPanel(host,view);
    return {host,close(){alive=false;dispose?.();host.remove();}};
  };
  const button=(host,text)=>[...host.querySelectorAll('button')].find(b=>b.textContent===text);
  let panel=mount();await tick();
  await check('open does not create; explicit template create reaches real service adapter',async()=>{
    assert.equal(doc,null);button(panel.host,'新建流程图').click();await tick();assert.equal(doc.graph.nodes.length,3);assert.equal(panel.host.querySelectorAll('[data-node-id]').length,3);
    assert.match(panel.host.textContent,/版本 1 · 已保存/);assert.match(panel.host.textContent,/来源尚未接入/);
  });
  await check('the panel shows document identity, one revision and on-demand keyboard help',async()=>{
    assert.equal(panel.host.querySelector('.rp-head-sub').textContent,doc.title);
    assert.equal((panel.host.textContent.match(/版本 1/g)||[]).length,1);
    assert.match(panel.host.querySelector('.collab-status').textContent,/3 节点.*连线/);
    assert.doesNotMatch(panel.host.textContent,/应用数据目录|Ctrl\+A/);
    const help=panel.host.querySelector('button[aria-label="画布快捷键"]');
    help.focus();help.click();
    const pop=document.getElementById(help.getAttribute('aria-controls'));
    assert.equal(pop.hidden,false);
    assert.match(document.getElementById(help.getAttribute('aria-describedby')).textContent,/Shift.*Ctrl\+A.*Delete/s);
    help.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    assert.equal(pop.hidden,true);
    assert.equal(document.activeElement,help);
    help.click();assert.equal(pop.hidden,false);
    panel.close();assert.equal(pop.hidden,true);
    panel=mount();await tick();
  });
  await check('pending durable update keeps visible prior document until acknowledged',async()=>{
    hold='operations';button(panel.host,'新增节点').click();await tick();assert.equal(doc.graph.nodes.length,4);assert.equal(panel.host.querySelectorAll('[data-node-id]').length,3);
    assert.equal(button(panel.host,'新增节点').disabled,true);pending();await tick();assert.equal(panel.host.querySelectorAll('[data-node-id]').length,4);
    assert.equal(calls.find(c=>c.body.action==='operations').body.ops[0].actor,'user');
    assert.equal(calls.at(-1).headers['X-Pi-Gui-Owner'],JSON.stringify(S.legacyOwner));
  });
  await check('failed save keeps current graph and exposes error',async()=>{
    failSave=true;button(panel.host,'新增节点').click();await tick();assert.equal(panel.host.querySelectorAll('[data-node-id]').length,4);assert.equal(doc.graph.nodes.length,4);assert.match(panel.host.textContent,/保存失败/);assert.equal(button(panel.host,'重新打开').hidden,false);failSave=false;
  });
  panel.close();panel=mount();await tick();
  await check('close and reopen preserves document but clears server history',async()=>{
    assert.equal(panel.host.querySelectorAll('[data-node-id]').length,4);assert.equal(button(panel.host,'撤销').disabled,true);
  });
  await check('closing panel dismisses only its own pending deletion confirmation',async()=>{
    panel.host.querySelector('[data-node-id="n1"]').dispatchEvent(new window.MouseEvent('click',{bubbles:true}));
    button(panel.host,'删除所选').click();await tick();assert.equal(document.querySelector('#confirmLayer').hidden,false);
    panel.close();assert.equal(document.querySelector('#confirmLayer').hidden,true);
    panel=mount();await tick();
  });
  await check('closing editor leaves unrelated approval confirmation in place',async()=>{
    const modal=await import('../public/ui/modal.js');
    const decision=modal.confirmModal({title:'其他功能确认',message:'独立审批',meta:{other:'approval'}});
    panel.close();assert.equal(document.querySelector('#confirmLayer').hidden,false);assert.equal(modal.confirmSurfaceMeta().other,'approval');
    modal.dismissConfirm();assert.equal(await decision,false);panel=mount();await tick();
  });
  await check('session-switch invalidates synchronously before legacy owner fields change',async()=>{
    const owner=JSON.stringify(S.legacyOwner);document.dispatchEvent(new window.CustomEvent('pi-gui:session-switch'));
    assert.equal(JSON.stringify(S.legacyOwner),owner);assert.equal(panel.host.querySelectorAll('[data-node-id]').length,0);
    panel.close();panel=mount();await tick();
  });
  await check('workspace change synchronously clears graph; late save cannot repaint',async()=>{
    hold='operations';button(panel.host,'新增节点').click();await tick();S.workspaceGeneration++;
    document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-generation'));
    assert.equal(button(panel.host,'重新打开').disabled,false,'a discarded save must not block reopening a new workspace');
    assert.equal(panel.host.querySelectorAll('[data-node-id]').length,0);pending();await tick();assert.equal(panel.host.querySelectorAll('[data-node-id]').length,0);
  });
  panel.close();panel=mount();await tick();
  await check('owner changed without response cannot send a fresh edit',async()=>{
    const count=calls.length;S.legacyOwner={...S.legacyOwner,runtimeGeneration:'2'};
    button(panel.host,'新增节点').click();await tick();assert.equal(calls.length,count);
    document.dispatchEvent(new window.CustomEvent('pi-gui:session-evidence-context'));assert.equal(panel.host.querySelectorAll('[data-node-id]').length,0);
  });
  panel.close();hold='open';panel=mount();await tick();panel.close();pending();await tick();
  await check('late open after close is disposed and closes orphan capability',()=>{
    assert.equal(document.querySelector('.collab-canvas'),null);assert.equal(calls.at(-1).body.action,'close');
  });
  await check('missing prerequisites explain the next action without offering ineffective reopen or editing', async () => {
    for (const [code, message] of [['collab_git_required', /Git 项目/], ['collab_session_pending', /发送一条消息/]]) {
      openFailure = code;
      panel = mount(); await tick();
      assert.match(panel.host.querySelector('.collab-panel-status').textContent, message);
      assert.equal(button(panel.host, '新建流程图').hidden, true);
      assert.equal(button(panel.host, '重新打开').hidden, true);
      assert.equal(button(panel.host, '重新检查').hidden, false);
      assert.equal(panel.host.querySelector('.collab-agent-row').hidden, true);
      assert.equal(panel.host.querySelector('.collab-panel-source').hidden, true);
      panel.close();
    }
    openFailure = 'collab_scope_unavailable';
    panel = mount(); await tick();
    assert.match(panel.host.querySelector('.collab-panel-status').textContent, /工作区已变化/);
    assert.equal(button(panel.host, '重新打开').hidden, false);
    panel.close(); openFailure = null;
  });
  await check('Classic only offers recovery when the current session reports a new message', async () => {
    openFailure = 'collab_session_pending';
    S.state = { sessionId: 'native-a', messageCount: 0 };
    panel = mount(); await tick();
    const reopen = button(panel.host, '重新打开');
    for (const state of [{ sessionId: 'other', messageCount: 2 }, { sessionId: 'native-a', messageCount: '2' }]) {
      S.state = state;
      document.dispatchEvent(new window.CustomEvent('pi-gui:session-evidence-context'));
      await tick();
      assert.equal(reopen.hidden, true);
    }
    // app.js publishes the owner before processing the get_state response.
    document.dispatchEvent(new window.CustomEvent('pi-gui:session-evidence-context'));
    S.state = { sessionId: 'native-a', messageCount: 2 };
    await tick();
    assert.equal(reopen.hidden, false);
    assert.equal(button(panel.host, '重新检查').hidden, true);
    panel.close(); openFailure = null;
  });
  await check('a provisional Runtime draft explains first send without issuing an ownerless request', async () => {
    const {runtimeStore,refreshRuntimeViews}=await import('../public/runtime-state.js');
    const {showRuntimeConversation,showChat}=await import('../public/ui/workspace-surface.js');
    const original = runtimeStore.get;
    runtimeStore.get = () => ({ owner: null, item: { lifecycle: 'dormant', provisional: true } });
    api.setGitConversationScope('runtime-draft'); showRuntimeConversation();
    const before = calls.length;
    panel = mount(); refreshRuntimeViews(); await tick();
    assert.match(panel.host.querySelector('.collab-panel-status').textContent, /发送一条消息/);
    assert.equal(button(panel.host, '重新打开').hidden, true);
    assert.equal(calls.length, before);
    panel.close(); runtimeStore.get = original; api.setGitConversationScope(null); showChat();
  });
  await check('focused runtime headers use runtime owner and never classic owner',async()=>{
    const {runtimeStore,refreshRuntimeViews}=await import('../public/runtime-state.js');
    const record={owner:{sessionId:'native-runtime',runtimeGeneration:'5'},item:{lifecycle:'ready',hasHistory:false}};
    const original=runtimeStore.get;runtimeStore.get=id=>id==='runtime-a'?record:original.call(runtimeStore,id);
    const {showRuntimeConversation,showChat}=await import('../public/ui/workspace-surface.js');
    api.setGitConversationScope('runtime-a');showRuntimeConversation();
    openFailure='collab_session_pending';panel=mount();await tick();
    refreshRuntimeViews();assert.equal(button(panel.host,'重新打开').hidden,true);
    record.item.hasHistory=true;refreshRuntimeViews();assert.equal(button(panel.host,'重新打开').hidden,false);
    panel.close();record.item.hasHistory=false;hold='open';panel=mount();await tick();
    record.item.hasHistory=true;refreshRuntimeViews();pending();await tick();
    assert.equal(button(panel.host,'重新打开').hidden,false,'history may bind before the pending response arrives');
    panel.close();openFailure=null;panel=mount();await tick();
    const last=calls.findLast(c=>c.body.action==='open');assert.equal(last.headers['X-Pi-Gui-Conversation'],'runtime-a');assert.match(last.headers['X-Pi-Gui-Owner'],/native-runtime/);
    S.bridgeRun++;S.legacyOwner={...S.legacyOwner,sessionId:'unrelated-classic-restart'};
    document.dispatchEvent(new window.CustomEvent('pi-gui:session-evidence-context'));
    assert.notEqual(panel.host.querySelectorAll('[data-node-id]').length,0,'Classic bridge changes must not invalidate a different Runtime owner');
    record.item.lifecycle='dormant';refreshRuntimeViews();assert.equal(panel.host.querySelectorAll('[data-node-id]').length,0);
    api.setGitConversationScope('runtime-b');assert.equal(panel.host.querySelectorAll('[data-node-id]').length,0);
    panel.close();runtimeStore.get=original;api.setGitConversationScope(null);showChat();
  });
  const { initRightPane } = await import('../public/right-pane.js');
  const surfaces = await import('../public/ui/secondary-surface.js');
  const pane = initRightPane();
  surfaces.configureSecondaryPane(pane, { getScope: () => S.workspaceGeneration });
  surfaces.registerSecondaryTool({ id: 'collab', label: '协同文档', icon: 'diagram', open: openCollabPanel });
  const open = () => surfaces.openSecondaryTool('collab');
  const active = () => surfaces.secondarySurfaceInstance('collab');
  const actions = start => calls.slice(start).map(c => c.body.action);
  await check('rechecking Git obtains fresh authority and rejects duplicate clicks during the new open', async () => {
    openFailure = 'collab_git_required';
    const blocked = open(); await tick();
    const recheck = button(blocked.host, '重新检查');
    const start = calls.length;
    openFailure = null; hold = 'open';
    recheck.focus(); recheck.click();
    const loading = active();
    assert.equal(blocked.disposed, true);
    assert.notEqual(loading, blocked);
    assert.equal(document.activeElement.getAttribute('role'), 'tab');
    recheck.click(); assert.equal(open(), loading);
    assert.deepEqual(actions(start), ['open']);
    assert.deepEqual(calls.at(-1).body, { action: 'open' });
    pending(); await tick();
    assert.equal(loading.host.querySelectorAll('[data-node-id]').length, doc.graph.nodes.length);
    assert.equal(open(), loading);
    assert.deepEqual(actions(start), ['open']);
  });
  await check('losing Git during a save releases the old editor and selecting the tool rechecks the current session', async () => {
    const previous = active(), start = calls.length;
    operationFailure = 'collab_git_required';
    button(previous.host, '新增节点').click(); await tick();
    assert.deepEqual(actions(start), ['operations']);
    assert.equal(previous.host.querySelectorAll('[data-node-id]').length, 0);
    assert.equal(button(previous.host, '重新检查').hidden, false);
    operationFailure = null;
    const restored = open(); await tick();
    assert.equal(previous.disposed, true);
    assert.equal(restored.host.querySelectorAll('[data-node-id]').length, doc.graph.nodes.length);
    assert.deepEqual(actions(start), ['operations', 'close', 'open']);
    assert.equal(calls[start + 1].body.editorId, calls[start].body.editorId);
    assert.deepEqual(calls.at(-1).body, { action: 'open' });
    button(restored.host, '新增节点').click(); await tick();
    assert.notEqual(calls.at(-1).body.editorId, calls[start].body.editorId);
  });
  await check('a pending session can retry without a history notification and workspace retirement rejects late opens', async () => {
    active().close(); openFailure = 'collab_session_pending';
    const waiting = open(); await tick();
    const recheck = button(waiting.host, '重新检查');
    openFailure = null; hold = 'open';
    const oldOwner = JSON.stringify(S.legacyOwner), start = calls.length;
    recheck.click(); const loading = active();
    S.workspaceGeneration++;
    S.legacyOwner = { ...S.legacyOwner, sessionId: 'new-session' };
    doc = null;
    document.dispatchEvent(new window.CustomEvent('pi-gui:workspace-generation'));
    assert.equal(loading.disposed, true);
    recheck.click(); assert.deepEqual(actions(start), ['open']);
    const next = open(); await tick(); pending(); await tick();
    assert.deepEqual(actions(start), ['open', 'open', 'close']);
    assert.equal(calls.at(-1).headers['X-Pi-Gui-Owner'], oldOwner);
    assert.equal(calls[start + 1].headers['X-Pi-Gui-Owner'], JSON.stringify(S.legacyOwner));
    assert.equal(active(), next); assert.equal(next.disposed, false);
    assert.equal(next.host.querySelectorAll('[data-node-id]').length, 0);
    assert.equal(button(next.host, '新建流程图').hidden, false);
  });
  await check('a Runtime replacement retires blocked controls and only its current owner can reopen', async () => {
    const {runtimeStore,refreshRuntimeViews} = await import('../public/runtime-state.js');
    const {showRuntimeConversation,showChat} = await import('../public/ui/workspace-surface.js');
    const original = runtimeStore.get;
    const record = {owner:{sessionId:'native-runtime',runtimeGeneration:'1'},item:{lifecycle:'ready'}};
    runtimeStore.get = id => id === 'runtime-a' ? record : original.call(runtimeStore,id);
    try {
      active().close(); api.setGitConversationScope('runtime-a'); showRuntimeConversation();
      openFailure = 'collab_git_required';
      const blocked = open(); await tick();
      const oldCheck = button(blocked.host, '重新检查');
      const start = calls.length;
      record.owner = { ...record.owner, runtimeGeneration: '2' };
      refreshRuntimeViews();
      assert.equal(oldCheck.hidden, true);
      oldCheck.click(); assert.equal(calls.length, start);
      openFailure = null; button(blocked.host, '重新打开').click(); await tick();
      assert.equal(blocked.disposed, true);
      assert.deepEqual(actions(start), ['open']);
      assert.equal(calls.at(-1).headers['X-Pi-Gui-Owner'], JSON.stringify(record.owner));
      assert.equal(calls.at(-1).headers['X-Pi-Gui-Conversation'], 'runtime-a');
      assert.equal(button(active().host, '新建流程图').hidden, false);
    } finally {
      active()?.close(); runtimeStore.get = original; api.setGitConversationScope(null); showChat();
    }
  });
  surfaces.configureSecondaryPane(null);
  dom.window.close();console.log(`Collab panel: ${checks}/${checks}; assertions=${assertions}`);
})().catch(e=>{console.error(e);process.exitCode=1;});
