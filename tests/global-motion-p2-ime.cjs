/*
 * Optional focused trusted-input probe for the real session-search control.
 * Uses the source app, a temporary project/data/profile, and a fake Pi RPC
 * fixture. It never uses no-sandbox or writes to user project/session data.
 * Run: node tests/global-motion-p2-ime.cjs [absolute-path-to-chrome.exe]
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const CHROME = process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const NATIVE_IME = process.argv.includes('--native-ime');
const fail = code => Object.assign(new Error(code), { code });
let currentStage = 'initialization';

function connectCdp(url) {
  const ws = new WebSocket(url);
  const pending = new Map();
  const listeners = new Map();
  let nextId = 0;
  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(fail('cdp_connect_timeout')), 20_000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(fail('cdp_connect_failed')); }, { once: true });
  });
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const task = pending.get(message.id);
    if (!task) {
      for (const listener of listeners.get(message.method) || []) {
        Promise.resolve().then(() => listener(message.params)).catch(() => {});
      }
      return;
    }
    pending.delete(message.id);
    clearTimeout(task.timer);
    if (message.error) {
      const error = fail('cdp_command_failed');
      error.detail = { method: task.method, message: message.error.message || 'protocol_error' };
      task.reject(error);
    }
    else task.resolve(message.result);
  });
  ws.addEventListener('close', () => {
    for (const task of pending.values()) { clearTimeout(task.timer); task.reject(fail('cdp_closed')); }
    pending.clear();
  });
  return {
    opened,
    send(method, params = {}) {
      return opened.then(() => new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          const error = fail('cdp_timeout');
          error.detail = { method, stage: currentStage };
          reject(error);
        }, 20_000);
        pending.set(id, { resolve, reject, timer, method });
        ws.send(JSON.stringify({ id, method, params }));
      }));
    },
    on(method, listener) {
      const group = listeners.get(method) || new Set();
      group.add(listener);
      listeners.set(method, group);
    },
    close() { ws.close(); },
  };
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitForHttp(url, child) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw fail('server_exited_before_ready');
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return;
    } catch { /* Wait only on the temporary server readiness endpoint. */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw fail('server_ready_timeout');
}

async function waitForPage(profile, child) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw fail('chromium_exited_before_devtools');
    try {
      const port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/u)[0]);
      if (Number.isInteger(port) && port > 0) {
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const target = targets.find(item => item.type === 'page');
        if (target) return target;
      }
    } catch { /* Chromium has not published its temporary target yet. */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw fail('chromium_devtools_target_timeout');
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return child?.exitCode ?? null;
  if (process.platform === 'win32' && child.pid) {
    try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* Check final status below. */ }
  } else child.kill('SIGTERM');
  const deadline = Date.now() + 5000;
  while (child.exitCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  return child.exitCode;
}

function makeEnvironment(world, port) {
  const inherited = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT']) {
    if (process.env[key]) inherited[key] = process.env[key];
  }
  const directory = name => {
    const result = path.join(world, name);
    fs.mkdirSync(result, { recursive: true });
    return result;
  };
  const project = directory('project');
  fs.writeFileSync(path.join(project, 'fixture.txt'), 'Temporary IME fixture only.\n', { flag: 'wx' });
  const gitEnv = { ...inherited, GIT_CONFIG_GLOBAL: path.join(world, 'no-global-git-config'), GIT_CONFIG_NOSYSTEM: '1' };
  execFileSync('git', ['init', '-b', 'main'], { cwd: project, env: gitEnv, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: project, env: gitEnv, windowsHide: true, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=IME fixture', '-c', 'user.email=ime@example.invalid', 'commit', '-m', 'Temporary IME fixture'], {
    cwd: project, env: gitEnv, windowsHide: true, stdio: 'ignore',
  });
  const data = directory('data');
  fs.writeFileSync(path.join(data, 'projects.json'), JSON.stringify({ active: project, items: [
    { name: 'Temporary IME fixture', path: project },
  ] }), { flag: 'wx' });
  const agent = directory('agent');
  const pi = path.join(world, 'pi.cmd');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'global-motion-p2-pi.cjs'), path.join(world, 'pi.cjs'));
  fs.writeFileSync(pi, '@echo off\r\n"%MOTION_FIXTURE_NODE%" "%~dp0pi.cjs" %*\r\n', { flag: 'wx' });
  const temp = directory('temp');
  return {
    project,
    env: {
      ...inherited,
      PORT: String(port), PI_GUI_DATA: data, PI_GUI_RUNTIME_DIR: directory('runtime'), PI_CODING_AGENT_DIR: agent,
      PI_CWD: project, PI_BIN: pi, PI_GUI_OPEN: '0', PI_GUI_OFFLINE: '1', PI_OFFLINE: '1',
      HOME: directory('home'), USERPROFILE: process.env.USERPROFILE || directory('profile-home'),
      LOCALAPPDATA: directory('local'), APPDATA: directory('roaming'), TEMP: temp, TMP: temp,
      MOTION_FIXTURE_NODE: process.execPath,
      SYSTEM_PI_TRACE: path.join(world, 'pi-trace.jsonl'),
      GIT_CONFIG_GLOBAL: path.join(world, 'no-global-git-config'), GIT_CONFIG_NOSYSTEM: '1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost,::1',
      NODE_OPTIONS: `--require="${path.join(ROOT, 'tests', 'fixtures', 'system-settings-offline.cjs').replaceAll('\\', '/')}"`,
    },
  };
}

async function main() {
  assert.equal(process.platform, 'win32', 'this focused harness uses the Windows Pi shim');
  assert.ok(fs.statSync(CHROME, { throwIfNoEntry: false })?.isFile(), 'Chrome executable must exist');
  const tempRoot = fs.realpathSync(os.tmpdir());
  const world = fs.mkdtempSync(path.join(tempRoot, 'pi-global-motion-ime-'));
  const port = await freePort();
  const { project, env } = makeEnvironment(world, port);
  const serverLog = fs.openSync(path.join(world, 'server.log'), 'w');
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', serverLog, serverLog] });
  let chrome = null, cdp = null;
  try {
    const origin = `http://127.0.0.1:${port}`;
    currentStage = 'source-server-ready';
    await waitForHttp(origin + '/', server);
    const profile = path.join(world, 'chrome-profile');
    fs.mkdirSync(profile, { recursive: true });
    const chromeEnv = { ...env };
    if (process.env.USERPROFILE) chromeEnv.USERPROFILE = process.env.USERPROFILE;
    chrome = spawn(CHROME, [
      ...(!NATIVE_IME ? ['--headless=new'] : []), '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-sync',
      '--disable-component-update', '--disable-background-networking', '--disable-default-apps', '--disable-extensions',
      '--metrics-recording-only', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
      '--window-size=1320,820',
    ], { cwd: world, env: chromeEnv, windowsHide: !NATIVE_IME, stdio: ['ignore', 'ignore', 'ignore'] });
    currentStage = 'chromium-devtools-ready';
    const target = await waitForPage(profile, chrome);
    const protocolOrigin = new URL(target.webSocketDebuggerUrl);
    const protocol = await (await fetch(`http://127.0.0.1:${protocolOrigin.port}/json/protocol`)).json();
    const inputProtocol = protocol.domains.find(domain => domain.domain === 'Input');
    const imeProtocolCommands = inputProtocol.commands.filter(command => /insertText|ime/i.test(command.name))
      .map(command => ({ name: command.name, description: command.description }));
    cdp = connectCdp(target.webSocketDebuggerUrl);
    await cdp.opened;
    currentStage = 'enable-cdp-domains';
    const send = (method, params = {}) => cdp.send(method, params);
    const read = async expression => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw fail('renderer_evaluation_failed');
      return result.result?.value;
    };
    const waitFor = async (expression, timeoutMs = 20_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await read(`Boolean(${expression})`)) return true;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return false;
    };
    const waitForSearchRequests = async target => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (searchRequests >= target) return true;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return false;
    };
    // Negative debounce evidence needs an observation interval. Count real
    // requests throughout it; this never substitutes for a positive readiness
    // predicate or retries a failed interaction after an arbitrary sleep.
    const observeDebounceWindow = () => read(`new Promise(resolve=>{const end=performance.now()+440;function frame(){if(performance.now()>=end)return resolve();requestAnimationFrame(frame)}requestAnimationFrame(frame)})`);
    const click = async selector => {
      const point = await read(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});if(!n||n.disabled)return null;n.scrollIntoView({block:'center',inline:'nearest'});const r=n.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
      assert.ok(point, `missing click target ${selector}`);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    };
    const key = async (keyName, composing = false) => {
      const virtualKey = keyName === 'Escape' ? 27 : keyName === 'Enter' ? 13 : keyName === 'Tab' ? 9 : 0;
      const shared = { key: keyName, code: keyName, windowsVirtualKeyCode: virtualKey,
        ...(composing ? { isComposing: true, keyCode: 229 } : {}) };
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...shared });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...shared });
    };
    const openSearch = async () => {
      currentStage = 'navigate-to-production-app';
      await send('Page.navigate', { url: origin + '/' });
      currentStage = 'wait-for-production-app';
      assert.ok(await waitFor(`document.querySelector('#btnTopbarSearch')&&document.querySelector('#stream')&&document.querySelector('.project.active')&&document.querySelectorAll('.pj-sess[data-session-id]').length>=2&&document.querySelector('#stream .msg')`), 'app did not reach a loaded temporary session');
      currentStage = 'load-existing-session-through-product';
      const target = await read(`(()=>{const buttons=[...document.querySelectorAll('.pj-sess-primary')];const node=buttons.find(button=>{const row=button.closest('.pj-sess');return row?.dataset.sessionId&&row.getAttribute('aria-current')!=='true'});if(!node)return null;node.scrollIntoView({block:'center',inline:'nearest'});const r=node.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
      assert.ok(target, 'temporary native history session was not available');
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...target });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...target });
      assert.ok(await waitFor(`document.querySelector('#workspace')?.dataset.workspaceView==='runtime'&&document.querySelector('#runtimeView .plan-card .plan-head')?.getBoundingClientRect().height>0`), 'temporary history did not open in Runtime');
      currentStage = 'open-real-session-search';
      await click('#btnTopbarSearch');
      currentStage = 'wait-for-focused-search-input';
      assert.ok(await waitFor(`document.activeElement===document.querySelector('.pj-search-input')`), 'search input was not focused');
      currentStage = 'install-event-capture';
      return read(`(()=>{window.__imeEvents=[];const input=document.querySelector('.pj-search-input');for(const type of ['compositionstart','compositionupdate','compositionend','beforeinput','input','search','keydown','keyup'])input.addEventListener(type,event=>window.__imeEvents.push({type,trusted:event.isTrusted,composing:event.isComposing,key:event.key||null,keyCode:event.keyCode,inputType:event.inputType||null,data:event.data??null,value:input.value,selectionStart:input.selectionStart,connected:input.isConnected}),true);return true})()`);
    };
    const snapshot = label => read(`(()=>({label:${JSON.stringify(label)},activeIsSearch:document.activeElement===document.querySelector('.pj-search-input'),inputConnected:document.querySelector('.pj-search-input')?.isConnected??false,value:document.querySelector('.pj-search-input')?.value??null,selectionStart:document.querySelector('.pj-search-input')?.selectionStart??null,events:[...window.__imeEvents]}))()`);

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Input.enable').catch(() => {});
    await send('Network.enable');
    let searchRequests = 0;
    cdp.on('Network.requestWillBeSent', event => {
      try {
        const url = new URL(event.request?.url);
        if (url.origin === origin && url.pathname === '/api/sessions/search') searchRequests++;
      } catch { /* Keep only the endpoint count; do not retain a query string. */ }
    });
    await openSearch();
    if (NATIVE_IME) {
      await read("window.__nativeImeInput=document.querySelector('.pj-search-input');true");
      console.log('NATIVE_IME_READY ' + JSON.stringify({ world, chromePid: chrome.pid, title: await read('document.title') }));
      const deadline = Date.now() + 150_000;
      let refreshedDuringNativeComposition = false;
      while (Date.now() < deadline && !fs.existsSync(path.join(world, 'native-done'))) {
        if (!refreshedDuringNativeComposition && fs.existsSync(path.join(world, 'native-refresh'))) {
          await read("import('/session-search.js').then(module=>module.refreshSearch()).then(()=>true)");
          refreshedDuringNativeComposition = true;
        }
        const state = await snapshot('native-windows-ime');
        fs.writeFileSync(path.join(world, 'native-state.json'), JSON.stringify({ ...state, searchRequests, refreshedDuringNativeComposition }, null, 2));
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      const beforeRefresh = await snapshot('native-windows-ime-commit');
      const requestsAfterCommit = searchRequests;
      await read("import('/session-search.js').then(module=>module.refreshSearch()).then(()=>true)");
      await waitForSearchRequests(requestsAfterCommit + 1);
      const afterRefresh = await snapshot('native-windows-ime-post-refresh');
      const sameInput = await read("window.__nativeImeInput===document.querySelector('.pj-search-input')");
      const observedNativeIme = beforeRefresh.events.some(event => event.type === 'compositionstart')
        && beforeRefresh.events.some(event => event.type === 'compositionend');
      const report = { state: observedNativeIme ? 'observed' : 'unverified',
        stopReason: fs.existsSync(path.join(world, 'native-done'))
          ? fs.readFileSync(path.join(world, 'native-done'), 'utf8').trim() : 'native_input_timeout',
        engine: 'headed-Chrome-Windows-OS-IME', browserVersion: await send('Browser.getVersion'),
        world, profileUnderTemp: true, noSandbox: false, beforeRefresh, afterRefresh,
        requestsAfterCommit, requestsAfterRefresh: searchRequests, sameInput, refreshedDuringNativeComposition };
      const screen = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(world, 'native-ime.png'), Buffer.from(screen.data, 'base64'));
      fs.writeFileSync(path.join(world, 'native-ime-report.json'), JSON.stringify(report, null, 2) + '\n');
      console.log('NATIVE_IME_FINISHED ' + JSON.stringify({ state: report.state, world, sameInput, requestsAfterCommit, requestsAfterRefresh: searchRequests,
        value: beforeRefresh.value, caret: beforeRefresh.selectionStart,
        nativeCompositionEnd: beforeRefresh.events.filter(event => event.type === 'compositionend') }));
      if (!observedNativeIme) process.exitCode = 1;
      return;
    }
    const searchRequestsBeforeComposition = searchRequests;
    currentStage = 'ime-set-first-candidate';
    await send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    const afterFirstComposition = await snapshot('imeSetComposition("中")');
    currentStage = 'composing-escape';
    await key('Escape', true);
    const afterComposingEscape = await snapshot('trusted composing Escape');
    currentStage = 'refresh-during-composition';
    const refreshedDuringComposition = await read("import('/session-search.js').then(module=>module.refreshSearch()).then(()=>true)");
    const afterRefresh = await snapshot('refreshSearch while composition remains active');
    await observeDebounceWindow();
    const requestsDuringComposition = searchRequests - searchRequestsBeforeComposition;
    currentStage = 'ime-update-final-candidate';
    await send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
    const afterUpdate = await snapshot('imeSetComposition("中文")');
    const commitEventStart = afterUpdate.events.length;
    currentStage = 'input-insert-text';
    await read("window.__p2CommittedInput=document.querySelector('.pj-search-input');true");
    await send('Input.insertText', { text: '中文' });
    const afterInsertText = await snapshot('Input.insertText("中文")');
    const commitEvents = afterInsertText.events.slice(commitEventStart);
    const firstSearchLaunched = await waitForSearchRequests(searchRequestsBeforeComposition + 1);
    const initialSearchResults = await waitFor("document.querySelectorAll('.pj-sr[data-native-session-id]').length>=2");
    const requestsAfterCommit = searchRequests;
    const searchStateAfterCommit = await read("import('/session-search.js').then(module=>({query:module.currentQuery(),mode:module.searchViewMode()}))");
    currentStage = 'refresh-after-ime-commit';
    await read("import('/session-search.js').then(module=>module.refreshSearch()).then(()=>true)");
    const refreshedSearch = await waitForSearchRequests(searchRequestsBeforeComposition + 2);
    const afterRefreshCommitted = await snapshot('refreshSearch after committed input');
    const searchStateAfterRefresh = await read("import('/session-search.js').then(module=>({query:module.currentQuery(),mode:module.searchViewMode()}))");
    const committedInputPreserved = await read(`(()=>{const input=document.querySelector('.pj-search-input');return window.__p2CommittedInput===input&&document.activeElement===input&&input?.selectionStart===2})()`);

    await observeDebounceWindow();
    const requestsAfterExplicitRefresh = searchRequests;

    const protocolAlternatives = [];
    for (const [label, finish] of [
      ['imeCommitComposition', () => send('Input.imeCommitComposition', { text: '中文' })],
      ['imeCommitText', () => send('Input.imeCommitText', { text: '中文' })],
      ['empty-composition-cancel', () => send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })],
      ['Enter-key', () => key('Enter')],
      ['Tab-key', () => key('Tab')],
      ['char-event', () => send('Input.dispatchKeyEvent', { type: 'char', key: 'Unidentified', text: '中文' })],
    ]) {
      currentStage = 'protocol-finalization-' + label;
      await openSearch();
      await send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
      const before = await snapshot(label + '-before');
      let protocolError = null;
      try { await finish(); } catch (error) { protocolError = error.detail || { code: error.code || 'protocol_failed' }; }
      const after = await snapshot(label + '-after');
      protocolAlternatives.push({ label, value: after.value, focused: after.activeIsSearch,
        commitEvents: after.events.slice(before.events.length), protocolError });
    }

    const result = {
      browser: path.basename(CHROME),
      profileUnderTemp: fs.realpathSync(profile).toLowerCase().startsWith(tempRoot.toLowerCase() + path.sep.toLowerCase()),
      projectUnderTemp: fs.realpathSync(project).toLowerCase().startsWith(tempRoot.toLowerCase() + path.sep.toLowerCase()),
      sandboxFlags: { noSandbox: false },
      app: { title: await read('document.title'), searchPresent: await read("Boolean(document.querySelector('.pj-search-input'))") },
      browserVersion: await send('Browser.getVersion'),
      imeProtocolCommands,
      protocolAlternatives,
      stages: [afterFirstComposition, afterComposingEscape, afterRefresh, afterUpdate,
        { label: afterInsertText.label, activeIsSearch: afterInsertText.activeIsSearch,
          inputConnected: afterInsertText.inputConnected, value: afterInsertText.value,
          selectionStart: afterInsertText.selectionStart },
        { label: afterRefreshCommitted.label, activeIsSearch: afterRefreshCommitted.activeIsSearch,
          inputConnected: afterRefreshCommitted.inputConnected, value: afterRefreshCommitted.value,
          selectionStart: afterRefreshCommitted.selectionStart }],
      commitEvents,
      refreshSearchInvoked: refreshedDuringComposition,
      requestsDuringComposition,
      requestsAfterCommit: requestsAfterCommit - searchRequestsBeforeComposition,
      requestsAfterExplicitRefresh: requestsAfterExplicitRefresh - searchRequestsBeforeComposition,
      searchStateAfterCommit,
      searchStateAfterRefresh,
      firstSearchLaunched,
      initialSearchResults,
      refreshedSearch,
      committedInputPreserved,
      searchValueAfterInsertText: afterInsertText.value,
      compositionEndAfterInsertText: commitEvents.some(event => event.type === 'compositionend'),
      trustedCompositionEndAfterInsertText: commitEvents.some(event => event.type === 'compositionend' && event.trusted),
      trustedInputAfterInsertText: commitEvents.some(event => event.type === 'input' && event.trusted),
    };
    fs.writeFileSync(path.join(world, 'ime-report.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ ...result, evidenceDirectory: world }, null, 2));
    assert.equal(result.app.searchPresent, true);
    assert.equal(afterComposingEscape.inputConnected, true);
    assert.equal(afterComposingEscape.value, '中');
    assert.equal(afterComposingEscape.events.some(event => event.type === 'keydown'
      && event.key === 'Escape' && event.trusted && event.composing), true);
    assert.equal(afterRefresh.inputConnected, true);
    assert.equal(afterRefresh.value, '中');
    assert.equal(requestsDuringComposition, 0);
    assert.equal(afterInsertText.value, '中文');
    assert.equal(result.trustedInputAfterInsertText, true);
    assert.equal(result.compositionEndAfterInsertText, true);
    assert.equal(firstSearchLaunched, true);
    assert.equal(initialSearchResults, true);
    assert.equal(refreshedSearch, true);
    assert.equal(committedInputPreserved, true);
    assert.equal(requestsAfterExplicitRefresh - searchRequestsBeforeComposition, 2);
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch { /* Chromium may already have stopped. */ }
      cdp.close();
    }
    await stopChild(chrome);
    await stopChild(server);
    fs.closeSync(serverLog);
  }
}

main().catch(error => {
  console.error('IME trusted-input probe failed: ' + (/^[a-z][a-z0-9_]{0,80}$/u.test(error?.code || '') ? error.code : error?.message || 'probe_failed')
    + ' at ' + currentStage
    + (error?.detail ? ' ' + JSON.stringify(error.detail) : ''));
  process.exitCode = 1;
});
