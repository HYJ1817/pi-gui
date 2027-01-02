/* Small Chromium-only CDP driver. Never imports/launches Electron and never
 * retries without sandbox. Profiles and screenshots belong to one TEMP world.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { until, SECRET } = require('./provider-auth-rebuild-world.cjs');
const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
];
const codeError = code => Object.assign(Error(code), { code });
const boundaryScript = String.raw`(() => {
  const opens = [], copies = [];
  Object.defineProperty(window, '__providerAuthRebuildBoundary', { value: { opens, copies } });
  function intercept(value, source) {
    let allowed = false;
    try { const url = new URL(value, location.href);
      allowed = url.protocol === 'https:' && url.hostname === '127.0.0.1' && url.port === '33441'
        && url.pathname.startsWith('/provider-auth-rebuild-fixture/');
    } catch {}
    // Store structural evidence, never a URL, query string or untrusted hostname.
    opens.push({ source, allowed, hostKind: allowed ? 'fixture-loopback' : 'other' });
    return null;
  }
  document.addEventListener('click', event => {
    const link = event.target?.closest?.('a[target="_blank"]');
    if (!link) return;
    event.preventDefault();
    intercept(link.href, link.closest('.pm-oauth-url') ? 'manual' : 'automatic');
  }, true);
  window.open = value => intercept(value, 'window-open');
  // Do not overwrite the person's system clipboard. This is a declared browser
  // boundary double, not an Electron/private credential bridge.
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async value => { copies.push({ type: typeof value, length: String(value).length }); },
  } });
})();`;

// Passive, closed-schema event evidence. Never records typed text, DOM/payloads,
// URLs, key characters outside the navigation allowlist, or authentication data.
const inputEvidenceScript = String.raw`(() => {
  const events = [], records = new WeakMap(), limit = 2000;
  const evidence = { events, dropped: 0 };
  Object.defineProperty(window, '__providerAuthRebuildInputEvidence', { value: evidence });
  const keys = ['Enter', ' ', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
  for (const type of ['keydown', 'keypress', 'keyup', 'submit', 'click', 'input']) {
    document.addEventListener(type, event => {
      const target = event.target;
      const form = target?.matches?.('form.pm-oauth-answer') ? target : target?.form;
      const answer = form?.matches?.('.pm-oauth-answer') ? form : target?.closest?.('.pm-oauth-answer');
      const tile = target?.closest?.('.pm-service-tile');
      if (!answer && !tile) return;
      if (type.startsWith('key') && !keys.includes(event.key)) return;
      if (events.length >= limit) { evidence.dropped++; return; }
      const input = answer?.querySelector('input');
      const record = { type, atMs: Math.round(performance.now() * 1000) / 1000,
        key: keys.includes(event.key) ? (event.key === ' ' ? 'Space' : event.key) : null,
        isTrusted: event.isTrusted, defaultPrevented: event.defaultPrevented,
        defaultPreventedAtDocumentBubble: null,
        targetTag: ['INPUT', 'BUTTON', 'FORM', 'SPAN'].includes(target?.tagName) ? target.tagName : 'other',
        scope: answer ? 'oauth-answer' : 'service-tile',
        formAssociated: Boolean(form), formConnected: Boolean(form?.isConnected),
        inputNonempty: input ? Boolean(input.value.trim()) : null,
        submitDisabled: answer ? Boolean(answer.querySelector('button[type="submit"]')?.disabled) : null };
      events.push(record); records.set(event, record);
    }, true);
    document.addEventListener(type, event => {
      const record = records.get(event);
      if (record) record.defaultPreventedAtDocumentBubble = event.defaultPrevented;
    });
  }
})();`;

const flowEvidence = flow => flow && typeof flow === 'object' ? {
  id: typeof flow.id === 'string' && /^[a-f0-9-]{1,64}$/u.test(flow.id) ? flow.id : null,
  providerId: typeof flow.providerId === 'string' && /^[a-z0-9-]{1,200}$/u.test(flow.providerId) ? flow.providerId : null,
  operation: ['login', 'logout'].includes(flow.operation) ? flow.operation : null,
  state: ['starting', 'waiting-browser', 'waiting-device-code', 'waiting-input', 'verifying', 'success', 'failed', 'cancelled'].includes(flow.state) ? flow.state : null,
  generation: Number.isSafeInteger(flow.generation) ? flow.generation : null,
  revision: Number.isSafeInteger(flow.revision) ? flow.revision : null,
} : null;

async function connect(url) {
  const ws = new WebSocket(url), pending = new Map(), listeners = new Map();
  let nextId = 0;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(codeError('cdp_connect_timeout')); }, 20_000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(codeError('cdp_connect_failed')); };
  });
  function rejectPending() {
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(codeError('cdp_closed')); }
    pending.clear();
  }
  ws.onclose = rejectPending;
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    const item = pending.get(message.id);
    if (item) {
      pending.delete(message.id); clearTimeout(item.timer);
      if (message.error) item.reject(codeError('cdp_command_failed'));
      else item.resolve(message.result);
    } else for (const listener of listeners.get(message.method) || []) {
      Promise.resolve().then(() => listener(message.params)).catch(() => {});
    }
  };
  return {
    send(method, params = {}) { return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(codeError('cdp_timeout')); }, 20_000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    }); },
    on(method, listener) { const set = listeners.get(method) || new Set(); set.add(listener); listeners.set(method, set); },
    close() { rejectPending(); ws.close(); },
  };
}

async function launchChromium(host) {
  const candidates = process.env.PROVIDER_AUTH_CHROMIUM ? [process.env.PROVIDER_AUTH_CHROMIUM] : BROWSERS;
  const executable = candidates.find(file => fs.existsSync(file));
  if (!executable) throw codeError('chromium_unavailable');
  const chrome = spawn(executable, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-sync', '--disable-component-update', '--disable-background-networking',
    '--disable-default-apps', '--disable-extensions', '--metrics-recording-only',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${host.profile}`, '--window-size=1320,820', 'about:blank',
  ], { cwd: host.world, env: host.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const diagnostics = { stdoutBytes: 0, stderrBytes: 0, exit: null, spawnCode: null, forcedTermination: false };
  chrome.stdout.on('data', chunk => { diagnostics.stdoutBytes += chunk.length; });
  chrome.stderr.on('data', chunk => { diagnostics.stderrBytes += chunk.length; });
  chrome.once('error', error => { diagnostics.spawnCode = error.code || 'spawn_failed'; });
  chrome.once('exit', (code, signal) => { diagnostics.exit = { code, signal }; });
  let cdp = null;
  const requestGates = new Map();
  async function close() {
    for (const gate of requestGates.values()) gate.release();
    if (cdp && !diagnostics.exit) await cdp.send('Browser.close').catch(() => {});
    if (!diagnostics.exit && !diagnostics.spawnCode) {
      try { await until(() => diagnostics.exit, 'Chromium owned process exit', 10_000); }
      catch {
        diagnostics.forcedTermination = true; chrome.kill();
        await until(() => diagnostics.exit, 'terminated owned Chromium process exit', 10_000)
          .catch(() => { diagnostics.cleanupUnconfirmed = true; });
      }
    }
    cdp?.close();
    return diagnostics;
  }
  try {
    let page = null, port = null;
    await until(async () => {
      if (diagnostics.exit || diagnostics.spawnCode) throw codeError('chromium_launch_failed');
      try {
        port = Number(fs.readFileSync(path.join(host.profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/u)[0]);
        if (!Number.isInteger(port) || port < 1) return false;
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        page = targets.find(target => target.type === 'page');
        return Boolean(page);
      } catch { return false; }
    }, 'Chromium loopback CDP target', 30_000);
    cdp = await connect(page.webSocketDebuggerUrl);
    const blocked = [], consoleStructure = [], responseStructure = [];
    const responseRequests = new Map(), scans = new Set();
    const authRequests = [], authRequestIds = new Map();
    const elapsedMs = () => Math.round(performance.now() * 1000) / 1000;
    cdp.on('Network.requestWillBeSent', event => {
      const url = new URL(event.request.url);
      if (url.origin !== host.baseUrl || !['/api/provider-auth', '/api/provider-auth/login', '/api/provider-auth/logout',
        '/api/provider-auth/respond', '/api/provider-auth/cancel', '/api/provider-auth/sync'].includes(url.pathname)
        || !['GET', 'POST'].includes(event.request.method)) return;
      const record = { route: url.pathname, method: event.request.method, requestAtMs: elapsedMs(),
        status: null, completedAtMs: null, outcome: 'pending', reply: null };
      authRequests.push(record); authRequestIds.set(event.requestId, record);
    });
    cdp.on('Runtime.consoleAPICalled', event => consoleStructure.push({ type: event.type,
      argumentTypes: event.args.map(arg => arg.type), hasSentinel: JSON.stringify(event).includes(SECRET) }));
    cdp.on('Runtime.exceptionThrown', event => consoleStructure.push({ type: 'exception', hasSentinel: JSON.stringify(event).includes(SECRET) }));
    cdp.on('Network.responseReceived', event => {
      const url = new URL(event.response.url);
      if (url.origin !== host.baseUrl || !/^\/api\/(?:provider-auth|provider-management|providers)(?:\/|$)/u.test(url.pathname)) return;
      responseRequests.set(event.requestId, { route: url.pathname, status: event.response.status });
      const auth = authRequestIds.get(event.requestId);
      if (auth) { auth.status = event.response.status; auth.responseAtMs = elapsedMs(); }
    });
    cdp.on('Network.loadingFinished', event => {
      const record = responseRequests.get(event.requestId);
      if (!record) return;
      responseRequests.delete(event.requestId);
      const auth = authRequestIds.get(event.requestId);
      if (auth) { auth.completedAtMs = elapsedMs(); auth.outcome = 'complete'; }
      const scan = (async () => {
        try {
          const body = await cdp.send('Network.getResponseBody', { requestId: event.requestId });
          const text = body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body;
          let reply = {};
          try {
            const value = JSON.parse(text);
            const allowedSyncStates = ['idle', 'pending', 'syncing', 'applied', 'error', 'unknown'];
            reply = { ok: value?.ok === true, saved: value?.saved === true,
              readbackFresh: typeof value?.readbackFresh === 'boolean' ? value.readbackFresh : null,
              authReadbackFresh: typeof value?.auth?.readbackFresh === 'boolean' ? value.auth.readbackFresh : null,
              syncState: allowedSyncStates.includes(value?.sync?.state) ? value.sync.state : null };
            const auth = authRequestIds.get(event.requestId);
            if (auth) auth.reply = { ok: value?.ok === true,
              readbackFresh: typeof value?.readbackFresh === 'boolean' ? value.readbackFresh : null,
              flow: flowEvidence(value?.flow), targetStored: typeof value?.providers?.find(item => item.providerId === value?.flow?.providerId)?.credentialStored === 'boolean'
                ? value.providers.find(item => item.providerId === value.flow.providerId).credentialStored : null };
          } catch { /* A non-JSON response is not silently labelled a successful reply. */ }
          responseStructure.push({ ...record, scanned: true, bytes: Buffer.byteLength(text), hasSentinel: text.includes(SECRET), reply });
        } catch { responseStructure.push({ ...record, scanned: false, code: 'response_body_unavailable' }); }
      })();
      scans.add(scan); scan.then(() => scans.delete(scan), () => scans.delete(scan));
    });
    cdp.on('Network.loadingFailed', event => {
      const record = responseRequests.get(event.requestId);
      if (!record) return;
      responseRequests.delete(event.requestId);
      const auth = authRequestIds.get(event.requestId);
      if (auth) { auth.completedAtMs = elapsedMs(); auth.outcome = 'failed'; }
      responseStructure.push({ ...record, scanned: false, code: 'response_not_completed' });
    });
    cdp.on('Fetch.requestPaused', async event => {
      const url = new URL(event.request.url);
      if (url.origin === host.baseUrl || ['data:', 'blob:', 'about:'].includes(url.protocol)) {
        const gate = url.origin === host.baseUrl && requestGates.get(url.pathname);
        if (gate) { gate.entered = true; await gate.promise; }
        await cdp.send('Fetch.continueRequest', { requestId: event.requestId });
      } else {
        blocked.push({ protocol: url.protocol, hostKind: ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? 'other-loopback' : 'nonloopback', resourceType: event.resourceType });
        await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' });
      }
    });
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: boundaryScript });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: inputEvidenceScript });
    const evaluate = async expression => {
      const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw codeError('renderer_evaluation_failed');
      return result.result?.value;
    };
    async function point(selector) {
      const position = await evaluate(`(() => { const n = document.querySelector(${JSON.stringify(selector)});
        if (!n || n.disabled || n.getAttribute('aria-disabled') === 'true') return null;
        n.scrollIntoView({ block: '${host.scrollBlock === 'nearest' ? 'nearest' : 'center'}' }); const r = n.getBoundingClientRect();
        return r.width && r.height ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
      if (!position) throw codeError('pointer_target_unavailable');
      return position;
    }
    async function hover(selector) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await point(selector) }); }
    async function press(selector) {
      const position = await point(selector);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...position });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...position });
      return position;
    }
    async function release(position) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...position }); }
    async function click(selector) { await release(await press(selector)); }
    async function fill(selector, text) {
      await click(selector);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
      await cdp.send('Input.insertText', { text });
    }
    async function key(key, shift = false) {
      const codes = { Tab: 9, Escape: 27, Enter: 13, Space: 32, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35 };
      if (!Object.hasOwn(codes, key)) throw codeError('unsupported_fixture_key');
      const params = { key: key === 'Space' ? ' ' : key, code: key, windowsVirtualKeyCode: codes[key], modifiers: shift ? 8 : 0 };
      // CDP does not infer the character from virtualKeyCode. Without text,
      // Enter delivers keydown/up but no native keypress/implicit form submit.
      const text = key === 'Enter' ? '\r' : key === 'Space' ? ' ' : '';
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...params,
        ...(text ? { text, unmodifiedText: text } : {}) });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
    }
    return { executable, port, cdp, evaluate, click, hover, press, release, fill, key, close, diagnostics, blocked, consoleStructure, responseStructure, authRequests,
      holdRequest(route) {
        if (!/^\/api\/provider-(?:auth|management)\//u.test(route) || requestGates.has(route)) throw codeError('invalid_request_gate');
        let resolve;
        const promise = new Promise(done => { resolve = done; });
        const gate = { entered: false, promise, release() { requestGates.delete(route); resolve(); } };
        requestGates.set(route, gate);
        return { wait: () => until(() => gate.entered, 'production API request gate', 15_000), release: gate.release };
      },
      async drainNetwork() {
        await until(async () => { await Promise.allSettled([...scans]); return responseRequests.size === 0 && scans.size === 0; }, 'provider response scans', 15_000);
      },
      async wait(expression, label) {
        try { await until(() => evaluate(expression).catch(() => false), label, 15_000); }
        catch (error) { error.waitLabel = label; throw error; }
      },
      async screenshot(file) {
        if (!file.startsWith(host.world + path.sep) || path.extname(file) !== '.png') throw codeError('invalid_screenshot_target');
        if (await evaluate(`document.documentElement.outerHTML.includes(${JSON.stringify(SECRET)})`)) throw codeError('private_sentinel_in_renderer');
        const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        fs.writeFileSync(file, Buffer.from(result.data, 'base64'), { flag: 'wx' });
      },
    };
  } catch (error) {
    await close();
    const safe = codeError(/^[a-z][a-z0-9_]{0,79}$/u.test(error?.code || '') ? error.code : 'chromium_launch_or_cdp_unavailable');
    safe.diagnostics = diagnostics;
    throw safe;
  }
}
module.exports = { BROWSERS, boundaryScript, inputEvidenceScript, launchChromium };
