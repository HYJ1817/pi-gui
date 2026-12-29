'use strict';

// Opt-in. Real app and stylesheet links, loopback-only Chromium, fixture HTTP/SSE.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const fixture = require('./task-checkpoint-fixture.cjs');
const shell = require('./extension-ui-fixture.cjs');

const world = testTemp('pi-task-checkpoint-', { evidence: true });
const out = path.join(world, 'evidence');
fs.mkdirSync(out);
console.log('Evidence', out);

function measure(selector) {
  const el = document.querySelector(selector);
  const r = el.getBoundingClientRect();
  const controls = [...el.querySelectorAll('button')].filter(n => n.offsetWidth);
  const focus = document.activeElement;
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function color(value) {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = value;
    canvas.fillRect(0, 0, 1, 1);
    return [...canvas.getImageData(0, 0, 1, 1).data];
  }
  function luminance(rgb) {
    return rgb.slice(0, 3).reduce((total, channel, i) => {
      const c = channel / 255;
      return total + (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i];
    }, 0);
  }
  const over = (fg, bg) => bg.map((n, i) => fg[i] * fg[3] / 255 + n * (1 - fg[3] / 255));
  function contrast(n) {
    const layers = [];
    for (let p = n; p; p = p.parentElement) layers.unshift(color(getComputedStyle(p).backgroundColor));
    const bg = layers.reduce((base, layer) => over(layer, base), [255, 255, 255]);
    const fg = color(getComputedStyle(n).color);
    const a = luminance(over(fg, bg)), b = luminance(bg);
    return { cls: n.className, fg, bg: bg.map(Math.round), ratio: Math.round((Math.max(a, b) + .05) / (Math.min(a, b) + .05) * 100) / 100 };
  }
  const text = [...el.querySelectorAll('.task-recap-note,.task-recap-section,.task-recap-task,.task-recap-tool,[role=status],button')];
  return { viewport: [innerWidth, innerHeight, devicePixelRatio], theme: document.documentElement.dataset.theme,
    language: document.documentElement.lang, fontScale: getComputedStyle(document.documentElement).getPropertyValue('--font-scale'),
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    rect: r.toJSON(), visible: r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    overflow: Math.max(...[document.documentElement, el, ...el.querySelectorAll('.task-recap-body,.modal-actions,.task-recap-line')].map(n => n.scrollWidth - n.clientWidth)),
    focus: focus.className, focusVisible: focus.matches(':focus-visible'), outline: getComputedStyle(focus).outline,
    contrast: text.filter(n => n.offsetWidth && n.textContent).map(contrast),
    buttons: controls.filter(n => !n.closest('.task-recap-body')).map(n => {
      const b = n.getBoundingClientRect();
      return { text: n.textContent, height: b.height, hit: n.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)) };
    }) };
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, 'visual-harness.cjs')], {
    cwd: world, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HARNESS_PORT: '0', VISUAL_UPLOAD_DIR: path.join(world, 'uploads') },
  });
  const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    platform: process.platform, source: 'worktree with fixture API and SSE', metrics: [], errors: [] };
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
    const { cdp, evaluate, wait, click, key, screenshot } = driver;
    cdp.on('Runtime.exceptionThrown', e => report.errors.push(e.exceptionDetails.exception?.description || 'exception'));
    report.browser = (await cdp.send('Browser.getVersion')).product;
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + shell + ')()' });
    await cdp.send('Page.navigate', { url: baseUrl + '/' });
    await wait('document.readyState === "complete" && window.extensionTest?.sources.length && document.querySelector(".task-recap-open")', 'real app');
    await sleep(650);
    const data = await fixture.history();
    const prepare = await cdp.send('Runtime.evaluate', { expression: `(async () => {
      const rs = await import('/runtime-state.js'), nav = await import('/runtime-nav.js');
      window.setLang = (await import('/ui-language.js')).setUiLanguage;
      window.f = extensionTest;
      (${fixture.setup})(${JSON.stringify(data)}, rs, nav);
      await f.focus("A");
      await document.fonts.ready;
      return true;
    })()`, awaitPromise: true, returnByValue: true });
    assert.equal(prepare.result.value, true, prepare.exceptionDetails?.exception?.description);
    const shot = async (name, selector) => {
      await sleep(390);
      const metrics = await evaluate('(' + measure + ')(' + JSON.stringify(selector) + ')');
      report.metrics.push({ name, ...metrics });
      console.log(name, metrics.visible, metrics.overflow, Math.min(...metrics.contrast.map(c => c.ratio)));
      await screenshot(path.join(out, name + '.png'));
      assert.ok(metrics.visible && metrics.overflow <= 1 && metrics.buttons.every(b => b.hit && b.height >= 24), name);
      assert.ok(metrics.contrast.length && metrics.contrast.every(c => c.ratio >= 4.5), name + ' contrast');
    };
    await shot('idle-recap', '.task-recap-banner');
    await click('.task-recap-banner button');
    await wait('!!document.querySelector(".task-recap-body")', 'details');
    await key('Escape');
    await click('.task-recap-banner button:last-child');
    await evaluate('(async () => { await f.focus("B"); await f.focus("A"); return true; })()');
    assert.ok(await evaluate('document.querySelector(".task-recap-banner").hidden && !f.reads.length'));
    await evaluate('f.compact(); true');
    for (const [width, height, lang, scale] of [[1320, 820, 'zh-CN', 1], [700, 600, 'zh-CN', 1], [700, 600, 'en', 1.2]]) {
      for (const theme of ['light', 'dark']) {
        const name = [width, lang, theme].join('-');
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: lang === 'en' ? 'reduce' : 'no-preference' }] });
        await evaluate(`setLang("${lang}"); document.documentElement.dataset.theme="${theme}";
          document.documentElement.style.setProperty("--font-scale", "${scale}"); true`);
        await sleep(200);
        await key('Tab');
        await evaluate('document.querySelector(".task-recap-open").focus()');
        await key('Enter');
        await wait('!!document.querySelector(".task-recap-saved")', 'before snapshot');
        await sleep(350);
        await key('Tab', true);
        assert.ok(await evaluate('document.activeElement.matches(".task-recap-body:focus-visible")'));
        await key('Tab');
        await key('Space');
        assert.ok(await evaluate('document.querySelector(".task-recap-quote").textContent.includes("#m0")'));
        await shot(name + '-source', '#modalCard');
        await click('.task-recap-saved');
        assert.ok(await evaluate('document.querySelectorAll(".task-recap-task").length === 4'));
        await evaluate('document.querySelector(".task-recap-body").scrollTop = 1e6');
        await shot(name + '-plan', '#modalCard');
        await click('#modalCard .modal-actions button');
        await click('.task-recap-check');
        await wait('document.querySelector(".task-recap-body")?.textContent.includes("session.js") && !document.querySelector(".task-recap-check")', 'comparison');
        await shot(name + '-check', '#modalCard');
        await key('Escape');
        assert.ok(await evaluate('document.activeElement.matches(".task-recap-open")'));
        await sleep(320);
      }
    }
    report.reads = await evaluate('f.reads.map(r => r.body.branchEpoch)');
    assert.deepEqual(report.reads, [2, 2, 2, 2, 2, 2]);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(driver.blocked, []);
    report.passed = true;
  } catch (error) {
    console.error(error.waitLabel, report.errors);
    if (driver) {
      await driver.screenshot(path.join(out, 'failed.png')).catch(() => {});
      console.error(await driver.evaluate('({id:document.querySelector(".runtime-conversation")?.dataset.conversationId, focus:document.activeElement.className, recap:document.querySelector(".task-recap-banner")?.outerHTML, modal:document.querySelector("#modalCard")?.innerText.slice(0,250)})').catch(() => null));
    }
    throw error;
  } finally {
    if (driver) await driver.close();
    server.kill();
    fs.writeFileSync(path.join(out, 'measurements.json'), JSON.stringify(report, null, 2));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
