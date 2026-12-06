/* Targeted production-browser checks for the final P2 repairs. All fixture
 * writes are under the visual driver's owned TEMP world. Response gates hold
 * real local responses; they do not replace animation clocks or input events. */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

module.exports = async function repairs({ read, send, click, key, waitFor, screenshot, check, report, runWorld, fixtureProject }) {
  const record = (name, value) => report.records.push({ name, ...value });
  const projectsFile = path.join(runWorld, 'data', 'projects.json');
  const original = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
  const specialPath = path.join(runWorld, '项目 C #100% [连续]');
  const addedPath = path.join(runWorld, '项目 D + & =');
  fs.mkdirSync(specialPath);
  fs.mkdirSync(addedPath);
  let projectItems = [...original.items, { name: '项目 C #100%', path: specialPath }];
  const saveProjects = () => fs.writeFileSync(projectsFile, JSON.stringify({ active: original.active, items: projectItems }));
  const reloadProjects = (animate = false) => read(`import('/projects.js').then(module=>module.loadProjects(undefined,{animate:${animate}}))`);
  const inspectProjects = () => read(`(()=>{const rows=[...document.querySelectorAll('#projects > .project[data-project-path]')];const ids=[...document.querySelectorAll('#projects [id]')].map(n=>n.id);return {count:rows.length,uniqueIds:new Set(ids).size===ids.length,controls:rows.map(row=>{const b=row.querySelector('.pj-select'),id=b?.getAttribute('aria-controls'),matches=[...document.querySelectorAll('[id]')].filter(n=>n.id===id);return {path:row.dataset.projectPath,id,count:matches.length,own:matches[0]===row.nextElementSibling,expanded:b?.getAttribute('aria-expanded'),current:id==='pjSessionsBox'}}),retained:!window.__repairProjects||rows.filter(row=>window.__repairProjects.has(row.dataset.projectPath)).every(row=>window.__repairProjects.get(row.dataset.projectPath)===row),stableIds:!window.__repairProjectIds||rows.every(row=>{const id=row.querySelector('.pj-select')?.getAttribute('aria-controls'),old=window.__repairProjectIds.get(row.dataset.projectPath);return id==='pjSessionsBox'||!old||old==='pjSessionsBox'||old===id})}})()`);
  saveProjects();
  await reloadProjects();
  await read(`(()=>{window.__repairProjects=new Map([...document.querySelectorAll('#projects > .project')].map(n=>[n.dataset.projectPath,n]));window.__repairProjectIds=new Map([...window.__repairProjects].map(([p,n])=>[p,n.querySelector('.pj-select').getAttribute('aria-controls')]));return true})()`);
  const initialProjects = await inspectProjects();
  for (let index = 0; index < 3; index++) await reloadProjects();
  const refreshedProjects = await inspectProjects();
  check('R1 three special-path projects keep unique preview IDs and exact ARIA targets through refresh',
    initialProjects.count === 3 && refreshedProjects.count === 3 && refreshedProjects.uniqueIds
      && refreshedProjects.controls.every(item => item.count === 1 && item.own) && refreshedProjects.retained && refreshedProjects.stableIds,
    { initial: initialProjects, refreshed: refreshedProjects });

  // Open both background previews through their actual title buttons.
  for (let index = 0; index < 3; index++) {
    const shouldOpen = await read(`(()=>{const row=document.querySelectorAll('#projects > .project')[${index}],b=row?.querySelector('.pj-select');return b?.getAttribute('aria-controls')!=='pjSessionsBox'&&b?.getAttribute('aria-expanded')==='false'})()`);
    if (shouldOpen) await click('#projects > .project .pj-select', index);
  }
  const expandedProjects = await inspectProjects();
  check('R1 background projects expand independently with unique preview ownership',
    expandedProjects.controls.filter(item => !item.current).every(item => item.expanded === 'true' && item.count === 1 && item.own), expandedProjects);
  projectItems = [projectItems[2], projectItems[0], { name: '项目 D + & =', path: addedPath }, projectItems[1]];
  saveProjects();
  await reloadProjects(true);
  const projectAnimation = await read(`(()=>{const row=[...document.querySelectorAll('#projects > .project')].find(row=>row.getAnimations().some(a=>a.playState==='running'));const animation=row?.getAnimations().find(a=>a.playState==='running');window.__repairProjectAnimation={row,animation};return {running:animation?.playState==='running',duration:animation?.effect.getTiming().duration||0,time:animation?.currentTime??null}})()`);
  await read("import('/projects.js').then(module=>module.renderProjects())");
  const projectAnimationRetained = await read(`(()=>{const {row,animation}=window.__repairProjectAnimation;return !!row&&row.isConnected&&animation?.playState==='running'&&row.getAnimations().includes(animation)})()`);
  const reorderedProjects = await inspectProjects();
  projectItems = projectItems.filter(item => item.path !== addedPath);
  saveProjects();
  await reloadProjects();
  const removedProjects = await inspectProjects();
  check('R1 add delete and reorder preserve retained project nodes and preview IDs',
    reorderedProjects.count === 4 && removedProjects.count === 3 && reorderedProjects.retained && removedProjects.retained
      && reorderedProjects.stableIds && removedProjects.stableIds && reorderedProjects.uniqueIds && removedProjects.uniqueIds
      && [...reorderedProjects.controls, ...removedProjects.controls].every(item => item.count === 1 && item.own),
    { reordered: reorderedProjects, removed: removedProjects });
  check('R1/R2 an ordinary project refresh preserves its active layout animation', projectAnimation.running
    && [280, 320].includes(projectAnimation.duration) && projectAnimationRetained,
    { ...projectAnimation, retainedAfterRefresh: projectAnimationRetained });
  await read(`import('/projects.js').then(module=>module.setConversationProject({path:${JSON.stringify(specialPath)}}))`);
  const switchedProjects = await inspectProjects();
  await read(`import('/projects.js').then(module=>module.setConversationProject({path:${JSON.stringify(fixtureProject)}}))`);
  const restoredProjects = await inspectProjects();
  check('R1 switching the current project preserves pjSessionsBox semantics and project DOM identity',
    switchedProjects.retained && restoredProjects.retained && switchedProjects.uniqueIds && restoredProjects.uniqueIds
      && switchedProjects.controls.filter(item => item.current).length === 1 && restoredProjects.controls.filter(item => item.current).length === 1
      && switchedProjects.controls.every(item => item.count === 1 && item.own) && restoredProjects.controls.every(item => item.count === 1 && item.own),
    { switched: switchedProjects, restored: restoredProjects });
  await screenshot('repairs-r1-project-previews');
  record('R1 project identities', { initial: initialProjects, refreshed: refreshedProjects, reordered: reorderedProjects, removed: removedProjects });

  await read(`(()=>{const nativeFetch=window.fetch.bind(window);window.__repairFetch={search:[],upload:[],holdSearch:false,holdUpload:false};window.fetch=async(...args)=>{const url=new URL(typeof args[0]==='string'?args[0]:args[0].url,location.href);const kind=url.pathname==='/api/sessions/search'?'search':url.pathname==='/api/upload'&&args[1]?.method!=='DELETE'?'upload':null;const state=window.__repairFetch;let entry=null;if(kind&&state[kind==='search'?'holdSearch':'holdUpload']){entry={ready:false,released:false,startedAt:performance.now(),query:url.searchParams.get('q'),scope:url.searchParams.get('scope')};entry.gate=new Promise(resolve=>entry.release=()=>{entry.released=true;entry.releasedAt=performance.now();resolve()});state[kind].push(entry)}const response=await nativeFetch(...args);if(entry){entry.ready=true;entry.readyAt=performance.now();await entry.gate;if(entry.fail)return new Response(JSON.stringify({ok:false,error:'Temporary regression fixture response failure'}),{status:503,headers:{'Content-Type':'application/json'}})}return response};return true})()`);

  // The Classic composer uses the same production attachment intake and tray
  // owner as the explicit add/remove path under test, with a real upload.
  await read("import('/ui/workspace-surface.js').then(module=>module.showChat())");
  const uploadWarmup = await read(`import('/api.js').then(async module=>{const result=await module.uploadFile(new File(['Temporary parser warmup only.'],'parser-warmup.txt',{type:'text/plain'}),'parser-warmup.txt');return {ok:result.ok===true}})`);
  record('R2 upload parser fixture setup', uploadWarmup);
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await read(`(()=>{window.__repairAttachmentTrace=[];const log=(type,details={})=>window.__repairAttachmentTrace.push({type,at:performance.now(),...details});for(const type of ['scroll','resize','blur','visibilitychange','pi-gui:workspace-generation','pi-gui:session-switch'])document.addEventListener(type,event=>log(type,{target:event.target.id||event.target.className||event.target.nodeName,trusted:event.isTrusted,hidden:document.hidden}),true);const nativeAnimate=Element.prototype.animate;Element.prototype.animate=function(frames,options){const animation=nativeAnimate.call(this,frames,options);if(this.matches('#attachTray > .att')){const node=this;log('start',{key:node.dataset.attachmentId,duration:options.duration,rect:node.getBoundingClientRect().toJSON(),hidden:node.closest('[hidden]')?.id||null});const nativeCancel=animation.cancel.bind(animation);animation.cancel=()=>{log('cancel',{key:node.dataset.attachmentId,time:animation.currentTime,state:animation.playState,rect:node.getBoundingClientRect().toJSON(),hidden:node.closest('[hidden]')?.id||null,stack:new Error().stack});return nativeCancel()};animation.addEventListener('finish',()=>log('finish',{key:node.dataset.attachmentId,time:animation.currentTime}))}return animation};return true})()`);
  await read('window.__repairFetch.holdUpload=true');
  await send('DOM.enable');
  const documentNode = await send('DOM.getDocument', { depth: 0 });
  const fileInput = await send('DOM.querySelector', { nodeId: documentNode.root.nodeId, selector: '#fileInput' });
  if (!fileInput.nodeId) throw Object.assign(new Error('repair_file_input_missing'), { code: 'repair_file_input_missing' });
  await send('DOM.setFileInputFiles', { nodeId: fileInput.nodeId, files: [path.join(fixtureProject, 'attach-a.txt')] });
  const entrySample = await read(`new Promise(resolve=>{const stop=performance.now()+5000;function frame(){const node=document.querySelector('#attachTray > .att'),a=node?.getAnimations().find(a=>a.playState==='running');if(a&&Number(a.currentTime)>=25&&Number(a.currentTime)<a.effect.getTiming().duration){window.__repairAttachment=node;window.__repairAttachmentAnimation=a;const s=getComputedStyle(node);return resolve({running:true,time:a.currentTime,duration:a.effect.getTiming().duration,opacity:Number(s.opacity),transform:s.transform,loading:node.classList.contains('loading'),trace:window.__repairAttachmentTrace})}if(performance.now()>stop)return resolve({running:false,trace:window.__repairAttachmentTrace,workspace:document.querySelector('#workspace')?.dataset.workspaceView,row:node?{rect:node.getBoundingClientRect().toJSON(),hidden:node.closest('[hidden]')?.id||null,className:node.className}:null});requestAnimationFrame(frame)}requestAnimationFrame(frame)})`);
  const progressSample = await read(`(async()=>{const {S}=await import('/state.js'),{renderAttachments}=await import('/attachments.js');const row=window.__repairAttachment,a=window.__repairAttachmentAnimation;if(!row||!a)return {retained:false};const before={time:a.currentTime,opacity:Number(getComputedStyle(row).opacity),transform:getComputedStyle(row).transform};S.attachments[0].progress=50;renderAttachments();const after={time:a.currentTime,opacity:Number(getComputedStyle(row).opacity),transform:getComputedStyle(row).transform};return {before,after,retained:row===document.querySelector('#attachTray > .att'),sameHandle:row.getAnimations().includes(a),running:a.playState==='running'}})()`);
  check('R2 attachment upload progress keeps the original running entry animation and painted opacity',
    entrySample.running && entrySample.duration === 280 && entrySample.opacity > 0 && entrySample.opacity < 1
      && progressSample.retained && progressSample.sameHandle && progressSample.running
      && Math.abs(progressSample.before.opacity - progressSample.after.opacity) < 0.02,
    { entry: entrySample, progress: progressSample });
  const uploadReady = await waitFor('window.__repairFetch.upload[0]?.ready===true');
  const completionSample = await read(`new Promise(resolve=>{const row=window.__repairAttachment,a=window.__repairAttachmentAnimation,gate=window.__repairFetch.upload[0];if(!row||!a||!gate)return resolve({continued:false});const before={time:a.currentTime,state:a.playState,opacity:Number(getComputedStyle(row).opacity),rect:row.getBoundingClientRect().toJSON()};gate.release();const stop=performance.now()+5000;function frame(){const current=document.querySelector('#attachTray > .att');if(current&&!current.classList.contains('loading')){const next=row.getAnimations().find(effect=>effect.playState==='running');return resolve({before,after:{time:a.currentTime,state:a.playState,opacity:Number(getComputedStyle(row).opacity),rect:row.getBoundingClientRect().toJSON()},retained:current===row,sameHandle:row.getAnimations().includes(a),continued:!!next,next:next?{same:next===a,time:next.currentTime,duration:next.effect.getTiming().duration,frames:next.effect.getKeyframes().map(frame=>({opacity:frame.opacity,transform:frame.transform}))}:null,upload:{startedAt:gate.startedAt,readyAt:gate.readyAt,releasedAt:gate.releasedAt},trace:window.__repairAttachmentTrace})}if(performance.now()>stop)return resolve({continued:false,before,trace:window.__repairAttachmentTrace});requestAnimationFrame(frame)}requestAnimationFrame(frame)})`);
  const parsingLayoutChanged = completionSample.retained && ['width', 'height'].some(axis =>
    Math.abs(completionSample.before.rect[axis] - completionSample.after.rect[axis]) >= 0.5);
  const parsingContinuous = completionSample.continued && (completionSample.sameHandle
    ? completionSample.after.time >= completionSample.before.time
    : parsingLayoutChanged && completionSample.after.state === 'idle' && completionSample.next?.duration === 320
      && Math.abs(Number(completionSample.next.frames[0].opacity) - completionSample.before.opacity) < 0.02
      && ['left', 'top'].every(axis => Math.abs(completionSample.before.rect[axis] - completionSample.after.rect[axis]) < 0.5));
  check('R2 real upload parsing completion preserves the current frame through actual content-size takeover',
    uploadReady && completionSample.retained && completionSample.before.state === 'running' && parsingContinuous
      && completionSample.after.opacity > 0 && completionSample.after.opacity < 1,
    completionSample);
  await waitFor("window.__repairAttachmentAnimation?.playState!=='running'");
  await screenshot('repairs-r2-attachment-upload');
  record('R2 real attachment intake continuity', { entry: entrySample, progress: progressSample, completion: completionSample });
  await click('#attachTray .att-x');
  const exitSample = await read(`(()=>{const clone=document.querySelector('.pi-layout-motion-exit'),a=clone?.getAnimations().find(a=>a.playState==='running');window.__repairExit=clone;return {present:!!clone,inert:clone?.inert===true,duration:a?.effect.getTiming().duration||0}})()`);
  await waitFor("!document.querySelector('.pi-layout-motion-exit')");
  check('R2 actual attachment removal releases its inert 280ms exit snapshot', exitSample.present && exitSample.inert && exitSample.duration === 280
    && await read("!window.__repairExit?.isConnected&&!document.querySelector('#attachTray > .att')"), exitSample);

  // Search uses trusted browser input. Gates hold only the completed local
  // responses, so all stale-result checks run before the owner can change.
  await click('#btnTopbarSearch');
  await send('Input.insertText', { text: '中文' });
  const searchReady = await waitFor("document.querySelectorAll('.pj-sr[data-native-session-id]').length>=2&&document.querySelector('.pj-sess-list')?.getAttribute('aria-busy')==='false'");
  if (!searchReady) throw Object.assign(new Error('repair_search_results_missing'), { code: 'repair_search_results_missing' });
  await read(`(()=>{window.__repairSearchInput=document.querySelector('.pj-search-input');window.__repairSearchRow=document.querySelector('.pj-sr');window.__repairPicked=[];const box=window.__repairSearchRow;const pick=box._searchPick;box._searchPick=(...args)=>{window.__repairPicked.push({nativeId:args[0]?.sessionId,match:!!args[1]});return pick(...args)};return true})()`);
  const searchInputSelector = '.pj-search-input';
  const activationKey = async value => {
    const text = value === 'Enter' ? '\r' : ' ';
    const params = { key: value === 'Enter' ? 'Enter' : ' ', code: value === 'Enter' ? 'Enter' : 'Space', windowsVirtualKeyCode: value === 'Enter' ? 13 : 32 };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...params, text, unmodifiedText: text });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
  };
  const replaceQuery = async text => {
    await click(searchInputSelector);
    await read("(()=>{const input=document.querySelector('.pj-search-input');input.setSelectionRange(0,input.value.length);return true})()");
    await send('Input.insertText', { text });
  };
  await read('window.__repairFetch.holdSearch=true');
  await replaceQuery('视觉');
  const staleQueryState = await read(`(()=>{const row=window.__repairSearchRow,button=row.querySelector('.pj-sr-head');return {retained:row.isConnected,disabled:button.getAttribute('aria-disabled')==='true',tabIndex:button.tabIndex,busy:row.parentElement.getAttribute('aria-busy'),sameInput:window.__repairSearchInput===document.querySelector('.pj-search-input'),value:window.__repairSearchInput.value}})()`);
  await click('.pj-sr-head');
  await read('window.__repairSearchRow.querySelector(".pj-sr-head").focus()');
  await activationKey('Enter');
  await activationKey('Space');
  check('R3 changing the query blocks trusted click Enter and Space on retained old results',
    staleQueryState.retained && staleQueryState.disabled && staleQueryState.tabIndex === -1 && staleQueryState.busy === 'true'
      && staleQueryState.sameInput && await read('window.__repairPicked.length===0'), staleQueryState);
  await waitFor('window.__repairFetch.search[0]?.ready===true');
  await read('window.__repairFetch.search[0].release()');
  const restoredSearch = await waitFor("document.querySelector('.pj-sess-list')?.getAttribute('aria-busy')==='false'&&document.querySelector('.pj-sr-head')?.getAttribute('aria-disabled')!=='true'");
  const restoredSearchState = await read(`(()=>{const row=window.__repairSearchRow;return {retained:row===document.querySelector('.pj-sr'),sameInput:window.__repairSearchInput===document.querySelector('.pj-search-input'),enabled:row.querySelector('.pj-sr-head').getAttribute('aria-disabled')!== 'true',tabIndex:row.querySelector('.pj-sr-head').tabIndex}})()`);
  check('R3 new matching results restore interaction without replacing the input or stable result row',
    restoredSearch && restoredSearchState.retained && restoredSearchState.sameInput && restoredSearchState.enabled && restoredSearchState.tabIndex === 0,
    restoredSearchState);

  // Reinstall the pick observer after the production renderer updates the
  // callback; it records actual activation, without changing its behavior.
  await read(`(()=>{const box=document.querySelector('.pj-sr');window.__repairSearchRow=box;const pick=box._searchPick;box._searchPick=(...args)=>{window.__repairPicked.push({nativeId:args[0]?.sessionId});return pick(...args)};return true})()`);
  await click('.pj-search-scope[data-scope="archived"]');
  const archivedBlocked = await read(`(()=>{const row=window.__repairSearchRow;return {retained:row.isConnected,disabled:row.querySelector('.pj-sr-head').getAttribute('aria-disabled')==='true',busy:row.parentElement.getAttribute('aria-busy')}})()`);
  await click('.pj-sr-head');
  await click('.pj-search-scope[data-scope="all"]');
  const allBlocked = await read("window.__repairSearchRow.isConnected&&window.__repairSearchRow.querySelector('.pj-sr-head').getAttribute('aria-disabled')==='true'");
  await click('.pj-sr-head');
  await waitFor('window.__repairFetch.search.length>=3&&window.__repairFetch.search[1].ready&&window.__repairFetch.search[2].ready');
  await read('window.__repairFetch.search[2].release()');
  await waitFor("document.querySelector('.pj-sess-list')?.getAttribute('aria-busy')==='false'");
  const latestState = await read("({count:document.querySelectorAll('.pj-sr').length,retained:window.__repairSearchRow===document.querySelector('.pj-sr'),enabled:document.querySelector('.pj-sr-head')?.getAttribute('aria-disabled')!=='true',picks:window.__repairPicked.length})");
  await read('window.__repairFetch.search[1].release()');
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const lateState = await read("({count:document.querySelectorAll('.pj-sr').length,enabled:document.querySelector('.pj-sr-head')?.getAttribute('aria-disabled')!=='true'})");
  check('R3 active archived all scope switches block stale activation and reject the late archived response',
    archivedBlocked.retained && archivedBlocked.disabled && archivedBlocked.busy === 'true' && allBlocked
      && latestState.count >= 2 && latestState.retained && latestState.enabled && latestState.picks === 0
      && lateState.count === latestState.count && lateState.enabled, { archived: archivedBlocked, allBlocked, latest: latestState, late: lateState });

  await read("import('/session-search.js').then(module=>module.refreshSearch())");
  const sameQueryState = await read("({busy:document.querySelector('.pj-sess-list')?.getAttribute('aria-busy'),enabled:document.querySelector('.pj-sr-head')?.getAttribute('aria-disabled')!=='true',retained:window.__repairSearchRow===document.querySelector('.pj-sr')})");
  check('R3 same-query same-scope background refresh keeps existing result controls usable',
    sameQueryState.busy === 'true' && sameQueryState.enabled && sameQueryState.retained, sameQueryState);
  await waitFor('window.__repairFetch.search[3]?.ready');
  await read('window.__repairFetch.search[3].release()');
  await waitFor("document.querySelector('.pj-sess-list')?.getAttribute('aria-busy')==='false'");

  await replaceQuery('中文失配');
  await waitFor('window.__repairFetch.search[4]?.ready');
  await replaceQuery('中文');
  await waitFor('window.__repairFetch.search[5]?.ready');
  await read('window.__repairFetch.search[5].release()');
  await waitFor("document.querySelector('.pj-sess-list')?.getAttribute('aria-busy')==='false'&&document.querySelectorAll('.pj-sr').length>=2");
  await read('window.__repairFetch.search[4].release()');
  await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const outOfOrder = await read("({count:document.querySelectorAll('.pj-sr').length,enabled:document.querySelector('.pj-sr-head')?.getAttribute('aria-disabled')!=='true',query:document.querySelector('.pj-search-input').value,sameInput:window.__repairSearchInput===document.querySelector('.pj-search-input')})");
  check('R3 rapid trusted input and out-of-order responses retain only the latest valid owner',
    outOfOrder.count >= 2 && outOfOrder.enabled && outOfOrder.query === '中文' && outOfOrder.sameInput, outOfOrder);
  await screenshot('repairs-r3-search-results');

  await read("import('/session-search.js').then(module=>module.refreshSearch())");
  await waitFor('window.__repairFetch.search[6]?.ready');
  await read('window.__repairFetch.search[6].fail=true;window.__repairFetch.search[6].release()');
  const failedSearch = await waitFor("document.querySelector('.pj-sr-error')&&!document.querySelector('.pj-sr')&&document.querySelector('.pj-sess-list')?.getAttribute('aria-busy')==='false'");
  await read("import('/session-search.js').then(module=>module.refreshSearch())");
  await waitFor('window.__repairFetch.search[7]?.ready');
  await read('window.__repairFetch.search[7].release()');
  const retriedSearch = await waitFor("document.querySelectorAll('.pj-sr').length>=2&&document.querySelector('.pj-sr-head')?.getAttribute('aria-disabled')!=='true'");
  check('R3 request failure clears stale controls and retry restores valid results', failedSearch && retriedSearch,
    { failureCleared: failedSearch, retryEnabled: retriedSearch });

  const validTarget = await read(`(()=>{const rows=[...document.querySelectorAll('.pj-sr')],current=document.querySelector('.pj-sess[aria-current="true"]')?.dataset.sessionId;let index=rows.findIndex(row=>row.dataset.nativeSessionId!==current);if(index<0)index=0;const box=rows[index];window.__repairValidResult=box;window.__repairValidActivation=[];const pick=box._searchPick;box._searchPick=(...args)=>{window.__repairValidActivation.push({type:'pick',nativeId:args[0]?.sessionId,locator:args[0]?.locator||null});return pick(...args)};for(const type of ['keydown','keyup','click'])box.querySelector('.pj-sr-head').addEventListener(type,event=>window.__repairValidActivation.push({type,trusted:event.isTrusted,key:event.key,prevented:event.defaultPrevented}));return {index,nativeId:box?.dataset.nativeSessionId,locator:box?._searchResult?.locator||null,current,disabled:box?.querySelector('.pj-sr-head').getAttribute('aria-disabled')}})()`);
  await read(`document.querySelectorAll('.pj-sr-head')[${validTarget.index}].focus()`);
  await read("import('/runtime-state.js').then(module=>{window.__repairRuntimeStore=module.runtimeStore;return true})");
  await read("import('/state.js').then(module=>{window.__repairState=module.S;return true})");
  await activationKey('Enter');
  const keyboardActivated = await waitFor(`(()=>{const root=document.querySelector('#runtimeView .runtime-conversation[data-conversation-id]');return !!root&&window.__repairRuntimeStore.get(root.dataset.conversationId)?.item.nativeSessionId===${JSON.stringify(validTarget.nativeId)}||window.__repairState.state?.sessionId===${JSON.stringify(validTarget.nativeId)}})()`);
  const activationState = await read(`(()=>{const root=document.querySelector('#runtimeView .runtime-conversation[data-conversation-id]');return {events:window.__repairValidActivation,view:document.querySelector('#workspace')?.dataset.workspaceView,rootId:root?.dataset.conversationId||null,runtimeNativeId:root?window.__repairRuntimeStore.get(root.dataset.conversationId)?.item.nativeSessionId||null:null,classicNativeId:window.__repairState.state?.sessionId||null,focus:document.activeElement?.className,locator:window.__repairValidResult?._searchResult?.locator||null,toast:[...document.querySelectorAll('[role="status"],.toast')].map(n=>n.textContent).slice(-5)}})()`);
  check('R3 valid new result responds to trusted keyboard activation', keyboardActivated
    && activationState.events.some(event=>event.type==='keydown'&&event.key==='Enter'&&event.trusted)
    && activationState.events.some(event=>event.type==='pick'&&event.nativeId===validTarget.nativeId),
    { target: validTarget, keyboardActivated, activation: activationState });
  // Return to a clean ordinary list through the production close owner.
  await read("import('/sidebar-search.js').then(module=>module.closeSessionSearch({restoreFocus:false}))");
  await read('window.__repairFetch.holdSearch=false;window.__repairFetch.holdUpload=false;for(const entry of [...window.__repairFetch.search,...window.__repairFetch.upload])entry.release()');
  await waitFor("!document.querySelector('.pi-layout-motion-exit')&&document.querySelector('.pj-sess-list')?.getAttribute('aria-busy')!=='true'");
  const closedSearch = await read("({oldRowConnected:!!window.__repairSearchRow?.isConnected,busy:document.querySelector('.pj-sess-list')?.getAttribute('aria-busy'),expanded:document.querySelector('#btnTopbarSearch')?.getAttribute('aria-expanded')})");
  check('R3 closing search releases stale result interaction state', !closedSearch.oldRowConnected && closedSearch.busy !== 'true' && closedSearch.expanded === 'false', closedSearch);
  record('R3 result owner interaction', { staleQuery: staleQueryState, restored: restoredSearchState, archived: archivedBlocked, latest: latestState, late: lateState, sameQuery: sameQueryState, outOfOrder, closed: closedSearch });
};
