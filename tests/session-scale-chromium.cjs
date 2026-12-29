// Optional real Chromium run. The product owns projects, session rows, search,
// Runtime store, menus and CSS. Fixture responses replace disk and Pi only.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { BROWSERS } = require('./fixtures/provider-auth-rebuild-cdp.cjs');

async function runInPage(count) {
  const sessions = await import('/sessions.js');
  const projects = await import('/projects.js');
  const state = await import('/runtime-state.js');
  const $ = selector => document.querySelector(selector);
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const wait = async (test, why) => {
    const end = performance.now() + 8000;
    while (!test()) {
      check(performance.now() < end, why);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  await wait(() => $('#pjSessionsBox .pj-sess'), 'initial harness');
  await document.fonts.ready;
  const items = ['Alpha', 'Beta', 'Gamma'].map(name => ({ path: 'C:/scale/' + name, name }));
  const active = items[0].path;
  const lists = items.map(() => []);
  const records = [];
  const backendInstance = 'scale';
  for (let i = 0; i < count; i++) {
    const p = i < count / 2 ? 0 : i < count * .75 ? 1 : 2;
    const group = lists[p];
    const updatedAt = 1735689600000 - i * 1000;
    const createdAt = new Date(updatedAt).toISOString();
    const title = (i % 2 ? 'Search results and version history for large workspaces ' : '会话列表与多项目并发更新回归 ') + i;
    const id = i.toString(16).padStart(16, '0');
    const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(i).padStart(12, '0');
    const archived = !p && group.length % 10 === 9;
    group.push({ id, sessionId, title, createdAt, updatedAt, archived, titleSource: 'fallback', titleRevision: 0,
      lastMessageAt: createdAt, messageCount: 12, pending: false, current: false, truncated: false });
    if (group.length <= 2) {
      const conversationId = 'c' + p + '-' + group.length;
      const workspace = { projectId: 'p' + p, repoId: 'repo' + p, workspaceId: 'main', workspaceEpoch: 'epoch' };
      const owner = { ...workspace, backendInstance, conversationId, runtimeId: 'rt-' + i, runtimeGeneration: 'one', sessionId };
      records.push({ kind: 'project', owner, nativeSessionId: sessionId, conversationId, title, createdAt, revision: 1,
        workspace: { ...workspace, cwd: items[p].path, root: items[p].path }, lifecycle: 'ready', activity: 'idle',
        attention: false, hasHistory: true, focused: false, stop: null, error: null, outcome: null });
    }
  }
  const original = window.fetch;
  const snapshot = { ok: true, backendInstance, items: records };
  window.fetch = async (input, options) => {
    const u = new URL(input.url || input, location.href);
    const i = items.findIndex(item => item.path === (u.searchParams.get('project') || active));
    if (u.pathname === '/api/projects') return Response.json({ ok: true, active, cwd: active, items });
    if (u.pathname === '/api/runtime-sessions' && (!options?.method || options.method === 'GET')) return Response.json(snapshot);
    if (i >= 0 && u.pathname === '/api/sessions') return Response.json({ ok: true, hasProject: true, sessions: lists[i] });
    if (i >= 0 && u.pathname === '/api/sessions/search') {
      const scope = u.searchParams.get('scope'), query = u.searchParams.get('q');
      const match = lists[i].find(s => s.archived === (scope === 'archived'));
      return Response.json({ ok: true, scope, query, results: [{ ...match, matchCount: 1,
        matches: [{ type: 'user', index: 0, userIndex: 0, snippet: 'Fixture ' + query }] }] });
    }
    return original(input, options);
  };
  projects.setConversationProject(items[0]);
  await projects.loadProjects();
  check(state.seedRuntimeSnapshot(structuredClone(snapshot)), 'seed rejected');
  sessions.setSessionOpenHandler(s => { sessions.setSelectedSession(s.conversationId); return true; });
  await wait(() => $('[data-conversation-id="c0-1"] .pj-sess-primary'), 'primary');
  const area = $('#pjSessionsBox .pj-sess-list');
  const projectList = $('#projects');
  const flush = () => projectList.getBoundingClientRect().height;
  const elapsed = start => { flush(); return +(performance.now() - start).toFixed(2); };
  const rows = () => projectList.querySelectorAll('.pj-sess');
  const metrics = { count, switchMs: [], refreshMs: [], burstMs: [] };
  const start = performance.now();
  for (const trigger of projectList.querySelectorAll('.project:not(.active) .pj-select')) trigger.click();
  area.querySelector('.pj-sess-more:not(.pj-sess-arch-toggle)').click();
  await wait(() => rows().length === count * .95, 'expand all live ' + rows().length);
  metrics.expandMs = elapsed(start);
  const archStart = performance.now();
  area.querySelector('.pj-sess-arch-toggle').click();
  metrics.archiveMs = elapsed(archStart);
  check(rows().length === count, 'missing rows');
  check(new Set([...rows()].map(row => row.dataset.sessionId)).size === count, 'duplicate rows');
  await new Promise(resolve => setTimeout(resolve, 500));
  const a = area.querySelector('[data-conversation-id="c0-1"] .pj-sess-primary');
  const b = area.querySelector('[data-conversation-id="c0-2"] .pj-sess-primary');
  a.click(); a.focus();
  flush();
  for (let i = 0; i < 7; i++) {
    const button = i % 2 ? a : b;
    const switchStart = performance.now();
    button.click();
    metrics.switchMs.push(elapsed(switchStart));
    check(area.querySelector('[aria-current="true"] .pj-sess-primary') === button, 'wrong selection');
    const refreshStart = performance.now();
    state.refreshRuntimeViews();
    metrics.refreshMs.push(elapsed(refreshStart));
  }
  const observer = new MutationObserver(() => {});
  observer.observe(projectList, { childList: true, attributes: true, subtree: true, characterData: true });
  state.refreshRuntimeViews();
  const writes = observer.takeRecords();
  observer.disconnect();
  metrics.unchangedRowWrites = writes.filter(r => r.target.closest?.('.pj-sess')).length;
  const transition = (item, activity) => {
    item.revision++;
    item.activity = activity;
    const ok = state.observeRuntimeFrame({ type: 'runtime_state', owner: item.owner, item: structuredClone(item) });
    check(ok, 'rejected runtime_state');
  };
  for (let i = 0; i < 5; i++) {
    const burstStart = performance.now();
    for (const index of [0, 2, 4]) transition(records[index], i % 2 ? 'idle' : 'running');
    metrics.burstMs.push(elapsed(burstStart));
    check(projectList.querySelectorAll('.session-orbit').length === (i % 2 ? 0 : 3), 'wrong orbit count');
    check(document.activeElement === a, 'focus lost');
  }
  $('#navSearch').click();
  const input = $('.pj-search-input');
  await wait(() => document.activeElement === input, 'search focus');
  const enter = value => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
  const searchStart = performance.now();
  enter('needle');
  await wait(() => $('.pj-sr-hit'), 'search results');
  metrics.searchMs = elapsed(searchStart);
  $('.pj-search-scope[data-scope="archived"]').click();
  await wait(() => $('.pj-sr.archived .pj-sr-hit'), 'archived search result');
  transition(records[0], 'idle');
  transition(records[1], 'running');
  const restoreStart = performance.now();
  enter('');
  metrics.restoreMs = elapsed(restoreStart);
  const animated = area.getAnimations({ subtree: true }).filter(a => a.effect.target.matches('.pj-sess'));
  metrics.restoreAnimations = animated.length;
  const visible = [...area.querySelectorAll('.pj-sess')].filter(row => {
    const rect = row.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < innerHeight;
  });
  metrics.visibleRows = visible.length;
  metrics.visibleAnimated = visible.filter(row => animated.some(a => a.effect.target === row)).length;
  check(rows().length === count && a.isConnected && b.isConnected, 'restore rows');
  check(!a.querySelector('.session-orbit') && b.querySelector('.session-orbit'), 'stale restore');
  check(b.closest('.pj-sess').getAttribute('aria-current') === 'true', 'stale selection');
  $('#navSearch').click();
  check(rows().length === count && document.activeElement === $('#navSearch'), 'search trigger focus');
  return metrics;
}

async function main() {
  const root = testTemp('pi-scale-ui-', { evidence: true });
  const out = path.join(root, 'evidence');
  fs.mkdirSync(out);
  console.log(root);
  const executable = [process.env.CHROME_PATH, ...BROWSERS].find(file => file && fs.existsSync(file));
  assert.ok(executable, 'Chromium required');
  const harness = spawn(process.execPath, [path.join(__dirname, 'visual-harness.cjs')], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HARNESS_PORT: '0', VISUAL_PUBLIC_ROOT: path.join(__dirname, '../public'),
      VISUAL_UPLOAD_DIR: path.join(root, 'uploads'), MCP_MARKET_PROXY: '0' },
  });
  let chrome, ws, send;
  const wait = async (fn, why) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) { const result = await fn(); if (result) return result; await sleep(60); }
    throw Error('Timeout ' + why);
  };
  try {
    let stdout = '';
    harness.stdout.on('data', data => { stdout += data; });
    const url = await wait(() => stdout.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0], 'harness');
    const profile = path.join(root, 'profile');
    chrome = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-sync',
      '--disable-background-networking', '--disable-default-apps', '--disable-component-update', '--disable-gpu',
      '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile, 'about:blank'],
    { windowsHide: true, stdio: 'ignore' });
    const portFile = path.join(profile, 'DevToolsActivePort');
    const port = await wait(() => fs.existsSync(portFile) && Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]), 'CDP');
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    ws = new WebSocket(targets.find(entry => entry.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let next = 0;
    const pending = new Map();
    const baseline = process.argv.includes('--baseline')
      ? execFileSync('git', ['show', '98411ab6:public/sessions.js'], { cwd: path.join(__dirname, '..'), windowsHide: true }) : null;
    ws.onmessage = e => {
      const response = JSON.parse(e.data);
      if (response.method === 'Fetch.requestPaused') void send('Fetch.fulfillRequest', {
        requestId: response.params.requestId, responseCode: 200, body: baseline.toString('base64'),
        responseHeaders: [{ name: 'Content-Type', value: 'application/javascript; charset=utf-8' }],
      });
      if (response.method === 'Runtime.exceptionThrown') console.error(response.params.exceptionDetails.exception?.description);
      if (response.method === 'Network.responseReceived' && response.params.response.status >= 400
        && response.params.type === 'Script') console.error('Module failed', new URL(response.params.response.url).pathname);
      if (response.method === 'Network.loadingFailed' && response.params.type === 'Script') console.error(response.params.errorText);
      pending.get(response.id)?.(response);
      pending.delete(response.id);
    };
    send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 60000);
      pending.set(id, message => {
        clearTimeout(timer);
        if (message.error) reject(Error(message.error.message));
        else resolve(message.result);
      });
      ws.send(JSON.stringify({ method, id, params }));
    });
    const evaluate = async expression => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const viewport = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    const report = { browser: (await send('Browser.getVersion')).product, node: process.version,
      source: createHash('sha256').update(baseline || fs.readFileSync(path.join(__dirname, '../public/sessions.js'))).digest('hex'),
      samples: [], views: [] };
    const save = () => fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
    for (const domain of ['Network', 'Page', 'Runtime']) await send(domain + '.enable');
    if (baseline) await send('Fetch.enable', { patterns: [{ urlPattern: url + 'sessions.js' }] });
    await viewport(1320, 820);
    for (const count of [100, 500, 2000]) {
      await send('Page.navigate', { url: url + '?scale=' + count });
      await wait(() => evaluate('location.search === "?scale=' + count + '" && document.readyState==="complete"'), 'app');
      await sleep(600);
      const sample = await evaluate('(' + runInPage.toString() + ')(' + count + ')');
      if (!baseline) {
        assert.equal(sample.unchangedRowWrites, 0);
        assert.ok(sample.visibleRows > 0 && sample.visibleAnimated === sample.visibleRows, 'visible restore motion');
        assert.ok(sample.restoreAnimations <= sample.visibleRows + 4, 'offscreen restore animations');
      }
      report.samples.push(sample);
      console.log(sample);
      save();
    }
    const key = async (key, code, windowsVirtualKeyCode) => {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode,
        ...(key === 'Enter' && type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}) });
    };
    const primary = '#pjSessionsBox .pj-sess-primary';
    for (const [width, height] of [[1320, 820], [700, 600]]) for (const theme of ['dark', 'light']) {
      await viewport(width, height);
      await evaluate('document.documentElement.dataset.theme="' + theme + '";document.querySelector("' + primary + '").focus()');
      await sleep(450);
      await key('Tab', 'Tab', 9);
      assert.ok(await evaluate('document.activeElement.matches(".pj-sess-menu-trigger:focus-visible")'), 'Tab to menu');
      await key('Enter', 'Enter', 13);
      await wait(() => evaluate('!!document.querySelector(".pj-sess-menu-trigger[aria-expanded=true]")'), 'menu opened');
      await sleep(200);
      const name = theme + '-' + width;
      const view = await evaluate('(() => {const box = document.querySelector("[role=menu]:not([hidden])").getBoundingClientRect();return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,theme:document.documentElement.dataset.theme,overflow:document.documentElement.scrollWidth-innerWidth,menu:[box.left,box.top,box.right,box.bottom]}})()');
      assert.equal(view.overflow, 0);
      assert.ok(view.menu[0] >= 0 && view.menu[1] >= 0 && view.menu[2] <= width && view.menu[3] <= height);
      const shot = async suffix => fs.writeFileSync(path.join(out, name + suffix + '.png'),
        Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      await shot('-menu');
      await key('Escape', 'Escape', 27);
      await sleep(180);
      assert.ok(await evaluate('document.activeElement.matches(".pj-sess-menu-trigger:focus-visible")'), 'menu focus restored');
      await shot('-focus');
      const target = await evaluate('(() => {const r = document.querySelector("' + primary + '").getBoundingClientRect();return {x:r.x+20,y:r.y+r.height/2}})()');
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...target, button: 'left', clickCount: 1 });
      }
      assert.ok(await evaluate('document.querySelector("' + primary + '").closest(".pj-sess").matches("[aria-current=true]")'), 'pointer selection');
      report.views.push(view);
      save();
    }
  } finally {
    if (send && ws.readyState === 1) await send('Browser.close').catch(() => {});
    ws?.close();
    if (chrome && chrome.exitCode === null) await Promise.race([new Promise(r => chrome.once('exit', r)), sleep(2500)]);
    if (chrome?.exitCode === null) chrome.kill();
    harness.kill();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
