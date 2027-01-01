'use strict';
// Opt in. Real production shell, auth, HTTP and platform services. Only the
// existing chat transport is a fixture. No external accounts or model calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { fixture } = require('./fixtures/agent-platform.cjs');
const { permitFixture } = require('./agent-delegations-fixture.cjs');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const { buildFixture } = require('./project-tasks-fixture.cjs');
const { until } = require('./fixtures/provider-auth-rebuild-world.cjs');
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
async function main() {
  const script = await buildFixture(world);
  const { compose, attach, config } = permitFixture();
  const f = await fixture({ world, assets, compose });
  const session = attach(f.a);
  const quoteTest = process.argv.includes('--quote');
  if (quoteTest) {
    const { roles } = require('./fixtures/agent-teams.cjs');
    const seed = await f.request(f.a, 'teams', 'act', { type: 'savePreset', revision: 0,
      name: 'Study', roles: roles.slice(0, 3) });
    const run = await f.request(f.a, 'teams', 'act', { type: 'startManual', revision: 1,
      presetId: seed.result.presets[0].id, issue: 'Claim', excerpt: 'one' });
    assert.equal(run.ok, true);
  }
  const report = { checks: [], errors: [], requests: [] };
  let driver;
  try {
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), env: process.env, baseUrl: f.baseUrl });
    const { cdp, evaluate: js, wait, key, click, fill, screenshot } = driver;
    report.browser = (await cdp.send('Browser.getVersion')).product;
    cdp.on('Runtime.exceptionThrown', event => report.errors.push(event.exceptionDetails.exception?.description || 'exception'));
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: '(() => { const native = window.fetch.bind(window);' +
      script + '; const mock = window.fetch; window.platformReads=[]; window.fetch=(url,opt)=>{' +
      'if(url!=="/api/agent-platform") return mock(url,opt); const {area,method}=JSON.parse(opt.body);' +
      'window.platformReads.push(area+"."+method);return native(url,{...opt,headers:{...opt.headers,"x-pi-gui-token":"fixture"}});}; })()' });
    const show = selector => '!!document.querySelector(' + JSON.stringify(selector) + ')?.offsetWidth';
    const shot = async name => {
      await js('document.fonts.ready.then(()=>true)');
      await sleep(180);
      const data = await js('(' + function () {
        const root = document.querySelector('.agent-platform');
        const visible = [...root.querySelectorAll('button, textarea, input, summary')].filter(n => n.offsetWidth);
        return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, language: document.documentElement.lang,
          fontScale: getComputedStyle(document.documentElement).getPropertyValue('--font-scale'),
          theme: document.documentElement.dataset.theme, controls: visible.length,
          overflow: Math.max(...[root, document.documentElement, ...root.querySelectorAll('.ap-pane, .ap-body')]
            .map(el => el.scrollWidth - el.clientWidth)), focus: document.activeElement.className,
          outside: visible.filter(n => n.getBoundingClientRect().right > innerWidth + 1 || n.getBoundingClientRect().left < -1).length };
      } + ')()');
      await screenshot(path.join(out, name + '.png'));
      report.checks.push({ name, ...data });
      assert.ok(data.controls && !data.outside && data.overflow <= 1, JSON.stringify(data));
    };
    for (const [width, theme, lang, project] of [[1320, 'light', 'zh-CN', 'classic'], [700, 'dark', 'en', 'A'],
      [1320, 'dark', 'en', 'classic'], [700, 'light', 'zh-CN', 'A']]) {
      const prefix = project + '-' + theme;
      let instruction;
      const instructionText = 'document.querySelector("[data-ad=instruction]").textContent';
      const idle = '!!document.querySelector("[data-ad=refresh]:enabled")';
      // Each scenario starts with an unused fixture origin. An earlier Runtime
      // selection would otherwise restore over the Classic composer on reload.
      await cdp.send('Storage.clearDataForOrigin', { origin: f.baseUrl, storageTypes: 'local_storage' });
      if (report.checks.length) await js('sessionStorage.clear()');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 700 ? 600 : 820, deviceScaleFactor: 1, mobile: false });
      await cdp.send('Page.navigate', { url: f.baseUrl + '/' });
      await until(() => js('document.readyState==="complete" && window.pt && document.querySelector("#stream")?.textContent.includes("检查消息列表")')
        .catch(error => { if (error.code !== 'cdp_timeout') throw error; return false; }), 'loaded ' + project, 90_000);
      await sleep(420);
      await js('extensionTest.emit({type:"execution_branch",bridgeRun:1,legacyOwner:extensionTest.legacyOwner,_seq:1,executionClassic:{branchEpoch:2,sessionId:"classic",observedAt:Date.now()}})');
      await js('(async()=>{(await import("/ui-language.js")).setUiLanguage("' + lang + '");document.documentElement.dataset.theme="' + theme +
        '";document.documentElement.style.setProperty("--font-scale","' + (lang === 'en' ? 1.2 : 1) + '");return true})()');
      if (project === 'A') {
        await js('pt.focus("A").then(()=>true)');
        await wait('pt.view()==="runtime" && document.querySelector("#runtimeView .rtc-composer textarea")', 'runtime');
      }
      const input = project === 'A' ? '#runtimeView .rtc-composer textarea' : '#input';
      await wait(show(input), 'visible composer');
      await fill(input, 'draft-' + project);
      const visits = () => js('platformReads.filter(name=>name!=="primary.read")');
      const before = (await visits()).length;
      await click('#projectTasks');
      await wait(show('.pt-collaborate'), 'tasks');
      assert.equal((await visits()).length, before);
      await click('.pt-collaborate');
      await wait(show('.ap-material summary'), 'material');
      await shot(prefix + '-chat');
      const reads = ['delegations.pendingPermit', 'delegations.read'];
      assert.deepEqual((await visits()).slice(before).sort(), reads);
      assert.equal(await js('!!document.querySelector(".ap-nav [data-value=conversations]")'), false);
      await click('.ap-material summary');
      await fill('[data-platform=files]', 'notice.txt');
      await click('[data-platform=preview]');
      await wait(show('[data-platform=attach]'), 'attach');
      assert.equal(await js('pt.body().includes("Example ' + (project === 'A' ? 0 : 2) + '")'), true);
      await shot(prefix + '-material');
      await click('[data-platform=attach]');
      for (const [i, area] of ['delegations', 'teams', 'profiles', 'integration'].entries()) {
        if (i === 1) {
          await js('document.querySelector(".ap-nav [aria-checked=true]").focus()');
          await key('ArrowRight');
        }
        else if (i > 1) await click('.ap-nav [data-value=' + area + ']');
        await wait(show('[data-area=' + area + '] .ap-component button'), area);
        assert.equal(await js('document.querySelector(".ap-nav [aria-checked=true]").dataset.value'), area);
        await shot(prefix + '-' + area);
        if (area === 'delegations' && project === 'A') {
          await wait(idle, 'delegation read');
          await click('[data-platform=profiles]');
          await wait(show('[data-ad=pi]') + ' && ' + idle, 'reviewer available');
          assert.equal(await js('document.querySelector("[data-area=delegations] [data-platform=files]").value'), 'notice.txt');
          await fill('[data-ad=pi]', 'check fixture only');
          await wait(show('[data-ad=permit]:enabled'), 'permission ready');
          await click('[data-ad=permit]');
          await wait(show('[data-ad=instruction]'), 'granted');
          instruction = await js(instructionText);
          assert.match(instruction, /gui_request_readonly_review.*[a-f0-9-]{36}$/);
        }
        if (quoteTest && project === 'A' && area === 'teams') {
          const s = key => '[data-team=' + key + ']';
          await wait(show(s('claim')), 'claim');
          await fill(s('claim'), 'Yes');
          await fill(s('evidenceRef'), 'Line 1');
          await click(s('answer-details-0'));
          await sleep(450);
          await fill(s('quote'), 'two');
          await click(s('submit-manual'));
          await wait(show('.agent-teams [role=alert]'), 'quote mismatch');
          await shot(prefix + '-quote');
          assert.match(await js('document.querySelector(".agent-teams [role=alert]").innerText'), /exact quote|引文与材料不符/);
          assert.equal(await js('document.activeElement.dataset.team'), 'quote');
          for (const [field, value] of [['claim', 'Yes'], ['quote', 'two'], ['evidenceRef', 'Line 1']])
            assert.equal(await js('document.querySelector("' + s(field) + '").value'), value);
          const result = await f.request(f.a, 'teams', 'read');
          assert.equal(result.result.runs[0].members[0].status, 'pending');
        }
      }
      await click('[data-platform=back]');
      await wait(show('#confirmCard button'), 'discard confirmation');
      await key('Escape');
      await wait('document.querySelector("#confirmLayer").hidden', 'kept');
      await click('.ap-nav [data-value=delegations]');
      if (!await js('document.querySelector(".ap-material").open')) await click('.ap-material summary');
      assert.equal(await js('document.querySelector("[data-platform=files]").value'), 'notice.txt');
      await key('Escape');
      await wait(show('#confirmCard button'), 'discard confirmation again');
      await js('[...document.querySelectorAll("#confirmCard button")].find(b=>/舍弃|Discard/.test(b.textContent)).click()');
      await wait(show('.pt-collaborate'), 'discard');
      assert.equal(await js('document.activeElement.matches(".pt-collaborate")'), true);
      await click('.pt-collaborate');
      await wait(show('.ap-material summary'), 'reopen');
      if (project === 'A') {
        await wait(show('[data-ad=instruction]') + ' && ' + idle, 'recover permit before close');
        assert.equal(await js(instructionText), instruction);
      }
      await key('Escape');
      if (project === 'A') {
        await wait(show('#confirmCard button'), 'confirm closing a recovered permit');
        await js('[...document.querySelectorAll("#confirmCard button")].find(b=>/舍弃|Discard/.test(b.textContent)).click()');
      }
      await wait(show('.pt-collaborate'), 'back');
      await click('.project-tasks-back');
      await wait(show(input), 'chat');
      assert.equal(await js('document.querySelector("' + input + '").value'), 'draft-' + project);
      if (project === 'A') {
        const { probes } = config;
        config.unreadable = theme === 'dark';
        await click('#projectTasks');
        await wait(show('.pt-collaborate'), 'return to tasks');
        await click('.pt-collaborate');
        await wait(show('.ap-nav [data-value=delegations]'), 'return to collaboration');
        await click('.ap-nav [data-value=delegations]');
        await wait(show('[data-ad=instruction]') + ' && ' + idle, 'recovered instruction');
        assert.equal(await js(instructionText), instruction);
        assert.equal(await js('!!document.querySelector("[data-ad=pi]")'), false);
        assert.equal(await js(show('[data-ad=delegate]')), false);
        const errors = await js('[...document.querySelectorAll(".agent-delegations .ad-message")]' +
          '.filter(n=>n.offsetWidth && n.innerText.includes("Could not read branch history")).length');
        assert.equal(errors, config.unreadable ? 1 : 0);
        assert.equal(config.probes, probes);
        await click('[data-ad=instruction]');
        await key('Tab');
        assert.equal(await js('document.activeElement.matches("[data-ad=revoke]:focus-visible")'), true);
        await shot(prefix + '-recovered');
        await key('Enter');
        await wait('/已撤销|Unused permission revoked/.test(document.querySelector(".agent-delegations").innerText)', 'revoked');
        assert.equal(await js('document.activeElement.dataset.ad'), 'refresh');
        assert.equal(await js('!!document.querySelector("[data-ad=instruction], [data-ad=revoke]")'), false);
        assert.deepEqual((await f.request(f.a, 'delegations', 'pendingPermit')).result, { permit: null });
        await shot(prefix + '-revoked');
        config.unreadable = false;
        await key('Escape');
        await wait(show('.pt-collaborate'), 'after revocation');
        await click('.project-tasks-back');
        await wait(show(input), 'original chat');
        assert.equal(await js('document.querySelector("' + input + '").value'), 'draft-' + project);
      }
      console.log(project, 'pass');
    }
    assert.deepEqual(driver.blocked, []);
    assert.deepEqual(f.actions, []);
    assert.deepEqual(report.errors, []);
    if (!quoteTest) assert.deepEqual(fs.readdirSync(f.dataDir), []);
    else assert.equal((await f.request(f.a, 'teams', 'read')).result.revision, 2);
    report.passed = true;
  } catch (error) {
    if (driver) {
      await driver.screenshot(path.join(out, 'failure.png')).catch(() => {});
      console.error(await driver.evaluate('window.pt?.body().slice(0,500)').catch(() => null), report.errors);
    }
    throw error;
  } finally {
    session.dispose();
    if (driver) await driver.close();
    await f.close();
    report.requests = f.calls;
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(report, null, 2));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
