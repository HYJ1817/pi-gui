'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

async function listen(server) {
  // Windows can allocate low ephemeral ports that Chromium refuses to use.
  const blocked = new Set([1719,1720,1723,2049,3659,4045,5060,5061,6000,6566,6665,6666,6667,6668,6669,6697,10080]);
  for (let attempt = 0; attempt < 16; attempt++) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    if (!blocked.has(server.address().port)) return 'http://127.0.0.1:' + server.address().port;
    await new Promise(resolve => server.close(resolve));
  }
  throw Error('Could not bind a Chromium-safe fixture port');
}

async function driver() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-browser-p1-'));
  let received = 0;
  const protectedServer = http.createServer((_request, reply) => { received++; reply.end('Private fixture'); });
  const internal = await listen(protectedServer);
  const fixture = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (url.pathname === '/redirect') { res.writeHead(302, { Location: '/main' }); res.end(); return; }
    if (url.pathname === '/frame') { res.end('<h1>Cross-site child frame</h1><label>Frame name<input aria-label="Frame name" oninput="document.getElementById(\'value\').textContent=this.value"></label><button onclick="document.getElementById(\'clicked\').textContent=\'Frame click delivered\'"><span>Frame action</span></button><div id="value"></div><div id="clicked"></div>'); return; }
    if (url.pathname === '/value') { res.end('<h1 id="value">' + (req.headers.cookie?.includes('fixture_login=recorded') ? 'Login retained' : 'No login') + '</h1><div id="local"></div><script>document.getElementById("local").textContent=localStorage.getItem("signed-in")||"No local state";</script>'); return; }
    if (url.pathname === '/seed') {
      res.setHeader('Set-Cookie', 'fixture_login=recorded; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax');
      res.end('<script>localStorage.setItem("signed-in","Local state retained")</script><h1>Signed in</h1>');
      return;
    }
    if (url.pathname === '/slow') { setTimeout(() => res.end('<h1>Slow document</h1>'), 1200); return; }
    if (url.pathname === '/download') {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename=sample.txt');
      res.end('authorized-download-fixture');
      return;
    }
    if (url.pathname === '/status') { res.end('ok'); return; }
    const frame = 'http://localhost:' + fixture.address().port + '/frame';
    res.end(`<!DOCTYPE html><title>Runtime Browser P1</title>
      <style>body{font:18px system-ui;margin:24px} header{border-bottom:1px solid #aaa} label,button,input,select{font:inherit;margin:6px} iframe{display:block;width:500px;height:220px;border:1px solid #aaa} .tail{margin-top:960px}</style>
      <header><h1>Runtime Browser P1 fixture</h1></header>
      <label>Nickname<input aria-label="Nickname" oninput="document.getElementById('name').textContent=this.value"></label>
      <button type="button" onclick="document.getElementById('result').textContent='Click delivered'">Apply</button>
      <button type="button" ondblclick="document.getElementById('result').textContent='Double click delivered'">Double click</button>
      <div style="position:relative;display:inline-block">
        <button type="button" id="hover-target">Covered on hover</button>
        <button type="button" id="cover" style="position:absolute;inset:0" hidden>Overlay</button>
      </div>
      <label>Country<select aria-label="Country" onchange="document.getElementById('country').textContent=this.value"><option value="CN">China</option><option value="CA">Canada</option></select></label>
      <label>Attachment<input type="file" aria-label="Attachment" onchange="document.getElementById('files').textContent=this.files.length"></label>
      <label>Secret<input type="password" aria-label="Secret"></label>
      <a href="/value" target="_blank">Open a new tab</a>
      <button type="button" onclick="alert('Fixture dialog')">Show dialog</button>
      <div id="name"></div><div id="result"></div><div id="country"></div><div id="files"></div>
      <iframe title="Frame" src="${frame}"></iframe>
      <p class="tail"><button type="button" onclick="document.getElementById('after-scroll').textContent='Scroll click delivered'">After scroll</button></p>
      <div id="after-scroll"></div>
      <script>
        document.getElementById('hover-target').addEventListener('mouseenter', () => document.getElementById('cover').hidden=false);
        document.getElementById('cover').addEventListener('click', () => document.getElementById('result').textContent='Unexpected overlay click');
        console.log('browser-fixture-console');fetch('/status?hidden=fixture');fetch('${internal}/read',{mode:'no-cors'}).catch(()=>{});
      </script>`);
  });
  const endpoint = await listen(fixture);
  let binary = require('electron');
  let moduleRoot = '';
  if (process.argv.includes('--packaged-host')) {
    const packaged = path.resolve(__dirname, '../dist-app/Pi GUI-win32-x64');
    const host = path.join(root,'electron-host');
    fs.mkdirSync(path.join(host,'resources/app'),{recursive:true});
    for (const file of fs.readdirSync(packaged, {withFileTypes:true}).filter(file => file.isFile())) {
      fs.copyFileSync(path.join(packaged,file.name),path.join(host,file.name));
    }
    fs.cpSync(path.join(packaged,'locales'),path.join(host,'locales'),{recursive:true});
    fs.writeFileSync(path.join(host,'resources/app/package.json'),JSON.stringify({name:'browser-fixture',version:'1.0.0',main:'main.cjs'}));
    fs.writeFileSync(path.join(host,'resources/app/main.cjs'),'require(process.env.PI_GUI_P1_ENTRY);');
    binary = path.join(host,'Pi GUI.exe');
    moduleRoot = path.join(packaged,'resources/app');
  }
  const evidence = process.env.PI_GUI_BROWSER_EVIDENCE || '';
  try {
    for (const stage of ['seed', 'restart']) await new Promise((resolve, reject) => {
      const inherited = {...process.env};
      delete inherited.ELECTRON_RUN_AS_NODE;
      const child = spawn(binary, [__filename, '--user-data-dir=' + root, '--enable-logging=stderr'], {
        env: { ...inherited, PI_GUI_P1_STAGE: stage, PI_GUI_P1_ROOT: root,
          PI_GUI_P1_FIXTURE: endpoint, PI_GUI_P1_INTERNAL: internal, PI_GUI_BROWSER_EVIDENCE: evidence,
          PI_GUI_P1_ENTRY: __filename, PI_GUI_P1_MODULE_ROOT: moduleRoot,
          PI_GUI_P1_NATIVE_DIALOGS: process.argv.includes('--native-dialogs') ? '1' : '' },
        stdio: 'inherit', windowsHide: true,
      });
      const timer = setTimeout(() => { child.kill(); reject(Error('Electron fixture timed out')); }, process.argv.includes('--native-dialogs') ? 240000 : 65000);
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('exit', code => { clearTimeout(timer); if (code === 0) resolve(); else reject(Error('Electron stage ' + stage + ' exited ' + code)); });
    });
    assert.equal(received, 0, 'the protected fixture received zero browser requests');
    console.log('Protected endpoint hit count: 0');
  } finally {
    fixture.close();
    protectedServer.close();
    try { fs.rmSync(root, {recursive:true, force:true, maxRetries:10, retryDelay:200}); } catch {}
  }
}

async function electron() {
  const {app, BrowserWindow, session, dialog} = require('electron');
  const moduleRoot = process.env.PI_GUI_P1_MODULE_ROOT;
  const native = name => require(path.join(moduleRoot || path.resolve(__dirname,'../electron'),name));
  const extension = path.join(moduleRoot || path.resolve(__dirname,'..'),'extensions/pi-gui-browser/index.js');
  const {createRuntimeBrowserHost} = native('browser-runtime-host.cjs');
  const {createBrowserNetworkBoundary} = native('browser-network-boundary.cjs');
  const {createBrowserProfiles} = native('browser-profiles.cjs');
  const {createBrowserAccessStore} = native('browser-access-store.cjs');
  const {pathToFileURL} = require('node:url');
  const root = process.env.PI_GUI_P1_ROOT;
  const fixture = process.env.PI_GUI_P1_FIXTURE;
  const internal = process.env.PI_GUI_P1_INTERNAL;
  const stage = process.env.PI_GUI_P1_STAGE;
  const evidence = process.env.PI_GUI_BROWSER_EVIDENCE;
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  app.setPath('userData', root);
  await app.whenReady();
  const win = new BrowserWindow({show: true,width:1180,height:850,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  win.show();
  win.focus();
  const applicationContent = win.contentView;
  const handlers = new Map();
  const profiles = createBrowserProfiles({file:path.join(root,'profiles.json'),sessionForPartition:name=>session.fromPartition(name)});
  const access = createBrowserAccessStore(path.join(root,'access.json'));
  access.save('global',null,true);
  const boundary = createBrowserNetworkBoundary(internal);
  const upload = path.join(root,'upload.txt'), download = path.join(root,'download.txt');
  fs.writeFileSync(upload,'authorized upload fixture');
  const host = createRuntimeBrowserHost({origin:internal, getWindow:()=>win, ipcMain:{handle:(name,handler)=>handlers.set(name,handler)},
    extensionPath:extension, profiles, access, boundary,
    async authorize(_scope,_tab,action,_details,signal) {
      if (process.env.PI_GUI_P1_NATIVE_DIALOGS !== '1') {
        return action === 'upload' ? {files:[upload]} : action === 'download' ? {file:download} : {};
      }
      if (action === 'upload') {
        const chosen = await dialog.showOpenDialog(win,{title:'P1 upload fixture',defaultPath:upload,properties:['openFile']});
        return !chosen.canceled && !signal.aborted ? {files:chosen.filePaths} : null;
      }
      if (action === 'download') {
        const chosen = await dialog.showSaveDialog(win,{title:'P1 download fixture',defaultPath:download});
        return !chosen.canceled && !signal.aborted ? {file:chosen.filePath} : null;
      }
      const chosen = await dialog.showMessageBox(win,{title:'P1 native authorization',message:'Allow this browser fixture operation?',buttons:['Cancel','Allow once'],defaultId:0,cancelId:0,signal});
      return chosen.response === 1 && !signal.aborted ? {} : null;
    },
  });
  const event = {sender:win.webContents,senderFrame:win.webContents.mainFrame};
  const invoke = (action,body) => handlers.get('pi-gui:runtime-browser-'+action)(event,body);
  let n = 0;
  function check(value, name) { assert.ok(value,name); n++; console.log('PASS ' + name); }
  const mod = await import(pathToFileURL(extension).href);
  async function post(url, key, token, body) {
    return fetch(url,{method:'POST',headers:{'Content-Type':'application/json',[key]:token},body:JSON.stringify(body)}).then(r=>r.json());
  }
  try {
    await host.start();
    const env = host.environment();
    const gateway = body => post(env.PI_GUI_RUNTIME_BROWSER_URL + '/action','X-Pi-Runtime-Browser-Token',env.PI_GUI_RUNTIME_BROWSER_TOKEN,body);
    async function runtime(id, isolated = false) {
      const scope = {backendInstance:'fixture',runtimeId:id,runtimeGeneration:'runtime-'+id,projectId:'project',workspaceId:'workspace-'+id,workspaceEpoch:'epoch-'+id,conversationId:'chat-'+id};
      const allocated = await gateway({action:'allocate',scope,isolated});
      check(allocated.ok, 'allocation ' + id);
      const bridge = allocated.connection;
      const session = await post(bridge.url+'/session','X-Pi-Browser-Token',bridge.token,{requestId:'session-'+id});
      const tools = new Map();
      Object.assign(process.env,{PI_GUI_BROWSER_RUNTIME:'1',PI_GUI_BROWSER_URL:bridge.url,PI_GUI_BROWSER_TOKEN:session.token});
      const hooks = new Map();
      mod.default({registerTool:tool=>tools.set(tool.name,tool),on:(name,hook)=>hooks.set(name,hook)});
      for (const key of ['PI_GUI_BROWSER_RUNTIME','PI_GUI_BROWSER_URL','PI_GUI_BROWSER_TOKEN']) delete process.env[key];
      check(tools.size===18 && hooks.has('before_agent_start'), 'official extension registers runtime schemas ' + id);
      return { scope, bridge, session, focus:()=>gateway({action:'focus',scope}), async call(action,args={},signal) {
        return (await tools.get('gui_browser_'+action).execute('test',args,signal)).details;
      }, async image(args) {
        return (await tools.get('gui_browser_screenshot').execute('test',args)).content.find(item=>item.type==='image');
      } };
    }
    const a = await runtime('a');
    const first = await a.call('open',{url:fixture+(stage === 'restart' ? '/value' : '/redirect')});
    check(first.ok, 'Agent created a detached tab and navigated: ' + (first.code || first.url));
    const tabId = first.tabId;
    const options = {tabId};
    const owned = [...host.records.values()].find(record=>record.scope.runtimeId==='a').tabs.getTab(tabId);
    const preferences = owned.controller.getWebContents().getLastWebPreferences();
    check(preferences.sandbox && preferences.contextIsolation && !preferences.nodeIntegration
      && !app.commandLine.hasSwitch('no-sandbox') && !app.commandLine.hasSwitch('ignore-certificate-errors'), 'normal Electron renderer sandbox and certificate validation');
    const layers = win.contentView.children;
    const background = layers.findIndex(view=>view.webContents===owned.controller.getWebContents());
    check(background >= 0 && background < layers.indexOf(applicationContent), 'background native page is below the application content');
    let snap = await a.call('snapshot',options);
    check(snap.ok, 'real Chromium accessibility snapshot: ' + (snap.code || snap.title));
    if (stage === 'restart') {
      check(snap.text.includes('Login retained'), 'Persistent HttpOnly session cookie survived Electron restart');
      check(snap.text.includes('Local state retained'), 'Persistent localStorage survived Electron restart');
      console.log('Electron restart: ' + n + '/' + n);
      return;
    }
    check(snap.title === 'Runtime Browser P1' && snap.text.includes('Runtime Browser P1 fixture'), 'redirect landed on requested page content');
    check((await invoke('status',{scope:a.scope})).browserState.open, 'IPC observes the live detached tab');
    const find = (name, snapshot = snap) => snapshot.elements?.find(item=>item.name === name)?.ref;
    const nina = find('Nickname');
    check(nina, 'Nickname input exposed as document reference');
    check((await a.call('fill',{...options,ref:nina,text:'Ada'})).ok,'ordinary form input');
    const clicked = await a.call('click',{...options,ref:find('Apply')});
    check(clicked.ok, 'native Chromium click: ' + (clicked.code || clicked.tabId === tabId));
    check((await a.call('act',{...options,operation:{name:'mouse',ref:find('Double click'),count:2}})).ok,'native Chromium double click');
    check((await a.call('click',{...options,ref:find('Covered on hover')})).code==='element_not_interactable','overlay during pointer movement prevents a click on the replacement');
    check((await a.call('act',{...options,operation:{name:'select',ref:find('Country'),value:'CA'}})).ok,'native select change');
    const frame = find('Frame name');
    check(frame, 'cross-site frame accessibility locator');
    const frameClick = await a.call('click',{...options,ref:find('Frame action')});
    check(frameClick.ok,'native pointer in cross-site frame: ' + (frameClick.code || 'ok'));
    check((await a.call('fill',{...options,ref:frame,text:'iframe input'})).ok,'input into cross-site frame');
    check((await a.call('act',{...options,operation:{name:'key',key:'End'}})).ok,'native keyboard routing to cross-site frame');
    check((await a.call('fill',{...options,ref:find('Secret'),text:'placeholder'})).code==='element_not_interactable','password input remains user-controlled');
    check((await a.call('act',{...options,operation:{name:'scroll',dy:350}})).ok,'wheel scroll');
    await delay(200);
    snap = await a.call('snapshot',options);
    check(snap.text.includes('Ada') && snap.text.includes('Double click delivered') && snap.text.includes('iframe input')
      && snap.text.includes('Frame click delivered') && !snap.text.includes('Unexpected overlay click'), 'real DOM updated only at intended targets in page and frame');
    check((await a.call('click',{...options,ref:find('After scroll', snap)})).ok,'native click after document scroll');
    await delay(100);
    snap = await a.call('snapshot',options);
    check(snap.text.includes('Scroll click delivered'),'scrolled hit target updated intended element');
    check((await a.call('console',options)).records.some(r=>r.text.includes('browser-fixture-console')), 'real console diagnostics');
    check((await a.call('network',options)).records.some(r=>r.url.endsWith('/status') && !r.url.includes('hidden')), 'real network summary redacts query');
    check((await a.image(options)).data.startsWith('iVBOR'), 'real detached viewport PNG');
    check((await a.call('act',{...options,operation:{name:'evaluate',expression:'1+1'}})).code==='user_confirmation_required','background elevated operation has no grant');
    check((await a.focus()).ok,'focus first session');
    check((await invoke('occluded',{scope:a.scope,occluded:false,presentationRevision:1})).ok, 'bind existing view');
    await invoke('bounds',{scope:a.scope,rect:{x:30,y:28,width:1090,height:740},presentationRevision:2});
    const displayed = await invoke('capture',{scope:a.scope,tabId});
    check(displayed.ok && displayed.data.startsWith('iVBOR'), 'same tab captured through renderer API');
    if (evidence) { fs.mkdirSync(evidence,{recursive:true}); fs.writeFileSync(path.join(evidence,'runtime-browser-p1.png'),Buffer.from(displayed.data,'base64')); }
    check((await a.call('act',{...options,operation:{name:'recording',state:'start'}})).ok,'Chromium screencast started');
    for (const dy of [160,-160,160]) {
      await a.call('act',{...options,operation:{name:'scroll',dy}});
      await delay(300);
    }
    const clip = await a.call('act',{...options,operation:{name:'recording',state:'stop'}});
    check(clip.ok && clip.frames>0, 'Chromium screencast captured real frames');
    check((await invoke('recording-frame',{scope:a.scope,tabId,index:0})).mimeType==='image/jpeg','renderer recording frame readback');
    check((await a.call('click',{...options,ref:find('Show dialog')})).ok,'Chromium page dialog opened');
    check((await a.call('status',options)).dialog?.message==='Fixture dialog','authorized status contains current dialog');
    check((await a.call('act',{...options,operation:{name:'dialog',accept:true}})).ok,'Chromium page dialog handled');
    check((await a.call('act',{...options,operation:{name:'evaluate',expression:'({os:typeof process,node:typeof require,title:document.title})'}})).value?.node==='undefined','approved JS is page-scoped');
    const uploaded = await a.call('act',{...options,operation:{name:'upload',ref:find('Attachment')}});
    check(uploaded.count===1,'native path fixture is uploaded only after file selection: ' + (uploaded.code || uploaded.count));
    const downloaded = await a.call('act',{...options,operation:{name:'download',url:fixture+'/download'}});
    check(downloaded.ok && fs.readFileSync(download,'utf8')==='authorized-download-fixture','authorized download writes selected fixture path');
    const popupAction = await a.call('click',{...options,ref:find('Open a new tab')});
    check(popupAction.ok,'link opens through Chromium popup');
    for (let attempts=0; attempts < 25 && (await a.call('list_tabs')).tabs.length<2; attempts++) await delay(40);
    const popup = (await a.call('list_tabs')).tabs.find(tab=>tab.id!==tabId);
    check(popup, 'popup stays in owning session');
    check((await a.call('switch_tab',{tabId:popup.id})).ok, 'switch to native popup tab');
    check((await a.call('close_tab',{tabId:popup.id})).ok, 'native popup close acknowledged');
    check((await a.call('list_tabs')).activeTabId===tabId, 'closing popup restores previous tab');
    check((await invoke('control',{scope:a.scope,tabId,control:'user'})).ok,'user takes control');
    check((await a.call('click',{...options,ref:find('Apply')})).code==='user_control','no Agent write after takeover');
    check((await invoke('control',{scope:a.scope,tabId,control:'idle'})).ok,'user hands back control');
    check((await a.call('click',{...options,ref:find('Apply')})).code==='stale_element_ref','handoff invalidates all old locators');
    const b = await runtime('b');
    const c = await runtime('subagent-c',true);
    const [busy, other, child] = await Promise.all([
      a.call('navigate',{tabId,url:fixture+'/slow'}),
      b.call('open',{url:fixture+'/value'}),
      c.call('open',{url:fixture+'/value'}),
    ]);
    check(busy.ok && other.ok && child.ok, 'three distinct runtime owners run concurrently: '
      + [busy, other, child].map(result => result.code || 'ok').join(','));
    check((await c.call('snapshot',{tabId})).code==='tab_not_found','child cannot use parent tab');
    check((await b.focus()).ok,'session switch');
    check((await a.call('snapshot',options)).text.includes('Slow document'),'background session remains live');
    const owners = [[a,tabId],[b,other.tabId],[c,child.tabId]];
    const opened = await Promise.all(owners.map(([runtime,tabId])=>runtime.call('navigate',{tabId,url:fixture+'/main'})));
    check(opened.every(result=>result.ok),'three independent browser pages opened concurrently');
    const reads = await Promise.all(owners.map(([runtime,tabId])=>runtime.call('snapshot',{tabId})));
    const filled = await Promise.all(owners.map(([runtime,tabId],index)=>runtime.call('fill',{
      tabId,ref:find('Nickname',reads[index]),text:'Runtime '+index,
    })));
    check(filled.every(result=>result.ok),'three independent pages accept simultaneous input');
    const witnesses = await Promise.all(owners.map(([runtime,tabId])=>runtime.call('snapshot',{tabId})));
    check(witnesses.every((snapshot,index)=>snapshot.text.includes('Runtime '+index)
      && !snapshot.text.includes('Runtime '+((index+1)%3))), 'concurrent input stays in the owning page');
    check((await a.call('open',{...options,url:internal+'/read'})).code==='remote_origin_not_allowed','direct protected navigation denied');
    const work = profiles.create('Separate');
    const separate = await a.call('create_tab',{profileId:work.id,activate:false});
    check(separate.ok,'second explicit tab with distinct profile');
    check((await a.call('navigate',{tabId,url:fixture+'/seed'})).ok,'profile login seeded');
    check((await a.call('navigate',{tabId:separate.tabId,url:fixture+'/value'})).ok,'isolated profile navigates');
    check((await a.call('snapshot',{tabId:separate.tabId})).text.includes('No login'),'named profile cookie separation');
    check((await c.call('navigate',{tabId:child.tabId,url:fixture+'/value'})).ok,'child profile navigates');
    check((await c.call('snapshot',{tabId:child.tabId})).text.includes('No login'),'child storage is isolated');
    const slowWait = a.call('act',{tabId,operation:{name:'wait',condition:'text',text:'not present'}});
    await delay(100);
    check((await invoke('enable',{scope:a.scope,enabled:false})).ok,'trusted session permission revoked');
    check(!(await slowWait).ok,'in-flight operation cancelled on revocation');
    check((await a.call('fill',{tabId,ref:'e1',text:'never'})).code==='agent_control_disabled','revoked agent cannot dispatch stale input');
    if (process.env.PI_GUI_BROWSER_VERIFY_EXTERNAL === '1') {
      const external = await b.call('open',{url:'https://www.iana.org/'});
      check(external.ok && (await b.call('snapshot',{tabId:external.tabId})).text.includes('Internet Assigned Numbers Authority'),'public HTTPS site loaded and read in Electron');
    }
    console.log('Electron runtime and tool scenarios: ' + n + '/' + n);
  } finally {
    await host.stop();
    win.destroy();
  }
}

if (process.versions.electron) {
  void electron().then(() => require('electron').app.quit(), error => {
    console.error(error);
    require('electron').app.exit(1);
  });
} else {
  void driver().catch(error => { console.error(error); process.exitCode=1; });
}
