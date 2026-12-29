/* Manual offline Chromium run. HTTP fixtures feed the normal Classic and
 * Runtime task views. Product code, DOM layout and styles are unmodified. */
'use strict';
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const root = path.resolve(__dirname, '..');
const world = testTemp('pi-subagent-receipts-', { evidence: true });
const evidence = path.join(world, 'evidence');
fs.mkdirSync(evidence);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  platform: process.platform, node: process.version, fixture: 'visual-harness and synthetic app-owned task queries',
  checks: [], metrics: [], files: [] };
const sources = ['public/subagent-model.js', 'public/subagent-receipts.js', 'public/subagent-tasks.js',
  'public/subagent-tasks.css', 'public/tool-view.js', 'public/index.html', 'public/app.js', 'public/runtime-conversation.js',
  'public/styles.css', 'public/tokens.css', 'public/ui/primitives.css', 'tests/subagent-receipts-shots.cjs'];
const digests = () => Object.fromEntries(sources.map(file => [file,
  createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')]));
const check = (label, pass) => {
  report.checks.push({ label, pass: Boolean(pass) });
  if (!pass) console.error('FAIL', label);
};
const runtimeId = randomUUID();
const owner = { backendInstance: 'receipt-fixture', projectId: 'fixture', repoId: 'fixture', workspaceId: 'fixture',
  workspaceEpoch: 'e1', conversationId: runtimeId, runtimeId: 'r1', runtimeGeneration: 1, sessionId: 'native-runtime' };
const item = { conversationId: runtimeId, owner, nativeSessionId: owner.sessionId, revision: 1, lifecycle: 'ready',
  activity: 'idle', title: '交付回执', workspace: { projectId: 'fixture', workspaceId: 'fixture', workspaceEpoch: 'e1', cwd: 'C:/fixture' } };

async function fixtureRows() {
  const { projectTask } = await import('../server/subagents/protocol.js');
  const { projectDelivery } = await import('../server/subagents/receipts.js');
  const { deliverySummary } = await import('../server/subagents/result.js');
  const rootJobId = randomUUID();
  return [
    ['核对执行记录', 'completed', 'recorded', '完成历史记录核对。'],
    ['ReviewParentSessionReceiptsAcrossIndependentTasksWithLongNames', 'completed', 'pending', 'Checked parent scope.'],
    ['检查模型选择', 'failed', 'recorded'],
    ['回查历史结果', 'completed', 'delivery_unknown', '已检查只读历史。'],
    ['等待外部响应', 'unknown'],
  ].map(([name, state, delivery, summary]) => {
    const task = { taskId: randomUUID(), rootJobId, revision: 7, name, state, cleanup: 'confirmed',
      task: '只读检查子任务的执行与交付状态。', childConversationId: randomUUID(),
      errorCode: state === 'failed' ? 'child_rate_limited' : null, progress: { durationMs: 12800 },
      actualModel: { provider: 'fixture', modelId: 'model' }, result: summary ? { summary, truncated: false } : null };
    const receipt = projectDelivery(task, { taskId: task.taskId, version: 1, state: delivery,
      revision: delivery === 'pending' ? 1 : 3, contentDigest: createHash('sha256').update(deliverySummary(task)).digest('hex') });
    return { ...projectTask(task), ...(receipt ? { receipt } : {}) };
  });
}

// Executed in the isolated renderer. Intercept only the two fixture APIs.
function installFixture({ item, rows }) {
  const original = window.fetch.bind(window);
  const reply = payload => Promise.resolve(Response.json(payload, { status: payload.ok === false ? 409 : 200 }));
  window.receiptTest = { mutations: 0, reads: 0, fail: false };
  window.fetch = (url, options) => {
    const route = new URL(url.url || url, location.href).pathname;
    if (route === '/api/subagents/query') {
      const body = JSON.parse(options.body), parent = body.parent;
      const visible = parent.nativeSessionId === 'native-parent' ? rows.classic
        : parent.conversationId === item.conversationId ? rows.runtime : [];
      window.receiptTest.reads++;
      if (window.receiptTest.fail) return reply({ ok: false, code: 'unavailable' });
      return reply({ ok: true, version: 1, tasks: visible.filter(row => !body.taskIds || body.taskIds.includes(row.taskId)), cursor: null });
    }
    if (route.startsWith('/api/subagents/')) {
      window.receiptTest.mutations++;
      return reply({ ok: false, code: 'invalid_request' });
    }
    if (route === '/api/runtime-sessions') {
      const body = JSON.parse(options?.body || '{}');
      if (body.action === 'events') return reply({ ok: true, owner: item.owner, events: [], cursor: 0, approvals: [] });
      if (body.action === 'read') return reply({ ok: true, data: { messages: [{ role: 'user', content: '核对检查结果。' }] } });
      return reply({ ok: true, backendInstance: item.owner.backendInstance, items: [item] });
    }
    return original(url, options);
  };
}

async function openView(mode, item) {
  if (mode === 'classic') {
    const { S } = await import('/state.js');
    const { rebuildFromMessages } = await import('/messages.js');
    const { showChat } = await import('/ui/workspace-surface.js');
    S.hasProject = true; S.switching = false; S.legacyOwner = { sessionId: 'native-parent' };
    showChat();
    rebuildFromMessages([{ role: 'user', content: '核对检查结果。' }], 'native-parent');
  } else {
    const { seedRuntimeSnapshot, runtimeStore } = await import('/runtime-state.js');
    const { focusRuntimeById } = await import('/runtime-nav.js');
    seedRuntimeSnapshot({ backendInstance: item.owner.backendInstance, items: [item] });
    runtimeStore.history(item.conversationId, [{ role: 'user', content: '核对检查结果。' }], item.owner, 0);
    await focusRuntimeById(item.conversationId);
  }
  return true;
}

function measure(root) {
  const panel = document.querySelector(root);
  const active = document.activeElement, r = active.getBoundingClientRect(), style = getComputedStyle(active);
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const overflows = [...panel.querySelectorAll('.native-subagent-summary,dt,dd,.native-subagent-receipt,.native-subagent-review,button,.tl-head')]
    .filter(n => n.getClientRects().length && n.scrollWidth > n.clientWidth + 1).map(n => n.className || n.tagName);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  function rgb(color) {
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  }
  const mix = (fg, bg) => bg.map((v, i) => v + (fg[i] - v) * fg[3] / 255);
  const lum = c => c.map(x => x / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  function contrast(n, color) {
    const chain = [];
    for (let p = n; p; p = p.parentElement) chain.unshift(p);
    const bg = chain.reduce((v, p) => mix(rgb(getComputedStyle(p).backgroundColor), v), [255, 255, 255]);
    const x = lum(mix(rgb(color), bg)), y = lum(bg);
    return Number(((Math.max(x, y) + .05) / (Math.min(x, y) + .05)).toFixed(3));
  }
  const colors = [...panel.querySelectorAll('dt, dd, .native-subagent-receipt, .native-subagent-review>span, .native-subagent-review button')]
    .filter(n => n.getClientRects().length).map(n => [n.className || n.tagName, contrast(n, getComputedStyle(n).color)]);
  return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme,
    language: document.documentElement.lang, fontScale: getComputedStyle(document.documentElement).getPropertyValue('--font-scale'),
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, summary: panel.querySelector('.native-subagent-summary').innerText,
    overflows, colors, pageOverflow: document.documentElement.scrollWidth > innerWidth || panel.scrollWidth > panel.clientWidth + 1,
    focus: { decision: active.dataset.decision, visible: active.matches(':focus-visible') && style.outlineStyle === 'solid',
      hit: active.contains(hit), rect: r.toJSON(), ratio: contrast(active, style.outlineColor) } };
}

async function main() {
  console.log('Evidence:', world);
  report.sources = digests();
  const harness = spawn(process.execPath, [path.join(root, 'tests/visual-harness.cjs')], {
    cwd: world, env: { ...process.env, HARNESS_PORT: '0', VISUAL_PUBLIC_ROOT: path.join(root, 'public'),
      VISUAL_UPLOAD_DIR: path.join(world, 'uploads') }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  let browser;
  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(Error('Harness timeout')), 15_000);
      harness.stdout.on('data', chunk => {
        buf += chunk;
        const match = buf.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
      harness.once('exit', () => { clearTimeout(timer); reject(Error('Harness closed')); });
    });
    browser = await launchChromium({ world, profile: path.join(world, 'profile'), baseUrl, env: process.env });
    const { cdp, evaluate, key, wait, screenshot, click } = browser;
    const call = (fn, ...args) => '(' + fn + ')(' + args.map(arg => JSON.stringify(arg)).join(',') + ')';
    report.browser = (await cdp.send('Browser.getVersion')).product;
    const rows = { classic: await fixtureRows(), runtime: await fixtureRows() };
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: call(installFixture, { item, rows }) });
    await cdp.send('Page.navigate', { url: baseUrl + '/' });
    await wait('document.readyState === "complete" && !!document.querySelector("#stream")', 'app boot');
    await pause(800);
    const shot = async name => {
      await screenshot(path.join(evidence, name + '.png'));
      report.files.push(name + '.png');
    };
    for (const mode of ['classic', 'runtime']) {
      const selector = (mode === 'classic' ? '.thread' : '#runtimeView') + ' .native-subagent-tasks';
      const el = suffix => 'document.querySelector(' + JSON.stringify(selector + ' ' + suffix) + ')';
      const toggle = el('.tl-toggle'), accept = el('[data-decision="accepted"]');
      const summary = el('.native-subagent-summary');
      await evaluate(call(openView, mode, item));
      await wait(accept + ' && ' + summary + '.getClientRects().length', mode + ' receipt entry');
      for (const [width, height, lang, scale] of [[1320, 820, 'zh-CN', 1], [700, 600, 'zh-CN', 1], [700, 600, 'en', 1.5]]) {
        for (const theme of ['dark', 'light']) {
          const name = [mode, theme, width, lang, scale].join('-');
          console.log('Rendering', name);
          await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: scale > 1 ? 'reduce' : 'no-preference' }] });
          await evaluate(call(async (lang, theme, scale) => {
            const { setUiLanguage } = await import('/ui-language.js');
            setUiLanguage(lang);
            document.documentElement.dataset.theme = theme;
            document.documentElement.style.setProperty('--font-scale', String(scale));
            await document.fonts.ready;
            return true;
          }, lang, theme, scale));
          await pause(180);
          await evaluate(summary + '.scrollIntoView({block:"start",behavior:"instant"})');
          await evaluate(el('.native-subagent-heading .btn') + '.focus({preventScroll:true})');
          await key('Tab', true);
          check(name + ' group keyboard', await evaluate('document.activeElement === ' + el('.native-subagent-group-toggle')));
          await key('Enter');
          check(name + ' collapsed summary', await evaluate(el('.native-subagent-list') + '.hidden && ' + summary + '.getClientRects().length === 1'));
          await key('Enter');
          await key('Tab'); await key('Tab');
          check(name + ' task focus', await evaluate('document.activeElement === ' + toggle));
          await evaluate(el('.native-subagent-heading') + '.scrollIntoView({block:"start",behavior:"instant"})');
          await pause(120);
          await shot(name + '-overview');
          await key('Enter'); await pause(450);
          // Long labels can expose another disclosure before the decision.
          for (let step = 0; step < 5 && !await evaluate('document.activeElement === ' + accept); step++) await key('Tab');
          await pause(100);
          check(name + ' accept reachable', await evaluate('document.activeElement === ' + accept));
          await key('Space'); await pause(170);
          const metrics = await evaluate(call(measure, selector));
          report.metrics.push({ name, ...metrics });
          check(name + ' keyboard selection', await evaluate(accept + '.getAttribute("aria-pressed") === "true"'));
          check(name + ' unverified after acceptance', /待验证 3|Unverified 3/.test(metrics.summary) && /已通过 1|Accepted 1/.test(metrics.summary));
          check(name + ' unclipped focus', metrics.focus.visible && metrics.focus.hit && metrics.focus.decision === 'accepted');
          check(name + ' no overflow', !metrics.pageOverflow && !metrics.overflows.length);
          check(name + ' text contrast', metrics.colors.length > 0 && metrics.colors.every(([, value]) => value >= 4.5));
          check(name + ' focus contrast', metrics.focus.ratio >= 3);
          await shot(name + '-accepted');
          await click(selector + ' [data-decision="rejected"]');
          check(name + ' pointer change', await evaluate(el('[data-decision="rejected"]') + '.getAttribute("aria-pressed") === "true"'));
          await key('Enter');
          check(name + ' clear marker', await evaluate('!' + el('[aria-pressed="true"]')));
          await evaluate(toggle + '.focus()');
          await key('Enter'); await pause(390);
        }
      }
      await evaluate('window.receiptTest.fail = true');
      await click(selector + ' .native-subagent-heading .btn');
      await wait(el('.native-subagent-notice') + '.textContent.includes("Could not load")', 'visible error');
      check(mode + ' failure hides previous success', await evaluate('!' + summary + '.textContent.includes("Recorded")'));
      await shot(mode + '-failed-read');
      await evaluate('window.receiptTest.fail = false');
      await click(selector + ' .native-subagent-heading .btn');
      await wait(summary + '.textContent.includes("Recorded")', 'manual retry');
    }
    report.requests = await evaluate('window.receiptTest');
    check('no subagent mutation', report.requests.mutations === 0);
    check('no external requests', browser.blocked.length === 0);
    check('no uncaught exception', !browser.consoleStructure.some(row => row.type === 'exception'));
  } catch (error) {
    if (browser) {
      await browser.screenshot(path.join(evidence, 'failure.png')).catch(() => {});
      report.debug = await browser.evaluate('({ fixture: window.receiptTest, panels: [...document.querySelectorAll(".native-subagent-tasks")].map(n => n.innerText.slice(0,150)) })').catch(() => null);
      console.error(report.debug);
    }
    throw error;
  } finally {
    if (browser) report.browserExit = await browser.close();
    harness.kill();
    check('same sources', JSON.stringify(report.sources) === JSON.stringify(digests()));
    report.failed = report.checks.filter(entry => !entry.pass).length;
    fs.writeFileSync(path.join(world, 'report.json'), JSON.stringify(report, null, 2));
    console.log('Checks:', report.checks.length, 'Failures:', report.failed, 'Screenshots:', report.files.length);
  }
  assert.equal(report.failed, 0);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
