'use strict';

/* Test-owned window, production renderer/preload/theme, existing offline API
 * harness. This layer never claims to be the production main or packaged app. */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron');
const h = require('./visual-replies-support.cjs');
const { renderer, STATUS_AA_THRESHOLD, STATUS_CASES, STATUS_TARGETS, statusFixtureData, sampleStatusPixel } = require('./sidebar-surface-renderer.cjs');
const ROOT = path.resolve(__dirname, '../..');
const world = h.validateWorld(process.env.SIDEBAR_SURFACE_WORLD, process.env.VISUAL_REPLIES_TEMP_ROOT);
const out = process.env.SIDEBAR_SURFACE_OUTPUT, file = process.env.SIDEBAR_SURFACE_REPORT;
const origin = process.env.SIDEBAR_SURFACE_ORIGIN, phase = process.env.SIDEBAR_SURFACE_PHASE;
const diagnostic = process.env.SIDEBAR_SURFACE_DIAGNOSTIC === '1';
const report = { schemaVersion: 1, phase, startedAt: new Date().toISOString(), completed: false,
  qualification: 'unverified', checks: [], screenshots: [], errors: [], observations: [],
  layer: 'production-renderer/preload/theme + test-owned BrowserWindow + offline visual-harness API; not production main',
  diagnosticNoSandbox: diagnostic, source: process.env.SIDEBAR_SURFACE_PUBLIC_ROOT,
  processBootId: require('node:crypto').randomUUID(), pid: process.pid, profile: path.join(world, 'profile'), origin };
const SELECTORS = Object.freeze({ sidebar: '#projectSidebar', handle: '#sidebarResizeHandle', workspace: '#workspace',
  header: '.stage-head', sidebarFooter: '.sidebar-preferences', project: '.project.active', projectLabel: '.project.active .pj-name',
  session: '.pj-sess', sessionLabel: '.pj-sess-title', composerHost: '#chatComposer', composer: '#composerBox', input: '#input',
  menu: '#actionMenu', menuItem: '#actionMenu [role="menuitem"]', popover: '#composerPopover', dock: '#rightPane',
  modelRail: '.model-rail', thinking: '.model-thinking-slider', dialog: '#modal:not([hidden]) #modalCard',
  confirm: '#confirmLayer:not([hidden]) #confirmCard', settings: '.appearance-body',
  provider: '.prov-settings-page', search: '.pj-search-input', glass: '.appearance-surface-row input[type="range"]',
  help: '#surfaceFixtureHelp', runtimeA: '#surfaceRuntimeA', runtimeComposer: '#surfaceRuntimeA .rtc-composer', runtimePicker: '#composerPopover.model-menu:not([hidden])' });
let win, theme, fontIpc;
const save = () => h.saveJson(file, report);
const read = source => win.webContents.executeJavaScript(source, true);
const call = (fn, ...args) => read('(' + fn.toString().replace(/^(async\s+)?\w+\(/, '$1function(') + ')(...' + JSON.stringify(args) + ')');
function check(id, pass, detail, failFast = true) {
  report.checks.push({ id, pass: Boolean(pass), ...(detail === undefined ? {} : { detail }) }); save();
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}`);
  if (!pass && failFast) throw Error('check_failed:' + id);
}
async function until(source, label, ms = 12000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { if (await read(source).catch(() => false)) return; await h.sleep(60); }
  throw Error('condition_timeout:' + label);
}
async function paint() {
  await read('new Promise(resolve => { let done=false; const finish=()=>{if(!done){done=true;resolve(true)}}; requestAnimationFrame(()=>requestAnimationFrame(finish)); setTimeout(finish,600) })');
  await h.sleep(120);
}
async function point(selector) {
  return read(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('missing_target');e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();if(r.width<1||r.height<1)throw Error('hidden_target');return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
}
async function mouse(type, location, extra = {}) {
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...location, ...extra });
}
async function click(selector, button = 'left') {
  win.focus(); win.webContents.focus();
  const at = await point(selector);
  await mouse('mouseMoved', at);
  for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, at, { button, clickCount: 1 });
  await paint();
}
async function focusForInput() {
  win.show(); win.focus(); win.webContents.focus();
  await until('document.hasFocus()', 'owned-window-input-focus');
  report.observations.push({ id: 'keyboard-input-focus', documentHasFocus: await read('document.hasFocus()') });
}
async function rawKey(key, code, vk, modifiers = 0) {
  for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, modifiers });
}
async function key(key, code, vk, modifiers = 0) {
  await focusForInput(); await rawKey(key, code, vk, modifiers); await paint();
}
async function clickText(selector, text) {
  const at = await read(`(()=>{const e=Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(node=>node.textContent.trim()===${JSON.stringify(text)});if(!e)throw Error('missing_text_target');const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, at, { button: 'left', clickCount: 1 });
  await paint();
}
async function esc() { await key('Escape', 'Escape', 27); }
async function type(selector, text) {
  await click(selector);
  await key('a', 'KeyA', 65, 2);
  await focusForInput();
  await win.webContents.debugger.sendCommand('Input.insertText', { text }); await paint();
}
async function shot(name) {
  await paint();
  const metrics = await call(renderer.metrics, SELECTORS);
  const image = await win.webContents.capturePage(), bytes = image.toPNG();
  const nameWithPhase = phase + '-' + name + '.png';
  fs.writeFileSync(path.join(out, nameWithPhase), bytes, { flag: 'wx' });
  const pixels = image.toBitmap(), size = image.getSize();
  const pixelSamples = {};
  for (const [role, node] of Object.entries(metrics.nodes)) {
    if (!node || !node.inside) continue;
    const x = Math.min(size.width - 1, Math.max(0, Math.round((node.x + Math.min(6, node.width / 2)) * size.width / metrics.viewport.width)));
    const y = Math.min(size.height - 1, Math.max(0, Math.round((node.y + Math.min(6, node.height / 2)) * size.height / metrics.viewport.height)));
    const i = (y * size.width + x) * 4;
    // Electron NativeImage.toBitmap is BGRA on this little-endian Windows host.
    pixelSamples[role] = { x, y, rgba: [pixels[i + 2], pixels[i + 1], pixels[i], pixels[i + 3]] };
  }
  report.screenshots.push({ file: nameWithPhase, bytes: bytes.length, sha256: h.digest(path.join(out, nameWithPhase)),
    pixels: size, metrics, pixelSamples }); save();
  console.log('SHOT ' + nameWithPhase + ' ' + bytes.length);
  return metrics;
}
async function openAppearance() {
  if (!await read("document.querySelector('#globalMoreMenu')?.hidden===false")) await click('#navGlobalMore');
  await click('#navAppearance');
  await until("!!document.querySelector('.appearance-theme-row')", 'appearance');
}
async function chooseTheme(themeName) {
  await openAppearance(); await click('.settings-theme-trigger');
  await until("!!document.querySelector('.settings-theme-menu-anchored.is-open')", 'theme-menu');
  const index = await read(`Array.from(document.querySelectorAll('.settings-theme-option')).findIndex(node=>node.textContent.trim()===${JSON.stringify(themeName === 'dark' ? '深色' : '浅色')})`);
  if (index < 0) throw Error('theme_option_missing');
  await click('.settings-theme-option:nth-child(' + (index + 1) + ')');
  await until(`document.documentElement.dataset.theme===${JSON.stringify(themeName)}`, 'theme-applied');
  await click('#settingsReturn'); await until("!document.querySelector('.appearance-theme-row')", 'settings-return');
}
async function beforeMatrix() {
  for (const themeName of ['dark', 'light']) {
    await chooseTheme(themeName);
    for (const [width, height] of [[1320, 820], [700, 600]]) {
      win.setContentSize(width, height);
      await until(`Math.abs(innerWidth-${width})<=1&&Math.abs(innerHeight-${height})<=2`, 'window-size');
      const label = width + '-' + themeName;
      const m = await shot(label + '-shell');
      check(label + '-production-layout-visible', Boolean(m.nodes.sidebar?.width > 0 && m.nodes.composer?.width > 0), m.viewport);
      report.observations.push({ id: label + '-horizontal-overflow', pixels: m.viewport.scrollWidth - m.viewport.width });
      if (process.env.SIDEBAR_SURFACE_MODE === 'after') {
        await click('#btnWorkPanel'); await until("!document.querySelector('#rightPane').hidden", 'dock-open');
        const painted = (await shot(label + '-workspace-panels')).nodes;
        const canvas = themeName === 'dark' ? 0 : 252, sidebar = themeName === 'dark' ? 0 : 250;
        const nearGray = (node, expected) => node?.backgroundRgba[3] === 1 && node.backgroundRgba.slice(0, 3).every(v => Math.abs(v - expected) <= 1);
        check(label + '-actual-pane-colors', nearGray(painted.header, canvas) && nearGray(painted.workspace, canvas)
          && nearGray(painted.sidebar, sidebar) && nearGray(painted.dock, canvas) && painted.dock.backdropFilter === 'none',
          { expected: { canvas, sidebar }, actual: Object.fromEntries(['header','workspace','sidebar','dock'].map(k => [k,painted[k]?.backgroundRgba])) }, false);
        await click('#workPanelClose'); await until("document.querySelector('#rightPane').hidden", 'dock-closed');
      }
      await click('.project.active .pj-row-menu-trigger');
      await until("!!document.querySelector('#actionMenu')", 'project-action-menu');
      await shot(label + '-action-menu'); await esc();
      await click('#btnModel');
      await until("!document.querySelector('#composerPopover').hidden&&!!document.querySelector('.model-rail')", 'model-and-thinking-popover');
      await shot(label + '-model-provider-thinking'); await esc();
      await click('#btnCtx'); await until("!document.querySelector('#composerPopover').hidden", 'context-popover');
      await shot(label + '-context-popover'); await esc();
      await click('#btnTopbarSearch'); await until("document.querySelector('#projectSidebar').classList.contains('search-open')", 'session-search');
      await type('.pj-search-input', themeName === 'dark' ? '侧栏长标签' : 'sidebar long label');
      await shot(label + '-session-search'); await esc();
      const searchAfterEscape = await read("document.querySelector('#projectSidebar').classList.contains('search-open')");
      report.observations.push({ id: label + '-search-first-escape', remainsOpen: searchAfterEscape,
        note: 'Baseline session-search.js consumes Escape to clear a nonempty query before the global close handler.' });
      if (searchAfterEscape) await esc();
      await until("!document.querySelector('#projectSidebar').classList.contains('search-open')", 'search-closed');
      // Sidebar rename is inline, not a dialog. Use the real topbar More entry
      // by its actual label, never by an assumed item index (AI title comes first).
      await click('#btnMore'); await until("!document.querySelector('#modal').hidden", 'more-dialog');
      await clickText('#modalCard .modal-item', '重命名会话');
      await until("document.querySelector('#modalCard h3')?.textContent==='重命名会话'", 'rename-dialog');
      await shot(label + '-dialog'); await esc();
      if (width === 700) {
        await call(renderer.language, 'en'); await shot(label + '-english-long-labels'); await call(renderer.language, 'zh');
      }
    }
    win.setContentSize(1320, 820); await paint(); await openAppearance();
    await shot('1320-' + themeName + '-appearance');
    await click('#navProviders'); await until("!!document.querySelector('.prov-settings-page')", 'provider-settings');
    await shot('1320-' + themeName + '-provider-settings');
    await click('#settingsReturn');
  }
}
const GLASS = '.appearance-surface-row input[aria-label="毛玻璃不透明度"]';
const RESET_GLASS = 'button[aria-label="恢复毛玻璃不透明度为 80%"]';
const layout = () => call(renderer.layoutState);
async function size(width, height = 820) {
  win.setContentSize(width, height); await until(`Math.abs(innerWidth-${width})<=1&&Math.abs(innerHeight-${height})<=2`, 'window-size'); await paint();
}
async function setGlass(value) {
  if (!await read("!!document.querySelector('.appearance-surface-row')")) await openAppearance();
  await click(GLASS); await focusForInput(); await rawKey('Home', 'Home', 36);
  if (value === 100) await rawKey('End', 'End', 35);
  else for (let i = 40; i < value; i++) await rawKey('ArrowRight', 'ArrowRight', 39);
  await paint();
  const current = await call(renderer.surfaceState);
  check('glass-trusted-input-' + value, current.value === String(value) && current.slider.value === String(value) && current.token === value + '%', current);
  return current;
}
async function returnChat() {
  if (await read("!!document.querySelector('.appearance-theme-row')||!!document.querySelector('.prov-settings-page')")) { await click('#settingsReturn'); await paint(); }
}
async function doubleReset() {
  await focusForInput(); const at = await point('#sidebarResizeHandle');
  for (const count of [1, 2]) for (const type of ['mousePressed','mouseReleased']) await mouse(type,at,{button:'left',buttons:type==='mousePressed'?1:0,clickCount:count});
  await paint();
}
async function beginDrag(pointerType = 'mouse', y) {
  await focusForInput(); const at = await point('#sidebarResizeHandle'); if (y !== undefined) at.y = y;
  await mouse('mouseMoved',at,{pointerType}); await mouse('mousePressed',at,{button:'left',buttons:1,clickCount:1,pointerType});
  return { ...at, pointerType };
}
async function moveDrag(at, delta) { await mouse('mouseMoved',{x:at.x+delta,y:at.y},{button:'left',buttons:1,pointerType:at.pointerType}); }
async function releaseDrag(at, delta = 0) { await mouse('mouseReleased',{x:at.x+delta,y:at.y},{button:'left',buttons:0,clickCount:1,pointerType:at.pointerType}); await paint(); }
async function helpMatrix() {
  const results = [];
  for (const themeName of ['light','dark']) {
    await chooseTheme(themeName);
    for (const [width,height] of [[1320,820],[700,600]]) {
      await size(width,height);
      for (const opacity of [40,60,80,100]) {
        const label=themeName==='light'&&width===1320?String(opacity):[width,themeName,opacity].join('-');
        await setGlass(opacity); await returnChat(); await call(renderer.makeHelpModal); await paint();
        const before=await call(renderer.helpGeometry);
        await click('#surfaceFixtureHelp'); await until("!document.querySelector('#composerPopover').hidden", 'modal-help-visible');
        const geometry = await call(renderer.helpGeometry);
        const frame = await shot('modal-help-' + label);
        const dialog = frame.nodes.dialog;
        const filter = `blur(${opacity === 100 ? 0 : themeName === 'dark' ? 16 : 12}px) saturate(${themeName === 'dark' ? 1.08 : 1.14})`;
        check('dialog-material-' + label, Boolean(dialog && Math.abs(dialog.backgroundRgba[3] - opacity / 100) <= 1 / 255
          && dialog.opacity === '1' && dialog.backdropFilter === filter && geometry.pop.material === 'solid' && geometry.pop.filter === 'none'),
          { expectedAlpha: opacity / 100, expectedFilter: filter, dialog, help: geometry.pop }, false);
        results.push({ label,theme:themeName,width,opacity,beforeScroll:before.scroll, ...geometry });
        report.observations.push({ id:'modal-help-'+label,beforeScroll:before.scroll, ...geometry }); save();
        check('modal-help-does-not-expand-scroll-'+label,Object.entries(before.scroll).every(([key,value])=>geometry.scroll[key]===value),{before:before.scroll,after:geometry.scroll},false);
        await esc();
        check('help-escape-before-modal-' + label, await read("document.querySelector('#composerPopover').hidden&&!document.querySelector('#modal').hidden&&document.activeElement.id==='surfaceFixtureHelp'"));
        await esc();
      }
    }
  }
  // Compare actual fixed geometry, not only computed style or a jsdom rectangle.
  for (const result of results) check('modal-help-position-and-clipping-' + result.label,
    result.inViewport && result.visibleAtCenter && result.focus && result.described
      && result.pop.x >= result.anchor.x - 1.25 && result.pop.x <= result.anchor.right + 1.25
      && (Math.abs(result.pop.bottom - (result.anchor.y - 8)) <= 1.25 || Math.abs(result.pop.y - (result.anchor.bottom + 8)) <= 1.25), result, false);
  await size(1320); await setGlass(80); await returnChat();
}
async function resizeMatrix() {
  await size(1320); await doubleReset();
  let state = await layout();
  check('sidebar-default-and-aria', state.width === 275 && state.aria.role === 'separator' && state.aria['aria-orientation'] === 'vertical' && state.aria['aria-controls'] === 'projectSidebar' && state.aria['aria-valuemin'] === '224' && state.aria['aria-valuemax'] === '480', state);
  const thread = await call(renderer.classicThread, true); await paint(); report.observations.push({id:'classic-long-thread',...thread,reading:await call(renderer.classicReading)});
  await type('#input','验收草稿 · keep this exact draft owner');
  const original = await layout(); const start = await beginDrag(); await moveDrag(start,80); await paint();
  state = await layout();
  check('live-local-only-and-pointer-capture', state.width === 355 && state.localWidth === '355px' && state.rootWidth === '275px' && state.storedWidth === '275' && state.dragging && state.pointerEvents.some(e=>e.type==='pointermove'&&e.trusted&&e.captured&&e.x>start.x+70), state);
  await shot('resize-live-preview');
  await esc(); state = await layout();
  check('focused-input-escape-cancels-not-stops', state.active === 'input' && state.focus && state.width === 275 && !state.dragging && !state.localWidth && state.inputSame && state.streamSame && state.draft === original.draft && state.streaming && !state.stopping && state.aborts === original.aborts && state.inputEscapes === original.inputEscapes && state.stopGeneration === original.stopGeneration, state);
  await releaseDrag(start,80);
  const finalFlush = await beginDrag(); await releaseDrag(finalFlush,73); state = await layout();
  check('pointerup-final-coordinate-flush', state.width === 348 && state.storedWidth === '348' && state.rootWidth === '348px' && !state.localWidth && !state.dragging, state);
  const noMove = await beginDrag(); await moveDrag(noMove,1); await releaseDrag(noMove,1); state = await layout();
  check('small-gesture-does-not-write-or-collapse', state.width === 348 && state.storedWidth === '348' && !state.collapsed, state);
  const minimum = await beginDrag(); await moveDrag(minimum,-800); await releaseDrag(minimum,-800); state = await layout();
  check('drag-minimum', state.width === 224 && state.storedWidth === '224', state);
  const maximum = await beginDrag('pen'); await moveDrag(maximum,900); await releaseDrag(maximum,900); state = await layout();
  check('primary-pen-drag-maximum', state.width === 480 && state.storedWidth === '480' && state.pointerEvents.some(e=>e.pointerType==='pen'&&e.trusted), state);
  await size(1000); state = await layout(); check('viewport-clamp-does-not-overwrite-preference',state.width === 360 && state.storedWidth === '480',state);
  await size(900,600); state = await layout(); check('breakpoint-900-fixed-width',state.width===240 && state.handleHidden && state.handleTabIndex===-1 && state.storedWidth==='480',state);
  await size(901,600); state=await layout();check('breakpoint-901-resizable',state.width===261&&!state.handleHidden&&state.aria['aria-valuemax']==='261',state);
  await size(1320); state = await layout(); check('wider-restores-preference',state.width===480&&state.storedWidth==='480',state);
  await doubleReset();
  const lost = await beginDrag(); await moveDrag(lost,60); await paint();
  const pointerId = (await layout()).pointerEvents.filter(e=>e.type==='pointerdown').at(-1).pointerId;
  await read(`document.querySelector('#sidebarResizeHandle').releasePointerCapture(${pointerId})`);
  await moveDrag(lost,65); await paint(); state = await layout();
  check('native-lostcapture-cancels-preview',state.width===275&&!state.dragging&&state.pointerEvents.some(e=>e.type==='lostpointercapture'&&e.trusted),state);
  await releaseDrag(lost,65);
  // win.blur() alone may leave the only visible Windows app as the OS focus
  // target. Transfer focus to another window owned solely by this fixture.
  const blurTarget=new BrowserWindow({width:260,height:140,show:false,title:'Offline fixture focus transfer',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await blurTarget.loadURL('data:text/html,<title>Offline fixture focus transfer</title><p>Temporary acceptance focus target</p>');
  const blurred = await beginDrag(); await moveDrag(blurred,65); await paint();
  try {
    blurTarget.show();blurTarget.focus();blurTarget.webContents.focus();
    await until("!document.hasFocus()&&!document.body.classList.contains('sidebar-resizing')",'native-window-blur-cancel');state=await layout();
    check('native-window-blur-cancels-preview',!win.isFocused()&&state.width===275&&state.blurEvents>0&&!state.dragging&&!state.localWidth,state);
  } finally { blurTarget.destroy(); }
  await focusForInput(); await releaseDrag(blurred,65);
  const released = await beginDrag(); await moveDrag(released,30); await mouse('mouseMoved',{x:released.x+45,y:released.y},{buttons:0}); await paint(); state=await layout();
  check('buttons-zero-interruption-cancels',state.width===275&&!state.dragging,state); await releaseDrag(released,45);
  const target = await point('#btnTopbarSearch'); const misclick = await beginDrag('mouse',target.y);
  await moveDrag(misclick,target.x-misclick.x); await releaseDrag(misclick,target.x-misclick.x);
  check('drag-release-does-not-activate-underlying-search',await read("!document.querySelector('#projectSidebar').classList.contains('search-open')&&!document.querySelector('#projectSidebar').hidden"));
  await click('#btnTopbarSearch'); await until("document.querySelector('#projectSidebar').classList.contains('search-open')",'intentional-click-not-suppressed');
  await type('.pj-search-input','保留查询');const searchDrag=await beginDrag();await moveDrag(searchDrag,-40);await releaseDrag(searchDrag,-40);
  check('search-query-survives-resize',await read("document.querySelector('.pj-search-input').value==='保留查询'&&document.querySelector('#projectSidebar').classList.contains('search-open')"));
  await click('#btnSidebarCollapse');state=await layout();check('collapse-cleans-search-and-handle',state.collapsed&&state.handleHidden&&await read("!document.querySelector('#projectSidebar').classList.contains('search-open')"),state);
  await click('#btnSidebarExpand'); await doubleReset();
  // Start from a known element, then use actual Tab navigation to the separator.
  await read("document.querySelector('#navGlobalMore').focus()");
  let tabs=0;while(tabs<65&&await read("document.activeElement.id!=='sidebarResizeHandle'")){await key('Tab','Tab',9);tabs++;}
  check('separator-reachable-by-real-tab',tabs>0&&tabs<65&&await read("document.activeElement.id==='sidebarResizeHandle'"),{tabs});
  await key('ArrowRight','ArrowRight',39);state=await layout();check('keyboard-12px',state.width===287,state);
  await key('ArrowLeft','ArrowLeft',37,1);state=await layout();check('keyboard-alt-does-not-resize',state.width===287,state);
  await key('ArrowLeft','ArrowLeft',37,8);state=await layout();check('keyboard-shift40px',state.width===247,state);
  await key('Home','Home',36);state=await layout();check('keyboard-home-minimum',state.width===224,state);
  await key('End','End',35);state=await layout();check('keyboard-end-maximum',state.width===480,state);await shot('resize-keyboard-focus');
  await doubleReset();state=await layout();check('doubleclick-reset-default',state.width===275&&state.storedWidth==='275',state);
  await openAppearance(); const settings = await beginDrag();await moveDrag(settings,65);await releaseDrag(settings,65);state=await layout();
  check('settings-and-chat-share-width-owner',state.width===340&&state.storedWidth==='340',state);await returnChat();state=await layout();check('return-chat-width-retained',state.width===340,state);
  const continuity=await read("(()=>{const f=sidebarSurfaceFixture.classic;return {input:f.input===document.querySelector('#input'),stream:f.stream===document.querySelector('#stream'),message:f.message===document.querySelector('.msg'),scrollTop:document.querySelector('#stream').scrollTop,originalScrollTop:f.scrollTop}})()");
  const reading=await call(renderer.classicReading);
  check('classic-dom-draft-owner-continuity',continuity.input&&continuity.stream&&continuity.message&&(await layout()).draft===original.draft,{...continuity,reading});
  check('classic-long-thread-remains-scrolled-not-reset',reading.scrollTop>0&&!reading.isPinned,reading);
  await shot('classic-long-thread-after-resize');await call(renderer.finishClassic);
  const { normal } = await call(renderer.bottomClearance, 'classic');
  check('classic-pinned-last-message-clears-composer', normal.ownerKept && normal.gap !== null && normal.gap >= -1
    && Math.abs(normal.distanceToEnd) <= 2, normal, false);
  await doubleReset();
  await click('.project.active .pj-row-menu-trigger'); await until("!!document.querySelector('#actionMenu')", 'menu-before-sidebar-drag');
  const menuDrag = await beginDrag(); await moveDrag(menuDrag, 42); await releaseDrag(menuDrag, 42);
  check('drag-away-dismisses-sidebar-menu', await read("!document.querySelector('#actionMenu') && document.querySelector('.project.active .pj-row-menu-trigger').getAttribute('aria-expanded') === 'false'"), await layout());
  await doubleReset(); await click('#btnWorkPanel'); await click('#workPanelMaximize');
  await until("document.querySelector('#rightPane').dataset.maximized === 'true'", 'maximize-before-rail-drag');
  const rail = await point('#sidebarResizeHandle');
  const hit = await read("(()=>{const r=document.querySelector('#sidebarResizeHandle').getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.id})()");
  check('maximized-workspace-keeps-sidebar-rail-hittable', hit === 'sidebarResizeHandle', { hit, rail });
  const maximizedDrag = await beginDrag(); await moveDrag(maximizedDrag, 36); await releaseDrag(maximizedDrag, 36);
  check('resize-while-workspace-is-maximized', (await layout()).width === 311 && await read("document.querySelector('#rightPane').dataset.maximized === 'true'"));
  await click('#workPanelMaximize'); await click('#workPanelClose'); await doubleReset();
}
async function pixelContrast(name) {
  const targets=await call(renderer.contrastTargets),image=await win.webContents.capturePage(),pixels=image.toBitmap(),dimensions=image.getSize(),viewport=await read('({width:innerWidth,height:innerHeight})');
  const lum=rgb=>rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
  const rows=targets.map(t=>{const x=Math.round(t.x*dimensions.width/viewport.width),y=Math.round(t.y*dimensions.height/viewport.height),i=(y*dimensions.width+x)*4,bg=[pixels[i+2],pixels[i+1],pixels[i]],a=lum(t.ink.slice(0,3)),b=lum(bg);return {...t,pixel:{x,y,bg},contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};});
  report.observations.push({id:name,method:'opaque computed foreground against actual rasterized padding background pixel; no glyph-antialias sampling; uniform opposite-theme fixture backdrop',rows});
  // Keep all four paired rasters even if one text role fails AA; final phase
  // completion still requires every recorded check and exits nonzero on failure.
  check(name,rows.length>0&&rows.every(r=>r.opacity==='1'&&r.ink[3]===255&&r.contrast>=4.5),rows,false);
  return rows;
}
// Sample the same text-free strip of the live composer before/after scrolling
// its real transcript. At 100% the strip must not change even though it moved.
async function movingBackdrop(mode, opacity, field, themeName) {
  const { width, height } = await read('({width:innerWidth,height:innerHeight})');
  async function strip() {
    const frame = await win.webContents.capturePage(), pixels = frame.toBitmap(), size = frame.getSize();
    const samples = [];
    for (let y = field.y + 40; y < Math.min(field.bottom - 22, field.y + 57); y += 2) {
      for (let x = field.x + 32; x < field.right - 32; x += 4) {
        const i = 4 * (Math.floor(y * size.height / height) * size.width + Math.floor(x * size.width / width));
        samples.push(pixels[i + 2]);
      }
    }
    return samples;
  }
  const before = await strip(), moved = await call(renderer.moveTranscript, mode, 62);
  try {
    await paint();
    const after = await strip();
    const deltas = before.map((v, i) => Math.abs(v - after[i]));
    const changed = deltas.filter(d => d >= 2).length;
    check(`real-scroll-transmission-${mode}-${themeName}-${opacity}`, moved > 40 && before.length > 0 && before.length === after.length
      && (opacity === 100 ? changed === 0 : changed >= 3), { moved, samples: before.length, changed, maxDelta: Math.max(...deltas) }, false);
  } finally { await call(renderer.moveTranscript, mode, -moved); await paint(); }
}
async function glassMatrix() {
  for(const themeName of ['dark','light']) {
    await chooseTheme(themeName);
    for(const opacity of [40,60,80,100]) {
      const s = await setGlass(opacity), alpha = opacity / 100;
      const blur = opacity === 100 ? 0 : themeName === 'dark' ? 16 : 12;
      const saturation = themeName === 'dark' ? 1.08 : 1.14;
      const filter = `blur(${blur}px) saturate(${saturation})`;
      check('material-alpha-' + themeName + '-' + opacity,
        Math.abs(s.nodes.composer.alpha - alpha) <= 1 / 255 && s.nodes.composer.opacity === '1'
        && s.nodes.sidebar.alpha === 1 && s.nodes.composer.filter === filter,
        { slider: opacity, expectedComposerAlpha: alpha, expectedFilter: filter, ...s }, false);
      await shot('glass-'+themeName+'-'+opacity+'-settings');await returnChat();
      // Capture the actual conversation, not just the artificial contrast card.
      const underlay = await call(renderer.composerUnderlay, 'classic');
      const composer = (await shot('conversation-' + themeName + '-' + opacity + '-composer')).nodes.composer;
      check('visible-composer-material-' + themeName + '-' + opacity, composer?.inside && composer.opacity === '1'
        && Math.abs(composer.backgroundRgba[3] - alpha) <= 1 / 255 && composer.backdropFilter === filter, composer, false);
      check('classic-composer-over-content-' + themeName + '-' + opacity,
        underlay.mask === 'none' && underlay.overlapPx > 0 && underlay.overlappingMessages > 0, underlay, false);
      if (opacity === 40 || opacity === 100) await movingBackdrop('classic', opacity, composer, themeName);
      await click('#btnModel'); await until("!document.querySelector('#composerPopover').hidden&&!!document.querySelector('.model-rail')", 'glass-real-model-picker');
      const picker = (await shot('conversation-' + themeName + '-' + opacity + '-picker')).nodes.popover;
      check('visible-model-picker-material-' + themeName + '-' + opacity, picker?.inside && composer?.inside && picker.opacity === '1'
        && await call(renderer.hitVisible, '#composerPopover .ui3-model-item')
        && Math.abs(picker.backgroundRgba[3] - alpha) <= 1 / 255 && picker.backdropFilter === filter
        && picker.background === composer.background && picker.backgroundImage === 'none' && picker.boxShadow === composer.boxShadow, picker, false);
      await esc();
      await click('.project.active .pj-row-menu-trigger');await until("!!document.querySelector('#actionMenu')",'glass-action-menu');
      await call(renderer.backdrop, 'pattern');
      const pairedFrame = await shot('glass-' + themeName + '-' + opacity + '-paired-pattern-menu');
      const menu = pairedFrame.nodes.menu, menuAlpha = .18 + .82 * alpha;
      check(`dropdown-alpha-${themeName}-${opacity}`, menu !== null && menu.opacity === '1'
        && Math.abs(menu.backgroundRgba[3] - menuAlpha) <= 1 / 255 && menu.backdropFilter === filter,
        { slider: opacity, expectedDropdownAlpha: menuAlpha, expectedFilter: filter, menu }, false);
      if(opacity===40) {
        await call(renderer.backdrop,true);await paint();await shot('glass-'+themeName+'-40-opposite-backdrop');await pixelContrast('opposite-backdrop-aa-'+themeName);
        const item=await point('#actionMenu [role="menuitem"]');await mouse('mouseMoved',item);await key('Home','Home',36);await shot('glass-'+themeName+'-40-hover-focus');await pixelContrast('opposite-backdrop-hover-focus-aa-'+themeName);
        const dangerAt=await point('#actionMenu [role="menuitem"].danger:not([disabled])');
        await mouse('mouseMoved',dangerAt);await paint();await shot('glass-'+themeName+'-40-danger-hover');
        const hover=await pixelContrast('opposite-backdrop-danger-hover-aa-'+themeName);
        check('danger-hover-state-'+themeName,hover.some(row=>row.danger&&row.hover&&!row.active),hover);
        await mouse('mouseMoved',{x:1,y:1});await key('Home','Home',36);
        const dangerIndex=hover.findIndex(row=>row.danger);
        for(let i=0;i<dangerIndex;i++)await key('ArrowDown','ArrowDown',40);
        await shot('glass-'+themeName+'-40-danger-keyboard-focus');
        const focus=await pixelContrast('opposite-backdrop-danger-focus-aa-'+themeName);
        check('danger-keyboard-focus-state-'+themeName,focus.some(row=>row.danger&&row.focus&&!row.hover),focus);
        await mouse('mouseMoved',dangerAt);await mouse('mousePressed',dangerAt,{button:'left',buttons:1,clickCount:1});
        try {
          await paint();await shot('glass-'+themeName+'-40-danger-pressed');
          const pressed=await pixelContrast('opposite-backdrop-danger-pressed-aa-'+themeName);
          check('danger-pressed-state-'+themeName,pressed.some(row=>row.danger&&row.active),pressed);
        } finally {
          // Release outside the item, so the real dangerous action is never invoked.
          await mouse('mouseReleased',{x:1,y:1},{button:'left',buttons:0,clickCount:1});await paint();
        }
      }
      await call(renderer.backdrop,false); await esc();
    }
    const paired=report.screenshots.filter(row=>row.file.includes('glass-'+themeName+'-')&&row.file.endsWith('-paired-pattern-menu.png')).map(row=>({file:row.file,slider:row.metrics.surfaceOpacity,effectiveAlpha:row.metrics.nodes.menu.backgroundRgba[3],menu:row.metrics.nodes.menu,pixel:row.pixelSamples.menu}));
    report.observations.push({id:'glass-paired-fixed-background-pixels-'+themeName,method:'same real action menu, same patterned opposite-theme backdrop, same padding inset6 pixel; distinguish physical channel deltas from perceptual qualification',paired,
      adjacentChannelDeltas:paired.slice(1).map((row,i)=>row.pixel.rgba.slice(0,3).map((channel,n)=>channel-paired[i].pixel.rgba[n]))});
    check('glass-four-levels-change-real-pixels-'+themeName,paired.length===4&&new Set(paired.map(row=>row.pixel.rgba.join(','))).size===4,paired);
    await openAppearance();await click(RESET_GLASS);const reset=await call(renderer.surfaceState);check('glass-reset-'+themeName,reset.value==='80'&&reset.slider.value==='80',reset);await returnChat();
  }
  const failure=await call(renderer.storageFailure);check('isolated-storage-refusal-keeps-default-and-last-success',failure.initial.opacity===80&&!failure.initial.persisted&&failure.failed.ok===false&&failure.failed.opacity===60&&failure.paint==='60'&&failure.sidebar.width===275&&failure.sidebar.status==='unavailable',failure);
  await setGlass(40);await returnChat();
  for(const [feature,value] of [['prefers-reduced-transparency','reduce'],['forced-colors','active']]) {
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:feature,value}]});await paint();
    await until("document.querySelector('#composerBox').getAnimations().every(animation=>animation.playState==='finished'||animation.playState==='idle')",'material-fallback-transition-settled');
    const fallback=await call(renderer.surfaceState);await shot('fallback-'+feature);
    check('real-css-media-fallback-'+feature,(feature==='forced-colors'?fallback.forced:fallback.reduced)&&fallback.nodes.composer.filter==='none'&&fallback.nodes.composer.alpha===1,fallback);
  }
  await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]});await paint();
  report.unverified=['unsupported-backdrop branch: this Chromium supports it; media fallback is tested, CSS support was not falsified','trusted pointercancel injection for mouse/pen unavailable through CDP; native lostcapture/blur/buttons-zero and Escape tested','native Browser instance/occlusion not proven in renderer fixture','packaged-app behavior'];
  await setGlass(80);await returnChat();
}
async function statusPixelContrast(name, group, { modal = false, menuHover = null } = {}) {
  const specs = STATUS_TARGETS[group], targets = await call(renderer.statusTargets, specs);
  const image = await win.webContents.capturePage(), pixels = image.toBitmap(), dimensions = image.getSize();
  const viewport = await read('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})');
  const rows = targets.map(target => sampleStatusPixel(target, pixels, dimensions, viewport));
  report.observations.push({ id: name, threshold: STATUS_AA_THRESHOLD, viewport,
    method: 'Computed foreground (including the real banner message/reason .9) composited onto actual BGRA raster padding pixels; no glyph antialias sampling. Actual owner/scrim/tile/tint and texture recorded per row.', rows });
  check(name + '-target-count', rows.length === specs.length && rows.length > 0, { expected: specs.length, actual: rows.length });
  for (const row of rows) {
    const surface = row.surfaceOwnerPaint;
    const ownerQualified = modal
      ? row.backdrop?.includesRealModalScrim === true && row.layers.some(layer => layer.node === '#modal' && layer.backgroundRgba[3] === 0
          && layer.image === 'none' && layer.filter === 'none')
        && row.scrim?.hitTest === 'none' && row.scrim.filter === 'blur(4px)'
        && row.scrim.backgroundRgba.slice(0, 3).every(v => Math.abs(v - (row.scrim.theme === 'dark' ? 0 : 252)) <= 1)
        && Math.abs(row.scrim.backgroundRgba[3] / 255 - (row.scrim.theme === 'dark' ? .64 : .60)) <= 1 / 255
        && surface.material === 'glass'
      : menuHover !== null ? surface.backgroundRgba[3] === 255 && surface.filter === 'none' && surface.material !== 'glass'
        && row.backdrop?.includesRealModalScrim === false && row.service?.enabled === true && row.service.readOnly === false
        && row.state.hover === menuHover && !row.state.active && !row.state.disabled
        : row.layers.some(layer => layer.backgroundRgba[3] === 255);
    check(name + '-' + row.id, row.inside && row.visible && row.sampleInsideOwner && row.sampleHitOwner && !row.sampleOverText
      && row.tokenMatches && row.opacityQualified && row.ink[3] === 255 && ownerQualified && row.contrast >= STATUS_AA_THRESHOLD, row, false);
  }
  return rows;
}
async function statusMatrix() {
  await size(1320);
  const started = await call(renderer.statusApi, 'start', statusFixtureData());
  check('status-fixture-intercepts-public-apis-without-real-writes', started.active && started.localOnly && started.calls.length === 0, started);
  const scope = { id: 'new-public-status-foreground-qualification', cases: STATUS_CASES,
    serviceScope: 'Normal enabled API-key configuration service only. Historical disabled-row ancestor opacity=.62 is explicitly NOT qualified.',
    apiScope: 'Real Environment/Provider components, offline public DTOs through intercepted fetch and Environment SSE observer; no install/delete/credential/connection/model operation.',
    threshold: STATUS_AA_THRESHOLD, rows: [] };
  report.observations.push(scope);
  report.unverified = [...(report.unverified || []), 'Historical disabled Provider row opacity=.62 and its descendant menu are not qualified by the normal-enabled-service pixel matrix.']; save();
  try {
    for (const { theme: themeName, opacity } of STATUS_CASES) {
      await chooseTheme(themeName); await setGlass(opacity); await returnChat();
      const label = themeName + '-' + opacity;
      await call(renderer.environmentScene, 'check');
      await until("!!document.querySelector('.env-status.is-ok')&&!!document.querySelector('.env-status.is-warn')", 'status-environment-check');
      await call(renderer.statusBackdrop, '#modalCard'); await paint();
      await shot('status-' + label + '-environment-success-warning');
      scope.rows.push(...await statusPixelContrast('status-' + label + '-environment-check', 'environmentCheck', { modal: true }));
      await call(renderer.environmentScene, 'error');
      await clickText('.env-actions button', '重新检查');
      await until("!!document.querySelector('.env-callout.is-error[role=\"alert\"]')", 'status-environment-error');
      await shot('status-' + label + '-environment-error-callout');
      scope.rows.push(...await statusPixelContrast('status-' + label + '-environment-error', 'environmentError', { modal: true }));
      // Enter the real installing view using the public event observer, NOT the
      // desktop Install button, consent dialog or any native installer path.
      await call(renderer.environmentScene, 'install');
      await until("!!document.querySelector('.env-install-error:not([hidden])')&&!!document.querySelector('.env-install-status.is-ok')&&!!document.querySelector('.env-install-status.is-warn')", 'status-environment-install-snapshot');
      await shot('status-' + label + '-environment-install-error-tile');
      scope.rows.push(...await statusPixelContrast('status-' + label + '-environment-install', 'environmentInstall', { modal: true }));
      await call(renderer.environmentScene, 'close'); await call(renderer.statusBackdrop, null);
      await openAppearance(); await click('#navProviders');
      await until("!!document.querySelector('.pm-service-row[data-service-id=\"surface-enabled-api\"]')&&!!document.querySelector('.pm-sync-banner.is-error')", 'status-provider-enabled-row');
      await shot('status-' + label + '-provider-page-error');
      scope.rows.push(...await statusPixelContrast('status-' + label + '-provider-page', 'providerPage'));
      const more = '.pm-service-row[data-service-id="surface-enabled-api"] .pm-row-more';
      const danger = '.pm-service-row[data-service-id="surface-enabled-api"] .pm-row-menu:not([hidden]) .pm-row-menu-item.is-danger';
      await click(more); await until("!!document.querySelector('.pm-row-menu:not([hidden])')", 'status-provider-own-menu');
      await call(renderer.statusBackdrop, '.pm-row-menu:not([hidden])'); await mouse('mouseMoved', { x: 1, y: 1 }); await paint();
      await shot('status-' + label + '-provider-own-opaque-menu-normal');
      scope.rows.push(...await statusPixelContrast('status-' + label + '-provider-menu-normal', 'providerMenu', { menuHover: false }));
      await mouse('mouseMoved', await point(danger)); await paint();
      await shot('status-' + label + '-provider-own-opaque-menu-hover');
      scope.rows.push(...await statusPixelContrast('status-' + label + '-provider-menu-hover', 'providerMenu', { menuHover: true }));
      // Never press/release on a real delete entry. Escape runs its real closer
      // and restores the trigger, retaining the same enabled service identity.
      await esc();
      check('status-' + label + '-provider-menu-escape-restores-trigger', await read("document.querySelector('.pm-row-menu').hidden&&document.activeElement.matches('.pm-row-more')"));
      await call(renderer.statusBackdrop, null);
      await click('.pm-service-row[data-service-id="surface-enabled-api"]');
      await until("!!document.querySelector('#modalCard.pm-dialog-card .pm-primary:not([disabled])')&&!!document.querySelector('.pm-setup')", 'status-provider-real-edit-dialog');
      // A deliberately refused mock draft response drives the production error
      // banner. The route is intercepted in-memory before any backend write.
      await click('#modalCard .pm-primary');
      await until("!!document.querySelector('.pm-status-banner.is-error[role=\"alert\"] .pm-status-message')", 'status-provider-error-banner');
      await call(renderer.statusBackdrop, '#modalCard'); await paint();
      await shot('status-' + label + '-provider-error-banner');
      scope.rows.push(...await statusPixelContrast('status-' + label + '-provider-dialog', 'providerDialog', { modal: true }));
      await esc(); await until("document.querySelector('#modal').hidden", 'status-provider-dialog-closed');
      await call(renderer.statusBackdrop, null); await returnChat();
    }
    const state = await call(renderer.statusApi, 'inspect');
    const drafts = state.calls.filter(row => row.route === '/api/provider-management/drafts');
    scope.minimumPixelContrast = Math.min(...scope.rows.map(row => row.contrast)); scope.samples = scope.rows.length;
    check('status-matrix-covers-both-themes-both-endpoints-and-all-new-roles', scope.samples === STATUS_CASES.length * (Object.values(STATUS_TARGETS).reduce((sum, specs) => sum + specs.length, 0) + STATUS_TARGETS.providerMenu.length),
      { samples: scope.samples, minimumPixelContrast: scope.minimumPixelContrast, cases: STATUS_CASES, serviceScope: scope.serviceScope });
    check('status-matrix-no-unexpected-installer-auth-delete-model-or-commit-request', state.calls.every(row => row.expected && row.intercepted)
      && drafts.length === STATUS_CASES.length && drafts.every(row => row.method === 'POST' && row.responseStatus === 400), state);
  } finally {
    await call(renderer.environmentScene, 'close'); await call(renderer.statusBackdrop, null);
    const stopped = await call(renderer.statusApi, 'stop');
    report.observations.push({ id: 'status-fixture-disposed', ...stopped }); save();
  }
  await chooseTheme('light'); await setGlass(80); await returnChat();
}
async function runtimeMatrix() {
  await size(1320);await chooseTheme('dark');const setup=await call(renderer.runtimeSetup);check('two-production-runtime-components-native-shaped-long-thread',setup.views===2&&setup.messages===70&&setup.outputHeight>820,setup);
  await type('#surfaceRuntimeA textarea','Runtime A 独立草稿');await call(renderer.runtimeSwitch,1);await paint();await type('#surfaceRuntimeB textarea','Runtime B separate draft');await call(renderer.runtimeSwitch,0);await paint();
  const underlay = await call(renderer.composerUnderlay, 'runtime');
  const runtimeFrame = await shot('runtime-real-conversation-composer');
  check('runtime-composer-over-content', underlay.mask === 'none' && underlay.overlapPx > 0 && underlay.overlappingMessages > 0, underlay, false);
  await movingBackdrop('runtime', Number(runtimeFrame.surfaceOpacity), runtimeFrame.nodes.runtimeComposer, 'dark');
  for (const value of [40, 100]) {
    await setGlass(value); await returnChat(); await call(renderer.runtimeSwitch, 0); await paint();
    const frame = await shot('runtime-conversation-dark-' + value + '-composer');
    const composer = frame.nodes.runtimeComposer;
    check('runtime-visible-field-' + value, composer?.inside && Math.abs(composer.backgroundRgba[3] - value / 100) <= 1 / 255
      && await call(renderer.hitVisible, '#surfaceRuntimeA textarea'), composer, false);
    await movingBackdrop('runtime', value, composer, 'dark');
  }
  await setGlass(80); await returnChat(); await call(renderer.runtimeSwitch, 0); await paint();
  const before=await call(renderer.runtimeState);await win.webContents.debugger.sendCommand('Performance.enable');
  const cpuBefore=await win.webContents.debugger.sendCommand('Performance.getMetrics');await call(renderer.perf,true);
  for(let i=0;i<3;i++){const at=await beginDrag();for(const delta of [15,45,95,135,70]){await moveDrag(at,delta);await h.sleep(18);}await releaseDrag(at,70);}
  const perf=await call(renderer.perf,false),cpuAfter=await win.webContents.debugger.sendCommand('Performance.getMetrics');
  const metric=packet=>Object.fromEntries(packet.metrics.map(row=>[row.name,row.value]));const first=metric(cpuBefore),last=metric(cpuAfter);
  perf.chromium=Object.fromEntries(['LayoutCount','RecalcStyleCount','LayoutDuration','RecalcStyleDuration','TaskDuration','JSHeapUsedSize','Nodes'].map(name=>[name,{before:first[name],after:last[name],delta:last[name]-first[name]}]));
  report.observations.push({id:'runtime-resize-performance',...perf});
  await click('#surfaceRuntimeA .rtc-model-trigger');await until("!!document.querySelector('#composerPopover.model-menu:not([hidden])')",'runtime-model-picker');await shot('runtime-stream-picker');await esc();
  await call(renderer.makeHelpModal);await click('#surfaceFixtureHelp');await shot('runtime-stream-modal-help');await esc();await esc();
  const after=await call(renderer.runtimeState);check('runtime-dom-draft-owner-continuity',after.every((r,i)=>r.rootSame&&r.inputSame&&r.outputSame&&r.recordSame&&r.ownerSame&&r.draft===before[i].draft&&r.storeDraft===before[i].storeDraft)&&after[0].cursor>before[0].cursor,{before,after,perf});
  check('runtime-long-thread-remains-in-reading-mode',before[0].scrollTop>0&&after[0].scrollTop>0&&!after[0].reading.isPinned,{before:before[0].reading,after:after[0].reading});
  await size(700,600);await shot('runtime-narrow-dark');await chooseTheme('light');await call(renderer.runtimeSwitch,0);await paint();await shot('runtime-narrow-light');
  await call(renderer.runtimeSwitch,1);await paint();check('runtime-B-draft-not-overwritten',await read("document.querySelector('#surfaceRuntimeB textarea').value==='Runtime B separate draft'"));
  await call(renderer.runtimeSwitch,0); await paint();
  const bottom = await call(renderer.bottomClearance, 'runtime');
  check('narrow-runtime-last-row-clears-resized-composer', [bottom.normal,bottom.enlarged].every(m => m.ownerKept
    && m.gap !== null && m.gap >= -1 && Math.abs(m.distanceToEnd) <= 2) && bottom.enlarged.inputHeight > bottom.normal.inputHeight, bottom, false);
  check('narrow-runtime-scrollbar-lane-not-covered', [bottom.normal,bottom.enlarged].every(m => m.gutterWidth >= 10 && m.gutterHitsScroll), bottom, false);
  const pending = await call(renderer.pendingApprovalGeometry);
  check('pending-runtime-approval-visible-and-not-covered', pending.accepted && pending.buttonHit
    && pending.approvalTop >= pending.scrollEnd - 1 && pending.fieldTop >= pending.approvalEnd - 1, pending, false);
  await call(renderer.runtimeDispose);await size(1320);await doubleReset();
}
async function appScaleMatrix() {
  await openAppearance();const selector='.appearance-size-row input[aria-label="字体缩放滑块"]';
  await click(selector);await key('End','End',35);await until("document.querySelector('.appearance-size-row input').value==='150'",'font-scale-150');await returnChat();
  await size(700,600);const m=await shot('app-font-scale-150-narrow');check('app-font-scale-separate-from-device-dpr',m.viewport.dpr===Number(process.env.SIDEBAR_SURFACE_DPR)&&m.tokens['--font-scale']!==''&&m.viewport.scrollWidth<=m.viewport.width,{viewport:m.viewport,fontScale:m.tokens['--font-scale']});
  // Inspect the font the real compositor used, not just the family selected in
  // Appearance. The title fixture contains both CJK and ASCII glyphs.
  await read('document.fonts.ready.then(() => true)');
  await win.webContents.debugger.sendCommand('DOM.enable');
  await win.webContents.debugger.sendCommand('CSS.enable');
  const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument', { depth: 0 });
  const { nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '.project.active .pj-name' });
  const { fonts } = await win.webContents.debugger.sendCommand('CSS.getPlatformFontsForNode', { nodeId });
  check('compositor-used-shipped-latin-and-cjk-faces', ['Allo', 'MiSans'].every(name => fonts.some(face => face.isCustomFont
    && face.glyphCount > 0 && (face.familyName + ' ' + face.postScriptName).toLowerCase().includes(name.toLowerCase()))), fonts, false);
  await openAppearance();await click(selector);await focusForInput();await rawKey('Home','Home',36);for(let i=80;i<100;i+=5)await rawKey('ArrowRight','ArrowRight',39);await paint();await returnChat();await size(1320);
}
async function persistenceOut() {
  await doubleReset();const at=await beginDrag();await releaseDrag(at,81);await setGlass(60);await returnChat();
  const expected=await layout();check('real-ui-preferences-saved-before-reload',expected.width===356&&expected.storedWidth==='356'&&expected.glass==='60'&&expected.storedGlass==='60',expected);
  win.webContents.reload();await until("document.querySelector('#connText')?.textContent==='已连接'",'reload-connected');await until("import('/state.js').then(({S})=>!!S.state?.model)",'reload-rpc');await paint();
  const reloaded=await layout();check('renderer-reload-restores-same-origin-profile',reloaded.width===356&&reloaded.glass==='60'&&!reloaded.collapsed,{origin,profile:path.join(world,'profile'),reloaded});
  await shot('renderer-reload-restored');await click('#btnSidebarCollapse');
  const contract={origin,profile:path.join(world,'profile'),width:356,glass:'60',processBootId:report.processBootId,pid:process.pid,createdAt:new Date().toISOString()};
  h.saveJson(path.join(world,'sidebar-surface-persistence.json'),contract);report.restartExpectation=contract;
}
async function afterMatrix() {
  const initial=await layout();report.initialPreferences=initial;
  const expectedFile=path.join(world,'sidebar-surface-persistence.json');
  if(process.env.SIDEBAR_SURFACE_RESTART==='1') {
    const expected=JSON.parse(fs.readFileSync(expectedFile,'utf8'));report.previousProcess=expected;
    check('independent-process-restart-restores-same-origin-profile',expected.origin===origin&&expected.profile===app.getPath('userData')&&expected.processBootId!==report.processBootId&&initial.width===expected.width&&initial.glass===expected.glass&&!initial.collapsed,{expected,initial});
    await shot('independent-process-restored');
  } else check('fresh-profile-default-preferences',initial.width===275&&initial.glass==='80'&&!initial.collapsed,initial);
  await call(renderer.observePointer);await openAppearance();const contract=await call(renderer.surfaceState);
  check('appearance-range-contract',contract.slider.min==='40'&&contract.slider.max==='100'&&contract.slider.step==='1',contract);
  await returnChat();await resizeMatrix();await glassMatrix();await runtimeMatrix();await appScaleMatrix();
  await beforeMatrix(); // Same production scenes as the accepted baseline; no baseline files are touched.
  await helpMatrix();await statusMatrix();await persistenceOut();
}
async function main() {
  for (const [name, directory] of Object.entries({ home: 'home', appData: 'appdata', userData: 'profile', sessionData: 'profile', temp: 'tmp', logs: 'logs', crashDumps: 'logs' })) app.setPath(name, path.join(world, directory));
  app.commandLine.appendSwitch('force-device-scale-factor', process.env.SIDEBAR_SURFACE_DPR);
  app.commandLine.appendSwitch('disable-background-networking');
  app.on('window-all-closed', () => {});
  app.on('child-process-gone', (_event, info) => {
    if (info.type === 'GPU' && info.reason !== 'clean-exit') {
      report.errors.push({ kind: 'gpu-process-gone', reason: info.reason, exitCode: info.exitCode });
    }
  });
  save();
  await app.whenReady();
  theme = require('../../electron/theme.cjs').createDesktopTheme({ ipcMain, nativeTheme, getWindow: () => win, origin, preferenceFile: path.join(world, 'theme.json') });
  theme.register();
  // Production preload probes these main-owned services. This renderer-only
  // layer reports them explicitly unavailable; production-main mode tests real IPC.
  for (const channel of ['pi-gui:browser-agent-status', 'pi-gui:app-update-state', 'pi-gui:editors-list']) {
    ipcMain.handle(channel, () => ({ ok: false, error: 'offline_fixture' }));
  }
  // Real production preload, but explicitly unavailable private credential IPC:
  // no native credential sheet, stored key, installer or account may be opened.
  for (const channel of ['pi-gui:provider-credential-status', 'pi-gui:provider-credential-open', 'pi-gui:provider-credential-cancel', 'pi-gui:provider-credential-close-draft']) {
    ipcMain.handle(channel, () => ({ ok: false, code: 'unsupported', reason: 'bridge_unavailable' }));
  }
  fontIpc = require('../../electron/system-fonts.cjs').createSystemFontIpc({ ipcMain, getWindow: () => win, origin }); fontIpc.register();
  win = new BrowserWindow({ width: 1320, height: 820, useContentSize: true, show: true, titleBarStyle: 'hidden', ...theme.windowOptions(),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      preload: path.join(ROOT, 'electron/preload.cjs'), additionalArguments: ['--pi-gui-theme-bridge', '--pi-gui-font-bridge'] } });
  win.webContents.session.webRequest.onBeforeRequest((details, done) => done({ cancel: !details.url.startsWith(origin + '/') && !details.url.startsWith('devtools:') && !details.url.startsWith('data:') }));
  win.webContents.on('render-process-gone', (_event, details) => report.errors.push({ kind: 'render-process-gone', reason: details.reason, exitCode: details.exitCode }));
  win.webContents.on('console-message', details => { if (details.level === 'error') report.errors.push({ kind: 'console-error', message: details.message.slice(0, 600) }); });
  await win.loadURL(origin); await until("document.querySelector('#connText')?.textContent==='已连接'", 'harness-connected');
  await until("import('/state.js').then(({S})=>!!S.state?.model)", 'boot-rpc');
  await paint();
  win.webContents.debugger.attach('1.3');
  const prefs = win.webContents.getLastWebPreferences();
  report.runtime = { electron: process.versions.electron, node: process.versions.node, platform: process.platform,
    sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration,
    noSandboxSwitch: app.commandLine.hasSwitch('no-sandbox'), dprRequested: Number(process.env.SIDEBAR_SURFACE_DPR) };
  check('normal-sandbox-or-explicit-diagnostic', diagnostic ? app.commandLine.hasSwitch('no-sandbox') : prefs.sandbox === true && !app.commandLine.hasSwitch('no-sandbox'));
  check('renderer-isolation', prefs.contextIsolation === true && prefs.nodeIntegration === false && await read("typeof require==='undefined'&&typeof process==='undefined'"));
  await call(renderer.installFixture, { a: path.join(world, 'project-a'), b: path.join(world, 'project-b') });
  await until("!!document.querySelector('.project.active .pj-select')&&!!document.querySelector('.pj-sess-title')", 'temporary-project-rows');
  if (process.env.SIDEBAR_SURFACE_MODE === 'before') await beforeMatrix();
  else await afterMatrix();
  check('no-renderer-errors', report.errors.length === 0, report.errors);
  report.scenariosFinished = true; // Not a pass: individual recorded checks decide qualification.
  if (!report.checks.every(row => row.pass)) report.failure = { code: 'one-or-more-recorded-checks-failed' };
}
main().catch(async error => {
  report.completed = false; report.failure = { code: error.message, stack: error.stack };
  if (win && !win.isDestroyed()) { try { await shot('failure'); } catch (captureError) { report.failure.capture = captureError.message; } }
}).finally(async () => {
  try { await win?.webContents.session.flushStorageData(); } catch { report.errors.push({ kind: 'fixture-storage-flush-failed' }); }
  fontIpc?.dispose(); theme?.dispose();
  if (win && !win.isDestroyed()) win.destroy();
  await new Promise(resolve => setImmediate(resolve)); // allow queued Electron lifecycle notifications to run
  // A late render/GPU error during flush or window teardown invalidates even
  // the last phase. Do not decide qualification before asynchronous cleanup.
  if (report.errors.length && !report.failure) report.failure = { code: 'renderer-or-teardown-error' };
  report.completed = report.scenariosFinished === true && !report.failure && report.errors.length === 0 && report.checks.every(row => row.pass);
  report.qualification = report.completed ? (diagnostic ? 'diagnostic-interaction-only-NOT-normal-sandbox' : 'renderer-normal-sandbox-only') : 'unverified';
  report.endedAt = new Date().toISOString(); save();
  app.exit(report.completed ? 0 : 1);
});
