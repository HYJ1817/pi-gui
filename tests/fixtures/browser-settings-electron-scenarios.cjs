'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createBrowserAccessStore } = require('../../electron/browser-access-store.cjs');

module.exports = async function browserSettingsScenarios({
  world, win, read, until, check, host, scope, page, accessFile, profilesFile, profileStore, external, out,
}) {
  const { createRuntime } = await import('../../server/runtime.js');
  const { createRpcBridge } = await import('../../server/rpc-bridge.js');
  const { createRuntimeBrowserGateway } = await import('../../server/runtime-browser-launch.js');
  const gateway = createRuntimeBrowserGateway({env:host.environment()});
  const fixturePi = path.join(world, 'fixture-pi.cjs');
  fs.mkdirSync(path.join(world, 'dist/cli'), {recursive:true});
  fs.mkdirSync(path.join(world, 'dist/core/extensions'), {recursive:true});
  fs.writeFileSync(path.join(world, 'dist/cli/args.js'), '"--extension"');
  fs.writeFileSync(path.join(world, 'dist/core/extensions/types.d.ts'), 'registerTool<');
  fs.writeFileSync(fixturePi, `
    const { pathToFileURL } = require('node:url');
    async function main() {
      const extension = await import(pathToFileURL(process.argv[process.argv.indexOf('--extension') + 1]));
      const tools = new Map();
      extension.default({registerTool:tool=>tools.set(tool.name,tool),on(){}});
      const lines = require('node:readline').createInterface({input:process.stdin});
      for await (const raw of lines) {
        const request = JSON.parse(raw);
        const tool = tools.get('gui_browser_' + request.action);
        const data = tool ? (await tool.execute('fixture',request.args)).details : {sessionId:'offline-fixture'};
        console.log(JSON.stringify({id:request.id,type:'response',command:request.type,success:true,data}));
      }
    }
    main().catch(()=>process.exit(1));
  `);

  let a = scope('A');
  const b = scope('B');
  const launch = { packageDir: () => world };
  const adapter = await gateway.allocate(launch, a);
  const background = await gateway.allocate(launch, b);
  const native = id => [...host.records.values()].find(r => r.scope.conversationId === id);
  const appRuntime = createRuntime({initialCwd:world});
  let holdRebind;
  const rpc = createRpcBridge({
    runtime: appRuntime, isWin:false, piBin:process.env.T2B_NODE, autoRestart:false,
    env: { SystemRoot:process.env.SystemRoot, TEMP:world, TMP:world, PI_NO_CONTINUE:'1' },
    publish(event) {
      if (event.type === 'bridge_status' && event.state === 'starting') a = {...a, runtimeGeneration:String(event.bridgeRun)};
    },
    browserLaunch: {...adapter, async prepare() {
      if (holdRebind) await holdRebind;
      return adapter.prepare(a);
    }},
    spawnProcess: (node, args, options) => spawn(node, [fixturePi, ...args], options),
  });
  const by = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = selector => read(`${by(selector)}.click()`);
  const pick = (selector, value) => read(`{
    const trigger = ${by(selector)};
    trigger.click();
    const listbox = document.getElementById(trigger.getAttribute('aria-controls'));
    const option = listbox?.querySelector('[role="option"][data-value="' + ${JSON.stringify(value)} + '"]');
    if (trigger.getAttribute('aria-expanded') !== 'true' || !option || option.disabled) {
      throw Error('Picker option unavailable: ' + trigger.id + ' / ' + ${JSON.stringify(value)});
    }
    option.click();
  }`);
  const enter = url => read(`{const el=${by('#browserAddress')};el.value=${JSON.stringify(url)};el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));el.blur()}`);
  const status = (owner = a) => read(`piGuiDesktop.runtimeBrowser.status(${JSON.stringify(owner)})`);
  const call = (action, args = {}) => rpc.request({type:'fixture_browser',action,args},{timeoutMs:12000,strict:true});
  const waitReady = () => until(() => rpc.getState().bridgeState === 'ready', 'fixture Pi RPC ready');
  const seed = () => read(`test.seedRuntimeSnapshot({backendInstance:'fixture',items:${JSON.stringify([a,b].map(owner => ({
    conversationId:owner.conversationId,owner:{...owner,repoId:'r'},lifecycle:'ready',activity:'idle',workspace:{projectId:'project'},
  })))}})`);
  const focus = async owner => {
    await read(`test.focus(${JSON.stringify(owner.conversationId)})`);
    await gateway.focus(owner);
  };
  const settings = async () => {
    await read("test.pane.close();document.getElementById('projectSidebar').hidden=false");
    await click('#navGlobalMore');
    await click('#navBrowser');
    await until(() => read("document.getElementById('browserSettingsCreateProfile')?.disabled === false"), 'Browser settings hydrate');
  };
  const profileByName = name => profileStore.list().profiles.find(profile => profile.name === name);
  async function submitProfile(name, temporary = false) {
    await until(() => read("!document.getElementById('modal').hidden && !!document.querySelector('[aria-label=\"Profile 名称\"]')"), 'Profile form');
    if (temporary) await click('#modal [role=switch]');
    await read(`${by('#modal input')}.value=${JSON.stringify(name)};${by('#modal form')}.requestSubmit()`);
    await until(() => Boolean(profileByName(name)) && read("document.getElementById('modal').hidden"), 'Profile saved');
  }
  const profileAction = async (id, label) => {
    await click(`[data-profile-action="${id}"]`);
    const clicked = await read(`(() => {
      const item = [...document.querySelectorAll('#actionMenu [role=menuitem]')].find(el=>el.textContent.includes(${JSON.stringify(label)}));
      if (!item || item.disabled) return false;
      item.click();
      return true;
    })()`);
    if (!clicked) throw Error(`Profile action unavailable: ${label}`);
  };
  const waitForProfileConfirmation = () => until(() => read("document.getElementById('confirmLayer').hidden === false"), 'Profile confirmation opens');
  const profileCookie = (id, origin = page) => require('electron').session.fromPartition('persist:pi-gui-profile-' + id)
    .cookies.get({url:origin,name:'fixture_login'});
  const measurements = [];
  async function screenshots(view) {
    for (const [width, height] of [[1320,820],[700,600]]) {
      win.setContentSize(width,height);
      for (const theme of ['light','dark']) {
        await read(`document.documentElement.dataset.theme='${theme}';document.documentElement.style.colorScheme='${theme}'`);
        if (view === 'settings-preview') await read("document.getElementById('browserSettingsLivePreviewAutoShow').closest('.ds-settings-card').scrollIntoView({block:'center'})");
        await new Promise(resolve=>setTimeout(resolve,160));
        const measured = await read(`({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scroll:document.documentElement.scrollWidth,
          tabWidth:document.querySelector('.runtime-browser-tablist')?.clientWidth||0,
          tabScroll:document.querySelector('.runtime-browser-tablist')?.scrollWidth||0,
          theme:document.documentElement.dataset.theme})`);
        check(`${view} ${width}px ${theme} stays within the viewport`, measured.scroll <= measured.width + 1);
        measurements.push({view,...measured});
        fs.writeFileSync(path.join(out,`${view}-${width}-${theme}.png`),(await win.capturePage()).toPNG());
      }
    }
  }
  try {
    await rpc.start();
    await waitReady();
    await seed();
    await focus(a);
    await settings();
    await click('[aria-label="全局默认 Agent 浏览权限"]');
    await until(async () => (await status()).enabled, 'global Agent grant');
    check('global grant is effective and saved', createBrowserAccessStore(accessFile).read('project').global);
    await pick('#browserSettingsProjectAccess','off');
    await until(async () => !(await status()).enabled, 'project deny');
    check('project override reaches the actual Pi child', (await call('create_tab')).code === 'agent_control_disabled');
    await pick('#browserSettingsSessionAccess','on');
    await until(async () => (await status()).enabled, 'temporary grant');
    const originalPid = rpc.getState().pid;
    check('temporary grant reaches the Pi child', (await call('status')).enabled);
    rpc.restart();
    await waitReady();
    check('a new Pi child expires the temporary grant', rpc.getState().pid !== originalPid &&
      (await call('create_tab')).code === 'agent_control_disabled');
    await seed();
    await focus(a);
    await settings();
    await pick('#browserSettingsProjectAccess','inherit');
    await until(async () => (await status()).enabled, 'global inheritance');
    rpc.restart();
    await waitReady();
    check('Pi child restarts under the persisted global grant', (await call('status')).enabled);
    await seed();
    await focus(a);
    await settings();

    await click('#browserSettingsCreateProfile');
    await submitProfile('Browser QA');
    const profile = profileByName('Browser QA');
    await profileAction(profile.id,'重命名');
    await submitProfile('Shared login');
    await profileAction(profile.id,'设为默认');
    await until(() => profileStore.list().defaultProfileId === profile.id, 'default Profile selected');
    check('named Profile persists with its stable ID and default', JSON.parse(fs.readFileSync(profilesFile)).profiles
      .some(item=>item.id===profile.id && item.name==='Shared login'));
    await click('#browserSettingsCreateProfile');
    await submitProfile('Temporary QA',true);
    const temporary = profileByName('Temporary QA');
    check('temporary Profile is in memory only', temporary.temporary && !fs.readFileSync(profilesFile,'utf8').includes(temporary.id));
    await pick('#browserSettingsLinkTarget','workbench');
    await until(() => createBrowserAccessStore(accessFile).preferences().linkTarget === 'workbench', 'link preference saved');
    await click('[aria-label="Agent 打开网页时自动展示"]');
    await until(() => createBrowserAccessStore(accessFile).preferences().autoShowAgent, 'Agent preference saved');
    await screenshots('settings');
    check('all five preview defaults reach the real settings page', await read(`(()=>{
      const by=s=>document.getElementById('browserSettingsLivePreview'+s);
      return by('AutoShow').getAttribute('aria-checked')==='true' && by('DefaultExpanded').dataset.value==='expanded' &&
        by('Size').dataset.value==='medium' && by('RetainLastFrame').getAttribute('aria-checked')==='true' && by('Reopen').dataset.value==='next-task';
    })()`));
    await read('window.previewSettingsChanges=[];window.previewSettingsOff=piGuiDesktop.runtimeBrowser.onPreferences(value=>previewSettingsChanges.push(value));void 0');
    await read("document.getElementById('browserSettingsLivePreviewAutoShow').focus()");
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});
    win.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});
    await until(() => !createBrowserAccessStore(accessFile).preferences().livePreviewAutoShow,'keyboard saves preview auto-show');
    await pick('#browserSettingsLivePreviewDefaultExpanded','collapsed');
    await until(() => !createBrowserAccessStore(accessFile).preferences().livePreviewDefaultExpanded,'collapsed preview default saved');
    await pick('#browserSettingsLivePreviewSize','large');
    await until(() => createBrowserAccessStore(accessFile).preferences().livePreviewSize==='large','large preview size saved');
    await click('#browserSettingsLivePreviewRetainLastFrame');
    await until(() => !createBrowserAccessStore(accessFile).preferences().livePreviewRetainLastFrame,'preview retention saved');
    await pick('#browserSettingsLivePreviewReopen','never');
    await until(() => createBrowserAccessStore(accessFile).preferences().livePreviewReopen==='never','preview reopen choice saved');
    check('real preload broadcasts exactly five complete committed preference changes', await read(
      "previewSettingsChanges.length===5 && previewSettingsChanges.every(value=>value.ok && value.autoShowAgent===true && Object.keys(value).length===8)"));
    await read('void previewSettingsOff()');
    await read("piGuiDesktop.runtimeBrowser.preferences({key:'livePreviewSize',value:'small'})");
    await until(() => read("document.getElementById('browserSettingsLivePreviewSize').dataset.value==='small'"),'settings adopts external preference');
    check('preload preference unsubscribe removes the isolated listener', await read('previewSettingsChanges.length===5'));
    await settings();
    check('reopened settings restores all five committed choices independently of workbench auto-show', await read(`(()=>{
      const by=s=>document.getElementById('browserSettingsLivePreview'+s);
      return by('AutoShow').getAttribute('aria-checked')==='false' && by('DefaultExpanded').dataset.value==='collapsed' &&
        by('Size').dataset.value==='small' && by('RetainLastFrame').getAttribute('aria-checked')==='false' &&
        by('Reopen').dataset.value==='never' && document.querySelector('[aria-label="Agent 打开网页时自动展示"]').getAttribute('aria-checked')==='true';
    })()`));
    await screenshots('settings-preview');
    await focus(a);
    const agentOpen = await call('open',{url:page+'/login'});
    check('after restart the Pi child can actually browse', agentOpen.ok);
    await until(() => read("!!document.getElementById('browserAddress')"),'Agent automatically reveals workbench');
    const first = native('A').tabs.getTab(agentOpen.tabId);
    const firstContents = first.controller.getWebContents();
    await until(() => read("document.querySelector('.runtime-browser-favicon img')?.naturalWidth>0"),'site favicon decoded');
    check('Agent reveal, first tab title and favicon use the existing native page', await read(
      "document.querySelector('.runtime-browser-tab-title').textContent==='Local preview'"));
    check('selected Profile is shown and login uses it', (await profileCookie(profile.id)).length === 1 &&
      await read(`document.querySelector('.runtime-browser-profile').value===${JSON.stringify(profile.id)}`));
    await click('#browserAgentControl');
    await until(async () => (await status()).control === 'user','manual takeover');
    check('takeover fences actual Pi tool actions', (await call('snapshot')).code === 'user_control');
    await click('#browserAgentControl');
    await until(async () => (await status()).control === 'idle','return control');
    check('returning control restores actual Pi tool actions', (await call('snapshot')).ok);
    await enter(page+'/two');
    await until(async () => (await status()).browserState.title === 'Deployment notes and release status','address navigation');
    await click('#browserBack');
    await until(async () => (await status()).browserState.url.endsWith('/login'),'back');
    await click('#browserForward');
    await until(async () => (await status()).browserState.url.endsWith('/two'),'forward');
    await enter(page+'/slow');
    await until(() => read("document.getElementById('browserReload').title==='停止'"),'loading stop available');
    await click('#browserReload');
    await until(async () => !(await status()).browserState.loading,'stop');
    await enter(page+'/two');
    await until(async () => !(await status()).browserState.loading && (await status()).browserState.url.endsWith('/two'),'ready for external opening');
    await read("document.getElementById('browserAddress').value='https://uncommitted.example/'");
    await click('#browserExternal');
    await until(() => external.length === 1,'system browser dispatch');
    check('external dispatch uses committed page and ignores unsent address', external[0] === page+'/two');

    await click('.runtime-browser-add');
    await until(async () => (await status()).tabs.length===2,'new tab');
    await enter(page+'/B');
    await until(async () => (await status()).browserState.url.endsWith('/B'),'second tab navigation');
    await read(`document.getElementById('runtime-browser-tab-${agentOpen.tabId}').click()`);
    await until(async () => (await status()).activeTabId===agentOpen.tabId,'tab selection');
    check('selection restores the same WebContents and navigation history',
      first.controller.getWebContents().id===firstContents.id && (await status()).browserState.url.endsWith('/two'));
    await read(`{const select=${by('select.runtime-browser-profile')};select.value=${JSON.stringify(temporary.id)};select.dispatchEvent(new Event('change',{bubbles:true}))}`);
    await until(async () => (await status()).tabs.some(tab=>tab.profileId===temporary.id),'select other Profile');
    const temporaryTab = native('A').tabs.getTab();
    await until(() => !temporaryTab.controller.getState().loading && temporaryTab.controller.getState().url.endsWith('/two'),'temporary page ready');
    check('switching Profile opens a separate native partition', await temporaryTab.controller.getWebContents()
      .executeJavaScript("document.body.textContent.includes('Signed out')"));
    await click('.runtime-browser-tab.is-active .icon-btn');
    await until(async () => (await status()).tabs.length===2,'close tab');
    for (let i=0;i<5;i++) {
      await click('.runtime-browser-add');
      await until(async () => (await status()).tabs.length===3+i,'overflow tab '+i);
    }
    await read(`document.getElementById('runtime-browser-tab-${agentOpen.tabId}').click()`);
    await until(async () => (await status()).activeTabId===agentOpen.tabId,'first tab active');
    await until(() => win.contentView.children.at(-1)?.webContents === firstContents, 'foreground native WebContents');
    check('active tab is attached above the application in the measured native viewport', true);
    fs.writeFileSync(path.join(out,'workbench-native-page.png'),(await firstContents.capturePage()).toPNG());
    await screenshots('workbench');
    check('narrow tab strip scrolls and keeps the add control in view', await read(`(() => {
      const strip=document.querySelector('.runtime-browser-tablist'), add=document.querySelector('.runtime-browser-add').getBoundingClientRect();
      return strip.scrollWidth>strip.clientWidth && add.right<=innerWidth;
    })()`));
    await read(`document.getElementById('runtime-browser-tab-${agentOpen.tabId}').focus()`);
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Right'});
    win.webContents.sendInputEvent({type:'keyUp',keyCode:'Right'});
    await until(async () => (await status()).activeTabId!==agentOpen.tabId,'keyboard moves the active browser tab');
    check('tab strip supports native keyboard selection', true);

    await focus(b);
    await read('void test.runtime.openBrowser()');
    await until(() => read("!!document.getElementById('browserAddress')"), 'B workbench mounted');
    await enter(page+'/B');
    const bTab = () => native('B').tabs.getTab();
    await until(() => bTab()?.controller.getState().url.endsWith('/B') && !bTab()?.controller.getState().loading,'B page loaded');
    check('B shares login state with A through the named Profile', await bTab().controller.getWebContents()
      .executeJavaScript("document.body.textContent.includes('Login retained')"));
    await focus(a);
    await until(() => read("document.querySelectorAll('.runtime-browser-tab').length===7"), 'restore A tabs');
    check('A and B retain independent tab collections', (await status(a)).tabs.length === 7 && (await status(b)).tabs.length === 1);
    const preRestart = a;
    let releaseBinding;
    holdRebind = new Promise(resolve => { releaseBinding = resolve; });
    rpc.restart();
    await until(() => a.runtimeGeneration !== preRestart.runtimeGeneration, 'new owner published before binding');
    await seed();
    try {
      await until(() => read("document.querySelector('.browser-surface .process-message')?.textContent.includes('当前不可用')"),
        'renderer observes rebind in progress');
    } finally {
      releaseBinding();
      holdRebind = null;
    }
    await waitReady();
    await until(() => read("document.querySelectorAll('.runtime-browser-tab').length===7"),'focus acknowledgement retries the binding');
    check('Pi restart rotates the scope while keeping all seven native tabs', !(await status(preRestart)).ok &&
      (await status()).tabs.length===7 && native('A').tabs.getTab(agentOpen.tabId).controller.getWebContents() === firstContents);
    await read(`document.getElementById('runtime-browser-tab-${agentOpen.tabId}').click()`);
    await until(async () => (await status()).activeTabId===agentOpen.tabId,'return primary tab');
    firstContents.forcefullyCrashRenderer();
    await until(() => first.controller.getState().error?.kind==='crashed','real render process crash');
    await until(()=>read("!document.getElementById('browserError').hidden"),'crash visible');
    await click('#browserReload');
    await until(() => first.controller.getWebContents()?.id !== firstContents.id &&
      first.controller.getState().url.endsWith('/two') && !first.controller.getState().loading,'recover native page');
    check('crash recovers the same tab and Profile with a fresh WebContents',
      native('A').tabs.getTab(agentOpen.tabId) === first && (await profileCookie(profile.id)).length === 1);
    await click('#browserAgentControl');
    await click('#browserClose');
    check('hidden workbench retains its active native Browser', (await status()).activeTabId===agentOpen.tabId &&
      await read('!test.pane.isOpen()') && (await call('navigate',{url:page+'/A'})).ok);

    await read(`{const box=document.createElement('div'),link=document.createElement('a');
      box.className='rtc-markdown';link.target='_blank';link.href=${JSON.stringify(page+'/two')};
      box.append(link);document.getElementById('runtimeView').append(box);link.click();box.remove()}`);
    await until(async () => (await status()).tabs.length === 8 && (await status()).browserState.url.endsWith('/two'),
      'web link opens a workbench tab');
    check('default link target is applied to conversation links', await read('test.pane.isOpen()'));

    // Deletion is disabled while the temporary Profile owns a live tab.
    for (const tab of (await status(a)).tabs.filter(tab => tab.profileId === temporary.id)) {
      await read(`piGuiDesktop.runtimeBrowser.closeTab(${JSON.stringify(a)},${JSON.stringify(tab.id)})`);
    }
    await settings();
    await profileAction(temporary.id, '删除');
    await waitForProfileConfirmation();
    await click('#confirmCard .modal-actions button:first-child');
    check('cancel preserves the temporary Profile', Boolean(profileByName('Temporary QA')));
    await profileAction(temporary.id, '删除');
    await waitForProfileConfirmation();
    await click('#confirmCard .modal-actions button:last-child');
    await until(() => !profileByName('Temporary QA'),'delete confirmed');
    // Close the Profile's leases in both Runtime owners before clearing data.
    for (const owner of [b,a]) {
      await focus(owner);
      await read('test.pane.close()');
      const tabs = (await status(owner)).tabs;
      for (const tab of tabs) {
        const closed = await read(`piGuiDesktop.runtimeBrowser.closeTab(${JSON.stringify(owner)},${JSON.stringify(tab.id)})`);
        if (!closed.ok) throw Error(`Profile lease did not close: ${closed.code}`);
      }
    }
    await until(() => !profileStore.inUse(profile.id), 'named Profile leases released');
    await settings();
    await profileAction(profile.id, '清除浏览数据');
    await waitForProfileConfirmation();
    await click('#confirmCard .modal-actions button:last-child');
    await until(async () => !(await profileCookie(profile.id)).length,'Profile cookie cleared');
    check('confirmation clears login data for the selected Profile', Boolean(profileByName('Shared login')));
    fs.writeFileSync(path.join(out,'measurements.json'),JSON.stringify(measurements,null,2));
  } finally {
    appRuntime.setShuttingDown(true);
    await rpc.stop();
    await Promise.allSettled([adapter.dispose(),background.dispose()]);
  }
};
