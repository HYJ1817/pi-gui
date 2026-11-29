/* Presentation audit of production modules in the normal-sandbox app runner.
 * No real Pi, model, project writes, or invented file-completion capability. */
// Independent of production tokens: pinned T3 Web defaults, not native window
// backgrounds. Used by all four optional fixtures (including first-frame probes).
const palette = {
  light: { canvas: 'oklch(99.2% 0 0)', sidebar: 'oklch(98.5% 0 none)', ink: 'oklch(21% 0.006 285.885)', primary: 'oklch(.488 .217 264)', card: 'white', veil: 60, window: '#ffffff', symbol: '#1f2937' },
  dark: { canvas: '#000', sidebar: '#000', ink: 'oklch(97% 0 none)', primary: 'oklch(.571 .21 264)', card: 'color-mix(in srgb, oklch(14.5% 0 none) 97%, white)', veil: 64, window: '#000000', symbol: '#f8fafc' },
};

// Serialized into the renderer. Use Chromium's sRGB conversion, not a regexp
// over CSSOM or its (space-dependent) channels. Both operands take this path,
// including alpha/premultiplication rounding. Invalid paints must fail closed.
function colorBytes(css) {
  if (!css || !CSS.supports('color', css)) throw Error('Invalid fixture color: ' + css);
  const ctx = new OffscreenCanvas(1, 1).getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  return Array.from(ctx.getImageData(0, 0, 1, 1).data);
}
function sameBytes(a, b, tolerance = 0) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.length > 0 &&
    a.every((v, i) => Number.isInteger(v) && v >= 0 && v <= 255 && Number.isInteger(b[i]) && Math.abs(v - b[i]) <= tolerance);
}
function nativeCaptionMatches(mode, windowBackground, overlay, platform = process.platform) {
  const expected = palette[mode];
  return windowBackground?.toLowerCase() === expected.window && (platform === 'darwin' ||
    (overlay?.color === '#01000000' && overlay.symbolColor === expected.symbol && overlay.height === 46));
}
function menuPaintMatches(m, ref) {
  return sameBytes(m.ink, ref.ink) && sameBytes(m.bg, ref.dropdown) &&
    sameBytes(m.composer, ref.composer) && m.border === '1px';
}
function referencePaints(mode, percent = 80) {
  const p = palette[mode], alpha = percent / 100;
  return { ...p, composer: `color-mix(in srgb, ${p.card} ${percent}%, transparent)`,
    dropdown: `color-mix(in srgb, ${p.card} ${(0.18 + 0.82 * alpha) * 100}%, transparent)`,
    scrim: `color-mix(in srgb, ${p.canvas} ${p.veil}%, transparent)` };
}

module.exports = async function ({ read, click, key, shot, nativeShot, paint, check, win, theme, browser, browserFixtureUrl, waitFor }) {
  const answer = '### 代码与项目\n- 阅读和修改已有代码\n- 保留会话、项目和工具状态\n\n`inline code` 与 **Markdown** 保持原有行为。';
  win.setContentSize(1205, 803);
  await read(`(async()=>{
    DWS.showChat();await TH.setThemePreference('light');M.clearThread();M.setStreaming(false);
    Object.assign(ST.S,{hasProject:true,switching:false,streaming:false,stopping:false,submitting:false,modelSwitchPending:false,bridgeState:'ready',attachments:[]});
    DU.applyState({model:dModel,thinkingLevel:'low',isStreaming:false});
    ST.S.stats={contextUsage:{tokens:1200,contextWindow:128000,percent:.9375},tokens:{input:1100,output:100}};DU.renderCtxChip();
    M.rebuildFromMessages([{role:'user',content:[{type:'text',text:'继续检查浅色主题与已有功能。'}]},{role:'assistant',content:[{type:'text',text:${JSON.stringify(answer)}}]}]);
    window.fInput=document.querySelector('#input');fInput.value='阶段 F：保留这份草稿';DC.autoGrow();DC.updateSendState();M.scrollBottom(true);
  })()`); await paint();
  const tokenBytes = (token, selector = ':root') => read(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});return (${colorBytes})(getComputedStyle(el).getPropertyValue(${JSON.stringify(token)}).trim())})()`);
  async function paintsAt(mode, percent) {
    const { canvas, sidebar, ink, primary, composer, dropdown } = referencePaints(mode, percent);
    return read(`(()=>{const rgba=${colorBytes};return Object.fromEntries(Object.entries(${JSON.stringify({ canvas, sidebar, ink, primary, composer, dropdown, onPrimary: 'white' })}).map(([k,v])=>[k,rgba(v)]))})()`);
  }
  const commonPaint = () => read(`(()=>{const rgba=${colorBytes}, css=s=>getComputedStyle(document.querySelector(s));return {
    canvas:rgba(css('.stage-head').backgroundColor),sidebar:rgba(css('#projectSidebar').backgroundColor),
    composer:rgba(css('#composerBox').backgroundColor),send:rgba(css('#btnSend').backgroundColor),sendInk:rgba(css('#btnSend').color),
    enabled:!document.querySelector('#btnSend').disabled,percent:document.documentElement.dataset.surfaceOpacity}})()`);
  const light = await paintsAt('light', 80), initial = await commonPaint();
  // ComposerPrimaryActions.tsx:442–446: unbranded enabled Send uses message-action
  // (primary) and message-action-foreground (white), not the Web canvas as ink.
  check('F light canvas/sidebar, direct 80% Composer and enabled primary send', initial.percent==='80'&&initial.enabled&&
    sameBytes(initial.canvas,light.canvas)&&sameBytes(initial.sidebar,light.sidebar)&&sameBytes(initial.composer,light.composer)&&
    sameBytes(initial.send,light.primary)&&sameBytes(initial.sendInk,light.onPrimary),initial);
  await shot('f01-conversation-light'); await nativeShot('f01-conversation-light');
  async function input(value) {
    await click('#input');
    await read(`fInput.value=${JSON.stringify(value)};fInput.setSelectionRange(fInput.value.length,fInput.value.length);fInput.dispatchEvent(new Event('input',{bubbles:true}));`); await paint();
  }
  const menuMetrics = () => read(`(()=>{const rgba=${colorBytes},e=document.querySelector('.ui3-inline-menu'),r=e.getBoundingClientRect(),a=fInput.closest('.composer-box'),c=getComputedStyle(e);return {width:r.width,anchor:a.getBoundingClientRect().width,x:r.x,right:r.right,top:r.y,bottom:r.bottom,vw:innerWidth,vh:innerHeight,ink:rgba(c.color),bg:rgba(c.backgroundColor),composer:rgba(getComputedStyle(a).backgroundColor),border:c.borderTopWidth,focus:document.activeElement===fInput}})()`);
  await input('/'); await waitFor(`!!document.querySelector('.ui3-inline-menu:not([hidden])')`);
  let m=await menuMetrics();
  check('F slash menu honors outer Composer width instead of obsolete 320px cap', Math.abs(m.width-m.anchor)<=1&&m.width>500,m);
  check('F slash light uses zinc ink, dropdown coverage and 1px border; focus stays in textarea',menuPaintMatches(m,light)&&m.focus,m);
  // Verify response to a non-default preference, not just a fixed translucent fill.
  try {
    await read(`import('/surface-preferences.js').then(m=>m.surfacePreferences().setOpacity(40))`); await paint();
    const minimum=await menuMetrics();
    check('F at 40% Composer and dropdown have distinct 40% and 50.8% paints',menuPaintMatches(minimum,await paintsAt('light',40))&&minimum.focus,minimum);
  } finally {
    await read(`import('/surface-preferences.js').then(m=>m.surfacePreferences().reset())`); await paint();
  }
  const selected=await read(`fInput.getAttribute('aria-activedescendant')`); await key('DOWN');
  check('F real slash keyboard navigation preserves draft and source focus', await read(`fInput.getAttribute('aria-activedescendant')!==${JSON.stringify(selected)}&&fInput.value==='/'&&document.activeElement===fInput`));
  await shot('f02-slash-light'); await key('ESC');
  check('F real Escape closes slash without submitting or replacing input', await read(`document.querySelector('.ui3-inline-menu').hidden&&document.querySelector('#input')===fInput&&fInput.value==='/'`));
  await click('#btnCtx'); await waitFor(`!document.querySelector('#composerPopover').hidden`);
  const ctxInk=await read(`(${colorBytes})(getComputedStyle(document.querySelector('#composerPopover')).color)`);
  check('F context light panel uses semantic ink and actual known context', sameBytes(ctxInk,light.ink)&&await read(`(()=>{const e=document.querySelector('#composerPopover');return e.textContent.includes('128')&&e.textContent.includes('99%')&&!/网络耗时|模型耗时/.test(e.textContent)})()`),ctxInk);
  await shot('f03-context-light'); win.webContents.sendInputEvent({type:'mouseMove',x:600,y:70}); await key('ESC');
  await read(`window.fQuota=ST.S.remoteQuota;ST.S.remoteQuota={status:'unavailable',message:'离线夹具：额度服务暂时无法连接'};ST.S.quotaLoading=false`);
  await click('#btnCtx'); await waitFor(`!!document.querySelector('#composerPopover .tip-warn')`);
  const quotaWarning=await read(`(${colorBytes})(getComputedStyle(document.querySelector('#composerPopover .tip-warn')).color)`);
  const warning=await tokenBytes('--ds-text-warning');
  check('F real quota warning retains semantic warning ink beside neutral details',sameBytes(quotaWarning,warning)&&!sameBytes(warning,light.ink),quotaWarning);
  await shot('f14-quota-warning-light');win.webContents.sendInputEvent({type:'mouseMove',x:600,y:70});await key('ESC');
  await read(`ST.S.remoteQuota=fQuota`);
  await read(`ST.S.stats={};DU.renderCtxChip()`); await click('#btnCtx'); await waitFor(`!document.querySelector('#composerPopover').hidden`);
  check('F unknown usage remains unknown instead of a fabricated zero', await read(`document.querySelector('#ctxPct').textContent==='—'&&document.querySelector('#composerPopover').textContent.includes('暂无上下文数据')`));
  await shot('f04-context-unknown-light'); win.webContents.sendInputEvent({type:'mouseMove',x:600,y:70}); await key('ESC');
  await input('@');
  check('F absent file mention capability stays plain draft with no fake menu', await read(`fInput.value==='@'&&document.querySelector('.ui3-inline-menu').hidden&&document.activeElement===fInput`));
  await shot('f05-at-draft-light');
  await read(`(async()=>{const a=await import('/attachments.js');ST.S.attachments=[{id:'f-file',name:'浅色附件.txt',kind:'text',size:24,chars:12,text:'offline fixture'}];a.renderAttachments();DC.updateSendState()})()`);
  check('F real attachment tray retains file and remove action', await read(`!document.querySelector('#attachTray').hidden&&document.querySelector('#attachTray').textContent.includes('浅色附件.txt')&&!!document.querySelector('#attachTray button')`));
  await shot('f06-attachment-light');
  await click('#attachTray button');
  check('F attachment removal keeps the same @ draft and input node', await read(`ST.S.attachments.length===0&&fInput.value==='@'&&document.querySelector('#input')===fInput`));
  await click('#btnModel'); await waitFor(`!document.querySelector('#composerPopover').hidden`); await shot('f07-model-light'); await key('ESC');
  await click('#navGlobalMore'); await click('#navAppearance'); await waitFor(`!!document.querySelector('.appearance-status')`);
  const groupInk=await read(`(${colorBytes})(getComputedStyle(document.querySelector('.settings-menu h3')).color)`);
  check('F settings group labels use the sidebar metadata ink',sameBytes(groupInk,await tokenBytes('--ds-text-sidebar-metadata','.settings-menu h3')),groupInk);
  await shot('f08-appearance-light');
  // The primitive has no current business caller. Mount its actual factory only
  // for component CSS assertions, remove it before any product screenshot.
  const primitive=await read(`(async()=>{const rgba=${colorBytes}, {createSettingsToggle}=await import('/ui/primitives.js');window.fToggle=createSettingsToggle({ariaLabel:'原语组件验证'});document.body.append(fToggle.element);const e=fToggle.element,c=getComputedStyle(e),k=getComputedStyle(e.firstElementChild);const off={bg:rgba(c.backgroundColor),knob:rgba(k.backgroundColor),ring:rgba(c.borderTopColor),w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height};e.click();await new Promise(r=>setTimeout(r,220));const on={bg:rgba(getComputedStyle(e).backgroundColor),knob:rgba(getComputedStyle(e.firstElementChild).backgroundColor),checked:e.getAttribute('aria-checked')};fToggle.setDisabled(true);e.click();const unchanged=e.getAttribute('aria-checked');e.remove();return {off,on,unchanged}})()`);
  check('F production switch off uses its knob and visible ring tokens despite later stylesheet',sameBytes(primitive.off.knob,await tokenBytes('--ds-switch-knob-off'))&&primitive.off.ring[3]>0&&sameBytes(primitive.off.ring,await tokenBytes('--ds-switch-ring-off'))&&primitive.off.w===38&&primitive.off.h===22,primitive);
  check('F production switch on uses primary and disabled click preserves state',sameBytes(primitive.on.bg,light.primary)&&sameBytes(primitive.on.knob,await tokenBytes('--ds-switch-knob-on'))&&primitive.on.checked==='true'&&primitive.unchanged==='true',primitive);
  // Deliberately injected presentation classes, not proof of persistence faults.
  const status=await read(`(async()=>{const rgba=${colorBytes},e=document.querySelector('.appearance-status');e.classList.add('is-error');await new Promise(r=>setTimeout(r,220));const error=rgba(getComputedStyle(e).color);e.classList.remove('is-error');e.classList.add('is-warning');await new Promise(r=>setTimeout(r,220));const warning=rgba(getComputedStyle(e).color);e.classList.remove('is-warning');return {error,warning}})()`);
  const danger=await tokenBytes('--ds-text-danger');
  check('F appearance error/warning use distinct semantic text colors',sameBytes(status.error,danger)&&sameBytes(status.warning,warning)&&!sameBytes(danger,warning),status);
  await click('#navProviders'); await waitFor(`!!document.querySelector('.prov-toolbar')||!!document.querySelector('.prov')`);
  const actions=await read(`(()=>{const rgba=${colorBytes};return [...document.querySelectorAll('.prov-btn-main,.prov-empty-btn')].map(e=>{const c=getComputedStyle(e);return {bg:rgba(c.backgroundColor),ink:rgba(c.color)}})})()`);
  check('F provider primary actions use the shared T3 primary and its white ink',actions.length>0&&actions.every(a=>sameBytes(a.bg,light.primary)&&sameBytes(a.ink,light.onPrimary)),actions);
  await shot('f09-providers-light');
  await click('#settingsReturn'); await waitFor(`document.querySelector('#workspace').dataset.workspaceView==='chat'`);
  win.setContentSize(700,600); await input('/'); await waitFor(`!!document.querySelector('.ui3-inline-menu:not([hidden])')`); m=await menuMetrics();
  check('F narrow slash stays wholly in CSS viewport with usable input width', m.x>=0&&m.top>=0&&m.right<=m.vw&&m.bottom<=m.vh&&Math.abs(m.width-m.anchor)<=1,m);
  await shot('f10-slash-narrow-light'); await key('ESC');
  await click('#btnCtx'); await waitFor(`!document.querySelector('#composerPopover').hidden`);
  check('F narrow unknown context panel stays inside viewport', await read(`(()=>{const r=document.querySelector('#composerPopover').getBoundingClientRect();return r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`));
  await shot('f11-context-narrow-light'); win.webContents.sendInputEvent({type:'mouseMove',x:500,y:60}); await key('ESC');
  win.setContentSize(1205,803); await input('阶段 F：保留这份草稿');
  for (const mode of ['dark','light','dark','light']) {
    await read(`TH.setThemePreference(${JSON.stringify(mode)})`); await paint();
    const nativeOptions=theme.windowOptions(),actual=await commonPaint(),ref=await paintsAt(mode,80);
    check('F repeated theme '+mode+' keeps source input/draft and native caption', await read(`document.documentElement.dataset.theme===${JSON.stringify(mode)}&&document.querySelector('#input')===fInput&&fInput.value==='阶段 F：保留这份草稿'`) &&
      nativeCaptionMatches(mode,win.getBackgroundColor(),nativeOptions.titleBarOverlay),nativeOptions);
    check('F repeated theme '+mode+' keeps the ordinary Composer tint and enabled Send paint',actual.enabled&&sameBytes(actual.composer,ref.composer)&&sameBytes(actual.send,ref.primary)&&sameBytes(actual.sendInk,ref.onPrimary),actual);
  }
  await click('#btnSidebarCollapse'); await shot('f12-collapsed-light'); await click('#btnSidebarExpand');
  await read(`TH.setThemePreference('dark')`); await input('/'); await waitFor(`!!document.querySelector('.ui3-inline-menu:not([hidden])')`);m=await menuMetrics();
  check('F dark slash retains neutral-100 ink, dropdown material and full measured width',menuPaintMatches(m,await paintsAt('dark',80))&&Math.abs(m.width-m.anchor)<=1,m);
  await shot('f13-slash-dark'); await key('ESC');
  await read(`TH.setThemePreference('light')`);await click('#btnWorkPanel');await click('.work-panel-launcher-row[data-tool="btnBrowser"]');
  await browser.navigate(browserFixtureUrl);
  await waitFor(`!!document.querySelector('#browserViewport')`);
  const native=()=>win.contentView.children.find(view=>view.webContents===browser.getWebContents());
  for(let i=0;i<40&&!native();i++)await paint();
  await input('/');await waitFor(`!!document.querySelector('.ui3-inline-menu:not([hidden])')`);m=await menuMetrics();
  const bounds=native()?.getBounds(),zoom=win.webContents.getZoomFactor();
  check('F expanded slash stays before the actual attached native Browser',bounds&&m.right*zoom<=bounds.x&&m.focus,{menu:m,native:bounds,zoom});
  await shot('f15-slash-browser-light');await nativeShot('f15-slash-browser-light');await key('ESC');
  await click('#workPanelHome');await click('#workPanelClose');
};
Object.assign(module.exports, { colorBytes, sameBytes, nativeCaptionMatches, menuPaintMatches, referencePaints });
