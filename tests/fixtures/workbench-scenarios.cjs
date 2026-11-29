/* Actual app wiring and owner modules. All HTTP data below is offline fixture data. */
const { colorBytes, sameBytes, referencePaints } = require('./theme-convergence-scenarios.cjs');
module.exports = async ({ read, click, key, shot, nativeShot, paint, check, win, browser, browserFixtureUrl, waitFor }) => {
  win.setContentSize(1205, 803);
  await read(`(async()=>{
    window.ESt=await import('/state.js');window.ETheme=await import('/theme.js');window.EC=await import('/composer.js');
    ETheme.setThemePreference('dark');M.clearThread();M.setStreaming(false);
    Object.assign(ESt.S,{switching:false,hasProject:true,bridgeState:'ready',streaming:false,submitting:false});
    window.eInput=document.querySelector('#input');eInput.value='阶段 E：切换工具仍保留这份草稿';EC.autoGrow();EC.updateSendState();
    const original=window.fetch;window.eSpecs='documents';window.eSpecRequests=[];
    window.fetch=async(url,options={})=>{
      const u=new URL(String(url),location.href);let result;
      if(u.pathname==='/api/specs')result={ok:true,workspace:{id:'phase-e',generation:'one'},documents:eSpecs==='empty'?[]:[{id:'1'.repeat(32),path:'SPEC.md',bytes:80,main:true},{id:'2'.repeat(32),path:'specs/design.md',bytes:60}]};
      if(u.pathname==='/api/specs/document'){eSpecRequests.push(u.searchParams.get('id'));result={ok:true,document:{id:u.searchParams.get('id'),path:u.searchParams.get('id')==='1'.repeat(32)?'SPEC.md':'specs/design.md',content:'# 工作台验收\\n\\n沿用真实文档树、Markdown 与工作区状态。\\n\\n## 约束\\n- 不改变会话 owner\\n- 保留已有审阅入口'}};}
      return result?new Response(JSON.stringify(result),{headers:{'content-type':'application/json'}}):original(url,options);
    };
  })()`);
  await click('#btnWorkPanel');
  await waitFor(`document.querySelector('#rightPane').dataset.surface==='work-tools'`);
  const metrics = () => read(`(()=>{
    const box=s=>{const e=document.querySelector(s),r=e.getBoundingClientRect(),c=getComputedStyle(e);return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height,bg:c.backgroundColor,border:c.borderLeftWidth,radius:c.borderRadius,pad:c.padding,font:c.fontSize,drag:c.webkitAppRegion}};
    return {pane:box('#rightPane'),header:box('#workPanelNav'),close:box('#workPanelClose'),row:box('.work-panel-launcher-row'),card:box('.work-panel-launcher-row'),body:box('.work-panel-empty'),native:navigator.windowControlsOverlay?.getTitlebarAreaRect().toJSON(),viewport:[innerWidth,innerHeight],overflow:document.documentElement.scrollWidth>innerWidth};
  })()`);
  async function dockPaintMatches(m, mode) {
    // The launcher body is transparent. Its secondary-surface, dock and header
    // supply the actual canvas; do not attribute an opaque fill to the list.
    const canvas=referencePaints(mode).canvas;
    const [body,host,pane,header,expected,clear]=await read(`(()=>{const rgba=${colorBytes};return [${JSON.stringify(m.body.bg)},getComputedStyle(document.querySelector('.work-panel-empty').closest('.secondary-surface')).backgroundColor,${JSON.stringify(m.pane.bg)},${JSON.stringify(m.header.bg)},${JSON.stringify(canvas)},'transparent'].map(rgba)})()`);
    return sameBytes(body,clear)&&[host,pane,header].every(color=>sameBytes(color,expected));
  }
  let m=await metrics();
  check('E single 46px tool band starts at the window top without a blank title band', m.header.y===0&&m.header.height===46&&m.pane.border==='0px'&&m.body.y===46,m);
  check('E native caption lane stays beyond header drag and close hit target', m.native&&m.header.right<=m.native.right+1&&m.close.right<=m.native.right+1&&m.header.drag==='drag',m);
  check('E launcher uses the calibrated 60px cards, 20px icons and dark dock canvas',await dockPaintMatches(m,'dark')&&m.row.height===60&&m.card.radius==='12px'&&await read(`getComputedStyle(document.querySelector('.work-panel-launcher-icon svg')).width==='20px'`),m);
  check('E launcher entries share the actual capability and disabled states',await read(`[...document.querySelectorAll('.work-panel-launcher-row')].every(row=>{const src=document.getElementById(row.dataset.tool);return row.hidden===src.hidden&&row.disabled===src.disabled})`));
  check('E launcher exposes live primary cards and a collapsed more control',await read(`(()=>{
    const root=document.querySelector('.work-panel-empty');
    const primary=root.querySelector('.work-panel-launcher-grid:not(.work-panel-launcher-extra)');
    const cards=[...primary.querySelectorAll('.work-panel-launcher-row')];
    const more=root.querySelector('.work-panel-launcher-more');
    const extra=root.querySelector('.work-panel-launcher-extra');
    const labels=cards.map(card=>card.querySelector('.work-panel-launcher-label').textContent);
    return root.querySelector('h2').textContent==='工具'&&cards.length===3&&labels.join('/')==='变更/终端/文件'&&primary.children.length===4&&primary.lastElementChild===more&&!!extra&&extra.hidden&&more.getAttribute('aria-expanded')==='false'&&more.textContent.includes('更多工具')&&!root.textContent.includes('推荐');
  })()`));
  await click('.work-panel-launcher-more');
  check('E more tools expands the remaining real entries without changing their owners',await read(`(()=>{
    const more=document.querySelector('.work-panel-launcher-more'),extra=document.querySelector('.work-panel-launcher-extra');
    const rows=[...extra.querySelectorAll('.work-panel-launcher-row')];
    return more.getAttribute('aria-expanded')==='true'&&!extra.hidden&&rows.length===4&&rows.every(row=>{const src=document.getElementById(row.dataset.tool);return row.hidden===src.hidden&&row.disabled===src.disabled});
  })()`));
  await shot('e01-launcher-dark');
  await shot('e01b-launcher-more-dark');
  await nativeShot('e01-launcher-dark');
  await click('.work-panel-launcher-row[data-tool="btnFiles"]');
  await waitFor(`document.querySelector('#rightPane').dataset.surface==='files'&&!!document.querySelector('.files-layout')`);
  check('E Files launcher mounts the real read-only file surface',await read(`(()=>{
    const host=document.querySelector('.files-surface'),preview=host?.querySelector('.files-preview');
    const error=host?.querySelector('.files-message[data-tone="error"]:not([hidden])');
    return host?.querySelector('.rp-head-title')?.textContent==='文件'&&
      (preview?.textContent.includes('只读')||Boolean(error&&preview?.textContent.includes('刷新文件列表')));
  })()`));
  await shot('e01c-files-dark');
  await click('#workPanelHome');
  await click('.work-panel-launcher-more');
  await click('.work-panel-launcher-row[data-tool="btnTerminal"]');
  await waitFor(`document.querySelector('#rightPane').dataset.surface==='terminal'&&!!document.querySelector('.term-host .xterm')`);
  check('E Terminal launcher mounts the real xterm surface without a command composer',await read(`document.querySelector('.rp-head-title').textContent==='终端'&&!!document.querySelector('.term-host .xterm')&&!document.querySelector('.term-input')&&!document.querySelector('.term-compose')`));
  await shot('e01d-terminal-dark');
  await click('#workPanelHome');
  await click('.work-panel-launcher-more');
  await click('#btnSidebarCollapse');
  check('E sidebar collapse preserves the open dock and original draft node',await read(`document.querySelector('#projectSidebar').hidden&&!document.querySelector('#rightPane').hidden&&document.querySelector('#input')===eInput`));
  await shot('e16-launcher-collapsed-dark');await click('#btnSidebarExpand');
  await click('.work-panel-launcher-row[data-tool="btnTree"]');
  await waitFor(`!document.querySelector('#modal').hidden`);await shot('e17-branch-dialog-dark');await key('ESC');
  check('E branch launcher uses the existing modal and Escape leaves the workbench open',await read(`document.querySelector('#modal').hidden&&!document.querySelector('#rightPane').hidden`));
  await click('.work-panel-launcher-row[data-tool="btnCollab"]');
  await waitFor(`!!document.querySelector('.collab-head')`);
  check('E Collab launcher uses the existing surface and preserves its real availability state',await read(`document.querySelector('#rightPane').dataset.surface==='collab'&&!!document.querySelector('.collab-panel-status')`));
  await shot('e18-collab-surface-dark');await click('#workPanelHome');
  await click('.work-panel-launcher-more');
  await click('.work-panel-launcher-row[data-tool="btnSpecs"]');
  await waitFor(`!!document.querySelector('.specs-markdown')`);
  check('E Specs launcher mounts the real tree/document and selects the existing tool',await read(`document.querySelectorAll('.specs-doc-item').length===2&&document.querySelector('#btnSpecs').classList.contains('is-active')&&document.querySelector('.specs-markdown').textContent.includes('工作台验收')`));
  await shot('e02-specs-dark');
  await click('.specs-doc-item[data-spec-id="'+'2'.repeat(32)+'"]');
  check('E document selection reads its own original production transport',await read(`eSpecRequests.at(-1)==='2'.repeat(32)`));
  await click('#btnSpecsSplit');
  await waitFor(`!!document.querySelector('#workbenchSpecsPane')`);
  check('E Specs and Changes retain the existing split layout',await read(`document.querySelector('.workbench-split').dataset.workbenchMode==='split'&&!!document.querySelector('#workbenchChangesPane .chg-head')`));
  await shot('e03-split-dark');
  await click('#workPanelHome');
  check('E real return-to-tools action clears the split surface, not the draft',await read(`!document.querySelector('.workbench-split')&&document.querySelector('.work-panel-empty')&&document.querySelector('#input')===eInput&&eInput.value.includes('阶段 E')`));
  await click('.work-panel-launcher-row[data-tool="navChanges"]');
  await waitFor(`!!document.querySelector('.chg-row')`);
  check('E Changes retains status rows and real review/refresh controls',await read(`document.querySelectorAll('.chg-row').length>=3&&!!document.querySelector('#rightPane .chg-head button')`));
  await shot('e04-changes-dark');
  await read(`ETheme.setThemePreference('light')`);await shot('e05-changes-light');
  await click('#workPanelHome');await shot('e06-launcher-light');await nativeShot('e06-launcher-light');
  m=await metrics();check('E light launcher reveals the zinc-25 dock, not the native white backing',await dockPaintMatches(m,'light'),m);
  await click('.work-panel-launcher-more');await shot('e06b-launcher-more-light');await click('.work-panel-launcher-more');
  await read(`eSpecs='empty'`);await click('.work-panel-launcher-more');await click('.work-panel-launcher-row[data-tool="btnSpecs"]');
  await waitFor(`!!document.querySelector('.specs-empty')`);
  check('E actual Specs empty state has 38px tile / 18px icon without fake operations',await read(`getComputedStyle(document.querySelector('.specs-empty-icon')).width==='38px'&&getComputedStyle(document.querySelector('.specs-empty-icon svg')).width==='18px'&&document.querySelector('.specs-empty').textContent.includes('还没有 Specs')`));
  await shot('e07-specs-empty-light');
  await read(`eSpecs='documents'`);await click('#workPanelHome');await click('.work-panel-launcher-more');await click('.work-panel-launcher-row[data-tool="btnSpecs"]');
  await waitFor(`!!document.querySelector('.specs-markdown')`);await shot('e08-specs-light');
  await click('#btnSpecsSplit');await waitFor(`!!document.querySelector('#workbenchSpecsPane')`);
  win.setContentSize(700,600);await paint();
  check('E narrow workbench uses existing fallback tabs without page overflow',await read(`document.querySelector('.workbench-split').dataset.workbenchMode==='fallback'&&document.documentElement.scrollWidth<=innerWidth`));
  await shot('e09-narrow-fallback-light');
  await click('[data-workbench-tab="changes"]');
  check('E fallback switches actual visible panels without remounting the draft',await read(`document.querySelector('#workbenchSpecsPane').hidden&&!document.querySelector('#workbenchChangesPane').hidden&&document.querySelector('#input')===eInput`));
  await shot('e10-narrow-changes-light');
  await click('#workPanelHome');await shot('e11-narrow-launcher-light');
  check('E narrow launcher keeps cards inside the pane without page overflow',await read(`(()=>{const grid=document.querySelector('.work-panel-launcher-grid');const pane=document.querySelector('#rightPane');const g=grid.getBoundingClientRect(),p=pane.getBoundingClientRect();return g.left>=p.left-1&&g.right<=p.right+1&&document.documentElement.scrollWidth<=innerWidth})()`));
  await read(`document.querySelector('#workPanelClose').focus()`);await key('ESC');
  check('E Escape closes pane and returns focus to the original topbar trigger',await read(`document.querySelector('#rightPane').hidden&&document.activeElement.id==='btnWorkPanel'`));
  win.setContentSize(1205,803);await click('#btnWorkPanel');
  await read(`document.querySelector('#rightPaneResizer').focus()`);
  const width=await read(`document.querySelector('#rightPane').getBoundingClientRect().width`);await key('LEFT');
  check('E existing keyboard width control persists its real value',await read(`document.querySelector('#rightPane').getBoundingClientRect().width>${width}&&Number.isFinite(JSON.parse(localStorage.getItem('pi-gui.rightpane.v1')).width)`));
  await shot('e12-resized-launcher-light');
  await read(`ETheme.setThemePreference('dark')`);await shot('e13-resized-launcher-dark');
  await click('.work-panel-launcher-more');
  await click('.work-panel-launcher-row[data-tool="btnBrowser"]');
  await waitFor(`!!document.querySelector('#browserViewport')`);
  const native = () => win.contentView.children.find(view => view.webContents === browser.getWebContents());
  check('R4 app-owned blank displays theme-aware guidance instead of a native black page',!native()&&await read(`document.querySelector('.browser-empty').checkVisibility()`));
  await shot('r07-browser-empty-dark');await nativeShot('r07-browser-empty-dark');
  await read(`ETheme.setThemePreference('light')`);await shot('r08-browser-empty-light');
  await browser.navigate(browserFixtureUrl);
  for (let i=0;i<40&&!native();i++) await paint();
  check('E full app Browser action mounts the real owned WebContentsView',!!native());
  const r=await read(`document.querySelector('#browserViewport').getBoundingClientRect().toJSON()`),b=native()?.getBounds(),zoom=win.webContents.getZoomFactor();
  check('E full app native Browser matches its actual viewport after header consolidation',b&&['x','y','width','height'].every(k=>Math.abs(b[k]-r[k]*zoom)<=1),{css:r,native:b,zoom});
  check('E selected Browser label stays wholly inside the scrollable tool strip',await read(`(()=>{const a=document.querySelector('#btnBrowser').getBoundingClientRect(),s=document.querySelector('.work-panel-tool-strip').getBoundingClientRect();return a.left>=s.left-1&&a.right<=s.right+1})()`));
  await shot('e14-browser-dark');await nativeShot('e14-browser-dark');
  await read(`ETheme.setThemePreference('light')`);await shot('e15-browser-light');
  await click('#workPanelHome');
  for(let i=0;i<40&&native();i++)await paint();
  check('E returning to tools detaches the native view and preserves the original draft',!native()&&await read(`document.querySelector('#input')===eInput&&eInput.value.includes('阶段 E')`));
  await read(`document.querySelector('#workPanelClose').focus()`);await key('ESC');
};
