/* Opt-in UI/layout proof. Production renderer/CSS; declared API doubles.
 * Covers inline key input with synthetic values; no native-credential or genuine supplier proof. */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const before = process.argv.includes('--before');
const credentialRepair = process.argv.includes('--credential-repair');
const credentialSdkUnavailable = process.argv.includes('--credential-sdk-unavailable');
const pub = process.env.PROVIDER_OVERHAUL_PUBLIC || path.join(ROOT, 'public');
const out = path.join(process.env.PROVIDER_OVERHAUL_EVIDENCE || path.join(ROOT, '.shots/provider-overhaul'), before ? 'before' : 'after');
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));

if (!process.versions.electron) {
  const env = { ...process.env };
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-overhaul-ui-'));
  fs.mkdirSync(out, { recursive: true });
  if (process.platform === 'win32') {
    // The desktop runner has a low-integrity token. Only task-created fixture
    // and evidence directories receive this label; no user data is touched.
    for (const dir of [world, out]) execFileSync('icacls.exe', [dir, '/setintegritylevel', '(OI)(CI)L'], { windowsHide: true, stdio: 'ignore' });
  }
  env.PROVIDER_OVERHAUL_WORLD = world;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const child = spawn(process.env.PROVIDER_OVERHAUL_ELECTRON || require('electron'), [__filename, ...process.argv.slice(2)], { env, stdio: 'inherit', windowsHide: true });
  child.on('exit', (code, signal) => {
    if (code !== 0) console.error(`provider UI Electron exited: code=${code} signal=${signal || 'none'} fixture=${world}`);
    process.exitCode = code ?? 1;
  });
  child.on('error', error => { console.error(error.code); process.exitCode = 1; });
} else main().catch(error => { console.error(error); require('electron').app.exit(1); });

async function main() {
  const { app, BrowserWindow } = require('electron');
  app.on('window-all-closed', () => {});
  app.setPath('userData', process.env.PROVIDER_OVERHAUL_WORLD);
  app.setPath('sessionData', process.env.PROVIDER_OVERHAUL_WORLD);
  await app.whenReady();
  fs.mkdirSync(out, { recursive: true });
  const mark = state => fs.writeFileSync(path.join(out, 'driver-state.json'), JSON.stringify({ state }));
  mark('ready');
  const script = require('./esm-bundle.cjs').bundle(path.join(pub, 'provider-management/dialog.js')).code;
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/provider-management-scenarios.json'), 'utf8')).live.snapshot;
  fixture.readbackFresh = true;
  fixture.auth.readbackFresh = true;
  fixture.capabilities.discoveryModes = ['none'];
  const models = Array.from({ length: 450 }, (_, i) => ({ modelId: `fixture-${String(i).padStart(3, '0')}`, configSource: 'configured', effectiveValues: { name: `Model ${i}`, contextWindow: 32768, maxTokens: 1024 }, editableOverrides: {} }));
  const service = { serviceId: 'relay-fixture', providerId: 'relay-fixture', displayName: 'My Relay', connection: { baseUrl: 'https://relay.example/v1', api: 'openai-completions' },
    credentialState: { state: 'none', source: 'none' }, authMode: 'none', models, selectedModelIds: models.slice(0, 4).map(m => m.modelId), modelOrder: models.slice(0, 4).map(m => m.modelId), enabled: true };
  fixture.services = [service];
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/')) { res.setHeader('content-type', 'application/json'); res.end('{}'); return; }
    const pathname = new URL(req.url, 'http://fixture').pathname;
    let file = path.resolve(pub, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!file.startsWith(path.resolve(pub) + path.sep)) { res.writeHead(403).end(); return; }
    if (pathname === '/fixture.js') { res.setHeader('content-type', 'text/javascript'); res.end(script); return; }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404).end(); return; }
    const ext = path.extname(file);
    res.setHeader('content-type', ({ '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.html': 'text/html' })[ext] || 'application/octet-stream');
    if (pathname === '/') res.end(fs.readFileSync(file, 'utf8').replace('<script type="module" src="/app.js"></script>', '<script src="/fixture.js"></script>'));
    else fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  mark('server-listening');
  const win = new BrowserWindow({ show: false, width: 1320, height: 820, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const evaluate = code => win.webContents.executeJavaScript(code, true);
  const captures = [];
  let checks = 0;
  try {
    assert.equal(app.commandLine.hasSwitch('no-sandbox'), false, 'real-render proof requires the Chromium sandbox'); checks++;
    await win.loadURL(`http://127.0.0.1:${server.address().port}/`);
    mark('page-loaded');
    await evaluate(`window.__fixture = ${JSON.stringify(fixture)}; window.__service = ${JSON.stringify(service)};
      window.__calls = []; window.__draftRev = 0; window.__operations = {};
      window.__api = {
        fetchProviderManagement: async () => window.__fixture,
        fetchProviderServiceCache: async () => ({ok:true, serviceId:'relay-fixture', cachedModels:[]}),
        saveProviderDraft: async request => { window.__calls.push({kind:'draft', request}); return {ok:true, draftId:'fixture-draft', draftRevision:++window.__draftRev, connectionRevision:1, targetFingerprint:'target'}; },
        discoverProviderModels: async request => { window.__calls.push({kind:'discover',request}); return {ok:true,models:[{modelId:'fixture-000',configSource:'remote'}],sourceKind:'remote'}; },
        testProviderConnection: async request => { window.__calls.push({kind:'test',request}); return {ok:true,reachability:true,modelListAccess:true,elapsedMs:7,inferenceVerified:false}; },
        testProviderModel: async request => { window.__calls.push({kind:'model-test',request}); return {ok:true,inferenceVerified:true,evidence:'inference',modelId:request.modelId,elapsedMs:9}; },
        revokeProviderDiscovery: async () => ({ok:true}), cancelProviderOperation:async()=>({ok:true})
      }; void 0;`);
    const open = async () => {
      await evaluate(`window.openProviderDialog({snapshot:window.__fixture,mode:'edit',service:window.__service,api:window.__api});`);
      await tick(350);
    };
    const capture = async id => {
      const file = `${id}.png`;
      win.webContents.invalidate();
      await tick(180);
      fs.writeFileSync(path.join(out, file), (await win.webContents.capturePage()).toPNG());
      const geometry = await evaluate(`(() => {
        const card=document.querySelector('.pm-dialog-card'), save=document.querySelector('.pm-primary');
        const key=document.querySelector('[data-provider-api-key]'),visibility=document.querySelector('[data-toggle-api-key-visibility]');
        const candidates=document.querySelector('[data-model-pane="candidates"]'),chosen=document.querySelector('[data-model-pane="chosen"]');
        const rect=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}};
        return {card:rect(card),save:rect(save),width:innerWidth,height:innerHeight,dpr:devicePixelRatio,overflow:card.scrollWidth>card.clientWidth+1,
          key:key?rect(key):null,visibility:visibility?rect(visibility):null,
          candidates:candidates?rect(candidates):null,chosen:chosen?rect(chosen):null,
          modelRows:document.querySelectorAll('[data-model-row]').length,focused:document.activeElement?.tagName};
      })()`);
      assert.equal(geometry.overflow, false, `${id}: horizontal overflow`); checks++;
      assert.ok(geometry.save.bottom <= geometry.height && geometry.save.y >= 0, `${id}: reachable save`); checks++;
      if (!before) {
        assert.ok(geometry.key && geometry.key.width > 0 && geometry.key.x >= geometry.card.x && geometry.key.right <= geometry.card.right,
          `${id}: inline key fits the dialog`); checks++;
        assert.ok(geometry.visibility && geometry.visibility.width > 0 && geometry.visibility.x >= geometry.key.right &&
          geometry.visibility.right <= geometry.card.right && geometry.visibility.y >= geometry.key.y && geometry.visibility.bottom <= geometry.key.bottom,
          `${id}: visibility control stays beside the input without clipping`); checks++;
        if (geometry.width >= 650) {
          assert.ok(geometry.candidates && geometry.chosen && geometry.candidates.right <= geometry.chosen.x &&
            Math.abs(geometry.candidates.y - geometry.chosen.y) <= 1, `${id}: model panes remain in two columns`); checks++;
        }
      }
      captures.push({ id, file, geometry });
    };
    if (credentialSdkUnavailable) {
      await evaluate(`window.piGuiDesktop={providerCredentials:{
        status:async()=>({ok:true,epoch:'fixture-desktop-epoch',keyInput:true,stagingEnabled:true,
          sdkQualified:false,keyStaging:false,nativePersistence:false,reason:'sdk_unqualified'}),
        closeDraft:async()=>({ok:true})}};
        window.__fixture.capabilities.privateDesktopBridge=true;
        window.__fixture.capabilities.keyStaging=false;
        window.__fixture.capabilities.nativeCredentialPersistence=false;`);
      for (const theme of ['dark', 'light']) for (const narrow of [false, true]) {
        win.setContentSize(narrow ? 700 : 1320, narrow ? 600 : 820);
        await evaluate(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);
        await open();
        const id = `sdk-unavailable-${narrow ? 'narrow' : 'wide'}-${theme}`;
        assert.equal(await evaluate(`!document.querySelector('[data-provider-api-key]').disabled &&
          document.querySelector('.pm-credential-problem').textContent.includes('无法保存或使用')`), true); checks++;
        await evaluate(`document.querySelector('[data-provider-api-key]').focus()`);
        await win.webContents.insertText('synthetic-editable-key');
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').value==='synthetic-editable-key' &&
          document.querySelector('[data-provider-api-key]').type==='password'`), true); checks++;
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
        await tick(30);
        assert.equal(await evaluate(`document.activeElement===document.querySelector('[data-toggle-api-key-visibility]')`), true); checks++;
        await evaluate(`document.querySelector('[data-toggle-api-key-visibility]').click()`);
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').type==='text'`), true); checks++;
        await capture(id + '-editable');
        await evaluate(`document.querySelector('[data-test-connection]').click()`);
        await tick(120);
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').value==='synthetic-editable-key' &&
          !document.querySelector('[data-provider-api-key]').disabled && window.__calls.length===0 &&
          document.querySelector('.pm-dialog-body').textContent.includes('凭据接口不可用')`), true); checks++;
        await capture(id + '-operation-error');
        await evaluate(`document.querySelector('.pm-cancel-key-input').click()`);
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').value==='' &&
          document.querySelector('[data-provider-api-key]').type==='password' &&
          document.activeElement===document.querySelector('[data-provider-api-key]')`), true); checks++;
        await evaluate(`window.closeModal()`);
      }
      const crypto = require('node:crypto');
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({
        head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
        kind: 'sdk-unavailable-production-renderer-with-api-and-status-doubles',
        provesNativeDesktopInput: false, provesDefaultCredentialStorage: false,
        sandboxSwitchDisabled: app.commandLine.hasSwitch('no-sandbox'), checks, captures,
        sources: ['public/provider-management/connection-fields.js','public/provider-management/credentials.js',
          'public/provider-management/dialog.js','tests/provider-overhaul-electron.cjs'].map(file=>({file,
            sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,file))).digest('hex')})),
      }, null, 2));
      console.log(JSON.stringify({checks,captures:captures.length,evidence:out}));
      return;
    }
    if (credentialRepair) {
      await evaluate(`window.__credentialReady=false; window.__finishRepair=null;
        window.piGuiDesktop={providerCredentials:{
          status:async()=>({ok:true,epoch:'fixture-desktop-epoch',stagingEnabled:true,sdkQualified:true,
            keyStaging:true,nativePersistence:window.__credentialReady,
            reason:window.__credentialReady?null:'storage_unqualified',storageRepairAvailable:!window.__credentialReady}),
          closeDraft:async()=>({ok:true}),
          repairStorage:()=>new Promise(resolve=>{window.__finishRepair=resolve;})}};
        window.__fixture.capabilities.privateDesktopBridge=true;
        window.__fixture.capabilities.discoveryModes=['none','pi-credential'];
        window.__api.stageProviderCredential=async()=>({ok:true,credentialState:'staged'});
        window.__api.discoverProviderModels=async()=>({ok:false,code:window.__directoryError});
        window.__fixture.capabilities.keyStaging=true;
        window.__fixture.capabilities.nativeCredentialPersistence=false;`);
      for (const theme of ['dark', 'light']) for (const narrow of [false, true]) {
        win.setContentSize(narrow ? 700 : 1320, narrow ? 600 : 820);
        await evaluate(`document.documentElement.dataset.theme=${JSON.stringify(theme)};
          window.__credentialReady=false;window.__fixture.capabilities.keyStaging=true;
          window.__fixture.capabilities.nativeCredentialPersistence=false;`);
        await open();
        const id = `key-${narrow ? 'narrow' : 'wide'}-${theme}`;
        assert.equal(await evaluate(`document.querySelector('.pm-credential-repair').closest('details')===null &&
          !document.querySelector('[data-provider-api-key]').disabled && !document.querySelector('#pmCredentialNote').open`), true); checks++;
        await capture(`${id}-repair`);
        await evaluate(`document.querySelector('.pm-credential-repair').focus();document.querySelector('.pm-credential-repair').click();`);
        await tick(80);
        assert.equal(await evaluate(`document.querySelector('.pm-primary').disabled && document.querySelector('[data-refresh-models]').disabled &&
          document.querySelector('[data-test-connection]').disabled && document.querySelector('[data-test-model]').disabled`), true); checks++;
        await evaluate(`window.__finishRepair({ok:false,code:'cancelled'});`);
        await tick(100);
        assert.equal(await evaluate(`document.activeElement===document.querySelector('[data-provider-api-key]') &&
          !document.querySelector('.pm-primary').disabled && !document.querySelector('[data-provider-api-key]').disabled`), true); checks++;
        await evaluate(`document.querySelector('.pm-credential-repair').click();`);
        await tick(80);
        await evaluate(`window.__credentialReady=true;window.__fixture.capabilities.keyStaging=true;
          window.__fixture.capabilities.nativeCredentialPersistence=true;window.__finishRepair({ok:true});`);
        await tick(150);
        assert.equal(await evaluate(`!document.querySelector('[data-provider-api-key]').disabled &&
          document.activeElement===document.querySelector('[data-provider-api-key]') && document.querySelector('[data-provider-api-key]').getAttribute('type')==='password' && document.querySelector('[data-provider-api-key]').value===''`), true); checks++;
        await win.webContents.insertText('fixture-inline-layout');
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').value.length>0 &&
          !document.querySelector('[data-toggle-api-key-visibility]').disabled && !document.querySelector('.pm-cancel-key-input').hidden`), true); checks++;
        await capture(`${id}-ready`);
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
        await tick(30);
        assert.equal(await evaluate(`document.activeElement===document.querySelector('[data-toggle-api-key-visibility]')`), true); checks++;
        await evaluate(`document.querySelector('[data-toggle-api-key-visibility]').click();`);
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').type==='text' &&
          document.querySelector('[data-toggle-api-key-visibility]').getAttribute('aria-label')==='隐藏 API Key'`), true); checks++;
        await evaluate(`document.querySelector('.pm-cancel-key-input').click();`);
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').value==='' &&
          document.querySelector('[data-provider-api-key]').getAttribute('type')==='password' &&
          document.activeElement===document.querySelector('[data-provider-api-key]') &&
          document.querySelector('[data-toggle-api-key-visibility]').disabled && document.querySelector('.pm-cancel-key-input').hidden`), true); checks++;
        await win.webContents.insertText('fixture-staged-key');
        const pull = await evaluate(`(() => {
          window.__directoryError='not_json';
          const button=document.querySelector('[data-refresh-models]');
          button.scrollIntoView({block:'nearest'});
          const rect=button.getBoundingClientRect();
          return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
        })()`);
        for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({type,...pull,button:'left',clickCount:1});
        await tick(180);
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').value==='fixture-staged-key' &&
          document.querySelector('[data-provider-api-key]').type==='password' &&
          !document.querySelector('.pm-credential-block').innerText.includes('暂存') &&
          !document.querySelector('[data-toggle-api-key-visibility]').disabled &&
          document.querySelector('.pm-discovery-text').textContent.includes('Models URL')`), true); checks++;
        await capture(`${id}-retained`);
        await evaluate(`document.querySelector('[data-toggle-api-key-visibility]').click();`);
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').type==='text' &&
          document.querySelector('[data-provider-api-key]').value==='fixture-staged-key'`), true); checks++;
        await evaluate(`document.querySelector('[data-toggle-api-key-visibility]').click();`);
        await evaluate(`window.__directoryError='http_401';
          document.querySelector('[data-refresh-models]').click();`);
        await tick(180);
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').value==='fixture-staged-key' &&
          document.querySelector('.pm-discovery-text').textContent.includes('认证失败（401）')`), true); checks++;
        await capture(`${id}-unauthorized`);
        await evaluate(`document.querySelector('[data-test-model]').click();`);
        await tick(100);
        assert.equal(await evaluate(`document.querySelector('[data-chosen-model]').innerText.includes('推理成功')`), true); checks++;
        await evaluate(`document.querySelector('[data-provider-api-key]').select();`);
        await win.webContents.insertText('fixture-edited-key');
        assert.equal(await evaluate(`document.querySelector('[data-provider-api-key]').value==='fixture-edited-key' &&
          !document.querySelector('.pm-model-panes').innerText.includes('推理成功') &&
          !document.querySelector('.pm-discovery-text').textContent.includes('401')`), true); checks++;
        await capture(`${id}-edited`);
        await evaluate(`window.closeModal();`);
      }
      const crypto = require('node:crypto');
      const sources = ['public/provider-management.css', 'public/provider-management/dialog.js',
        'public/provider-management/connection-fields.js', 'public/provider-management/discovery.js',
        'public/provider-management/credentials.js', 'public/provider-management/model-panes.js',
        'public/provider-management/state.js', 'tests/provider-overhaul-electron.cjs'];
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({
        head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
        kind: 'credential-repair-production-renderer-with-api-and-native-confirmation-doubles',
        provesNativeConfirmation: false, provesDefaultCredentialStorage: false,
        sandboxSwitchDisabled: app.commandLine.hasSwitch('no-sandbox'), checks, captures,
        sources: sources.map(file => ({ file, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex') })),
      }, null, 2));
      console.log(JSON.stringify({ checks, captures: captures.length, evidence: out }));
      return;
    }
    for (const theme of ['dark', 'light']) {
      await evaluate(`document.documentElement.dataset.theme=${JSON.stringify(theme)};`);
      await open();
      mark(`opened-${theme}`);
      await capture(`wide-${theme}`);
      if (!before) {
        await evaluate(`document.querySelector('.ds-picker-trigger').click()`);
        await tick(300);
        assert.equal(await evaluate(`document.querySelectorAll('[role="listbox"]').length`), 1); checks++;
        await capture(`picker-${theme}`);
        assert.equal(await evaluate(`(() => { const r=document.querySelector('[role="listbox"]').getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight })()`), true); checks++;
        await evaluate(`document.querySelector('[role="listbox"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));`);
        await tick(240);
        assert.equal(await evaluate(`document.querySelectorAll('[role="listbox"]').length`), 0); checks++;
        await evaluate(`document.querySelector('.ds-picker-trigger').click(); document.querySelector('.ds-picker-trigger').click();`);
        await tick(240);
        assert.equal(await evaluate(`document.querySelectorAll('[role="listbox"]').length`), 0); checks++;
        await evaluate(`document.querySelector('.ds-picker-trigger').click(); document.querySelector('.pm-dialog-head').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));`);
        await tick(240);
        assert.equal(await evaluate(`document.querySelectorAll('[role="listbox"]').length`), 0); checks++;
        await evaluate(`document.querySelector('.ds-picker-trigger').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));`);
        assert.equal(await evaluate(`document.querySelectorAll('[role="listbox"]').length`), 1); checks++;
        await evaluate(`document.querySelector('[role="listbox"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));`);
        await tick(240);
        await evaluate(`document.querySelector('[data-refresh-models]').click()`);
        await tick(500);
        assert.equal(await evaluate(`window.__calls.filter(c=>c.kind==='discover').at(-1).request.confirm`), true); checks++;
        await evaluate(`document.querySelector('[data-test-model]').click()`);
        await tick(500);
        assert.ok(await evaluate(`window.__calls.some(c=>c.kind==='model-test')`)); checks++;
        await capture(`refreshed-${theme}`);
      }
      win.setContentSize(700, 600);
      await tick(250);
      await capture(`narrow-${theme}`);
      await evaluate(`document.documentElement.style.setProperty('--font-scale','1.5')`);
      await tick(150);
      await capture(`narrow-large-${theme}`);
      await evaluate(`document.documentElement.style.removeProperty('--font-scale'); window.closeModal();`);
      win.setContentSize(1320, 820);
    }
    if (!before) {
      await open();
      win.webContents.setZoomFactor(1.25);
      await tick(240);
      await capture('zoom-light');
      await evaluate(`document.documentElement.style.setProperty('--ds-glass-opacity','40%'); document.documentElement.dataset.surfaceOpacity='40';`);
      await capture('glass-light');
      const scroll = await evaluate(`(() => {const list=document.querySelector('[data-model-list="candidates"]');const body=document.querySelector('.pm-dialog-body');const before=body.scrollTop;list.scrollTop=200;return {list:list.scrollTop,bodyBefore:before,bodyAfter:body.scrollTop};})()`);
      assert.ok(scroll.list > 0); checks++;
      assert.equal(scroll.bodyBefore, scroll.bodyAfter); checks++;
      await evaluate(`window.closeModal();`);
      win.webContents.setZoomFactor(1);
    }
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
      kind: 'production-renderer-with-api-doubles', before, sandboxSwitchDisabled: app.commandLine.hasSwitch('no-sandbox'), checks, captures }, null, 2));
    console.log(JSON.stringify({ checks, captures: captures.length, evidence: out }));
  } finally { win.destroy(); await new Promise(resolve => server.close(resolve)); app.quit(); }
}
