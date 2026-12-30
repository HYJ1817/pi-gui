'use strict';

// Opt-in only: node tests/project-tasks-shots.cjs
// Real Chromium and public/index.html. This measures renderer requests, not
// subprocess or disk effects of the production server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const { buildFixture } = require('./project-tasks-fixture.cjs');

const root = path.join(__dirname, '..');
const verification = process.argv.includes('--verification');
const world = testTemp('pi-project-tasks-', { evidence: true });
const out = path.join(world, 'evidence');
fs.mkdirSync(out);
console.log('Evidence', out);

function sources() {
  const files = ['tests/project-tasks-shots.cjs', 'tests/project-tasks-fixture.cjs',
    'public/app.js', 'public/api.js', 'public/index.html', 'public/session-board-model.js',
    'public/planner.js', 'public/ui/workspace-surface.js', 'public/subagent-receipts.js',
    'public/ui/settings-surface.js', 'public/runtime-conversation.js', 'public/subagent-tasks.js',
    'public/session-plans.js', 'public/usage.js', 'public/git.js', 'public/skills/page.js', 'public/tokens.css', 'public/ui/primitives.css',
    'server/planner/project-tasks.js', 'server/planner/model.js', 'server/ordinary-sessions.js',
    'public/session-delivery.js', 'public/session-delivery.css', 'public/verification-evidence.js',
    'public/planner-review.js', 'server/planner/review.js', 'lib/verification-evidence.js'];
  for (const file of fs.readdirSync(path.join(root, 'public'))) {
    if (file.startsWith('project-task')) files.push('public/' + file);
  }
  return Object.fromEntries(files.map(file => [file, createHash('sha256')
    .update(fs.readFileSync(path.join(root, file))).digest('hex')]));
}

const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  source: sources(), platform: process.platform, inputs: 'CDP keyboard / pointer, isolated fetch and SSE',
  screenshots: [], checks: [], errors: [], calls: [], network: [], passed: false };
function check(label, passed, evidence) {
  report.checks.push({ label, passed: !!passed, evidence });
  if (!passed) console.error('FAIL', label, evidence);
}

function inspect() {
  const panel = document.querySelector('.project-tasks:not([hidden])');
  const rect = node => {
    const r = node.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height].map(Math.round);
  };
  const nodes = selector => [...document.querySelectorAll(selector)].filter(el => el.offsetWidth);
  const view = document.documentElement, focus = document.activeElement;
  const buttons = nodes('.project-tasks button').filter(el => !el.matches('.project-task-row'));
  const rows = nodes('.project-task-row');
  // Composite computed CSS colors through ancestor surfaces (including
  // transparent layers). Does not measure glyph antialiasing or native glass.
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const colors = new Map();
  function over(color, base) {
    if (!colors.has(color)) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      colors.set(color, context.getImageData(0, 0, 1, 1).data);
    }
    const rgba = colors.get(color);
    return base.map((v, i) => (v + (rgba[i] - v) * rgba[3] / 255));
  }
  function luminance(rgb) {
    return rgb.reduce((l, v, i) => {
      const c = v / 255;
      return l + [0.2126, 0.7152, 0.0722][i] * (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
    }, 0);
  }
  const contrast = nodes('.project-tasks :is(.pt-note,.pt-title,.pt-state,.pt-meta,.pt-fact,h2)').filter(n => n.innerText)
    .map(n => {
      const layers = [];
      for (let p = n; p; p = p.parentElement) layers.unshift(getComputedStyle(p).backgroundColor);
      const bg = layers.reduce((base, color) => over(color, base), [255, 255, 255]);
      const a = luminance(over(getComputedStyle(n).color, bg)), b = luminance(bg);
      return { cls: n.className, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
    }).sort((a, b) => a.ratio - b.ratio)[0];
  return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, theme: view.dataset.theme,
    lang: view.lang, reduced: matchMedia('(prefers-reduced-motion:reduce)').matches,
    scale: getComputedStyle(view).getPropertyValue('--font-scale'), focus: focus.id || focus.className,
    focusVisible: focus.matches(':focus-visible'), outline: getComputedStyle(focus).outline, view: pt.view(),
    panel: panel && rect(panel), firstRow: rows.length ? rect(rows[0]) : null, rows: rows.length,
    font: panel && getComputedStyle(panel).fontFamily, contrast,
    overflow: Math.max(...[view, ...nodes('.project-tasks,.project-task-detail,.project-task-row')].map(el => el.scrollWidth - el.clientWidth)),
    buttons: buttons.map(el => {
      const r = el.getBoundingClientRect();
      return { cls: el.className, disabled: el.disabled, rect: rect(el),
        hit: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
    }) };
}

function chatState() {
  const runtime = pt.view() === 'runtime';
  const scroll = document.querySelector(runtime ? '#runtimeView .rtc-output' : '#stream');
  const input = document.querySelector(runtime ? '#runtimeView .rtc-composer textarea' : '#input');
  const chars = [...document.querySelectorAll((runtime ? '#runtimeView' : '#chatView')
    + ' [data-tf-active=true] .thinking-float-ch')].filter(el => el.offsetWidth);
  const box = input.closest(runtime ? '.rtc-composer' : '#chatComposer').getBoundingClientRect();
  return { view: pt.view(), id: runtime ? document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId : null,
    bottomGap: Math.round(innerHeight - box.bottom),
    focused: document.activeElement === input, draft: input.value, selection: [input.selectionStart, input.selectionEnd],
    top: scroll.scrollTop, max: scroll.scrollHeight - scroll.clientHeight,
    history: (scroll.textContent.match(/检查消息列表第/g) || []).length,
    thinking: chars.length, animations: chars.flatMap(el => el.getAnimations()).filter(a => a.playState === 'running').length };
}

async function exercise(driver, baseUrl) {
  const { cdp, evaluate: js, wait, key, click, fill, screenshot } = driver;
  const shot = async name => {
    await js('document.fonts.ready.then(() => true)');
    await sleep(250);
    const data = await js('(' + inspect + ')()');
    await screenshot(path.join(out, name + '.png'));
    report.screenshots.push({ name, ...data });
    console.log(name, data.view, data.rows, data.focus);
    check(name + ' viewport', data.overflow <= 1 && (!data.panel || data.panel[2] && data.panel[0] >= 0
      && data.panel[0] + data.panel[2] <= data.width + 1), data.overflow);
    if (data.panel) {
      const blocked = data.buttons.filter(b => !b.disabled && b.rect[1] >= 0 && b.rect[1] + b.rect[3] <= data.height && !b.hit);
      check(name + ' visible actions hit', !blocked.length, blocked);
      check(name + ' text contrast', data.contrast?.ratio >= 4.5, data.contrast);
    }
  };
  const size = async (width, theme, lang = 'zh-CN') => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 700 ? 600 : 820,
      deviceScaleFactor: 1, mobile: false });
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion',
      value: lang === 'en' ? 'reduce' : 'no-preference' }] });
    await js('(async()=>{ (await import("/ui-language.js")).setUiLanguage("' + lang + '"); '
      + 'document.documentElement.dataset.theme="' + theme + '"; document.documentElement.style.setProperty("--font-scale","'
      + (lang === 'en' ? 1.2 : 1) + '"); return true })()');
    await sleep(200);
  };
  const state = () => js('(' + chatState + ')()');
  const load = async (suffix = '') => {
    await cdp.send('Page.navigate', { url: baseUrl + '/' + suffix });
    await wait('document.readyState === "complete" && window.extensionTest?.sources.length && document.querySelector("#stream")?.textContent.includes("检查消息列表")', 'Classic history');
    await sleep(500);
    await js('extensionTest.emit({type:"execution_branch",bridgeRun:1,legacyOwner:extensionTest.legacyOwner,_seq:0,executionClassic:{branchEpoch:2,sessionId:"classic",observedAt:Date.now()}})');
    await sleep(150);
  };
  const archive = async () => report.calls.push(...await js('pt.calls.splice(0)'));
  const prepare = async name => {
    const classic = name === 'classic';
    const input = classic ? '#input' : '#runtimeView .rtc-composer textarea';
    const stream = classic ? '#stream' : '#runtimeView .rtc-output';
    if (!classic) {
      await js('pt.focus("A").then(() => true)');
      await wait('pt.view()==="runtime" && document.querySelector("#runtimeView .rtc-output")?.textContent.includes("检查消息列表")', 'Runtime history');
    }
    await js('pt.think("' + name + '")');
    await sleep(400);
    // The shared fill() first scrolls *all* ancestors to center, including
    // overflow:hidden on the Runtime view. Use the already visible composer.
    const point = await js('(() => { const el=document.querySelector(' + JSON.stringify(input) + ');'
      + 'const r=el.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;'
      + 'return el===document.elementFromPoint(x,y) ? {x,y} : null })()');
    assert.ok(point, name + ' composer visible');
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
    await driver.release(point);
    await cdp.send('Input.insertText', { text: '保留 ' + name + ' 的草稿 · draft' });
    await shot(name + '-thinking');
    await js('document.activeElement.setSelectionRange(2,5);document.querySelector("' + stream + '").scrollTop=307');
    await sleep(280);
    const before = await state();
    assert.ok(before.top > 0 && before.max > before.top + 50 && before.focused && before.history > 1
      && before.thinking && before.animations, JSON.stringify(before));
    return before;
  };

  const phase = name => js('pt.phase=' + JSON.stringify(name));
  const mode = name => js('pt.mode=' + JSON.stringify(name));
  const visible = selector => 'document.querySelector(' + JSON.stringify(selector) + ')?.offsetWidth > 0';
  const contains = term => 'pt.body().includes(' + JSON.stringify(term) + ')';
  const refresh = '.project-tasks-refresh', search = '.project-tasks-search input';
  const alt2 = async () => {
    for (const type of ['keyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent',
      { type, key: '2', code: 'Digit2', windowsVirtualKeyCode: 50, modifiers: 1 });
  };
  const open = async (name, via = 'project') => {
    if (via === 'settings') {
      await phase('settings');
      await click('#navGlobalMore');
      await wait(visible('#settingsSearchInput'), 'settings');
      await fill('#settingsSearchInput', 'planner');
      await wait(visible('#navPlanner'), 'settings search');
    }
    await phase('browse');
    const count = await js('pt.calls.length');
    const start = performance.now();
    if (via === 'shortcut') await alt2();
    else await click(via === 'settings' ? '#navPlanner' : '#projectTasks');
    await wait(visible(search) + ' && pt.calls.length>' + count, via + ' opens list');
    const data = await js('({view:pt.view(),instances:document.querySelectorAll(".project-tasks").length,'
      + 'calls:pt.calls.slice(' + count + ').filter(c=>c.pathname==="/api/plans/project-tasks/list")})');
    data.msToObservedList = Math.round(performance.now() - start);
    check(name + ' ' + via + ' opens one scoped instance', data.view === (via === 'settings' ? 'planner' : 'tasks')
      && data.instances === 1 && data.calls.length === 1 && data.calls[0].scope === name && data.calls[0].scopeMatches, data);
  };
  const back = async (before, label, escape = false) => {
    await phase('return');
    if (escape) await key('Escape');
    else await click('.project-tasks-back');
    await wait('["runtime","chat"].includes(pt.view())', 'return ' + label);
    await sleep(320);
    const after = await state();
    check(label + ' disposes task DOM', await js('!document.querySelector(".project-task-row,.project-task-detail")'));
    const keys = ['view', 'id', 'draft', 'history', 'top', 'focused', 'bottomGap'];
    check(label + ' restores chat', keys.every(k => before[k] === after[k])
      && String(after.selection) === String(before.selection) && after.animations > 0 && after.thinking === before.thinking,
    { before, after });
    await phase('setup');
  };
  const detail = async () => wait(visible('.project-task-detail') + ' && ' + visible('.project-task-open'), 'detail');
  const focusReview = async () => {
    await fill(search, '修复重复提醒');
    await key('Tab');
    await key('ArrowRight');
    assert.ok(await js('document.activeElement.matches("[data-lane=todo][aria-pressed=true]")'));
    await key('ArrowLeft');
    await key('Tab', true);
    assert.ok(await js('document.activeElement.matches(".project-tasks-search input")'));
    for (let i = 0; i < 5; i++) await key('Tab');
    await key('ArrowDown');
    assert.ok(await js('document.activeElement.innerText.includes("历史尝试")'));
    await key('ArrowUp');
    assert.ok(await js('document.activeElement.matches(".project-task-row:focus-visible") && document.activeElement.innerText.includes("待审阅")'));
  };
  const review = async name => {
    await focusReview();
    await shot(name + '-focus');
    await key('Enter');
    await detail();
    await shot(name + '-attempt');
    check(name + ' second attempt facts', await js('["第 2 次","待审阅","执行成功","验证未确认"].every(t=>document.querySelector(".project-task-detail").innerText.includes(t))'));
    await key('Escape');
    check(name + ' Escape to same row', await js('document.activeElement.matches(".project-task-row") && document.activeElement.innerText.includes("待审阅")'));
    await key('Enter');
    await detail();
    await phase('planner');
    await click('.project-task-open');
    const target = '.planner-attempt[data-task-id="alerts"][data-attempt="2"]';
    await wait(visible(target + ' .planner-attempt-body'), 'Planner attempt 2');
    await shot(name + '-planner');
    check(name + ' exact review focused', await js('document.activeElement===document.querySelector('
      + JSON.stringify(target + ' .planner-attempt-toggle') + ')'));
    await phase('browse');
    await click('.planner-return-tasks');
    await wait(visible(search) + ' && ' + contains('修复重复提醒'), 'return to project tasks');
    check(name + ' restores search and review focus', await js('document.querySelector(".project-tasks-search input").value==="修复重复提醒"'
      + ' && document.activeElement.matches(".project-task-row") && document.activeElement.innerText.includes("待审阅")'));
  };
  // node tests/project-tasks-shots.cjs --verification
  if (verification) {
    for (const [width, theme, lang] of [[1320, 'light', 'zh-CN'], [700, 'dark', 'zh-CN'], [700, 'light', 'en']]) {
      const label = [width, theme, lang].join('-');
      const warning = lang === 'en' ? 'Command passed, result version unconfirmed' : '命令通过，结果版本待核对';
      await load();
      await size(width, theme, lang);
      await open('classic');
      await wait(contains('修复重复提醒'), 'tasks loaded');
      const scenarios = [['mismatch', '修复重复提醒'], ['legacy', '回归重连'], ['matched', '整理消息历史']];
      for (const [scenario, title] of scenarios) {
        await fill(search, title);
        await wait('document.querySelector(".project-task-row")?.innerText.includes(' + JSON.stringify(title) + ')', title);
        const hint = await js('document.querySelector(".project-task-row .pt-body").title');
        await click('.project-task-row');
        await detail();
        const fact = await js('document.querySelector(".project-task-detail .pt-fact").innerText');
        const expected = scenario === 'matched' ? (lang === 'en' ? 'Verification passed' : '验证通过') : warning;
        check(label + ' task ' + scenario, hint.includes(fact) && fact.includes(expected)
          && (scenario === 'matched' || !/验证通过|Verification passed/.test(fact)), fact);
        await shot(label + '-task-' + scenario);
        await key('Escape');
      }
      await click('.project-tasks-back');
      await wait('pt.view()==="chat"', 'Classic restored');
      await phase('delivery');
      await js('import("/session-changes-panel.js").then(m=>{m.openSessionChangesPanel();return true})');
      const tab = '.session-change-tabs [id$="-delivery"]';
      await wait(visible(tab), 'delivery tab');
      await click(tab);
      const field = '.delivery-attempt .delivery-value';
      for (const [scenario, title] of scenarios) {
        if (scenario !== 'mismatch') await click('.delivery-pager button:last-child');
        await wait(visible(field) + ' && document.querySelector(".delivery-attempt").innerText.includes('
          + JSON.stringify(title) + ')', 'delivery verification');
        await js('document.querySelector(".delivery-attempt .delivery-value").scrollIntoView({block:"center"})');
        await shot(label + '-' + scenario);
        const result = await js(`(() => {
          const el = document.querySelector(".delivery-attempt .delivery-value");
          const r = el.getBoundingClientRect(), body = el.closest(".session-change-body");
          return { text: el.innerText, tone: el.dataset.tone, color: getComputedStyle(el).color,
            visible: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
            overflow: body.scrollWidth - body.clientWidth };
        })()`);
        const valid = scenario === 'matched';
        check(label + ' delivery ' + scenario, result.visible && result.overflow <= 1
          && result.tone === (valid ? 'ok' : 'warn')
          && result.text === (valid ? (lang === 'en' ? 'Passed' : '通过') : warning), result);
      }
      await archive();
    }
    return;
  }
  await load();
  await size(1320, 'light');
  for (const name of ['classic', 'A']) {
    const before = await prepare(name);
    await open(name);
    await wait(contains('待审阅') + ' && ' + contains('原生任务'), 'scoped sources');
    await shot(name + '-tasks');
    await review(name);
    await back(before, name);
    await shot(name + '-return');
    for (const via of ['settings', 'shortcut']) {
      await open(name, via);
      await wait(contains('待审阅') + ' && ' + contains('原生任务'), via + ' sources');
      await shot(name + '-' + via);
      await back(before, name + '-' + via, via === 'shortcut');
    }
  }
  const first = '.project-task-row:first-child';
  const reload = async (status, expected) => {
    await mode(status);
    await click(refresh);
    await wait(contains(expected), status + ' ' + expected);
  };
  const leave = async () => {
    await phase('return');
    await click('.project-tasks-back');
    await wait('pt.view()==="runtime"', 'return to runtime');
    await sleep(300);
    await phase('setup');
  };
  for (const [width, lang] of [[1320, 'zh-CN'], [700, 'zh-CN'], [700, 'en']]) {
    for (const theme of ['light', 'dark']) {
      const label = [width, lang, theme].join('-');
      await size(width, theme, lang);
      await mode('success');
      await open('A', width === 700 && lang === 'zh-CN' ? 'project' : 'shortcut');
      await wait(contains('修复重复提醒'), label + ' loaded');
      await shot(label + '-list');
      const point = await driver.press(first);
      check(label + ' pressed', await js('document.querySelector(".project-task-row").matches(":hover:active")'));
      await driver.release(point);
      await detail();
      await shot(label + '-review');
      await key('Escape');
      await click('.project-task-row:nth-child(2)');
      await detail();
      await shot(label + '-long');
      check(label + ' long title and action', await js('document.querySelector(".project-task-detail h2").textContent.includes("CrossWorkspace")'));
      await key('Escape');
      if (lang === 'zh-CN') {
        const next = await js('pt.held.length');
        await reload('hold', '正在读取');
        await shot(label + '-loading');
        check(label + ' disabled while loading', await js('document.querySelector(".project-tasks-refresh").disabled && document.querySelector(".pt-list").getAttribute("aria-busy")==="true"'));
        await js('pt.release(' + next + ')');
        await wait(contains('迟到记录-A'), 'delivered controlled response');
        for (const [status, expected] of [['error', '读取失败'], ['partial', '部分计划'], ['unverified', '工作树尚未核实']]) {
          await reload(status, expected);
          await shot(label + '-' + status);
          check(label + ' ' + status + ' not empty', await js('!pt.body().includes("暂无任务") && !pt.body().includes("共 0 条")'));
        }
        await reload('success', '共 6 条');
        check(label + ' recovered', await js('!pt.body().includes("部分结果") && !pt.body().includes("读取失败")'));
      }
      await leave();
      if (lang === 'en') {
        const reduced = await state();
        check(label + ' reduced motion', reduced.thinking && !reduced.animations, reduced);
      }
    }
  }

  await size(1320, 'dark');
  await mode('many');
  await open('A');
  await wait(contains('还有计划未加载'), 'page 1');
  await shot('large-page-1');
  const rowCount = () => js('document.querySelectorAll(".project-task-row").length');
  const beforeCount = await rowCount();
  const beforeCalls = await js('pt.calls.length');
  await click('.pt-expand');
  const expanded = await rowCount();
  check('bounded local expansion', beforeCount > 0 && beforeCount < expanded && expanded < 500
    && beforeCalls === await js('pt.calls.length'), { beforeCount, expanded });
  const top = await js('document.querySelector(".pt-page").scrollTop');
  await key('Enter');
  await detail();
  await key('Escape');
  const restored = await js('document.querySelector(".pt-page").scrollTop');
  check('restore list anchor', top > 0 && top === restored && await js('document.activeElement.matches(".project-task-row")'), { top, restored });
  await fill(search, '末页待审');
  await shot('large-unloaded');
  check('incomplete search distinguishes empty', await js('pt.body().includes("没有匹配项") && pt.body().includes("还有计划未加载")'));
  await click('.project-tasks-more');
  await wait(contains('末页待审 501'), 'page 2');
  await shot('large-page-2');
  check('501st plan has one review and one past attempt', await rowCount() === 2
    && await js('!pt.body().includes("还有计划未加载") && [...document.querySelectorAll(".project-task-row")].every((r,i)=>'
      + 'r.innerText.includes("末页待审 501") && r.innerText.includes(i?"历史尝试":"待审阅") && r.innerText.includes(i?"第 1 次":"第 2 次"))'));
  await click('[data-lane="todo"]');
  check('501st review only in attention lane', await rowCount() === 1 && await js('pt.body().includes("第 2 次")'));
  await click(first);
  await detail();
  await shot('large-final-attempt');
  await phase('planner');
  await click('.project-task-open');
  await wait(visible('.planner-attempt[data-task-id="alerts"][data-attempt="2"] .planner-attempt-body'), '501st attempt');
  await shot('large-planner');
  check('last plan in Planner', await js('document.activeElement.closest(".planner-attempt")?.dataset.attempt==="2"'
    + ' && document.querySelector(".ext-item.on")?.innerText.includes("#501")'));
  await phase('browse');
  await click('.planner-return-tasks');
  await wait(contains('末页待审 501'), 'page 2 after Planner');
  await shot('large-restored');
  check('last plan restored', await rowCount() === 1 && await js('document.activeElement.matches(".project-task-row")'
    + ' && document.activeElement.innerText.includes("第 2 次") && document.querySelector(".project-tasks-search input").value==="末页待审"'));
  await leave();

  const switchTo = async name => {
    await phase('switch');
    await js('pt.focus("' + name + '").then(()=>true)');
    await wait('pt.view()==="runtime" && document.querySelector("#runtimeView .runtime-conversation")?.dataset.conversationId===pt.ids.' + name,
      'switched to ' + name);
  };
  for (const order of [[0, 1, 2], [2, 1, 0]]) {
    const offset = await js('pt.held.length');
    await mode('hold');
    await open('A');
    await switchTo('B');
    await open('B');
    await switchTo('A');
    await mode('fresh');
    await open('A');
    const observations = [];
    for (const index of order) {
      await js('pt.release(' + (index + offset) + ')');
      await sleep(100);
      observations.push(await js('({current:pt.body().includes("当前记录-A"),stale:/迟到记录|Planner · B/.test(pt.body()),view:pt.view()})'));
    }
    check('A-B-A ' + order.join(''), observations.every((o, i) => !o.stale && o.view === 'tasks'
      && o.current === (i >= order.indexOf(2))), observations);
    await shot('race-' + order.join(''));
    await leave();
  }

  await mode('success');
  await open('A');
  await js('pt.approval()');
  await wait(contains('待审批'), 'live approval');
  await shot('approval');
  await fill(search, '待审批');
  await click(first);
  await detail();
  check('approval distinct from review', await js('pt.body().includes("待审批") && !/待审阅|此提示只应/.test(pt.body())'));
  await phase('return');
  await click('.project-task-open');
  await wait('pt.view()==="runtime" && document.activeElement.matches(".rtc-approval") && document.activeElement.innerText.includes("此提示只应")', 'original approval');
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 300 });
  await shot('approval-location');
  await switchTo('B');
  await sleep(300);
  await mode('empty');
  for (const theme of ['light', 'dark']) {
    await size(700, theme);
    await open('B', 'shortcut');
    await wait(contains('当前项目暂无任务'), 'confirmed empty');
    await shot(theme + '-empty');
    await leave();
  }
  assert.ok(await js('pt.cold()'));
  await open('B', 'shortcut');
  await wait(contains('会话任务尚未核实'), 'cold cache');
  await shot('cold-cache');
  check('cold cache is not empty', await js('!pt.body().includes("暂无任务")'));
  await mode('success');
  await click(refresh);
  await wait(contains('待审阅'), 'same name in B');
  check('B has only its own plans', await js('pt.body().includes("Planner · B") && !pt.body().includes("Planner · A")'));
  await reload('stale', '工作区已变化');
  await shot('stale');
  check('stale workspace clears tasks', await rowCount() === 0 && await js('document.querySelector(".project-tasks-refresh").disabled'));
  await leave();
  await size(1320, 'light');
  await mode('success');
  await open('B', 'settings');
  await wait(contains('待审阅'), 'settings task before sleeping');
  // Registry retirement independently refreshes sidebar history. Isolate
  // that external event from both navigation legs and check its own budget.
  await phase('retire');
  check('covered session becomes dormant', await js('pt.sleepB()'));
  await sleep(650);
  await phase('browse');
  await click('#settingsSearchInput');
  await key('Escape');
  check('Escape clears settings search before leaving', await js('pt.view()==="planner" && !document.querySelector("#settingsSearchInput").value'));
  await phase('return');
  await key('Escape');
  await wait('pt.view()==="runtime"', 'settings menu Escape to dormant session');
  await sleep(350);
  check('settings menu Escape does not resume', await js('!pt.calls.some(c => c.phase==="return" && c.action==="resume")'));
  check('dormant history still visible', await js('document.querySelector("#runtimeView .rtc-output").innerText.includes("检查消息列表")'));
  await shot('sleeping-return');
  await archive();
  const retirement = report.calls.filter(c => c.phase === 'retire');
  check('retirement only refreshes sidebar and saved history', retirement.length <= 2 && retirement.every(c =>
    c.method === 'GET' && ['/api/sessions', '/api/runtime-sessions'].includes(c.pathname)), retirement);
  const queries = report.calls.filter(c => c.pathname === '/api/plans/project-tasks/list');
  check('all pages bound', queries.length && queries.every(c => c.method === 'GET' && c.scopeMatches && c.returned));
  const pages = [[0, 500, true], [500, 1, false]];
  assert.deepEqual(queries.filter(c => c.mode === 'many').map(c => [c.start, c.count, c.hasMore]), [...pages, ...pages]);
  for (const phase of ['browse', 'return', 'settings']) {
    const calls = report.calls.filter(c => c.phase === phase);
    const update = c => c.method === 'GET' && ['/api/update', '/api/pi-update'].includes(c.pathname);
    const diagnostics = c => c.method === 'POST' && c.pathname === '/api/logs/events' && c.failureReport;
    const focus = c => c.pathname === '/api/runtime-sessions' && c.method === 'POST'
      && c.action === (phase === 'return' ? 'focus' : 'blur') && !c.command;
    const unexpected = calls.filter(c => !update(c) && !diagnostics(c) && !focus(c)
      && !(phase === 'browse' && queries.includes(c)));
    const stats = { total: calls.length, taskReads: calls.filter(c => queries.includes(c)).length,
      resourceFocusChanges: calls.filter(focus).length, startupUpdates: calls.filter(update).length,
      diagnostics: calls.filter(diagnostics).length, unexpected };
    check(phase + ' no get_session_stats or Git', !calls.some(c => c.command === 'get_session_stats'
      || c.action === 'get_session_stats' || c.pathname.startsWith('/api/git')));
    check(phase + ' no business writes, starts, models or extra reads', !unexpected.length, stats);
  }
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, 'visual-harness.cjs')], {
    cwd: world, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, VISUAL_PUBLIC_ROOT: path.join(root, 'public'),
      HARNESS_PORT: '0', VISUAL_UPLOAD_DIR: path.join(world, 'uploads') },
  });
  let driver;
  try {
    const baseUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('harness timeout')), 15000);
      server.stdout.on('data', chunk => {
        const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        if (url) { clearTimeout(timer); resolve(url); }
      });
      server.once('exit', () => { clearTimeout(timer); reject(Error('harness exited')); });
    });
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), env: process.env, baseUrl });
    const { cdp } = driver;
    cdp.on('Runtime.exceptionThrown', event => report.errors.push(event.exceptionDetails.exception?.description || 'exception'));
    cdp.on('Network.requestWillBeSent', ({ request }) => {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith('/api/')) report.network.push({ method: request.method, pathname });
    });
    report.browser = (await cdp.send('Browser.getVersion')).product;
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: await buildFixture(world, { verification }) });
    await exercise(driver, baseUrl);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(driver.blocked, []);
    assert.deepEqual(report.network, []);
    assert.deepEqual(sources(), report.source);
    assert.ok(report.checks.every(c => c.passed), 'see failed checks in measurements.json');
    report.passed = true;
  } catch (error) {
    report.failure = error.waitLabel || error.message;
    console.error(report.failure, report.errors);
    if (driver) {
      await driver.screenshot(path.join(out, 'failed.png')).catch(() => {});
      const last = await driver.evaluate('({calls:window.pt?.calls,view:window.pt?.view(),focus:document.activeElement.className,text:window.pt?.body().slice(0,400)})').catch(() => null);
      report.calls.push(...last?.calls || []);
      console.error(last && { ...last, calls: last.calls?.slice(-4) });
    }
    throw error;
  } finally {
    if (driver) await driver.close();
    server.kill();
    fs.writeFileSync(path.join(out, 'measurements.json'), JSON.stringify(report, null, 2));
    console.log(report.checks.filter(c => c.passed).length, '/', report.checks.length, 'checks');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
