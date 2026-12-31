'use strict';
// Opt-in Chromium check. Only loopback requests and isolated stdio peers.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const { open } = require('./agent-delegations-fixture.cjs');
const { createReviewPermits } = require('../server/agent-platform/permits.js');
const { createPiDelegationHook } = require('../server/agents/pi-delegation.js');
const { requestId } = require('../server/agents/pi-delegation-extension.js');
const { commandOf, parentScope, digest } = require('../server/agent-delegations/contract.js');
const { activePath } = require('../server/session-edit-target.js');

const world = testTemp('pi-delegations-visual-', { evidence: true });
const out = path.join(world, 'evidence');
fs.mkdirSync(out);
console.log(out);
const root = path.resolve(__dirname, '../public');
const styles = fs.readFileSync(path.join(root, 'index.html'), 'utf8').match(/<link[^>]*rel="stylesheet"[^>]*>/g);
const page = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' + styles.join('\n') +
  '<style>body{background:var(--ds-bg-primary);display:grid;place-items:center}' +
  '#fixture{width:min(840px,100vw);height:100vh;background:var(--ds-bg-dock)}' +
  '@media(max-width:720px){#fixture{width:400px}}</style>' +
  '<textarea id="parent" hidden>untouched parent draft</textarea><main id="fixture"></main></html>';
function assets(req, res) {
  const name = new URL(req.url, 'http://localhost').pathname;
  if (name === '/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(page);
  }
  const file = path.resolve(root, '.' + name);
  const mime = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2',
    '.svg': 'image/svg+xml', '.png': 'image/png' }[path.extname(file)];
  if (mime && file.startsWith(root + path.sep) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    res.writeHead(200, { 'Content-Type': mime });
    return fs.createReadStream(file).pipe(res);
  }
  res.writeHead(404);
  res.end();
}

function inspect() {
  const pane = document.querySelector('[data-area=delegations]');
  const panel = pane.querySelector('.agent-delegations');
  const ctx = document.createElement('canvas').getContext('2d');
  function rgb(color) {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  }
  const blend = (a, b) => a.slice(0, 3).map((v, i) => v * a[3] / 255 + b[i] * (1 - a[3] / 255));
  const background = n => n ? blend(rgb(getComputedStyle(n).backgroundColor), background(n.parentElement)) : [255, 255, 255];
  function lum(values) {
    const c = values.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return c[0] * .2126 + c[1] * .7152 + c[2] * .0722;
  }
  function contrast(a, b) { return (Math.max(lum(a), lum(b)) + .05) / (Math.min(lum(a), lum(b)) + .05); }
  const text = [];
  for (const selector of ['h3', '.ad-hint', '.ad-warning', 'article .ad-warning', '[data-ad=deliver]:enabled',
    '.ad-message', 'summary', '.btn.primary:enabled', '[data-ad=permit]:enabled', '[data-ad=revoke]:enabled', '.ad-instruction',
    '.ds-input', '.ds-picker-trigger:enabled', '.ad-text', ':focus-visible']) {
    const node = [...panel.querySelectorAll(selector)].find(n => n.offsetWidth);
    if (!node) continue;
    const style = getComputedStyle(node), bg = background(node), fg = blend(rgb(style.color), bg);
    const adjacent = background(node.parentElement);
    text.push({ selector, fg, bg, ratio: contrast(fg, bg), outline: style.outline,
      focusRatio: style.outlineStyle === 'none' ? null : contrast(blend(rgb(style.outlineColor), adjacent), adjacent),
      weight: style.fontWeight, font: style.fontFamily, height: node.offsetHeight });
  }
  const controls = [...panel.querySelectorAll('button:enabled:not([aria-disabled=true]),summary,textarea')].filter(n => {
    const r = n.getBoundingClientRect(), p = pane.getBoundingClientRect();
    return r.width && r.height && r.top >= p.top && r.bottom <= p.bottom;
  });
  return { viewport: [innerWidth, innerHeight], pane: pane.clientWidth, dpr: devicePixelRatio,
    theme: document.documentElement.dataset.theme, lang: document.documentElement.lang,
    scale: getComputedStyle(panel).getPropertyValue('--font-scale'), reduced: matchMedia('(prefers-reduced-motion:reduce)').matches,
    focus: document.activeElement.dataset.ad || document.activeElement.className, text,
    overflow: Math.max(...[pane, panel, ...panel.querySelectorAll('.ad-stack')].map(el => el.scrollWidth - el.clientWidth)),
    missed: controls.filter(n => {
      const r = n.getBoundingClientRect();
      return !n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }).map(n => n.dataset.ad || n.className) };
}

async function main() {
  const permits = createReviewPermits({ requestId, commandOf, createHook: options =>
    createPiDelegationHook({ ...options, commandOf, parentScope, digest, activePath }) });
  const f = await open({ world, assets, permits });
  const { owner } = f.a;
  const session = permits.attach({ owner, getOwner: () => owner, isCurrent: () => true },
    { getState: () => ({ state: 'ready', bridgeRun: 1 }) });
  const report = { platform: process.platform, fixture: 'loopback + offline Pi RPC and Codex stdio peers',
    source: {}, screens: [], errors: [] };
  for (const file of ['agent-delegations.js', 'agent-delegations.css', 'agent-platform.js', 'index.html',
    '../server/agent-platform/dispatch.js', '../server/agent-platform/host.js', '../server/agent-platform/index.js', '../server/agent-platform/permits.js',
    '../server/agent-delegations/index.js']) {
    report.source[file] = createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex');
  }
  let browser;
  try {
    // Chromium compares --user-data-dir to the OS profile's default path.
    // Keep system folder resolution intact. All browser data goes under world.
    const env = { TEMP: world, TMP: world };
    for (const key of ['Path', 'SystemRoot', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
      'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'windir', 'SystemDrive', 'PROCESSOR_ARCHITECTURE', 'OS', 'NUMBER_OF_PROCESSORS']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    browser = await launchChromium({ world, profile: path.join(world, 'profile'), baseUrl: f.baseUrl, env });
    const { cdp, evaluate: js, wait, key, click, fill, hover, press, release, screenshot } = browser;
    report.browser = (await cdp.send('Browser.getVersion')).product;
    cdp.on('Runtime.exceptionThrown', () => report.errors.push('renderer exception'));
    await cdp.send('Page.navigate', { url: f.baseUrl + '/' });
    await wait('document.readyState==="complete" && !!document.querySelector("#fixture")', 'loaded');
    await js('(async()=>{const record=' + JSON.stringify(f.a) + ';' + `
      const {mountAgentPlatform}=await import('/agent-platform.js');
      window.setLanguage=(await import('/ui-language.js')).setUiLanguage;
      const invoke=async(area,method,params)=>{
        const pending=area==='delegations' && window.delayedDelegation;
        const hold=method==='pendingPermit'?'permit':method==='read'?'history'
          :method==='act' && params.type==='deliver'?'delivery':method==='act' && params.type==='stop'?'stop':null;
        if (pending?.[hold]) {
          pending[hold+'Count']=(pending[hold+'Count']||0)+1;
          await pending[hold].promise;
        }
        const response=await fetch('/api/agent-platform',{method:'POST',headers:{'content-type':'application/json',
          'x-pi-gui-token':'fixture','x-pi-gui-planner-conversation':record.owner.conversationId},
          body:JSON.stringify({...record,area,method,params})});
        const value=await response.json();
        if (!value.ok) throw Error(value.code);
        return value.result;
      };
      window.reopenHost=async()=>{
        window.host?.dispose();
        window.host=mountAgentPlatform(fixture,{invoke,onBack(){}});
        await host.ready;
      };
      await reopenHost();
      return true;
    ` + '})()');
    const ad = key => '[data-ad="' + key + '"]';
    const visible = selector => '!!document.querySelector(' + JSON.stringify(selector) + ')?.offsetWidth';
    const idle = '!document.querySelector("[data-ad=refresh]").disabled && !document.querySelector("[data-ad][aria-busy=true]")';
    async function shot(name, selector) {
      if (selector) await js('document.querySelector(' + JSON.stringify(selector) + ').scrollIntoView({block:"center"})');
      await js('document.fonts.ready.then(()=>true)');
      await delay(250);
      const data = await js('(' + inspect + ')()');
      report.screens.push({ name, ...data });
      await screenshot(path.join(out, name + '.png'));
      assert.ok(data.overflow <= 1 && !data.missed.length, JSON.stringify([name, data.overflow, data.missed]));
    }
    async function layout(width, theme, language) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 700 ? 600 : 820, deviceScaleFactor: 1, mobile: false });
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: width === 700 ? 'reduce' : 'no-preference' }] });
      await js('document.documentElement.dataset.theme="' + theme + '";setLanguage("' + language + '");' +
        'document.documentElement.style.setProperty("--font-scale","' + (width === 700 ? 1.2 : 1) + '");true');
    }
    await layout(1320, 'light', 'zh-CN');
    await click('.ap-nav button:nth-of-type(2)');
    await wait(idle, 'read');
    await shot('empty');
    await click('[data-platform=profiles]');
    await wait(visible(ad('pi')) + ' && ' + idle, 'profiles');
    await click('[data-area=delegations] .ap-material summary');
    const field = name => '[data-area=delegations] [data-platform=' + name + ']';
    await fill(field('files'), 'notice.txt');
    await click(field('preview'));
    await wait(visible(field('attach')), 'attach');
    await click(field('attach'));
    await wait(visible(ad('fold-preview')) + ' && ' + idle, 'material');
    const picker = '.agent-delegations .ds-picker-trigger';
    await click(picker);
    await wait('document.activeElement.matches(".ds-picker-option")', 'picker');
    await key('Escape');
    await wait('document.activeElement.matches(".ds-picker-trigger")', 'picker focus');
    await key('Tab');
    assert.equal(await js('document.activeElement.dataset.ad'), 'pi');
    await fill(ad('pi'), '核查测试回归');
    await layout(700, 'light', 'zh-CN');
    await hover(ad('permit'));
    await shot('permit-ready', ad('permit'));
    await click(ad('permit'));
    await wait(visible(ad('instruction')), 'Pi request instruction');
    const instruction = await js('document.querySelector("[data-ad=instruction]").textContent');
    const id = instruction.slice(-36);
    assert.ok(requestId(id));
    assert.equal(instruction, '调用 gui_request_readonly_review 工具，requestId 为 ' + id);
    assert.equal(await js('getComputedStyle(document.querySelector("[data-ad=instruction]")).userSelect'), 'text');
    assert.equal(await js('getSelection().toString()'), '');
    await shot('permit-zh', ad('instruction'));
    await layout(700, 'dark', 'en');
    await click(ad('refresh'));
    await wait(idle, 'permission refresh');
    assert.equal(await js('document.querySelector("[data-ad=instruction]").textContent'),
      'Call the gui_request_readonly_review tool with requestId ' + id);
    await click(ad('instruction'));
    await key('Tab');
    assert.equal(await js('document.activeElement.dataset.ad'), 'revoke');
    await shot('permit-en', ad('revoke'));
    await key('Enter');
    await wait(visible(ad('permit')) + ' && !document.querySelector("[data-ad=instruction]")', 'revocation');
    assert.ok(await js('fixture.textContent.includes("Unused permission revoked")'));
    assert.equal(await js('document.activeElement.dataset.ad'), 'permit');
    await shot('permit-revoked', ad('permit'));
    await key('Enter');
    await wait(visible(ad('instruction')), 'new permission');
    assert.equal(await js('document.activeElement.dataset.ad'), 'instruction');
    const next = (await js('document.querySelector("[data-ad=instruction]").textContent')).slice(-36);
    assert.notEqual(next, id);
    assert.equal((await f.request(f.a, 'act', { type: 'revoke', commandId: next })).result.ok, true);
    await key('Tab');
    await key('Enter');
    await wait('fixture.textContent.includes("No unused permission found")', 'already revoked');
    assert.equal(await js(visible(ad('instruction'))), false);
    await shot('permit-unavailable', ad('permit'));
    assert.equal(f.reviews.length, 0);
    assert.equal(f.parent.length, 0);
    assert.equal((await f.request(f.a, 'read')).result.items.length, 0);
    assert.equal(await js('document.querySelector("#parent").value'), 'untouched parent draft');
    await layout(1320, 'light', 'zh-CN');
    await click(ad('target-codex'));
    assert.equal(await js(visible(ad('permit'))), false);
    await fill(ad('codex'), 'Check delivery receipts');
    for (const [width, theme, language] of [[1320, 'dark', 'en'], [700, 'dark', 'zh-CN'], [700, 'light', 'en'], [1320, 'light', 'zh-CN']]) {
      await layout(width, theme, language);
      await hover(ad('delegate'));
      await shot(theme + '-' + width);
    }
    const position = await press(ad('delegate'));
    await shot('pressed');
    await release(position);
    await wait('document.querySelectorAll(".agent-delegations article .ad-text").length===2 && ' + idle, 'dual results');
    assert.equal(await js('fixture.textContent.includes("未找到可撤销")'), false);
    await shot('dual', ad('deliver'));
    const follow = '.agent-delegations article summary[data-ad^="fold-"]';
    await click(follow);
    await wait(visible(ad('followup')), 'follow');
    await delay(350);
    await fill('article textarea', 'Only Codex should receive this');
    await key('Tab');
    await shot('followup', ad('followup'));
    let cleanupCalls = 0;
    f.config.afterClose = receipt => {
      if (++cleanupCalls === 1) throw Error('fixture lost release');
      return receipt;
    };
    await key('Enter');
    await wait('document.querySelectorAll(".agent-delegations article .ad-text").length===3 && ' + idle, 'followed');
    assert.equal(f.inputs.length, 3);
    assert.equal(f.inputs[2].target, 'codex');
    const cleanup = '.agent-delegations article button[data-ad^="cleanup-"]';
    await wait(visible(cleanup), 'completed answer with pending cleanup');
    assert.ok(await js('fixture.textContent.includes("已有后续追问，请查看最新回复。")'));
    for (const [width, theme, language] of [[1320, 'light', 'zh-CN'], [700, 'dark', 'en'], [700, 'light', 'zh-CN'], [1320, 'dark', 'en']]) {
      await layout(width, theme, language);
      await shot('cleanup-' + width + '-' + theme, cleanup);
      assert.equal(await js('document.querySelectorAll(".agent-delegations article .ad-text").length'), 3);
    }
    await layout(1320, 'light', 'zh-CN');
    await click(cleanup);
    await wait('!document.querySelector(' + JSON.stringify(cleanup) + ') && ' + idle, 'cleanup confirmed');
    delete f.config.afterClose;
    assert.equal(cleanupCalls, 2);
    assert.equal(f.inputs.length, 3);
    assert.equal(await js('document.querySelectorAll(".agent-delegations article .ad-text").length'), 3);
    assert.equal(f.parent.length, 0);
    f.config.accepted = false;
    await click(ad('deliver'));
    await wait('document.querySelector(".agent-delegations article").textContent.includes("带回状态未知") && ' + idle, 'unknown');
    await shot('unconfirmed', 'article');
    assert.equal(f.parent.length, 1);
    f.config.accepted = true;
    f.config.busy = true;
    await layout(700, 'light', 'zh-CN');
    await click(ad('deliver'));
    await wait('document.querySelector("[data-ad=deliver]")?.textContent==="重试带回" && ' + idle, 'busy');
    const retryArticle = 'article:has([data-ad=deliver])';
    assert.ok(await js('document.querySelector("' + retryArticle + '").textContent.includes("父会话正忙")'));
    await hover(ad('deliver'));
    await shot('busy-zh', ad('deliver'));
    f.config.busy = false;
    await layout(700, 'dark', 'en');
    await click(ad('refresh'));
    await wait('document.querySelector("[data-ad=deliver]")?.textContent==="Retry return" && ' + idle, 'retry');
    assert.ok(await js('document.querySelector("' + retryArticle + '").textContent.includes("Results were not sent")'));
    await click(retryArticle + ' > .ad-fold > summary');
    await key('Tab');
    assert.equal(await js('document.activeElement.dataset.ad'), 'deliver');
    await shot('busy-en', ad('deliver'));
    assert.ok(await js(`(() => {
      const warning = document.querySelector('article:has([data-ad=deliver]) .ad-warning').getBoundingClientRect();
      const pane = document.querySelector('[data-area=delegations]').getBoundingClientRect();
      return warning.top >= pane.top && warning.bottom <= pane.bottom;
    })()`));
    assert.equal(f.parent.length, 1);
    await key('Enter');
    await wait('!document.querySelector("[data-ad=deliver]") && ' + idle, 'no resend');
    assert.equal(f.parent.length, 2);
    await shot('narrow-receipts', 'article');
    assert.ok(await js('document.querySelector(".agent-delegations").textContent.includes("Accepted by parent")'));
    // A second fresh Pi paired with a disconnected Codex preserves the
    // attributable Pi answer without pairing it with an invented answer.
    f.config.codex = 'disconnect';
    await fill(ad('pi'), 'Independent findings');
    await fill(ad('codex'), 'Disconnect before confirmation');
    await click(ad('delegate'));
    await wait('document.querySelector("article").textContent.includes("Partial results") && ' + idle, 'partial');
    await shot('partial', 'article');
    await click(ad('target-codex'));
    f.config.pi = 'hold';
    await fill(ad('pi'), 'Stop only this peer');
    await click(ad('delegate'));
    await wait(visible(ad('stop')) + ' && !document.querySelector("[data-ad=stop]").disabled', 'stop available');
    await shot('pending', ad('stop'));
    await click(ad('stop'));
    await wait('document.querySelector("article").textContent.includes("Stopped locally") && ' + idle, 'stopped');
    await shot('stopped', 'article');
    const beforeStop = f.inputs.length;
    let stopReleases = 0;
    f.config.afterClose = proof => {
      if (++stopReleases === 1) throw Error('temporary close failure');
      return proof;
    };
    await fill(ad('pi'), 'Stop with a lost local close receipt');
    await click(ad('delegate'));
    await wait(visible(ad('stop')) + ' && !document.querySelector("[data-ad=stop]").disabled', 'stop to retry');
    await wait('document.querySelector("article")?.dataset.taskState==="dispatching"', 'stoppable batch');
    // The Stop button precedes driver.start. This case must interrupt a
    // real turn, not cancel admission before the child sees its prompt.
    for (let i = 0; i < 400 && f.inputs.length === beforeStop; i++) await delay(25);
    assert.equal(f.inputs.at(-1).target, 'pi');
    assert.ok(f.inputs.at(-1).text.startsWith('Stop with a lost local close receipt'));
    await click(ad('stop'));
    await wait(visible(cleanup) + ' && ' + idle, 'unconfirmed stop pending cleanup');
    assert.equal(await js('document.querySelector("article").dataset.taskState'), 'stop_requested');
    await shot('stopped-pending-cleanup', cleanup);
    await click(cleanup);
    await wait('document.querySelector("article")?.dataset.taskState==="stopped" && ' + idle, 'confirmed local stop');
    assert.ok(await js('document.querySelector("article").textContent.includes("Remote outcome unconfirmed")'));
    assert.equal(stopReleases, 2);
    assert.equal(f.inputs.length, beforeStop + 1);
    assert.equal(f.slots.size, 0);
    delete f.config.afterClose;
    await shot('stopped-after-cleanup', 'article');
    await fill(ad('pi'), 'Stop sent before branch history becomes unavailable');
    await click(ad('delegate'));
    await wait(visible(ad('stop')) + ' && !document.querySelector("[data-ad=stop]").disabled', 'readable Stop');
    await js('window.delayedDelegation={stop:Promise.withResolvers()};true');
    await click(ad('stop'));
    await wait('delayedDelegation.stopCount===1', 'normal Stop waiting for response');
    f.config.historyUnavailable = true;
    await click(ad('refresh'));
    await wait('fixture.textContent.includes("Could not read branch history") && document.querySelector("[data-ad=stop]")?.disabled',
      'same batch Stop remains disabled while the request is pending');
    await js('delayedDelegation.stop.resolve();true');
    await wait('fixture.textContent.includes("Stop requested. Exit unconfirmed.") && !document.querySelector("[data-ad=stop]")',
      'normal Stop receipt removes the degraded Stop');
    assert.equal(await js('document.activeElement.dataset.ad'), 'refresh');
    assert.equal(await js('delayedDelegation.stopCount'), 1);
    assert.equal(f.parent.length, 2);
    await shot('en-stop-confirmed-after-history-loss', '.ad-message');
    f.config.historyUnavailable = false;
    await js('window.delayedDelegation=null;true');
    await click(ad('refresh'));
    await wait('document.querySelector("article")?.textContent.includes("Stopped locally") && ' + idle,
      'same ledger confirms the local exit after history recovers');
    await layout(700, 'light', 'zh-CN');
    await fill(ad('pi'), 'password=synthetic-only');
    await click(ad('delegate'));
    await wait('document.querySelector(".ad-message").textContent.includes("敏感") && ' + idle, 'blocked');
    await shot('blocked', '.ad-message');
    await fill(ad('pi'), 'Cancel while the history is unavailable');
    await click(ad('delegate'));
    await wait(visible(ad('stop')) + ' && !document.querySelector("[data-ad=stop]").disabled', 'second stop available');
    if (!f.slots.size) throw Error('production fixture driver missing');
    await js('window.delayedDelegation={permit:Promise.withResolvers(),delivery:Promise.withResolvers()};true');
    await click(ad('deliver') + ':enabled');
    await wait('delayedDelegation.deliveryCount===1', 'delivery held before sending');
    f.config.historyUnavailable = true;
    await click(ad('refresh'));
    const historyDown = 'document.querySelector(".agent-delegations").textContent.includes("分支记录读取失败")';
    await wait(historyDown + ' && delayedDelegation.permitCount===1 && ' + visible(ad('stop')) + ' && ' + idle,
      'degraded refresh with permission lookup still pending');
    assert.equal(await js('document.activeElement.dataset.ad'), 'refresh');
    assert.equal(await js('document.querySelectorAll(".agent-delegations article").length'), 1);
    assert.equal(await js(visible('.agent-delegations .ad-text')), false);
    assert.equal(await js(visible(ad('delegate'))), false);
    await shot('zh-CN-stale-history-stop', ad('stop'));
    await js('delayedDelegation.delivery.resolve();true');
    await wait('document.querySelector(".ad-message")?.textContent.length>0 && ' + idle + ' && ' + visible(ad('stop')),
      'late delivery refused without clearing Stop');
    assert.equal(await js(visible(ad('deliver'))), false);
    assert.equal(f.parent.length, 2);
    await js('reopenHost().then(()=>true)');
    await layout(700, 'dark', 'en');
    await click('.ap-nav button:nth-of-type(2)');
    await wait(visible(ad('stop')) + ' && ' + idle, 'degraded reopen');
    assert.equal(await js(visible(ad('pi'))), false);
    assert.equal(await js(visible(ad('deliver'))), false);
    await js('delayedDelegation.history=Promise.withResolvers();true');
    await click(ad('refresh'));
    await wait('delayedDelegation.historyCount===1 && document.querySelector("[data-ad=refresh]").getAttribute("aria-busy")==="true"',
      'manual history refresh held before keyboard entry');
    assert.equal(await js('delayedDelegation.permitCount'), 3);
    await key('Tab');
    assert.equal(await js('document.activeElement.dataset.ad'), 'stop');
    await shot('en-stale-history-stop', ad('stop'));
    await key('Enter');
    await wait('fixture.textContent.includes("Stop requested. Exit unconfirmed.") && !document.querySelector("[data-ad=stop]")',
      'stop while the manual history refresh is held');
    assert.equal(await js('document.activeElement.dataset.ad'), 'refresh');
    assert.equal(await js('document.activeElement.getAttribute("aria-busy")'), 'true');
    assert.equal(await js('delayedDelegation.historyCount'), 1);
    await shot('en-stale-history-stop-requested', '.ad-message');
    f.config.historyUnavailable = false;
    await js('delayedDelegation.permit.resolve();delayedDelegation.history.resolve();window.delayedDelegation=null;true');
    await wait('document.querySelector("article")?.textContent.includes("Stopped locally") && ' + idle, 'history recovered');
    assert.equal(await js('document.activeElement.dataset.ad'), 'refresh');
    assert.equal(f.parent.length, 2);
    assert.equal(f.slots.size, 0);
    await layout(700, 'light', 'zh-CN');
    // Exercise the actual profile labels without claiming a live provider.
    await js(`host.dispose(); (async()=>{
      const {mountAgentPlatform}=await import('/agent-platform.js');
      const model='magpie/workbuddy/deepseek-v4.1-flash';
      window.piRefusal = null;
      window.localView=mountAgentPlatform(fixture,{invoke:async(_,method)=>method==='pendingPermit'?{permit:null}:method==='profiles'?{profiles:[
        window.piRefusal ? {id:'pi',name:'Pi',available:false,models:[],reason:window.piRefusal}
          : {id:'pi',name:'Pi',available:true,models:[{id:model,name:model}]},
        {id:'codex',name:'Codex',available:false,reason:'dedicated_profile_missing'}
      ]}:{items:[]},onBack(){}});
      await localView.ready;
      return true;
    })()`);
    await click('.ap-nav button:nth-of-type(2)');
    await wait(idle, 'local view');
    await click('[data-platform=profiles]');
    await wait(visible(ad('pi')) + ' && ' + idle, 'single reviewer');
    assert.ok(await js('fixture.textContent.includes("尚未配置") && fixture.textContent.includes("deepseek-v4.1-flash")'));
    assert.ok(await js('fixture.querySelector(".ad-id").offsetWidth && fixture.querySelector(".ad-id").innerText.endsWith("deepseek-v4.1-flash")'));
    await shot('single-pi', ad('pi'));
    for (const [theme, language, reasons] of [
      ['light', 'zh-CN', [['not_installed', '未安装 Pi。'], ['unsupported_platform', '当前系统不支持此驱动。'],
        ['version_mismatch', '驱动版本不匹配。'], ['pi_installation_unverified', '无法核实 Pi 的安装，请检查后重启。'],
        ['pi_gateway_unverified', '无法核实 Pi 审阅网关配置，请检查后重启。']]],
      ['dark', 'en', [['not_installed', 'Pi is not installed.'], ['unsupported_platform', 'Driver unsupported on this platform.'],
        ['version_mismatch', 'Driver version mismatch.'], ['pi_installation_unverified', 'Pi installation could not be verified. Check it and restart.'],
        ['pi_gateway_unverified', 'Pi review gateway configuration could not be verified. Check it and restart.']]],
    ]) {
      await layout(700, theme, language);
      for (const [code, message] of reasons) {
        await js('window.piRefusal=' + JSON.stringify(code));
        await click('[data-platform=profiles]');
        const piWarning = '.ad-stack:has(> .ad-row > [data-ad=target-pi]) > .ad-warning';
        const text = 'document.querySelector(' + JSON.stringify(piWarning) + ')?.textContent';
        await wait(text + '===' + JSON.stringify(message) + ' && ' + idle, code);
        assert.ok(await js('document.querySelector("[data-ad=target-pi]").disabled'));
        assert.equal(await js(visible(ad('pi'))), false);
        await shot(language + '-' + code, piWarning);
      }
    }
    assert.equal(await js('document.querySelector("#parent").value'), 'untouched parent draft');
    assert.equal(f.slots.size, 0);
    assert.equal(f.parent.length, 2);
    assert.deepEqual(browser.blocked, []);
    assert.deepEqual(report.errors, []);
    assert.ok(report.screens.every(s => s.text.every(t => t.ratio >= 4.5 && (t.focusRatio == null || t.focusRatio >= 3))));
    console.log('PASS', report.screens.length);
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    await browser?.close();
    session.dispose();
    await f.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
