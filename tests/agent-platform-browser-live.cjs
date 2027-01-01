'use strict';
// Explicit online test. Only the synthetic project and its confirmed chat may leave the host.
if (!process.argv.includes('--live')) throw Error('Pass --live to run this paid test.');
const { createMagpieHost } = require('../server/agent-platform/magpie-host.js');
const { createStorePermissions } = require('../server/subagents/store-permissions.js');
const { createCodexProfile, createCodexInteractive } = require('../server/agents/codex-interactive.js');
const { createRuntimeRegistry } = require('../server/runtime-registry.js');
const { MAGPIE_MODELS } = require('../lib/agent-versions.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const { buildFixture } = require('./project-tasks-fixture.cjs');
const root = path.resolve(__dirname, '../public');
const world = testTemp('pi-chat-browser-', { evidence: true });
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
async function main() {
  let entries;
  const script = await buildFixture(world, { onBranch: rows => { entries = rows; } });

  const model = process.env.PI_GUI_CODEX_LIVE;
  assert.ok(MAGPIE_MODELS.includes(model));
  let owner, launched = 0;
  const f = await fixture({ world, assets, compose({ dataDir, roots, projectDirectory, registry }) {
    owner = createRuntimeRegistry({ dataDir });
    registry.reserveExternal = owner.reserveExternal;
    const qualification = createMagpieHost({ dataDir, projectDirectory, protectedRoots: () => roots,
      reviewProject: roots[0], codexConfig: process.env.PI_GUI_CODEX_CONFIG, createStorePermissions, createCodexProfile });
    assert.ok(qualification?.enabled(projectDirectory(roots[0]), 'codex'));
    return { qualification, drivers: { codex(options) {
      launched++;
      const driver = createCodexInteractive({ ...options, onEvent(event) {
        if (['accepted', 'terminal', 'approval_denied'].includes(event.type)) console.log(event.type);
        options.onEvent(event);
      } });
      return { ...driver, async turn(input) {
        try { return await driver.turn(input); }
        catch (error) {
          const causes = ['native_error', 'scope_changed', 'turn_timeout', 'native_rejected', 'turn_mismatch',
            'binding_changed', 'disconnected', 'account_changed', 'protocol_mismatch', 'tool_not_allowed',
            'binding_mismatch', 'qualification_required', 'request_timeout', 'invalid_frame', 'incomplete_answer'];
          console.log(causes.includes(error.code) ? error.code : 'unclassified');
          throw error;
        }
      } };
    } } };
  } });
  f.a.entries = entries;
  const report = { platform: process.platform, fixture: 'Chrome, HTTP, synthetic Pi parent, native Codex', checks: [], errors: [] };
  let driver;
  try {
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), env: { ...process.env, TEMP: world, TMP: world }, baseUrl: f.baseUrl });
    const { cdp, evaluate: js, wait, key, click, fill, screenshot } = driver;
    report.browser = (await cdp.send('Browser.getVersion')).product;
    cdp.on('Runtime.exceptionThrown', event => report.errors.push(event.exceptionDetails.exception?.description || 'exception'));
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(() => { const native = window.fetch.bind(window);' +
      script + '; const mock = window.fetch; window.fetch=(url,opt)=>url==="/api/agent-platform"?' +
      'native(url,{...opt,headers:{...opt.headers,"x-pi-gui-token":"fixture"}}):mock(url,opt); })()' });
    const show = selector => '!!document.querySelector(' + JSON.stringify(selector) + ')?.offsetWidth';
    const shot = async name => {
      await js('document.fonts.ready.then(()=>true)');
      await sleep(180);
      const data = await js('(' + function () {
        const root = document.querySelector('#runtimeView .runtime-conversation:not([hidden])');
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

    {
      const width = 1320, theme = 'light', lang = 'zh-CN', project = 'A';
      const until = async expression => {
        const start = Date.now();
        while (Date.now() - start < 90000) {
          if (await js('!!document.querySelector("#runtimeView [data-primary-turn] [data-state=failed]")')) throw Error('chat reported failure');
          if (await js(expression)) return;
          await sleep(150);
        }
        throw Error('UI result timeout');
      };
      const prefix = project + '-' + theme;
      // Each scenario starts with an unused fixture origin. An earlier Runtime
      // selection would otherwise restore over the Classic composer on reload.
      await cdp.send('Storage.clearDataForOrigin', { origin: f.baseUrl, storageTypes: 'local_storage' });
      if (report.checks.length) await js('sessionStorage.clear()');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 700 ? 600 : 820, deviceScaleFactor: 1, mobile: false });
      await cdp.send('Page.navigate', { url: f.baseUrl + '/' });
      await wait('document.readyState==="complete" && window.pt && document.querySelector("#stream")?.textContent.includes("检查消息列表")', 'loaded');
      await sleep(420);
      await js('extensionTest.emit({type:"execution_branch",bridgeRun:1,legacyOwner:extensionTest.legacyOwner,_seq:0,executionClassic:{branchEpoch:2,sessionId:"classic",observedAt:Date.now()}})');
      await js('(async()=>{(await import("/ui-language.js")).setUiLanguage("' + lang + '");document.documentElement.dataset.theme="' + theme +
        '";document.documentElement.style.setProperty("--font-scale","' + (lang === 'en' ? 1.2 : 1) + '");return true})()');
      if (project === 'A') {
        await js('pt.focus("A").then(()=>true)');
        await wait('pt.view()==="runtime" && document.querySelector("#runtimeView .rtc-composer textarea")', 'runtime');
      }
      const input = project === 'A' ? '#runtimeView .rtc-composer textarea' : '#input';
      await wait(show(input) + ' && !document.querySelector(' + JSON.stringify(input) + ').disabled', 'visible composer');
      const menu = '#composerPopover ';
      const sendButton = '#runtimeView .rtc-composer .rtc-send';
      assert.equal(launched, 0);
      await click('.rtc-model-trigger');
      await until(show(menu + '[data-section="agent:codex"]'));
      await click(menu + '[data-section="agent:codex"]');
      await click(menu + '[data-agent=codex][data-model-id="' + model + '"]');
      await until('document.querySelector("#composerPopover").hidden');
      assert.equal(await js('!!document.querySelector("#codexChat,.ac-prompt")'), false);
      await shot(prefix + '-selected');
      const send = async (prompt, count) => {
        await fill(input, prompt);
        await click(sendButton);
        await until(show('#confirmLayer .btn.primary'));
        assert.equal(launched, count);
        assert.ok(await js('document.querySelector("#confirmCard").textContent.includes(' + JSON.stringify(prompt) + ')'));
        await click('#confirmLayer .btn.primary');
        await until('document.querySelectorAll("#runtimeView [data-primary-turn] [data-state=complete]").length === ' + count +
          ' && !document.querySelector("' + input + '").value');
        assert.equal(launched, count + 1);
        assert.equal(owner.liveCount(), 0);
      };
      const material = await f.request(f.a, 'material', 'preview', { selection: { files: ['notice.txt'] } });
      assert.ok(material.ok && material.result.text.includes('Example 0'));
      await send('Remember the word AZURE. Reply only with the digit after Example in the following excerpt.\n' + material.result.text, 1);
      await send('Reply only with the word I asked you to remember.', 2);
      const messages = await js('[...document.querySelectorAll("#runtimeView [data-primary-turn] .rtc-assistant-text")].map(n=>n.innerText.trim()).filter(Boolean)');
      assert.ok(messages.includes('0') && messages.includes('AZURE'), 'answer not visible');
      await shot('real-conversation');
      const list = await f.request(f.a, 'primary', 'read');
      assert.ok(list.ok && list.result.turns.length === 2 && list.result.revision === 2);
      assert.deepEqual(f.actions, []);
      assert.equal(fs.readFileSync(path.join(f.a.workspace.cwd, 'notice.txt'), 'utf8'), 'Example 0');
    }
    assert.deepEqual(driver.blocked, []);
    assert.deepEqual(report.errors, []);
    report.launched = launched;
    report.passed = true;
  } catch (error) {
    if (driver) {
      await driver.screenshot(path.join(out, 'failure.png')).catch(() => {});
      console.error('browser exceptions', report.errors.length);
    }
    throw error;
  } finally {
    if (driver) await driver.close();
    await f.close();
    await owner.dispose();
    report.requests = f.calls;
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(report, null, 2));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
