/* Production-page interaction only. Dependencies are injectable for offline
 * fault tests; ownership includes the browser even when CDP never connects. */
'use strict';
const fs = require('node:fs'), path = require('node:path');
const { spawn } = require('node:child_process');
const { createTracker, windowsSnapshot, stopObserved, waitForExit } = require('./native-subagent-live-process.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
module.exports = async function openBrowser({ world, url }, dependencies = {}) {
  const spawnBrowser = dependencies.spawn || spawn, sleep = dependencies.sleep || delay;
  const snapshot = dependencies.snapshot || windowsSnapshot, fetchPage = dependencies.fetch || fetch;
  const Socket = dependencies.WebSocket || WebSocket;
  const executable = dependencies.executable || [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(file => file && fs.existsSync(file));
  if (!executable) throw Error('offline_chromium_unavailable');
  const profile = path.join(world, 'browser'); fs.mkdirSync(profile);
  const child = spawnBrowser(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-component-update', '--disable-background-networking', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let socket, sequence = 0, spawnError = false, didExit = false, closing;
  // Install synchronously, before any await. ENOENT is an event, not an exit.
  child.on('error', () => { spawnError = true; });
  child.on('exit', () => { didExit = true; });
  const tracker = createTracker({ pid: child.pid, marker: '--user-data-dir=' + profile, snapshot });
  const pending = new Map();
  function rejectPending() {
    for (const [id, callback] of pending) { pending.delete(id); callback.reject(Error('browser_connection_closed')); }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (socket?.readyState !== 1) return reject(Error('browser_not_connected'));
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('browser_command_timeout')); }, 15000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    try { socket.send(JSON.stringify({ id, method, params })); }
    catch { const callback = pending.get(id); pending.delete(id); callback.reject(Error('browser_connection_closed')); }
  });
  const close = () => closing ||= (async () => {
    let identityUnknown = false;
    try { tracker.capture(); } catch { identityUnknown = true; }
    const observed = tracker.observed; // capture BEFORE Browser.close / termination
    if (socket?.readyState === 1) {
      let timer;
      try { await Promise.race([send('Browser.close'), new Promise(resolve => { timer = setTimeout(resolve, 2000); })]); }
      catch { /* Connection loss is normal during Browser.close; identity decides. */ }
      finally { clearTimeout(timer); }
    }
    rejectPending();
    try { socket?.close(); } catch { /* Still verify the owned process below. */ }
    if (spawnError && !child.pid) return true; // executable never started
    if (!observed.length || identityUnknown) {
      // Do not PID-kill an unproven process. Still reap identities captured on
      // earlier iterations; unknown remains a failed cleanup qualification.
      if (observed.length) await stopObserved(observed, { snapshot, sleep, ...(dependencies.terminate ? { terminate: dependencies.terminate } : {}), timeoutMs: dependencies.exitTimeoutMs ?? 4000 });
      return false;
    }
    let verdict = await waitForExit(observed, { snapshot, sleep, timeoutMs: dependencies.exitTimeoutMs ?? 4000 });
    if (!verdict.confirmed) verdict = await stopObserved(observed, { snapshot, sleep, ...(dependencies.terminate ? { terminate: dependencies.terminate } : {}), timeoutMs: dependencies.exitTimeoutMs ?? 4000 });
    return verdict.confirmed && tracker.verify().confirmed;
  })();
  try {
    if (!child.pid) await new Promise((resolve, reject) => {
      const finish = error => { clearTimeout(timer); child.removeListener('spawn', spawned); child.removeListener('error', failed); error ? reject(error) : resolve(); };
      const spawned = () => finish(), failed = () => finish(Error('browser_spawn_failed'));
      const timer = setTimeout(() => finish(Error('browser_spawn_unknown')), 5000);
      child.once('spawn', spawned); child.once('error', failed);
    });
    let target;
    for (let i = 0; i < (dependencies.readyAttempts ?? 150) && !target; i++) {
      if (spawnError) throw Error('browser_spawn_failed');
      if (didExit || child.exitCode !== null) throw Error('browser_exited');
      tracker.capture();
      try {
        const port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
        if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw Error('invalid_cdp_port');
        target = (await (await fetchPage('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) })).json()).find(item => item.type === 'page');
      } catch { await sleep(100); }
    }
    if (spawnError) throw Error('browser_spawn_failed');
    if (!target) throw Error('browser_not_ready');
    const endpoint = new URL(target.webSocketDebuggerUrl);
    if (endpoint.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(endpoint.hostname)) throw Error('browser_endpoint_invalid');
    socket = new Socket(endpoint.href);
    socket.onclose = rejectPending;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('browser_connection_failed')), 5000);
      socket.onopen = () => { clearTimeout(timer); resolve(); };
      socket.onerror = () => { clearTimeout(timer); reject(Error('browser_connection_failed')); };
    });
    socket.onerror = rejectPending;
    socket.onmessage = event => {
      let message;
      try { message = JSON.parse(event.data); } catch { rejectPending(); return; }
      const callback = pending.get(message.id);
      if (!callback) return;
      pending.delete(message.id);
      message.error ? callback.reject(Error('browser_protocol_error')) : callback.resolve(message.result);
    };
    const js = async expression => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error('browser_expression_failed');
      return result.result?.value;
    };
    const waitFor = async expression => { for (let i = 0; i < 150; i++) { if (await js(expression)) return; await sleep(100); } throw Error('browser_condition_timeout'); };
    const screenshot = async name => {
      if (!/^[a-z0-9-]+$/i.test(name)) throw Error('browser_screenshot_name_invalid');
      const result = await send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(world, 'evidence', name + '.png'); fs.writeFileSync(file, Buffer.from(result.data, 'base64')); return file;
    };
    const click = async selector => {
      const point = await js(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.scrollIntoView({block:'center'});const r=n.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
    };
    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 820, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url }); await waitFor('document.readyState === "complete"');
    return { send, js, waitFor, screenshot, click, close };
  } catch (error) { error.browserCleanupConfirmed = await close(); throw error; }
};
