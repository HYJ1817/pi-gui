'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { build } = require('./build.cjs');
const { interactions } = require('./verify-interactions.cjs');
const { visuals } = require('./verify-visual.cjs');
const { review } = require('./verify-review.cjs');
const { launchChromium } = require('../../tests/fixtures/provider-auth-rebuild-cdp.cjs');
const { testTemp } = require('../../tests/fixtures/test-temp.cjs');
const world = testTemp('pi-agent-preview-', { evidence: true });
const out = path.join(world, 'evidence');
console.log(out);
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sources = [...fs.readdirSync(__dirname).filter(file => /\.(?:c?js|css)$/.test(file)), '../../public/agent-model-list.js'];
const files = Object.fromEntries(sources.map(file => [file, digest(path.join(__dirname, file))]));
const pageHash = digest(build(out));
const results = {
  head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim(),
  files, pageHash, platform: [os.platform(), os.release(), os.arch()], node: process.version,
  command: 'node prototype/chat-agents/verify.cjs', fixture: 'offline synthetic chats, local fonts, temporary Chrome profile',
  shots: [], checks: [], errors: [], frames: [], focus: [], contrast: [], layout: [], apiRequests: 0,
};
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api/')) results.apiRequests++;
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (pathname === '/' || /^\/fonts\/(?:allo|misans|openmono(?:\/nerd)?)\/[\w-]+\.woff2$/.test(pathname)) {
    const file = path.join(out, pathname === '/' ? 'index.html' : pathname);
    if (fs.existsSync(file)) {
      res.writeHead(200, { 'Content-Type': req.url === '/' ? 'text/html; charset=utf-8' : 'font/woff2' });
      fs.createReadStream(file).pipe(res); return;
    }
  }
  res.writeHead(404).end();
});
async function verify(browser, baseUrl) {
  const { click, evaluate, key, fill, cdp } = browser;
  const { errors, shots, checks } = results;
  results.version = await cdp.send('Browser.getVersion');
  results.blocked = browser.blocked;
  cdp.on('Log.entryAdded', ({ entry }) => {
    if (entry.source === 'security' && entry.level === 'error') errors.push('Security or CSP error');
  });
  await cdp.send('Log.enable');
  cdp.on('Runtime.exceptionThrown', e => { errors.push(e.exceptionDetails.exception?.description); console.error(errors.at(-1)); });
  function expect(value, name) {
    assert.ok(value, name);
    checks.push(name);
  }
  const check = async (expr, name = expr) => {
    expect(await evaluate(expr), name);
  };
  const visible = async sel => check(`(() => {const n = document.querySelector('${sel}'); if(!n)return false;
    const r=n.getBoundingClientRect();return r.width>0 && r.height>0 && n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`);
  const settle = () => evaluate(`(async()=>{await document.fonts.ready;await Promise.allSettled(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished));return true})()`);
  const shot = async name => {
    await settle();
    await browser.screenshot(path.join(out, name + '.png'));
    shots.push(name);
    if (await evaluate('document.documentElement.scrollHeight>innerHeight')) console.log(await evaluate(`Array.from(document.querySelectorAll("body,#preview,.p-nav,.p-main")).map(n=>[n.id,n.className,getComputedStyle(n).display,getComputedStyle(n).flexDirection,n.offsetHeight,n.scrollHeight])`));
    await check('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight');
    const frame = await evaluate(`(() => {
      const root = document.documentElement, css = getComputedStyle(root);
      const bounds = Array.from(document.querySelectorAll('#composerPopover:not([hidden]),.p-main:not([inert]),.p-dock,.p-settings,.ds-picker-menu'))
        .map(n => ({ element:n.id || n.className, ...n.getBoundingClientRect().toJSON() }));
      return { width:innerWidth, height:innerHeight, dpr:devicePixelRatio, theme:root.dataset.theme, language:root.lang,
        fontScale:css.getPropertyValue('--font-scale'), opacity:css.getPropertyValue('--ds-glass-opacity'),
        reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
        focus:document.activeElement.id || document.activeElement.className, bounds };
    })()`);
    results.frames.push({ name, ...frame });
    assert.ok(frame.bounds.every(r => r.left >= -1 && r.right <= frame.width + 1 && r.top >= -1 && r.bottom <= frame.height + 1), name);
  };
  async function resize(width, height) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  }
  async function load(width, height) {
    await resize(width, height);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('navigation timeout')), 20_000);
      cdp.on('Page.loadEventFired', () => { clearTimeout(timer); resolve(); });
      cdp.send('Page.navigate', { url: baseUrl }).catch(error => { clearTimeout(timer); reject(error); });
    });
    await browser.wait('document.readyState === "complete" && !!document.getElementById("btnModel")', 'composer');
    await cdp.send('Page.resetNavigationHistory');
    await settle();
  }
  for (const width of [1320, 700]) {
    await load(width, width === 700 ? 600 : 820);
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await click('#theme');
      const label = `${width}-${theme}`;
      await check(`document.documentElement.dataset.theme==='${theme}'`);
      await shot(label + '-chat');
      await visible('#btnModel');
      await click('#btnModel');
      await shot(label + '-picker');
      await click('[data-agent=codex]');
      await check('document.querySelectorAll(".choice").length===3');
      await key('Escape');
      await check('document.activeElement.id==="btnModel"');
      await click('#progress');
      await shot(label + '-list');
      await click('[data-member=review]');
      await fill('#reply', '保留图标');
      await shot(label + '-member');
      await click('#parent');
      await click('#discuss');
      await check('document.querySelector("#reply").value===""');
      await shot(label + '-discussion');
      await click('#parent');
      await click('[data-member=review]');
      await check('document.querySelector("#reply").value==="保留图标"');
      await click('#collapse');
      await visible('#btnSend');
      await click('#invite');
      await shot(label + '-mentions');
      await click('[data-kind=file]');
      await check('document.getElementById("input").value.startsWith("public/")');
      await fill('#input', ' ');
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', windowsVirtualKeyCode: 8 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', windowsVirtualKeyCode: 8 });
      await check('!document.querySelector("#input").value');
      if (width === 700) await click('#showNav');
      await click('#configure');
      await shot(label + '-role');
      await click('#teamPreset');
      await shot(label + '-team');
      await click('#exitSettings');
      await click('#lang');
      await shot(label + '-english');
      await click('#lang');
    }
  }
  await load(1320, 820);
  await fill('#input', '保留已确认的约束');
  await click('#btnModel');
  await fill('.ui3-model-search', 'nonexistent');
  await check('!!document.querySelector(".model-menu-empty")');
  await fill('.ui3-model-search', 'codex gpt-5.5');
  await check('document.querySelectorAll(".choice").length===1');
  await key('ArrowDown'); await key('Enter');
  await check('document.querySelector("#btnModel").title.startsWith("Codex") && document.querySelector("#input").value==="保留已确认的约束"');
  await click('#btnSend');
  await click('#btnModel'); await click('[data-agent=pi]'); await click('.choice');
  await fill('#input', '继续'); await click('#btnSend');
  await check('document.querySelectorAll(".p-transfer").length===2 && document.querySelectorAll(".p-transfer")[1].innerText.includes("增量")');
  await shot('1320-handoff');
  await click('#newChat');
  await click('#invite'); await click('[data-kind=role]');
  await click('#invite'); await click('[data-kind=role]:nth-of-type(2)');
  await click('#btnSend');
  await check('document.querySelectorAll(".p-member").length===2');
  await click('#collapse');
  await click('#invite'); await click('[data-kind=member]'); await click('#btnSend');
  await check('!!document.querySelector("#reply")');
  await click('#parent');
  await check('document.querySelectorAll(".p-member").length===2');
  await click('#collapse');
  await click('#configure'); await click('#addRole'); await fill('#roleName', '文档编辑');
  await fill('.p-form textarea', '编写用户文档'); await click('#saveRole'); await click('#exitSettings');
  await click('#btnModel');
  await check('document.querySelector(".model-rail").innerText.includes("文档编辑")');
  await key('Escape');
  await settle();
  results.original = { checks: checks.length, screenshots: shots.length };
  assert.deepEqual(results.original, { checks: 81, screenshots: 37 });
  results.dpr = await evaluate('devicePixelRatio');
  const focus = async (selector, keyboard = false) => {
    await settle();
    const hit = await evaluate(`(() => {
      const n = document.activeElement, r = n.getBoundingClientRect();
      return { matches:n.matches(${JSON.stringify(selector)}), visible:n.matches(':focus-visible'),
        tag:n.tagName, id:n.id, inert:!!n.closest('[inert],[hidden]'),
        hit:n.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)), rect:r.toJSON() };
    })()`);
    results.focus.push({ selector, keyboard, ...hit });
    expect(hit.matches && hit.hit && !hit.inert && hit.tag !== 'BODY' && (!keyboard || hit.visible), 'Focus and hit target ' + selector);
  };
  const context = { ...browser, results, check, expect, shot, visible, settle, resize, load, focus };
  await interactions(context);
  await visuals(context);
  results.beforeReview = { checks: checks.length, screenshots: shots.length };
  console.log('profile names, draft bindings and sidebar Escape');
  await review(context);
  await settle();
  assert.deepEqual(errors, []);
  assert.deepEqual(browser.blocked, []);
  assert.equal(results.apiRequests, 0);
  for (const file of sources) assert.equal(digest(path.join(__dirname, file)), files[file], 'Source changed during run: ' + file);
  results.passed = true;
  console.log({ checks: checks.length, screenshots: shots.length, browser: results.version.product,
    original: results.original, contrast: results.contrast.length, focus: results.focus.length });
}
async function run() {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await launchChromium({ world, baseUrl, profile: path.join(world, 'profile') });
    await verify(browser, baseUrl);
  } catch (e) {
    results.failure = e.message;
    if (browser) await browser.screenshot(path.join(out, 'failure.png')).catch(() => {});
    throw e;
  } finally {
    results.cleanup = await browser?.close();
    server.close();
    if (results.cleanup?.cleanupUnconfirmed) {
      results.passed = false;
      process.exitCode = 1;
    }
    fs.writeFileSync(path.join(out, 'checks.json'), JSON.stringify(results, null, 2));
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
