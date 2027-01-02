'use strict';
// Opt in. Real production shell, auth, HTTP and platform services. Only the
// existing chat transport is a fixture. No external accounts or model calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { fixture, updatePolicy } = require('./fixtures/agent-platform.cjs');
const { until } = require('./fixtures/provider-auth-rebuild-world.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const { buildFixture } = require('./project-tasks-fixture.cjs');
const root = path.resolve(__dirname, '../public');
const world = testTemp('pi-platform-shell-', { evidence: true });
const out = path.join(world, 'evidence');
fs.mkdirSync(out);
console.log(out);
function assets(req, res) {
  const name = new URL(req.url, 'http://localhost').pathname;
  const file = path.resolve(root, name === '/' ? 'index.html' : '.' + name);
  const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2',
    '.svg': 'image/svg+xml', '.png': 'image/png' }[path.extname(file)];
  if (mime && file.startsWith(root + path.sep) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    res.writeHead(200, { 'Content-Type': mime });
    return fs.createReadStream(file).pipe(res);
  }
  res.writeHead(404); res.end();
}
async function main(extraScenario) {
  let entries;
  const script = await buildFixture(world, { onBranch: rows => { entries = rows; } });
  let reason, enabled = false, historyAvailable = true;
  const launches = [], turns = [], reviews = [];
  const histories = new Map(), resumedThreads = [];
  const versions = {}, upgrades = [];
  const providerUpdates = require('../server/agent-platform/provider-updates.js').createProviderUpdates({
    ...updatePolicy,
    env: {}, busy: () => false, withCli: fn => fn(), currentCwd: () => 'fixture',
    piUpdate: {
      readStatus: () => ({ ok: true, currentVersion: '1.7.0', updateAvailable: false }),
    },
    request: async url => {
      const name = decodeURIComponent(url.split('/')[3]);
      return Response.json({ name, version: name === '@openai/codex' ? '0.180.0' : name === 'opencode-ai' ? '1.0.0' : '1.2.0' });
    },
    installer: {
      inspect: (_, id) => ({ id, kind: id === 'claude' ? 'native' : 'npm', runner: true }),
      version: (_, { id }) => versions[id] || (id === 'codex' ? '0.180.0' : '1.0.0'),
      async install(_, id, target, version) {
        upgrades.push(id);
        await sleep(650);
        if (id === 'gemini') return 'unverified';
        versions[id] = version;
        return 'updated';
      },
    },
  });
  const cwd = path.join(world, 'simulation', 'work');
  fs.mkdirSync(cwd, { recursive: true });
  const identity = 'a'.repeat(64);
  // The transport double never spawns a process. Exercise the actual scoped
  // endpoint, material verification, private journal and native history match.
  const f = await fixture({ world, assets, qualification: {
    enabled: () => enabled, chatProfile: () => ({ reason }),
    chat: () => ({ cwd, identity, claim: () => ({ identity }) }),
    nativeEnabled: () => enabled,
    nativeChat: scope => ({ cwd: scope.cwd, identity, fullAccess: true,
      claim: ({ resumeThreadId }) => ({ identity, fullAccess: true, resumeThreadId }) }),
    delegation: () => enabled,
    externalCatalog: () => extraScenario ? [] : ['claude', 'gemini', 'opencode'].map(id => ({
      id, enabled: true, available: true, fullAccess: true, version: versions[id] || '1.0.0',
      models: [{ id: 'native/default', name: 'CLI default' }],
    })),
    profiles: () => enabled ? [{ id: 'codex', name: 'Codex', available: true, models: [{ id: 'offline', name: 'Offline' }] }] : [],
    review: (_, target, task) => enabled && target === 'codex' ? {
      cwd, identity, model: task.model, materialDigest: task.material.digest, claim: () => ({ identity, review: true }),
    } : null,
  }, compose({ registry }) {
    const branch = registry.executionBranch;
    registry.executionBranch = (...args) => historyAvailable && branch(...args);
    registry.reserveExternal = async ({ cwd, cleanup }) => ({
      instanceId: 'fixture', cwd, assertCurrent() {}, release: () => cleanup({ instanceId: 'fixture' }),
    });
    return { providerUpdates, drivers: { codex({ instanceId, onEvent, profile }) {
      launches.push(profile ? 'simulation' : 'driver');
      let threadId = profile?.review ? 'review-thread-' + reviews.length : profile?.resumeThreadId;
      return {
        probe: () => profile ? { available: true, models: [{ id: 'offline', name: 'Offline' },
          ...(profile.fullAccess ? [{ id: 'wide', name: 'Wide range',
            reasoning: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] }] : [])],
          ...(profile.fullAccess && { configuration: { model: 'offline', provider: 'fixture-route',
            command: path.join(world, 'tools', 'codex.exe'), configDirectory: path.join(world, 'home', '.codex', 'work'),
            reasoningEffort: 'ultra', serviceTier: 'default', apiKey: 'PRIVATE_FIXTURE_VALUE' } }),
          evidence: { scope: 'simulation', source: 'codex', transport: 'stdio', production: false,
            ...(profile.fullAccess && { fullAccess: true, accountType: 'chatgpt', planType: 'plus', version: '0.180.0' }),
            handshake: 'yes', account: 'yes', catalog: 'yes' } } : { available: false, reason: 'qualification_required', models: [] },
        start: ({ model, threadId: requested }) => {
          if (requested) {
            assert.equal(requested, profile.resumeThreadId);
            assert(histories.has(requested));
            resumedThreads.push(requested);
          }
          threadId = requested ?? threadId ?? 'local-thread-' + histories.size;
          if (!histories.has(threadId)) histories.set(threadId, []);
          return { model, threadId };
        },
        history: ({ threadId: requested }) => ({ threadId: requested, turns: histories.get(requested) ?? [] }),
        turn({ text }) {
          const turnId = 'turn-' + (turns.length + 1);
          if (text === 'reject') throw Object.assign(Error('rejected'), { acceptance: 'rejected' });
          const answer = histories.get(threadId)?.length ? '第二轮已核对。' : '第一轮已核对。';
          onEvent({ type: 'accepted', source: 'codex', scope: 'simulation', instanceId, threadId, turnId, seq: 1 });
          if (profile?.review) {
            reviews.push(text);
            if (text.startsWith('独立核对一条主张。')) return { turnId, status: 'completed',
              text: JSON.stringify({ verdict: 'supports', claim: '样例编号符合材料。', quote: 'Example 0' }) };
            return { turnId, status: 'completed', text: '独立意见已就绪' };
          }
          const completed = { turnId, status: 'completed', messages: [{ role: 'user', text }, { role: 'assistant', text: answer }] };
          histories.get(threadId).push(completed);
          turns.push(completed);
          return { turnId, status: 'completed', text: answer };
        },
        close: () => ({ instanceId, cleanup: 'confirmed', exited: true, temporaryRemoved: true }),
      };
    } } };
  } });
  if (!extraScenario) f.a.entries = f.classic.entries = entries;
  const report = { platform: process.platform, fixture: 'Production shell, localhost platform fixture and offline native Codex transport',
    sourceHead: require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'],
      { cwd: path.resolve(__dirname, '..'), encoding: 'utf8', windowsHide: true }).trim(),
    sourceWorktree: path.resolve(__dirname, '..'), checks: [], errors: [] };
  let driver;
  try {
    // Centering an already visible composer scrolls its overflow-hidden
    // ancestor. A subsequent layout then moves the anchor and closes the menu.
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), scrollBlock: extraScenario ? 'center' : 'nearest',
      env: { ...process.env, TEMP: world, TMP: world }, baseUrl: f.baseUrl });
    const { cdp, evaluate: js, wait, key, click, fill, screenshot: saveScreenshot } = driver;
    const screenshot = async file => {
      const metadata = await js('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,' +
        'language:document.documentElement.lang,theme:document.documentElement.dataset.theme,' +
        'fontScale:getComputedStyle(document.documentElement).getPropertyValue("--font-scale"),' +
        'reducedMotion:matchMedia("(prefers-reduced-motion: reduce)").matches})');
      await saveScreenshot(file);
      report.checks.push({ screenshot: path.basename(file), ...metadata });
    };
    // These writes include synchronous native ACL checks and a durable journal.
    // The loopback server shares the CDP client's event loop. If a synchronous
    // write delayed a DOM read, repeat only that observation within the same
    // deadline. Never replay a click, a network operation or a keypress.
    report.readTimeouts = [];
    const receipt = (expr, label) => until(async () => {
      try { return await js(expr); }
      catch (error) {
        if (error.code !== 'cdp_timeout') throw error;
        report.readTimeouts.push(label);
        return false;
      }
    }, label, 90_000);
    report.browser = (await cdp.send('Browser.getVersion')).product;
    cdp.on('Runtime.exceptionThrown', event => report.errors.push(event.exceptionDetails.exception?.description || 'exception'));
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(() => { const native = window.fetch.bind(window);' +
      script + '; { const [a,b] = extensionTest.sessions;' +
      'b.workspace = {...a.workspace}; const { projectId, workspaceId, workspaceEpoch } = a.workspace;' +
      'Object.assign(b.owner,{ projectId, workspaceId, workspaceEpoch }); } const mock = window.fetch; window.fetch=(url,opt)=>url==="/api/agent-platform"?' +
      'native(url,{...opt,headers:{...opt.headers,"x-pi-gui-token":"fixture"}}):mock(url,opt); })()' });
    const show = selector => '!!document.querySelector(' + JSON.stringify(selector) + ')?.offsetWidth';
    const shot = async name => {
      await js('document.fonts.ready.then(()=>true)');
      await sleep(180);
      const data = await js('(' + function () {
        const root = [...document.querySelectorAll('.agent-platform')].find(n => n.offsetWidth)
          || document.querySelector('.pt-page') || document.querySelector('.agent-progress');
        const visible = [...root.querySelectorAll('button, textarea, input, summary')].filter(n => n.offsetWidth);
        return { width: innerWidth, height: innerHeight, language: document.documentElement.lang,
          dpr: devicePixelRatio, scale: getComputedStyle(document.documentElement).getPropertyValue('--font-scale'),
          reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, theme: document.documentElement.dataset.theme, controls: visible.length,
          overflow: Math.max(...[root, document.documentElement, ...root.querySelectorAll('.ap-pane, .ap-body')]
            .map(el => el.scrollWidth - el.clientWidth)), focus: document.activeElement.className,
          outside: visible.filter(n => n.getBoundingClientRect().right > innerWidth + 1 || n.getBoundingClientRect().left < -1).length };
      } + ')()');
      await screenshot(path.join(out, name + '.png'));
      report.checks.push({ name, ...data });
      assert.ok(data.controls && !data.outside && data.overflow <= 1, JSON.stringify(data));
    };
    async function settingsWorkflow(checkDraft) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 820, deviceScaleFactor: 1, mobile: false });
      await click('#navGlobalMore');
      await wait(show('#navAgentProfiles'), 'settings destination');
      await click('#navAgentProfiles');
      await receipt(show('.settings-detail-card [data-profile-action=remove]'), 'settings loads project role');
      await shot('A-settings-role');
      if (checkDraft) {
        await click('.settings-detail-card [data-profile-action=from-input]');
        assert.equal(await js('document.querySelector(".settings-detail-card [data-field=duty]").value'), checkDraft);
      }
      await click('.settings-detail-card [data-value=teams]');
      const settings = '.settings-detail-card [data-area=teams] ';
      const settled = key => wait(show(settings + '[data-team=' + key + ']') +
        ' && !document.querySelector(".settings-detail-card .agent-teams [data-disclosure-moving]")', key + ' visible and settled');
      await receipt(show(settings + '[data-team=edit]'), 'settings team');
      await click(settings + '[data-team=edit]');
      await settled('workflow');
      await click(settings + '[data-team=workflow]');
      await settled('enable-workflow');
      await click(settings + '[data-team=enable-workflow]');
      await wait(show(settings + '[data-team=acceptance]'), 'acceptance form');
      await fill(settings + '[data-team=acceptance]', '每项结论附原文引文');
      await shot('A-settings-workflow');
      await click(settings + '[data-team=save-preset]');
      await receipt('document.querySelector(".settings-detail-card .agent-teams")?.textContent.includes("预设已保存")', 'save workflow');
    }
    if (extraScenario) {
      enabled = true;
      await extraScenario({ f, driver, reviews, show, shot, receipt, settingsWorkflow, js });
      assert.deepEqual(driver.blocked, []);
      assert.deepEqual(report.errors, []);
      report.passed = true;
      return;
    }
    // The model menu is the primary-chat surface. External agents are loaded
    // in the background and become selectable in the same composer. No second
    // chat editor, draft or history surface is part of this path.
    enabled = true;
    for (const [project, theme, lang] of [['classic', 'dark', 'zh-CN'], ['A', 'light', 'en']]) {
      await cdp.send('Storage.clearDataForOrigin', { origin: f.baseUrl, storageTypes: 'local_storage' });
      if (report.checks.length) await js('sessionStorage.clear()');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 820, deviceScaleFactor: 1, mobile: false });
      await cdp.send('Page.navigate', { url: f.baseUrl + '/' });
      await receipt('document.readyState === "complete" && window.pt && document.querySelector("#stream")?.textContent.includes("检查消息列表")', 'loaded ' + project);
      await sleep(420);
      await js('extensionTest.emit({type:"execution_branch",bridgeRun:1,legacyOwner:extensionTest.legacyOwner,_seq:1,executionClassic:{branchEpoch:2,sessionId:"classic",observedAt:Date.now()}})');
      await js('(async()=>{(await import("/ui-language.js")).setUiLanguage("' + lang + '");document.documentElement.dataset.theme="' + theme + '";return true})()');
      if (project === 'A') {
        await js('pt.focus("A").then(()=>true)');
        await wait('pt.view() === "runtime" && document.querySelector("#runtimeView .rtc-composer textarea")', 'runtime');
      }
      const input = project === 'A' ? '#runtimeView .rtc-composer textarea' : '#input';
      const send = project === 'A' ? '#runtimeView .rtc-composer .btn.primary' : '#btnSend';
      const primary = project === 'A' ? '.rtc-model-trigger' : '#btnModel';
      await wait(show(input) + ' && !document.querySelector(' + JSON.stringify(input) + ').disabled', 'visible composer ' + project);
      await fill(input, '同一对话草稿-' + project);
      const anchorY = 'document.querySelector("' + primary + '").getBoundingClientRect().top';
      const beforeSelection = await js(anchorY);
      await click(primary);
      await wait(show('#composerPopover'), 'model menu ' + project);
      await wait(show('#composerPopover [data-section="agent:codex"]'), 'configured Codex source ' + project);
      await click('#composerPopover [data-section="agent:claude"]');
      await wait(show('#composerPopover [data-model-id=sonnet]'), 'native Claude aliases');
      assert.equal(await js('document.querySelectorAll("#composerPopover .ui3-model-item[data-agent=claude]").length'), 4);
      await sleep(300);
      await click('#composerPopover .ui3-model-item[data-model-id=opus]');
      const opus = '#composerPopover .ui3-model-item[data-model-id=opus][aria-checked=true]';
      const range = '#composerPopover .model-thinking:not([hidden]) .model-thinking-range';
      const checkSlider = async (level, suffix) => {
        await wait(show(opus) + ' && ' + show(range), 'selected Opus and original slider');
        await sleep(520);
        const layout = await js(require('./fixtures/model-slider-layout.cjs'));
        layout.toolbarAligned = await js(`(() => {
          const chip = document.querySelector('${primary}').getBoundingClientRect();
          const button = document.querySelector('${send}').getBoundingClientRect();
          return Math.abs(chip.y + chip.height / 2 - button.y - button.height / 2) <= 2;
        })()`);
        report.checks.push({ project, layout });
        assert.ok(layout.fits && layout.toolbarAligned, JSON.stringify(layout));
        assert.equal(layout.level, level);
        await screenshot(path.join(out, 'primary-' + project + '-claude' + suffix + '.png'));
      };
      await checkSlider('default', '');
      assert.equal(await js(anchorY), beforeSelection, 'the visible trigger stays in place');
      await key('Tab');
      assert.ok(await js('document.activeElement.matches("' + range + '")'), 'Tab focuses the range');
      await key('End');
      const badge = primary + ' .model-chip-badge:not([hidden])';
      await wait('document.querySelector("' + badge + '")?.textContent === "max"', 'End selects Max');
      assert.ok(await js('document.activeElement.matches("' + range + '")'), 'range retains keyboard focus');
      await key('Escape');
      await wait('document.querySelector("#composerPopover").hidden', 'keyboard close');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 700, height: 600, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      await click(primary);
      await checkSlider('max', '-narrow');
      const point = await driver.press(range);
      const low = await js('(()=>{const r=document.querySelector("' + range + '").getBoundingClientRect();return r.x + r.width / 4})()');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: low, y: point.y, buttons: 1, button: 'left' });
      assert.equal(await js('document.querySelector("' + badge + '").textContent'), 'max', 'drag only previews');
      await driver.release({ x: low, y: point.y });
      await wait('document.querySelector("' + badge + '")?.textContent === "low"', 'release commits low');
      await key('Escape');
      await wait('document.querySelector("#composerPopover").hidden', 'dismiss slider');
      await js('import("/fonts.js").then(m=>m.applyFontScale(125))');
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await click(primary);
      await checkSlider('low', '-scaled');
      await key('Escape');
      await js('import("/fonts.js").then(m=>m.applyFontScale(100))');
      await cdp.send('Emulation.setEmulatedMedia', { features: [] });
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 820, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      await click(primary);
      await wait(show('#composerPopover [data-section="agent:codex"]'), 'Codex visible after adjusting Opus');
      await click('#composerPopover [data-section="agent:codex"]');
      await wait(show('#composerPopover .ui3-model-item[data-agent=codex]'), 'direct Codex model ' + project);
      assert.match(await js('document.querySelector("#composerPopover .model-native-access").innerText'),
        /完整权限|Full access/);
      assert.equal(await js('document.querySelector("#composerPopover .ui3-model-item[data-agent=codex] .pi-sub")'), null);
      assert.equal(await js('document.querySelector("#composerPopover [data-section=\\"agent:pi\\"], #composerPopover .model-rail svg") === null'), true);
      const turnsBeforeSelect = turns.length;
      const fits = 'Array.from(document.querySelectorAll(\'#composerPopover [data-section^="agent:"] .model-rail-name\')).every(n=>n.clientWidth > 0 && n.scrollWidth<=n.clientWidth+1)';
      assert.ok(await js(fits), 'full agent names fit the model menu');
      assert.ok(await js(show('#composerPopover [data-section="agent:gemini"]')));
      await sleep(180);
      await screenshot(path.join(out, 'primary-' + project + '-menu.png'));
      await click('#composerPopover .ui3-model-item[data-agent=codex][data-model-id=wide]');
      await wait(show('#composerPopover [data-level=persistent]') + ' && ' + show(range), 'Codex eight-stop slider');
      await key('Escape');
      await wait('document.querySelector("#composerPopover").hidden', 'close before font change');
      await js('import("/fonts.js").then(m=>m.applyFontScale(125))');
      await sleep(300);
      await click(primary);
      await wait(show('#composerPopover [data-level=persistent]') + ' && ' + show(range), 'scaled Codex slider');
      await sleep(520);
      const codexLayout = await js(require('./fixtures/model-slider-layout.cjs'));
      report.checks.push({ project, codexLayout });
      assert.ok(codexLayout.fits, JSON.stringify(codexLayout));
      await screenshot(path.join(out, 'primary-' + project + '-codex-scaled.png'));
      await click('#composerPopover [data-level=persistent]');
      await wait('document.querySelector("' + range + '")?.getAttribute("aria-valuetext")==="persistent"', 'full persistent label');
      await wait('document.querySelector("' + badge + '")?.textContent === "persistent"', 'persistent committed');
      await sleep(320);
      const persistentLayout = await js(require('./fixtures/model-slider-layout.cjs'));
      report.checks.push({ project, persistentLayout });
      assert.ok(persistentLayout.fits && persistentLayout.level === 'persistent', JSON.stringify(persistentLayout));
      await key('Escape');
      await wait('document.querySelector("#composerPopover").hidden', 'dismiss Codex slider');
      await js('import("/fonts.js").then(m=>m.applyFontScale(100))');
      await sleep(300);
      await click(primary);
      await wait(show('#composerPopover .ui3-model-item[data-agent=codex][data-model-id=offline]'), 'Codex list reopened');
      await click('#composerPopover .ui3-model-item[data-agent=codex][data-model-id=offline]');
      await wait(show(input) + ' && document.querySelector("#composerPopover").hidden && !document.querySelector("' + send + '").disabled', 'composer ready ' + project);
      assert.equal(await js('!document.querySelector("#codexChat, #codexThreads, .ac-prompt")'), true, 'selection must not open a second chat');
      assert.equal(await js('document.querySelector("' + input + '").value'), '同一对话草稿-' + project);
      assert.equal(await js('document.querySelector(".agent-conversations")?.offsetWidth || 0'), 0);
      assert.equal(await js('document.querySelector("' + primary + '").textContent.includes("offline")'), true);
      assert.equal(await js('extensionTest.commands.some(c => c.type === "prompt")'), false);
      assert.equal(turns.length, turnsBeforeSelect, 'selection is not a model send');
      await screenshot(path.join(out, 'primary-' + project + '-selected.png'));

      await click(send);
      const host = project === 'A' ? '#runtimeView' : '#stream';
      const reply = host + ' [data-primary-turn]';
      await receipt('document.querySelector("' + reply + '")?.textContent.includes("已核对。") && !document.querySelector("' + input + '").value', 'reply ' + project);
      assert.equal(turns.length, turnsBeforeSelect + 1);
      assert.equal(await js('document.querySelector("#confirmLayer")?.hidden !== false'), true, 'native sends without another permission dialog');
      assert.ok(turns.at(-1).messages[0].text.includes('检查消息列表第 18 页'));
      await sleep(300);
      const placement = await js('(()=>{ const row=document.querySelector("' + reply + '");const rect=row.getBoundingClientRect();return {top:rect.top,bottom:rect.bottom,editor:document.querySelector("' + input + '").getBoundingClientRect().top,afterHistory:document.querySelector("' + host + '").textContent.lastIndexOf("检查消息列表第 18 页") < document.querySelector("' + host + '").textContent.lastIndexOf("同一对话草稿")}})()');
      report.checks.push({ project, placement });
      await screenshot(path.join(out, 'primary-' + project + '-reply.png'));
      assert.ok(placement.afterHistory && placement.bottom <= placement.editor && placement.top > 0, JSON.stringify(placement));
      assert.equal(await js('!document.querySelector("#codexChat, #codexThreads, .ac-prompt")'), true);
      assert.equal(await js('document.querySelector("' + input + '").value'), '');
      assert.equal(await js('document.querySelector("#composerPopover")?.hidden !== false'), true);
      await fill(input, '原生续接-' + project);
      await click(send);
      await receipt('document.querySelectorAll("' + reply + '").length === 2 && !document.querySelector("' + input + '").value',
        'native second turn ' + project);
      assert.equal(turns.length, turnsBeforeSelect + 2);
      assert.equal(turns.at(-1).messages[0].text, '原生续接-' + project);
      assert.equal(resumedThreads.length, project === 'classic' ? 1 : 2);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 700, height: 600, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      await click(primary);
      await wait(show('#composerPopover'), 'narrow native model menu ' + project);
      assert.ok(await js(fits), 'full agent names fit the narrow menu');
      assert.ok(await js('(()=>{const r=document.querySelector("#composerPopover").getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1})()'));
      await screenshot(path.join(out, 'primary-' + project + '-narrow-menu.png'));
      await key('Escape');
      await wait('document.querySelector("#composerPopover").hidden', 'narrow menu dismissed');
      assert.equal(await js('document.activeElement === document.querySelector("' + primary + '")'), true,
        'Escape restores focus to the native model trigger');
      assert.ok(await js('document.querySelector("' + input + '").getBoundingClientRect().right <= innerWidth+1'));
      await screenshot(path.join(out, 'primary-' + project + '-narrow-reply.png'));
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 820, deviceScaleFactor: 1, mobile: false });
      await fill(input, '交还 Pi-' + project);
      await click(primary);
      await wait(show('#composerPopover [data-agent=codex][aria-checked=true]'), 'current Agent checked');
      assert.ok(await js('document.querySelector("#composerPopover .model-thinking").hidden'));
      const native = '#composerPopover [data-section="provider:demo"]';
      if (await js(show(native))) {
        await click(native);
        await click('#composerPopover .ui3-model-item[data-model-id=m1]');
      } else {
        await click('#composerPopover [data-section=project]');
      }
      await wait('!document.querySelector("' + primary + '").textContent.includes("offline") && !document.querySelector("' + send + '").disabled', 'back to Pi ' + project);
      assert.equal(await js('document.querySelector("' + input + '").value'), '交还 Pi-' + project);
      assert.equal(await js('extensionTest.commands.filter(c=>c.type==="prompt").length'), 0);
      await click(send);
      await receipt('extensionTest.commands.some(c=>c.type==="prompt")', 'Pi command ' + project);
      const commands = await js('extensionTest.commands.filter(c=>c.type==="prompt").map(c=>c.message)');
      assert.equal(commands.length, 1);
      assert.ok(commands[0].includes('同一对话草稿-' + project) && commands[0].endsWith('交还 Pi-' + project));
      assert.ok(commands[0].includes('已核对。') && !commands[0].includes('检查消息列表第 18 页'));
      assert.equal(await js('document.querySelectorAll("' + reply + '").length'), 2);
      report.checks.push({ project, sameEditor: true, turns: turns.length, backToPi: true, nativeResume: true,
        nativeDirectSend: true, narrowComposer: true });
      await click('#navGlobalMore');
      await wait(show('#navAgentProviders'), 'agent settings navigation');
      delete versions.claude;
      upgrades.length = 0;
      await click('#navAgentProviders');
      await receipt(show('.agent-provider-list [data-agent=claude]:enabled'), 'provider list');
      await receipt(show('.agent-provider-update-all'), 'actionable updates');
      assert.equal(await js('document.querySelectorAll(".agent-provider-list svg[data-icon=update]").length'), 2);
      assert.equal(await js('document.querySelectorAll(".agent-provider-list [data-agent=pi]").length'), 0);
      const providerText = 'document.querySelector(".agent-provider-details").innerText';
      await click('.agent-provider-list [data-agent=codex]');
      assert.match(await js(providerText), /ChatGPT Plus · v0\.180\.0[\s\S]*Offline/);
      assert.deepEqual(await js('Array.from(document.querySelectorAll(".agent-provider-command"), n => n.textContent)'),
        [path.join(world, 'tools', 'codex.exe'), path.join(world, 'home', '.codex', 'work')]);
      assert.equal(await js('document.querySelectorAll(".agent-provider-model [role=switch]").length'), 2);
      const wideSwitch = '.agent-provider-model[title=wide] [role=switch]';
      await click(wideSwitch);
      assert.equal(await js('document.querySelector("' + wideSwitch + '").getAttribute("aria-checked")'), 'false');
      const routine = /最大权限|Maximum access|工作目录|Working directory|实际配置|Effective configuration|推理强度|Reasoning effort|服务层级|Service tier|fixture-route/;
      assert.doesNotMatch(await js(providerText), routine);
      await screenshot(path.join(out, 'providers-codex-' + project + '.png'));
      await click('.agent-provider-list [data-agent=pi-runtime]');
      await wait('document.querySelector(".agent-provider-title h2")?.textContent === "Pi"', 'Pi provider name');
      if (project === 'classic') {
        await wait(providerText + '.includes("尚未确认")', 'incomplete Classic read');
        await js(`(() => {
          const model = { provider: 'example-classic', id: 'classic-model', reasoning: true };
          extensionTest.classicModelReplies = { get_state: { sessionId: 'classic', model, thinkingLevel: 'high' },
            get_available_models: { models: [model] }, get_available_thinking_levels: { levels: ['off', 'medium', 'high'] } };
        })()`);
        await click('.agent-providers .settings-card-heading-row button');
        await receipt(show('.agent-provider-list [data-agent=claude]:enabled'), 'refreshed provider list');
      }
      await wait('document.querySelectorAll(".agent-provider-model").length > 0', 'Pi model catalog');
      assert.doesNotMatch(await js(providerText), routine);
      assert.doesNotMatch(await js(providerText), /fixture-route|ChatGPT/);
      await screenshot(path.join(out, 'providers-pi-' + project + '.png'));
      await click('.agent-provider-list [data-agent=claude]');
      assert.match(await js('document.querySelector(".agent-provider-header [role=switch]").getAttribute("aria-label")'),
        /在模型菜单中显示|Show in model menu/);
      assert.doesNotMatch(await js(providerText), routine);
      const toggle = '.agent-provider-details [role=switch]';
      await wait(show(toggle), 'visibility control');
      await click(toggle);
      assert.equal(await js('document.querySelector("' + toggle + '").getAttribute("aria-checked")'), 'false');
      await click(toggle);
      assert.equal(await js('document.querySelector("' + toggle + '").getAttribute("aria-checked")'), 'true');
      await screenshot(path.join(out, 'providers-' + project + '.png'));
      await click('.agent-provider-toolbar [aria-expanded=false]');
      await fill('.agent-provider-add input', 'fixture/custom');
      await click('.agent-provider-add button');
      await wait(show('.agent-provider-details [title="fixture/custom"]'), 'custom model saved');
      const custom = await js('(async()=>{const m=await import("/agent-selector.js");return m.customModels("claude")})()');
      assert.deepEqual(custom, ['fixture/custom']);
      await click('.agent-provider-details [title="fixture/custom"] button');
      await wait('!document.querySelector(\'.agent-provider-details [title="fixture/custom"]\')', 'custom model removed');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 700, height: 600, deviceScaleFactor: 1, mobile: false });
      await sleep(300);
      assert.ok(await js('Array.from(document.querySelectorAll(".agent-provider-layout, .agent-provider-list button, .agent-provider-details")).every(n => n.clientWidth > 0 && n.scrollWidth <= n.clientWidth + 1)'));
      assert.ok(await js(show('.agent-provider-list [data-agent=pi-runtime]')));
      await key('Tab');
      await screenshot(path.join(out, 'providers-' + project + '-narrow.png'));
      for (const id of ['codex', 'claude', 'pi-runtime']) {
        await click('.agent-provider-list [data-agent=' + id + ']');
        await wait('document.querySelector(".agent-provider-title h2")?.textContent === "' +
          (id === 'pi-runtime' ? 'Pi' : id === 'claude' ? 'Claude Code' : 'Codex') + '"', 'narrow provider identity');
        if (id === 'pi-runtime') await wait('document.querySelectorAll(".agent-provider-model").length > 0', 'Pi model catalog');
        if (id === 'codex') {
          assert.equal(await js('document.querySelector("' + wideSwitch + '").getAttribute("aria-checked")'), 'false');
          await click(wideSwitch);
        }
        assert.doesNotMatch(await js(providerText), routine);
        assert.ok(await js('Array.from(document.querySelectorAll(".agent-provider-details, .agent-provider-details .settings-row")).every(n => n.scrollWidth <= n.clientWidth + 1)'));
        await screenshot(path.join(out, 'providers-' + id + '-' + project + '-narrow.png'));
      }
      await click('.agent-provider-list [data-agent=claude]');
      await click('.agent-provider-upgrade button');
      await wait(show('#confirmCard .btn.primary'), 'single update confirmation');
      assert.equal(await js('document.querySelectorAll("#confirmCard .ui4-confirm-detail").length'), 1);
      await key('Escape');
      await wait('document.querySelector("#confirmLayer").hidden', 'cancel provider update');
      assert.deepEqual(upgrades, []);
      await click('.agent-provider-update-all');
      await wait(show('#confirmCard .btn.primary'), 'batch confirmation');
      assert.equal(await js('document.querySelectorAll("#confirmCard .ui4-confirm-detail").length'), 2);
      await sleep(220);
      await screenshot(path.join(out, 'providers-confirm-' + project + '.png'));
      await click('#confirmCard .btn.primary');
      await receipt(show('.agent-provider-update-all:disabled'), 'batch busy');
      await sleep(240);
      await screenshot(path.join(out, 'providers-updating-' + project + '.png'));
      await receipt('document.querySelector(".agent-providers")?.innerText.includes("Gemini CLI · ") && ' +
        'document.querySelector(".agent-provider-list [data-agent=claude]")?.textContent.includes("v1.2.0") && ' +
        'document.querySelectorAll(".agent-provider-list svg[data-icon=update]").length === 1', 'update results');
      assert.deepEqual(upgrades, ['claude', 'gemini']);
      await screenshot(path.join(out, 'providers-updated-' + project + '.png'));
      report.checks.push({ project, providerSettings: true, narrow: true, labelsFit: true, updates: [...upgrades] });

    }
    assert.deepEqual(driver.blocked, []);
    assert.deepEqual(report.errors, []);
    report.completedTurns = turns.length;
    report.nativeResumes = resumedThreads.length;
    report.passed = true;
  } catch (error) {
    if (driver) {
      await driver.screenshot(path.join(out, 'failure.png')).catch(() => {});
      console.error(await driver.evaluate('window.pt?.body().slice(0,500)').catch(() => null), report.errors);
    }
    throw error;
  } finally {
    if (driver) await driver.close();
    await f.close();
    report.requests = f.calls;
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(report, null, 2));
  }
}
module.exports = { main };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
