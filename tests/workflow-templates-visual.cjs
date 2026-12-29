/* Optional real Chromium check. Uses the production index, modules, dialog and
 * CSS, a temporary profile, and the harness's offline loopback-only CDP driver.
 * Clipboard writes are intercepted by the driver, never sent to the OS. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');

const root = path.resolve(__dirname, '..');
const world = testTemp('pi-workflow-templates-', { evidence: true });
const out = path.join(world, 'evidence');
fs.mkdirSync(out);

function listen(server) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('harness startup timed out')), 15000);
    let output = '';
    server.stdout.on('data', chunk => {
      output += chunk;
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (url) { clearTimeout(timeout); resolve(url); }
    });
    server.once('exit', code => { clearTimeout(timeout); reject(Error('harness exit ' + code)); });
  });
}

// Use the actual visible entry. Only data and the clipboard are doubles.
async function setup() {
  const { S } = await import('/state.js');
  const { setGitConversationScope } = await import('/api.js');
  const { replacePickerProviders } = await import('/provider-management/picker-visibility.js');
  const { setUiLanguage } = await import('/ui-language.js');
  const get = window.fetch;
  const fixture = window.workflowFixture = { writes: 0, copies: [], setUiLanguage };
  window.fetch = async (url, options) => {
    if (url !== '/api/project-config') return get(url, options);
    if (options?.method && options.method !== 'GET') { fixture.writes++; throw Error('unexpected config write'); }
    return Response.json({ ok: true, hasProject: true, cwd: S.cwd, revision: 'verified-1',
      config: { version: 2, model: null, thinking: null, instructions: '', ignore: [], commands: [], fallback: { enabled: false, chain: [] } },
      thinkingLevels: ['off', 'low', 'high'], warnings: [], env: {}, defaults: {} });
  };
  setGitConversationScope(null);
  S.hasProject = true;
  S.cwd = '/offline/Commerce';
  S.models = [{ provider: 'offline', id: 'lab/model:1' },
    { provider: 'sample', id: 'long-identifier-for-wrapping-and-selection-checks/'.repeat(3) + 'v2' }];
  replacePickerProviders([]);
  navigator.clipboard.writeText = async text => fixture.copies.push(text);
  return true;
}

function measure() {
  const pane = document.querySelector('#workflowTemplates');
  const card = document.querySelector('#modalCard');
  const rect = node => node.getBoundingClientRect();
  const inside = r => r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
  const hit = node => {
    const { left, top, width, height } = rect(node);
    return node.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  };
  const controls = [...pane.querySelectorAll('.workflow-actions button:not([hidden]),[data-workflow=back]')];
  const regions = [document.documentElement, card, pane, ...pane.querySelectorAll('.workflow-body,.workflow-actions,.workflow-presets,.workflow-fields,.workflow-plan')];
  const rows = [...pane.querySelectorAll('.ds-settings-row')];
  const focus = document.activeElement;
  const style = node => getComputedStyle(node);
  return {
    viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, theme: document.documentElement.dataset.theme,
    fontScale: style(document.documentElement).getPropertyValue('--font-scale'), language: document.documentElement.lang,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, material: style(card).backgroundColor,
    card: rect(card).toJSON(), cardFits: inside(rect(card)), horizontalOverflow: Math.max(...regions.map(n => n.scrollWidth - n.clientWidth)),
    actions: controls.map(n => ({ action: n.dataset.workflow, hit: hit(n), visible: inside(rect(n)), height: rect(n).height })),
    focus: focus.dataset.field || focus.dataset.workflow || focus.dataset.value || focus.className,
    focusVisible: focus.matches(':focus-visible'), focusOutline: style(focus).outline,
    rows: rows.length, flat: rows.every(n => style(n).borderTopWidth === '0px'),
    labelColor: style(rows[0].querySelector('.ds-settings-row-label')).color,
    captionColor: style(pane.querySelector('.workflow-context')).color,
    errorColor: style(pane.querySelector('.workflow-error')).color,
    saveColor: style(controls.at(-1)).color, saveBackground: style(controls.at(-1)).backgroundColor,
    selectorHeight: rect(pane.querySelector('[data-field=workflow-model]')).height,
  };
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, 'visual-harness.cjs')], {
    cwd: world, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HARNESS_PORT: '0', VISUAL_PUBLIC_ROOT: path.join(root, 'public'), VISUAL_UPLOAD_DIR: path.join(world, 'uploads') },
  });
  let driver;
  const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    platform: process.platform, source: 'local worktree', states: [], clipboard: 'fixture' };
  console.log('Evidence:', out);
  try {
    const baseUrl = await listen(server);
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), env: process.env, baseUrl });
    const { cdp, evaluate, click, key, screenshot, wait } = driver;
    const action = name => '[data-workflow=' + name + ']';
    const field = name => '[data-field=workflow-' + name + ']';
    const focus = () => evaluate('document.activeElement.dataset.field || document.activeElement.dataset.value || document.activeElement.dataset.workflow');
    const lastOption = async () => {
      // The shared popover focuses its selected option on the next frame.
      await wait('document.activeElement.matches(".ds-picker-option")', 'picker focus');
      await key('End');
      await key('Enter');
    };
    report.browser = (await cdp.send('Browser.getVersion')).product;
    await cdp.send('Page.navigate', { url: baseUrl + '/' });
    await wait('document.readyState === "complete" && typeof document.querySelector("#btnProjectSettings")?.onclick === "function"', 'app loaded');
    await evaluate('document.fonts.ready.then(() => true)');
    await sleep(700);
    assert.ok(await evaluate('(' + setup + ')()'));
    assert.ok(await evaluate('!!document.querySelector("link[href=\\"/workflow-templates.css\\"]")?.sheet'));
    for (const [width, height, lang, scale] of [[1320, 820, 'zh-CN', 1], [700, 600, 'zh-CN', 1], [700, 600, 'en', 1.2]]) {
      for (const theme of ['light', 'dark']) {
        const name = [theme, width, lang].join('-');
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: lang === 'en' ? 'reduce' : 'no-preference' }] });
        await evaluate('workflowFixture.setUiLanguage("' + lang + '");document.documentElement.dataset.theme="' + theme +
          '";document.documentElement.style.setProperty("--font-scale","' + scale + '");true');
        await sleep(200);
        await click('#btnProjectMenu');
        await wait('!!document.querySelector("#btnProjectSettings").offsetWidth', 'project menu');
        await click('#btnProjectSettings');
        await wait('!!document.querySelector("[data-workflow=open]")?.offsetWidth', 'project settings');
        await sleep(400);
        if (width === 1320) await screenshot(path.join(out, name + '-entry.png'));
        await click(action('open'));
        await wait('!!document.querySelector("#workflowTemplates")?.offsetWidth', 'template view');
        await key('Home');
        assert.equal(await focus(), 'quick');
        await key('ArrowRight');
        assert.equal(await focus(), 'standard');
        await key('Tab');
        assert.equal(await focus(), 'workflow-model');
        await sleep(420);
        const capture = async stage => {
          await sleep(200);
          const metrics = await evaluate('(' + measure + ')()');
          report.states.push({ name, stage, ...metrics });
          await screenshot(path.join(out, name + '-' + stage + '.png'));
          assert.ok(metrics.cardFits && metrics.flat && metrics.rows === 9, name + ' rows');
          assert.ok(metrics.horizontalOverflow <= 1, name + ' overflow ' + metrics.horizontalOverflow);
          assert.ok(metrics.actions.every(a => a.hit && a.visible), name + ' reachable actions');
          return metrics;
        };
        const editing = await capture('fields');
        assert.ok(editing.focusVisible && editing.selectorHeight >= 34);
        await key('Enter');
        await sleep(300);
        assert.equal(await evaluate('document.activeElement.getAttribute("aria-selected")'), 'true');
        assert.ok(await evaluate('(() => { const r=document.querySelector(".ds-picker-menu").getBoundingClientRect();return r.top>=0 && r.left>=0 && r.bottom<=innerHeight && r.right<=innerWidth; })()'));
        await key('Escape');
        assert.equal(await focus(), 'workflow-model');
        await key('ArrowDown'); await key('Tab');
        assert.equal(await focus(), 'workflow-thinking');
        await key('Enter'); await lastOption();
        assert.equal(await focus(), 'workflow-thinking');
        await click(field('model'));
        await lastOption();
        await click(field('roles'));
        await click('#workflowTemplatesTitle');
        assert.equal(await evaluate('document.querySelector("[data-field=workflow-roles]").getAttribute("aria-expanded")'), 'false');
        await click(field('stop'));
        await lastOption();
        await capture('lower');
        await click(action('review'));
        assert.ok(await evaluate('document.querySelector(".workflow-plan").value.includes("high") && document.querySelector(".workflow-plan").value.includes("long-identifier")'));
        await click(action('copy'));
        assert.ok(await evaluate('workflowFixture.copies.at(-1) === document.querySelector(".workflow-plan").value'));
        await capture('plan');
        await evaluate('workflowFixture.set=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){ if(k.startsWith("pi-gui.workflow-templates."))throw Error("fixture");return workflowFixture.set.call(this,k,v); };true');
        await click(action('save'));
        assert.ok(await evaluate('!!document.querySelector(".workflow-error").textContent'));
        await capture('error');
        await evaluate('Storage.prototype.setItem=workflowFixture.set;true');
        await click(action('save'));
        assert.equal(await evaluate('document.querySelector(".workflow-error").textContent'), '');
        await click(action('back'));
        assert.equal(await focus(), 'open');
        await key('Escape');
        await wait('document.querySelector("#modal").hidden', 'modal closed');
        assert.equal(await evaluate('workflowFixture.writes'), 0);
        console.log('PASS', name);
      }
    }
    assert.equal(await evaluate('workflowFixture.copies.length'), 6);
    assert.deepEqual(driver.consoleStructure.filter(event => event.type === 'exception'), []);
    assert.deepEqual(driver.blocked, []);
    report.passed = true;
  } catch (error) {
    if (driver) await driver.screenshot(path.join(out, 'failure.png')).catch(() => {});
    throw error;
  } finally {
    fs.writeFileSync(path.join(world, 'report.json'), JSON.stringify(report, null, 2));
    try { await driver?.close(); } finally { server.kill(); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
