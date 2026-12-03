/* Production entry + real Pi, loopback protocol fixture only. Every writable
 * session, preference and package copy is inside the parent's os.tmpdir world. */
'use strict';
module.exports = async ({win,read,api,until,click,key,shot,requireCheck:check,report,
  appReady,sendText,ready,awaitSelected,newOrdinary,focus,projects,hasOutput,sleep}) => {
  const chip='#runtimeView .rtc-model-trigger', menu='#composerPopover.model-menu:not([hidden])';
  const thinking='#runtimeView select[aria-label="当前会话推理强度"]';
  const selected=()=>read(`JSON.parse(document.querySelector('#runtimeView select[aria-label="当前会话模型"]').value||'null')`);
  const enabled=()=>read(`!document.querySelector('${chip}').disabled`);
  const opened=()=>read(`!!document.querySelector('${menu}')`);
  const dismiss=async()=>{for(let n=0;n<3&&await opened();n++){key('Escape');await sleep(80);}};
  const open=async()=>{if(!await opened())await click(chip);await until(opened,'shared_model_menu');};
  const search=async query=>{
    await click(`${menu} .ui3-model-search`);key('A',['control']);
    await win.webContents.debugger.sendCommand('Input.insertText',{text:query});
    await until(()=>read(`document.querySelectorAll('${menu} .ui3-model-item').length===1`),'one_fixture_model');
  };
  await appReady();
  await sendText('UNIFIED_ONCE_MODELA');
  const a=await awaitSelected(),ownerA=await ready(a);
  await until(()=>hasOutput('MODELA_DONE'),'A_warmup');await until(enabled,'A_models');
  const bItem=await newOrdinary(projects[1]);await sendText('UNIFIED_ONCE_MODELB');
  const b=bItem.conversationId,ownerB=await ready(b);
  await until(()=>hasOutput('MODELB_DONE'),'B_warmup');await until(enabled,'B_models');
  check((await selected()).modelId==='fixture-alt','B chip starts from its own native model');
  check(await read(`document.querySelector('${chip} .model-chip-badge').textContent==='medium'`),'B chip shows its own confirmed native thinking badge');
  await focus(a);await until(enabled,'A_selected');
  check((await selected()).modelId==='fixture','A model remains independent from B');
  check(await read(`document.querySelectorAll('#runtimeView .rtc-models button').length===1&&!document.querySelector('#runtimeView .rtc-thinking-trigger')&&!document.querySelector('.rtc-picker-menu')`),'ordinary composer has one original chip and no split picker or refresh button');
  await open();
  check(await read(`document.querySelector('${menu}').getAttribute('role')==='dialog'&&document.querySelector('${chip}').getAttribute('aria-controls')==='composerPopover'`),'Runtime opens the existing accessible shared menu');
  check(await read(`!!document.querySelector('${menu} .model-rail')&&!!document.querySelector('${menu} .ui3-model-search')&&!!document.querySelector('${menu} .model-thinking')`),'same menu includes provider rail, cross-provider search and thinking');
  await dismiss();

  // Hold only the native state readback, never the model command or HTTP ack.
  // This makes the confirmation interval observable without changing app code.
  const cdp=win.webContents.debugger,paused=new Set();let hold=true;
  const pause=async(_event,method,p)=>{
    if(method!=='Fetch.requestPaused')return;
    let body;try{body=JSON.parse(p.request.postData||'{}');}catch{}
    if(hold&&body?.action==='read'&&body.owner?.conversationId===a&&body.command?.type==='get_state')paused.add(p.requestId);
    else await cdp.sendCommand('Fetch.continueRequest',{requestId:p.requestId});
  };
  cdp.on('message',pause);
  await cdp.sendCommand('Fetch.enable',{patterns:[{urlPattern:'*/api/runtime-sessions',requestStage:'Request'}]});
  try{
    await open();await search('fixture-alt');
    await click(`${menu} .ui3-model-item`);
    await until(()=>paused.size>0,'native_readback_paused');
    check((await selected()).modelId==='fixture'&&!await enabled(),'HTTP/native command success cannot replace the chip before state readback');
    await focus(b);await until(enabled,'B_enabled_during_A_readback');
    check((await selected()).modelId==='fixture-alt'&&!await opened(),'switching to B closes A menu and retains B model');
  }finally{
    hold=false;for(const requestId of paused)await cdp.sendCommand('Fetch.continueRequest',{requestId});
    cdp.removeListener('message',pause);await cdp.sendCommand('Fetch.disable');
  }
  await sleep(300);
  check((await selected()).modelId==='fixture-alt'&&await awaitSelected()===b,'late A readback cannot take over B selection or its menu');
  await focus(a);await until(async()=>await enabled()&&(await selected()).modelId==='fixture-alt','A_confirmed_model');
  const aState=await api({action:'read',owner:ownerA,command:{type:'get_state'}});
  const bState=await api({action:'read',owner:ownerB,command:{type:'get_state'}});
  check(aState.data.model.id==='fixture-alt'&&bState.data.thinkingLevel==='medium','native A confirmation leaves B thinking unchanged');
  await open();
  await read(`document.querySelector('${menu} .model-thinking-range').focus()`);key('End');
  await until(()=>read(`!document.querySelector('${chip}').disabled&&document.querySelector('${thinking}').value==='high'`),'trusted_keyboard_thinking');
  check(await read(`document.querySelector('${chip} .model-chip-badge').textContent==='high'`),'native slider End key confirms high on A');
  await click(`${menu} [data-level="low"]`);
  await until(()=>read(`!document.querySelector('${chip}').disabled&&document.querySelector('${thinking}').value==='low'`),'trusted_pointer_thinking');
  check((await api({action:'read',owner:ownerB,command:{type:'get_state'}})).data.thinkingLevel==='medium','pointer thinking change remains isolated from B');
  await dismiss();await open();key('Escape');
  await until(async()=>!await opened(),'escape_closes_menu');
  check(await read(`document.activeElement===document.querySelector('${chip}')`),'trusted Escape restores original model chip focus');
  await open();
  for(let i=0;i<8&&await opened();i++){key('Tab');await sleep(80);}
  check(!await opened(),'Tab leaving the unified menu closes it without stealing destination focus');

  report.facts.modelPickerGeometry=[];
  for(const theme of ['dark','light'])for(const [width,height,scale] of [[1320,820,100],[700,600,100],[700,600,130]]){
    await dismiss();win.setContentSize(width,height);
    await read(`(async()=>{(await import('./theme.js')).setThemePreference('${theme}');(await import('./fonts.js')).applyFontScale(${scale});})()`);
    /* Windows at 150% scaling snaps the OS frame to the physical pixel grid:
       a requested 700x600 content area lands on 701x602. Assert the requested
       minimum rather than an exact DIP value the platform cannot represent. */
    await until(()=>read(`Math.abs(innerWidth-${width})<=2&&Math.abs(innerHeight-${height})<=2`),'matrix_viewport');
    await open();await search(theme==='dark'?'超长中文':'English plain');
    const geometry=await read(`(()=>{
      const p=document.querySelector('${menu}'),c=document.querySelector('#runtimeView .rtc-composer'),r=p.getBoundingClientRect(),cr=c.getBoundingClientRect();
      const a=document.querySelector('${chip}'),classic=document.querySelector('#btnModel');
      const style=e=>{const s=getComputedStyle(e);return Object.fromEntries(['fontFamily','fontSize','fontWeight','height','borderRadius','paddingLeft','paddingRight','gap'].map(k=>[k,s[k]]));};
      const text=a.querySelector('.model-chip-text');
      return {viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio},menu:r.toJSON(),composer:cr.toJSON(),
        chip:a.getBoundingClientRect().toJSON(),runtimeStyle:style(a),classicStyle:style(classic),
        fullTitle:a.title.includes(text.textContent),truncated:text.scrollWidth>text.clientWidth,
        menuOverflow:p.scrollWidth>p.clientWidth+1,search:document.activeElement.matches('.ui3-model-search')};})()`);
    report.facts.modelPickerGeometry.push({theme,width,height,scale,...geometry});
    check(geometry.menu.left>=0&&geometry.menu.right<=geometry.viewport.width+1&&geometry.menu.top>=0
      &&geometry.menu.bottom<=geometry.composer.top,
      `${theme} ${width} scale ${scale}: unified menu stays within viewport and above the whole composer`,geometry);
    check(JSON.stringify(geometry.runtimeStyle)===JSON.stringify(geometry.classicStyle),`${theme} ${width} scale ${scale}: Runtime and Classic share actual chip typography and geometry`,{runtime:geometry.runtimeStyle,classic:geometry.classicStyle});
    check(geometry.fullTitle&&geometry.truncated&&!geometry.menuOverflow,`${theme} ${width} scale ${scale}: long bilingual model stays bounded with full accessible name`);
    const name=`model-picker-${theme}-${width}-${scale}`;
    await shot(name,width,height,theme,{preserveWindow:true});
    key('Down');await sleep(100);
    check(await read(`document.activeElement?.matches('${menu} .ui3-model-item')`),`${theme} ${width} scale ${scale}: trusted ArrowDown reaches filtered model`);
    key('Escape');await sleep(100);
    check(await read(`document.querySelector('${menu} .ui3-model-search').value===''`),`${theme} ${width} scale ${scale}: first Escape clears search`);
    key('Escape');await sleep(100);
    check(!await opened()&&await read(`document.activeElement===document.querySelector('${chip}')`),`${theme} ${width} scale ${scale}: second Escape closes and restores focus`);
  }
  await read(`(await import('./fonts.js')).applyFontScale(100)`);
  await open();await search('English plain');await click(`${menu} .ui3-model-item`);
  await until(async()=>await enabled()&&(await selected()).modelId==='fixture','plain_model_confirmed');
  check(await read(`!!document.querySelector('${menu} .ui3-think-state')&&[...document.querySelectorAll('${menu} .model-thinking-range,${menu} [data-level]')].every(e=>e.disabled)`),'plain native model explains unavailable thinking inside the original menu, not permanent composer copy');
  check(await read(`!document.querySelector('#runtimeView .rtc-model-notice').textContent`),'successful confirmed operations add no permanent explanatory text to composer');
  await click(`${menu} .ui3-model-search`);key('A',['control']);
  await cdp.sendCommand('Input.insertText',{text:'no-such-fixture-model'});await sleep(100);
  check(await read(`document.querySelector('${menu} .model-menu-empty')?.textContent==='没有匹配的模型'&&!document.querySelector('${menu} .ui3-model-item')`),'empty search keeps original empty-state interaction');
  await shot('model-picker-empty-light',700,600,'light');
  await dismiss();await open();await click(`${menu} .model-menu-settings`);
  await until(()=>read(`!document.querySelector('${menu}')&&document.querySelector('#workspace').dataset.workspaceView!=='runtime'`),'existing_provider_settings');
  check(!await opened(),'gear closes the shared menu and opens the existing provider settings');
  // Settings replaces the workspace surface, so the session rows are gone until
  // the user returns. Use the same Home entry a person uses, not a hidden call.
  await read(`document.querySelector('#navHome').click()`);
  await until(()=>read(`document.querySelector('#workspace').dataset.workspaceView==='runtime'`),'back_to_runtime');
  await focus(b);await until(enabled,'B_after_settings');
  check((await selected()).modelId==='fixture-alt'&&await read(`document.querySelector('${thinking}').value==='medium'`),'returning from settings keeps B native model and thinking unchanged');
  check(await read('window.__unifiedErrors.length===0'),'packaged renderer has no unhandled exceptions or rejected promises');
};
