// Optional real-browser check. The host is a TEMP loopback fixture with the
// production stylesheet order. No application startup, model or account.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { until } = require('./fixtures/provider-auth-rebuild-world.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const { fixture, reply, scope } = require('./fixtures/agent-teams.cjs');

const root = path.resolve(__dirname, '..');
const pub = path.join(root, 'public');
const world = testTemp('pi-agent-teams-visual-', { evidence: true });
const out = path.join(world, 'evidence');
fs.mkdirSync(out);
const css = fs.readFileSync(path.join(pub, 'index.html'), 'utf8').match(/<link[^>]*rel="stylesheet"[^>]*>/g);
const page = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' + css.join('\n')
  + (css.some(tag => tag.includes('agent-teams.css')) ? '' : '<link rel="stylesheet" href="/agent-teams.css">')
  + '<style>body{display:grid;place-items:center;background:var(--ds-bg-secondary)}'
  + '#fixture{width:min(620px, 96vw);height:100vh;overflow:auto;background:var(--ds-bg-dock)}'
  + '@media(max-width:720px){#fixture{width:340px}}</style><main id="fixture"></main></html>';

function inspect() {
  const host = document.querySelector('#fixture');
  const panel = host.firstElementChild;
  function rgb(color) {
    const c = document.createElement('canvas').getContext('2d');
    c.fillStyle = color;
    c.fillRect(0, 0, 1, 1);
    return [...c.getImageData(0, 0, 1, 1).data];
  }
  function blend(a, b) { return a.slice(0, 3).map((v, i) => v * a[3] / 255 + b[i] * (1 - a[3] / 255)); }
  function lum(values) {
    const c = values.slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return c[0] * .2126 + c[1] * .7152 + c[2] * .0722;
  }
  const background = rgb(getComputedStyle(host).backgroundColor);
  const text = [];
  for (const selector of ['h3', '.at-hint', '.at-evidence code', '.at-warning', '.at-error', 'summary', '.btn:not(:disabled)', '.ds-input', '.ds-picker-trigger:not(:disabled)', ':focus-visible']) {
    const node = [...panel.querySelectorAll(selector)].find(n => n.offsetWidth && n.checkVisibility());
    if (!node) continue;
    const s = getComputedStyle(node);
    const bg = blend(rgb(s.backgroundColor), background);
    const fg = blend(rgb(s.color), bg);
    const ratio = (Math.max(lum(fg), lum(bg)) + .05) / (Math.min(lum(fg), lum(bg)) + .05);
    text.push({ selector, fg, bg, ratio, outline: s.outline, weight: s.fontWeight, font: s.fontFamily, height: node.offsetHeight });
  }
  return {
    viewport: [innerWidth, innerHeight], width: host.clientWidth, overflow: host.scrollWidth - host.clientWidth,
    dpr: devicePixelRatio, theme: document.documentElement.dataset.theme, language: document.documentElement.lang,
    scale: getComputedStyle(panel).getPropertyValue('--font-scale'), reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    expanded: [...panel.querySelectorAll('details[open] > summary')].map(n => n.dataset.team), text,
    focused: document.activeElement.dataset.team || document.activeElement.dataset.field, scroll: host.scrollTop,
    animations: panel.getAnimations({ subtree: true }).length,
    misses: [...panel.querySelectorAll('button:not(:disabled),summary')].flatMap(node => {
      const r = node.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      if (!node.checkVisibility() || !r.width || !r.height || r.top < 0 || r.bottom > innerHeight) return [];
      // checkVisibility does not account for clipping by a nested scrollport.
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const bounds = parent.getBoundingClientRect(), style = getComputedStyle(parent);
        const left = bounds.left + parent.clientLeft, top = bounds.top + parent.clientTop;
        if ((style.overflowY !== 'visible' && (y < top || y >= top + parent.clientHeight)) ||
          (style.overflowX !== 'visible' && (x < left || x >= left + parent.clientWidth))) return [];
      }
      const hit = document.elementFromPoint(x, y);
      return node.contains(hit) ? [] : [[node.tagName, node.className, node.dataset.team, node.dataset.platform,
        hit?.tagName, hit?.className, y]];
    }),
  };
}

// Bridge only the current click to a fresh local service. No driver, no
// account, and no new HTTP endpoint for commands or pending answers.
async function manualReview(driver, capture, target) {
  const { evaluate, click, fill, key, wait } = driver;
  const local = await fixture({ authorize: () => ({ allowed: true, canManual: true, canEdit: true, canRecord: true }),
    delegateReadOnly: null, challengeEnabled: undefined, manualChallengeEnabled: true });
  const initial = await local.save(3);
  await evaluate('(async()=>{window.owner=api.mountAgentTeams(fixture,{read:async()=>(' + JSON.stringify(initial)
    + '),act:cmd=>new Promise((resolve,reject)=>{window.pending={cmd,resolve,reject}})});await owner.ready;fixture.scrollTop=0;return true})()');
  async function submit(key, type) {
    await click(target(key));
    await wait('!!window.pending', 'pending ' + key);
    const cmd = await evaluate('pending.cmd');
    assert.equal(cmd.type, type);
    const response = await local.service.act(scope, cmd);
    await evaluate('pending.resolve(' + JSON.stringify(response) + ');window.pending=null;true');
    await wait('!document.querySelector(".agent-teams [inert]")', key);
    assert(!await evaluate('!!document.querySelector(".agent-teams [role=alert]")'));
    return response;
  }
  await fill(target('issue'), '所有检查都通过了吗？');
  await fill(target('excerpt'), 'A passed.\nB pending. ' + 'long-reference-'.repeat(12));
  await capture('manual-start', true);
  await submit('start-manual', 'startManual');
  assert(await evaluate('document.activeElement.matches("[data-field^=team-verdict-]")'));
  await click(target('submit-manual'));
  await wait('!!window.pending', 'incomplete opinion');
  await assert.rejects(local.service.act(scope, await evaluate('pending.cmd')), { code: 'invalid' });
  await evaluate('pending.reject({code:"invalid"});window.pending=null;true');
  await wait('!!fixture.querySelector("[role=alert]")', 'validation message');
  assert(await evaluate('fixture.querySelector("[role=alert]").getBoundingClientRect().bottom <= innerHeight + 1'));
  assert.equal((await capture('manual-error', true)).focused, 'claim');
  await key('Tab', true);
  const verdict = '[data-field^=team-verdict-]';
  for (const [index, value] of ['supports', 'disputes', 'absent'].entries()) {
    assert(await evaluate('document.activeElement.matches("[data-field^=team-verdict-]")'));
    await click(verdict);
    await wait('document.activeElement.matches(".ds-picker-option")', 'verdict choices');
    await key(index === 2 ? 'End' : 'Home');
    if (index === 1) await key('ArrowDown');
    await key('Enter');
    await wait('document.activeElement.matches("[data-field^=team-verdict-]")', 'verdict focus');
    if (index < 2) {
      await fill(target('claim'), 'PRIVATE-' + index);
      await fill(target('evidenceRef'), 'Note ' + index + ' · 记录摘录');
    } else assert(await evaluate('!document.querySelector("[data-team=claim]").offsetWidth'));
    if (index === 0) {
      await click(target('answer-details-0'));
      await delay(400);
      await fill(target('quote'), 'B pending.');
      await fill(target('trigger'), 'Open report B');
      await delay(360);
      await capture('manual-entry', true);
    }
    const result = await submit('submit-manual', 'submitManual');
    if (index < 2) {
      assert.doesNotMatch(JSON.stringify(result), /PRIVATE-|Note [01]/);
      assert(!await evaluate('fixture.outerHTML.includes("PRIVATE-")||!!fixture.querySelector("input[data-team=claim]").value'));
      if (!index) await capture('manual-blind', true);
    } else {
      assert.deepEqual(result.runs[0].members.map(m => m.verdict || m.status), ['supports', 'disputes', value]);
      assert.equal(result.runs[0].usage.gaps, 1);
      assert.equal(result.runs[0].pairs.length, 1);
    }
  }
  await evaluate('fixture.scrollTop=0;true');
  assert.deepEqual((await capture('manual-conflict', true)).expanded, ['member-2']);
  assert(!await evaluate('!!fixture.querySelector("[data-team=challenge],[data-team=extra],[data-team=usage]")'));
  await click(target('opinions'));
  await delay(420);
  await click(target('member-0'));
  await delay(420);
  assert(await evaluate('fixture.textContent.includes("Open report B")'));
  await capture('manual-source', true);
  await click(target('manual-challenge'));
  await delay(420);
  assert(!await evaluate('fixture.querySelector(".at-evidence").textContent.includes("PRIVATE-1")'));
  await fill(target('claim'), 'Review B is incomplete');
  await fill(target('evidenceRef'), 'Report B · line 2');
  await capture('manual-challenge', true);
  const challenged = await submit('submit-challenge', 'challengeManual');
  assert.equal(challenged.runs[0].followup.answer.claim, 'Review B is incomplete');
  assert(!await evaluate('!!fixture.querySelector("[data-team=submit-challenge]")'));
  await click(target('comparison'));
  await delay(420);
  await fill(target('maxTokens'), '1000');
  await fill(target('durationMs'), '6000');
  await fill(target('judgeRef'), 'Blind check 9');
  for (const name of ['single', 'independent', 'extraBlind', 'challenge']) {
    await click(target('arm-' + name));
    await delay(390);
    await fill(target('arm-' + name) + ' + div [data-team=elapsedMs]', '3000');
  }
  await click(target('blinded'));
  await capture('manual-comparison', true);
  const paired = await submit('save-comparison', 'compareManual');
  assert.equal(paired.manualReport.triggered.count, 1);
  await click(target('report'));
  await delay(420);
  await evaluate('fixture.scrollTop=fixture.scrollHeight;true');
  await capture('manual-report', true);
  await click(target('record'));
  await delay(420);
  await fill(target('summary'), '暂缓通过');
  await fill(target('dissent'), 'B 仍有分歧');
  await fill(target('revisit'), '收到记录 B 后');
  const result = await submit('save-record', 'record');
  assert.equal(result.records[0].mode, 'manual');
  await click(target('history'));
  await delay(420);
  await click(target('decision-' + result.records[0].id));
  await delay(420);
  await evaluate('fixture.scrollTop=fixture.scrollHeight;true');
  await capture('manual-record', true);
  await click(target('source-' + result.records[0].id));
  assert.equal(await evaluate('document.activeElement.dataset.team'), 'opinions');
  assert.equal(local.calls.length, 0);
}

async function automaticReview(driver, capture, target, name) {
  const { reviewFixture, receipt } = require('./fixtures/agent-teams.cjs');
  const { evaluate, click, wait, fill, key, hover } = driver;
  let count = 0;
  const f = await reviewFixture({ dispatch(task) {
    if (++count === 3) throw Error('offline failure');
    return receipt(task);
  } });
  await evaluate('(async()=>{window.attached=null;window.owner=api.mountAgentTeams(fixture,{read:async()=>('
    + JSON.stringify(f.view) + '),material:()=>attached,act:cmd=>new Promise(resolve=>{window.pending={cmd,resolve}})});'
    + 'await owner.ready;fixture.scrollTop=0;return true})()');
  await click(target('edit'));
  await delay(400);
  await click(target('role-0'));
  await delay(400);
  const picker = '[data-field=team-reviewer-0]';
  await click(picker);
  await wait('document.activeElement.matches(".ds-picker-option")', 'reviewer option');
  await delay(250);
  await driver.screenshot(path.join(out, name + '-review-picker.png'));
  assert(await evaluate('[...document.querySelectorAll(".ds-picker-option")].every(node=>{const r=node.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})'));
  await key('End');
  await key('Escape');
  assert(await evaluate('document.activeElement.matches("' + picker + '")'));
  await click(picker);
  await wait('document.activeElement.matches(".ds-picker-option")', 'reviewer Tab');
  await key('Tab');
  assert.equal(await evaluate('document.activeElement.dataset.team'), 'duty');
  await click(target('edit'));
  await delay(400);
  await click(target('automatic'));
  await delay(400);
  await fill(target('review-issue'), f.command.issue);
  await click(target('preview-review'));
  await wait('!!fixture.querySelector("[role=alert]")', 'attachment missing');
  await capture('review-error');
  await evaluate('window.attached=' + JSON.stringify(f.snapshot) + ';true');
  await click(target('preview-review'));
  assert.equal(await evaluate('fixture.querySelector("[data-team=send-review]").disabled'), true);
  await key('Tab');
  await key('Tab');
  await wait('document.activeElement.dataset.team==="approve-review"', 'confirmation focus');
  await key('Space');
  await key('Tab');
  assert.equal(await evaluate('document.activeElement.dataset.team'), 'send-review');
  await evaluate('document.activeElement.scrollIntoView({block:"end"});fixture.scrollTop+=16;true');
  await delay(200);
  await capture('review-preview', true);
  assert.equal(count, 0);
  await hover(target('send-review'));
  await click(target('send-review'));
  await wait('!!window.pending', 'review confirmation');
  const cmd = await evaluate('pending.cmd');
  assert.equal(cmd.type, 'startReview');
  assert(!JSON.stringify(cmd).includes('selected-only'));
  assert(await evaluate('!!fixture.querySelector("[aria-busy=true]")'));
  const view = await f.act({ ...cmd, material: f.command.material });
  assert.equal(view.runs[0].usage.gaps, 1);
  await evaluate('pending.resolve(' + JSON.stringify(view) + ');window.pending=null;true');
  await wait('!!fixture.querySelector("[data-team=member-2]")', 'review results');
  await evaluate('fixture.scrollTop=0;true');
  await capture('review-result', true);
  await click(target('opinions'));
  await delay(400);
  await click(target('member-0'));
  await delay(400);
  await evaluate('fixture.querySelector("[data-team=opinions]").scrollIntoView({block:"start"});true');
  await capture('review-source', true);
  assert.equal(count, 3);
  await evaluate('owner.dispose();true');
  let dispatched = 0, cleaned = 0;
  const retry = await reviewFixture({ dispatch(task, { onCleanup }) {
    if (++dispatched === 3) return receipt(task);
    onCleanup(async () => { cleaned++; });
    throw Object.assign(Error(), { code: 'cleanup_pending' });
  } });
  const sealed = await retry.act(retry.command);
  await evaluate('(async()=>{window.owner=api.mountAgentTeams(fixture,{read:async()=>('
    + JSON.stringify(sealed) + '),act:cmd=>new Promise(resolve=>{window.pending={cmd,resolve}})});'
    + 'await owner.ready;fixture.scrollTop=0;return true})()');
  for (const remaining of [1, 0]) {
    await evaluate('fixture.querySelector("[data-team=retry-cleanup]").scrollIntoView({block:"center"});true');
    await click(target('retry-cleanup'));
    await wait('!!window.pending', 'cleanup command');
    const action = await evaluate('pending.cmd');
    assert.equal(action.type, 'cleanupReview');
    const confirmed = await retry.service.controlBound(action);
    await evaluate('pending.resolve(' + JSON.stringify(confirmed) + ');window.pending=null;true');
    await wait('fixture.querySelectorAll("[data-team=retry-cleanup]").length===' + remaining, 'remaining cleanups');
    assert.equal(await evaluate('fixture.innerText.includes("A 已通过")'), false);
    await capture('review-cleanup-' + remaining, true);
  }
  assert.equal(dispatched, 3);
  assert.equal(cleaned, 2);
}

async function platformReview(driver, platform, capture) {
  const { click, wait, evaluate, fill, key } = driver;
  const prior = platform.accepted.length;
  const mount = '(async()=>{const {mountAgentPlatform}=await import("/agent-platform.js");const context='
    + JSON.stringify(platform.a) + ';const {conversationId,...body}=context;window.owner=mountAgentPlatform(fixture,{'
    + 'onBack(){},async invoke(area,method,params){const response=await fetch("/api/agent-platform",{method:"POST",'
    + 'headers:{"x-pi-gui-token":"fixture","content-type":"application/json","x-pi-gui-planner-conversation":conversationId},'
    + 'body:JSON.stringify({...body,area,method,params})});const value=await response.json();'
    + 'if(!value.ok)throw Error(value.code);return value.result}});await owner.ready;return true})()';
  await evaluate(mount);
  await click('[data-value=teams]');
  await wait('!!document.querySelector("[data-team=automatic]")', 'platform team mount');
  const here = '[data-area=teams] ';
  await click(here + '.ap-material > summary');
  await fill(here + '[data-platform=files]', citationFile);
  await click(here + '.ap-material details > summary');
  await fill(here + '[data-platform=sections]', 'specs/复核.md:3-4');
  await click(here + '[data-platform=preview]');
  await wait('!!document.querySelector("[data-area=teams] [data-platform=attach]")', 'attachment');
  await click(here + '[data-platform=attach]');
  assert(await evaluate('!document.querySelector("[data-area=teams] .ap-material").open && '
    + '[...document.querySelectorAll("[data-area=teams] .ap-material button")].every(n=>!n.checkVisibility())'));
  if (!await evaluate('document.querySelector("[data-team=compose]").parentElement.open')) {
    await click('[data-team=compose]');
    await delay(400);
  }
  await click('[data-team=automatic]');
  await delay(400);
  await fill('[data-team=review-issue]', '所有检查都已通过吗？');
  await click('[data-team=preview-review]');
  await click('[data-team=approve-review]');
  assert.equal(platform.accepted.length, prior);
  await click('[data-team=send-review]');
  // The Windows fixture exercises the real private store and its repeated ACL reads.
  try {
    await until(() => evaluate('!fixture.querySelector("[data-team=send-review]") && !!fixture.querySelector("[data-team=opinions]")'
      + ' || !!fixture.querySelector(".agent-teams [role=alert]")'), 'platform seal', 90_000);
    assert.equal(await evaluate('fixture.querySelector(".agent-teams [role=alert]")?.textContent ?? null'), null);
  } catch (error) {
    await capture('platform-seal-failed', true);
    throw error;
  }
  assert.equal(platform.accepted.length, prior + 3);
  assert.equal(platform.registry.liveCount(), 0);
  await evaluate('document.querySelector("[data-area=teams]").scrollTop=0;true');
  await delay(420);
  assert(await evaluate('(()=>{const p=document.querySelector("[data-area=teams]");return p.scrollWidth<=p.clientWidth})()'));
  await capture('platform-sealed', true);
  await evaluate('owner.dispose();true');
  await evaluate(mount);
  await click('[data-value=teams]');
  await wait('!!fixture.querySelector("[data-team=opinions]")', 'reopened sealed review');
  assert.equal(platform.accepted.length, prior + 3);
  assert(await evaluate('!fixture.querySelector("[data-team=opinions]").parentElement.open'));
  await click('[data-team=opinions]');
  await delay(420);
  for (const [index, expected] of [[0, citationFile + ':2 · M1:L2'], [1, 'specs/复核.md:4 · M2:L2']]) {
    const target = '[data-team=member-' + index + ']';
    await click(target);
    if (index === 1) {
      assert(await evaluate('document.activeElement.matches(' + JSON.stringify(target) + ')'));
      await key('Space');
      await delay(420);
      assert(await evaluate('!document.querySelector(' + JSON.stringify(target) + ').parentElement.open'));
      await key('Enter');
    }
    await delay(420);
    const actual = await evaluate(`(()=> {
      const section = document.querySelector(${JSON.stringify(target)}).parentElement;
      const source = section.querySelector('code');
      source.scrollIntoView({block:"center"});
      return { checked: source.checkVisibility(), source: source.textContent,
        meta: source.nextElementSibling.textContent, font: getComputedStyle(source).fontFamily,
        wrap: getComputedStyle(source).overflowWrap, links: section.querySelectorAll('a').length };
    })()`);
    assert.equal(actual.source, expected);
    assert.equal(actual.checked, true);
    assert.equal(actual.wrap, 'anywhere');
    assert.match(actual.font, /OpenMono/i);
    assert.equal(actual.links, 0);
    assert.match(actual.meta, index === 0 ? /^(文件 · 工作区|File · Working tree)$/
      : /^(规范选区 · 选区 3–4 · 工作区|Spec excerpt · Selection 3–4 · Working tree)$/);
    await capture('platform-reopened-citation-' + index, true);
    if (index === 0) { await click(target); await delay(420); }
  }
  await evaluate('owner.dispose();true');
}

const citationFile = 'evidence/回归-' + 'long-review-source-'.repeat(4) + 'checks.txt';

async function main() {
  const { teamPlatform } = require('./fixtures/agent-teams.cjs');
  const platform = await teamPlatform((req, res) => {
    if (req.url === '/') { res.setHeader('content-type', 'text/html'); return res.end(page); }
    const mime = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' }[path.extname(req.url)];
    const file = path.resolve(pub, '.' + req.url);
    if (!mime || !/^\/[a-zA-Z0-9./_-]+$/.test(req.url) || !file.startsWith(pub + path.sep) || !fs.existsSync(file)) {
      res.writeHead(404); return res.end();
    }
    res.setHeader('content-type', mime);
    res.end(fs.readFileSync(file));
  });
  const cwd = platform.a.workspace.cwd;
  for (const name of ['evidence', 'specs']) fs.mkdirSync(path.join(cwd, name));
  fs.writeFileSync(path.join(cwd, citationFile), 'Selected reference\nA passed\nselected-only\n');
  fs.writeFileSync(path.join(cwd, 'specs/复核.md'), 'Unselected beginning\n# Review\nA passed\nB pending\nUnselected ending');
  const f = await fixture();
  const empty = await f.read();
  const preset = await f.save();
  const ready = await f.start();
  const result = await f.act({ type: 'challenge', runId: ready.runs[0].id, from: 0, to: 1 });
  const partial = await fixture({ delegateReadOnly: (owner, request) => request.role.name === 'Review 4'
    ? { status: 'absent' } : reply(request, { claim: request.role.name + ' · ' + 'LongSource'.repeat(24) }) });
  await partial.save(12);
  const states = { empty, preset, ready, result, partial: await partial.start(), disabled: { ...preset, capability: null, reason: 'no_delegate' } };
  const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    source: 'task detail component with production CSS, offline TEMP data', platform: process.platform, states: [],
    files: Object.fromEntries(fs.readdirSync(pub).filter(name => /^agent-teams/.test(name)).map(name =>
      [name, createHash('sha256').update(fs.readFileSync(path.join(pub, name))).digest('hex')])) };
  report.files['server/agent-teams/review.js'] = createHash('sha256')
    .update(fs.readFileSync(path.join(root, 'server/agent-teams/review.js'))).digest('hex');
  let driver;
  try {
    const { baseUrl } = platform;
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), env: process.env, baseUrl });
    const { cdp, evaluate, click, key, screenshot, wait, hover, press, release } = driver;
    report.browser = (await cdp.send('Browser.getVersion')).product;
    await cdp.send('Page.navigate', { url: baseUrl + '/' });
    await wait('document.readyState==="complete" && !!document.querySelector("#fixture")', 'fixture ready');
    await evaluate('(async()=>{window.api=await import("/agent-teams.js");window.lang=await import("/ui-language.js");'
      + 'window.states=' + JSON.stringify(states) + ';window.mount=async name=>{window.owner=api.mountAgentTeams(fixture,{'
      + 'read:async()=>{if(name==="error")throw Error();return states[name]},act:async cmd=>{if(cmd.type==="challenge")return states.result;throw Error()}});'
      + 'await owner.ready;fixture.scrollTop=0;await document.fonts.ready;return true};return true})()');
    const target = name => '[data-team="' + name + '"]';
    const picker = '[data-field=team-conflict]';
    for (const [width, height, lang, scale] of [[1320, 820, 'zh-CN', 1], [700, 600, 'zh-CN', 1], [700, 600, 'en', 1.2]]) {
      for (const theme of ['light', 'dark']) {
        const name = [width, lang, theme].join('-');
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: lang === 'en' ? 'reduce' : 'no-preference' }] });
        await evaluate('lang.setUiLanguage("' + lang + '");document.documentElement.dataset.theme="' + theme +
          '";document.documentElement.style.setProperty("--font-scale","' + scale + '");true');
        async function capture(state, save = false) {
          const row = await evaluate('(' + inspect + ')()');
          report.states.push({ state, ...row, hit: row.misses.length === 0 });
          if (save) await screenshot(path.join(out, name + '-' + state + '.png'));
          assert.equal(row.overflow, 0, name + '-' + state);
          if (state !== 'opening' && state !== 'pressed') assert.deepEqual(row.misses, [], name + '-' + state + '-hit');
          for (const text of row.text) assert.ok(text.ratio >= 4.5, name + '-' + state + '-' + text.selector + '-' + text.ratio);
          return row;
        }
        for (const state of ['empty', 'error', 'disabled', 'partial', 'ready']) {
          await evaluate('mount("' + state + '")');
          await delay(80);
          const info = await capture(state, state === 'ready' || state === 'partial' || width === 1320);
          if (state === 'partial') assert.deepEqual(info.expanded, ['member-3']);
          if (state === 'disabled') assert.equal(await evaluate('document.querySelector("[data-team=start]").disabled'), true);
        }
        await evaluate('mount("preset")');
        await click(target('edit'));
        await delay(420);
        await click(target('role-0'));
        await delay(420);
        await capture('editor', true);
        await evaluate('mount("ready")');
        await key('Tab');
        await wait('document.activeElement.matches(":focus-visible")', 'keyboard focus');
        await capture('focus');
        await click(picker);
        await wait('document.activeElement.matches(".ds-picker-option")', 'picker option');
        assert(await evaluate('[...document.querySelectorAll(".ds-picker-option")].every(node=>{const r=node.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight})'));
        await key('End');
        await key('Escape');
        assert(await evaluate('document.activeElement.matches("[data-field=team-conflict]")'));
        await click(picker);
        await wait('document.activeElement.matches(".ds-picker-option")', 'picker Tab');
        await key('Tab');
        await wait('document.activeElement.dataset.team==="extra"', 'picker Tab advances');
        await key('Tab', true);
        await key('Enter');
        await wait('document.activeElement.matches(".ds-picker-option")', 'reopen');
        await click(target('usage'));
        await delay(420);
        assert(await evaluate('!document.querySelector(".ds-picker-option:focus")'));
        await hover(target('refresh'));
        await delay(200);
        await capture('hover');
        const pos = await press(target('refresh'));
        await capture('pressed');
        await release(pos);
        await delay(150);
        await click(target('challenge'));
        await wait('!!document.querySelector("[data-team=response]")', 'challenge returned');
        await click(target('opinions'));
        await delay(80);
        await capture('opening');
        await click(target('opinions'));
        await delay(420);
        assert.equal((await capture('reversed')).animations, 0);
        await click(target('opinions'));
        await delay(400);
        await click(target('member-1'));
        await delay(420);
        await capture('source', true);
        await click(target('record'));
        await delay(420);
        await evaluate('document.querySelector("[data-team=save-record]").scrollIntoView({block:"end"});true');
        await capture('record', true);
        await manualReview(driver, capture, target);
        await automaticReview(driver, capture, target, name);
        await evaluate('owner.dispose();true');
        await platformReview(driver, platform, capture);
        assert.equal(await evaluate('document.querySelectorAll(".agent-teams, .ds-picker-menu").length'), 0);
      }
    }
    assert.equal(driver.blocked.length, 0);
    console.log(report.browser, report.states.length, 'states checked');
  } finally {
    if (driver) report.close = await driver.close();
    await platform.close();
    fs.writeFileSync(path.join(world, 'report.json'), JSON.stringify(report, null, 2));
    console.log('Evidence', out);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
