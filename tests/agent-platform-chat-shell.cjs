'use strict';
// Opt in. Real production shell, auth, HTTP and platform services. Only the
// existing chat transport is a fixture. No external accounts or model calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { fixture } = require('./fixtures/agent-platform.cjs');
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
  const script = await buildFixture(world);
  let reason, enabled = false, historyAvailable = true;
  const launches = [], turns = [], reviews = [];
  const cwd = path.join(world, 'simulation', 'work');
  fs.mkdirSync(cwd, { recursive: true });
  const identity = 'a'.repeat(64);
  // The transport double never spawns a process. Exercise the actual scoped
  // endpoint, material verification, private journal and native history match.
  const f = await fixture({ world, assets, qualification: {
    enabled: () => enabled, chatProfile: () => ({ reason }),
    chat: () => ({ cwd, identity, claim: () => ({ identity }) }),
    delegation: () => enabled,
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
    return { drivers: { codex({ instanceId, onEvent, profile }) {
      launches.push(profile ? 'simulation' : 'driver');
      const threadId = profile?.review ? 'review-thread-' + reviews.length : 'local-thread';
      return {
        probe: () => profile ? { available: true, models: [{ id: 'offline', name: 'Offline' }],
          evidence: { scope: 'simulation', source: 'codex', transport: 'stdio', production: false,
            handshake: 'yes', account: 'yes', catalog: 'yes' } } : { available: false, reason: 'qualification_required', models: [] },
        start: ({ model }) => ({ model, threadId }),
        history: () => ({ threadId, turns }),
        turn({ text }) {
          const turnId = 'turn-' + (turns.length + 1);
          if (text === 'reject') throw Object.assign(Error('rejected'), { acceptance: 'rejected' });
          const answer = turns.length ? '第二轮已核对。' : '第一轮已核对。';
          onEvent({ type: 'accepted', source: 'codex', scope: 'simulation', instanceId, threadId, turnId, seq: 1 });
          if (profile?.review) {
            reviews.push(text);
            if (text.startsWith('独立核对一条主张。')) return { turnId, status: 'completed',
              text: JSON.stringify({ verdict: 'supports', claim: '样例编号符合材料。', quote: 'Example 0' }) };
            return { turnId, status: 'completed', text: '独立意见已就绪' };
          }
          turns.push({ turnId, status: 'completed', messages: [{ role: 'user', text }, { role: 'assistant', text: answer }] });
          return { turnId, status: 'completed', text: answer };
        },
        close: () => ({ instanceId, cleanup: 'confirmed', exited: true, temporaryRemoved: true }),
      };
    } } };
  } });
  const report = { platform: process.platform, fixture: 'Production shell, localhost platform fixture and offline Codex detector', checks: [], errors: [], probes: 0 };
  let driver;
  try {
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), env: { ...process.env, TEMP: world, TMP: world }, baseUrl: f.baseUrl });
    const { cdp, evaluate: js, wait, key, click, fill, screenshot } = driver;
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
    for (const [width, theme, lang, project] of [[1320, 'light', 'zh-CN', 'classic'], [700, 'dark', 'en', 'A'],
      [1320, 'dark', 'en', 'classic'], [700, 'light', 'zh-CN', 'A']]) {
      const prefix = project + '-' + theme;
      // Each scenario starts with an unused fixture origin. An earlier Runtime
      // selection would otherwise restore over the Classic composer on reload.
      await cdp.send('Storage.clearDataForOrigin', { origin: f.baseUrl, storageTypes: 'local_storage' });
      if (report.checks.length) await js('sessionStorage.clear()');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width === 700 ? 600 : 820, deviceScaleFactor: 1, mobile: false });
      await cdp.send('Page.navigate', { url: f.baseUrl + '/' });
      await wait('document.readyState==="complete" && window.pt && document.querySelector("#stream")?.textContent.includes("检查消息列表")', 'loaded');
      await sleep(420);
      await js('extensionTest.emit({type:"execution_branch",bridgeRun:1,legacyOwner:extensionTest.legacyOwner,_seq:1,executionClassic:{branchEpoch:2,sessionId:"classic",observedAt:Date.now()}})');
      await js('(async()=>{(await import("/ui-language.js")).setUiLanguage("' + lang + '");document.documentElement.dataset.theme="' + theme +
        '";document.documentElement.style.setProperty("--font-scale","' + (lang === 'en' ? 1.2 : 1) + '");return true})()');
      if (project === 'A') {
        await js('pt.focus("A").then(()=>true)');
        await wait('pt.view()==="runtime" && document.querySelector("#runtimeView .rtc-composer textarea")', 'runtime');
        await js(`import('/provider-management/picker-visibility.js').then(m => {
          m.replacePickerProviders([{providerId:'demo', enabled:true}]); return true;
        })`);
      }
      const input = project === 'A' ? '#runtimeView .rtc-composer textarea' : '#input';
      await wait(show(input), 'visible composer');
      const agentTrigger = project === 'A' ? '.rtc-agent-workspace' : '#btnAgentWorkspace';
      await fill(input, 'draft-' + project);
      const primary = project === 'A' ? '.rtc-model-trigger' : '#btnModel';
      const independent = '#composerPopover [data-section=independent]';
      const isolatedOption = '#composerPopover .ui3-model-item[data-agent=codex]';
      await click(primary);
      await wait(show(independent), 'isolated chat in project model menu');
      await click(independent);
      assert.equal(launches.length, report.probes);
      await wait(show('[data-agent-probe]'), 'check agents');
      enabled = true;
      await click('[data-agent-probe]');
      await wait(show(isolatedOption), 'offline Codex offered');
      assert.equal(launches.length, ++report.probes);
      assert.equal(await js('document.querySelector("#composerPopover .model-thinking").offsetHeight'), 0);
      assert.equal(await js('document.querySelector("#composerPopover .model-menu-body").children.length'), 2);
      await screenshot(path.join(out, prefix + '-primary.png'));
      const search = '#composerPopover .ui3-model-search';
      await click(search);
      await fill(search, 'Codex');
      await wait(show(isolatedOption), 'independent search without native candidates');
      assert.equal(await js('document.querySelector("#composerPopover .model-thinking").offsetHeight'), 0);
      assert.match(await js(`document.querySelector('${isolatedOption}').getAttribute('aria-label')`), /Codex/i);
      assert.equal(launches.length, report.probes);
      await key('ArrowDown');
      await wait(`document.activeElement.matches('${isolatedOption}')`, 'keyboard focuses isolated result');
      await screenshot(path.join(out, prefix + '-primary-search.png'));
      if (project === 'A') await key('Enter');
      else await click(isolatedOption);
      await wait(show('#codexChat .ac-model-trigger'), 'primary route opened');
      assert.equal(await js('document.querySelector("#codexChat .ac-prompt").value'), '');
      assert.equal(await js('document.querySelector("#codexChat .ac-model-name").textContent'), 'Offline');
      assert.equal(launches.length, report.probes);
      assert.equal(turns.length, 0);
      if (project === 'A') {
        const model = '#codexChat .ac-model-trigger';
        const group = '#composerPopover .model-rail-item[data-agent=pi-runtime]';
        const option = '#composerPopover .ac-model-option[data-provider=project-demo]';
        const visibility = value => js(`import('/provider-management/picker-visibility.js').then(m => {
          m.applyPickerServiceReceipt({saved:true,serviceId:'demo'}, {providerId:'demo',enabled:${value}}); return true;
        })`);
        const draft = '#codexChat .ac-prompt';
        await fill(draft, 'keep this private');
        await click(model);
        await wait(show(group), 'project Pi group');
        await click(group);
        await wait(show(option), 'project model available');
        await key('ArrowRight');
        await wait(`document.activeElement.matches('${option}')`, 'keyboard focuses project option');
        await visibility(false);
        await wait(`document.querySelector('#composerPopover').hidden && document.activeElement.matches('${model}')`,
          'revoked option closes and returns focus');
        await click(model);
        assert.equal(await js(show(group)), false);
        await key('Escape');
        await visibility(true);
        await click(model);
        await click(group);
        await click(option);
        await visibility(false);
        assert.equal(await js(`document.querySelector('#codexChat [data-conversation=project-pi]').disabled`), true);
        assert.equal(await js(`document.querySelector('${draft}').readOnly`), false);
        assert.equal(await js(`document.querySelector('${draft}').value`), 'keep this private');
        await shot(prefix + '-revoked');
        await visibility(true);
        await click(model);
        await click('#composerPopover .model-rail-item[data-agent=codex]');
        await click('#composerPopover .ac-model-option[data-agent=codex]');
        await fill(draft, '');
        assert.equal(await js(`extensionTest.commands.some(c=>['set_model','set_thinking_level','prompt'].includes(c.type))`), false);
        assert.equal(launches.length, report.probes);
        assert.equal(turns.length, 0);
      }
      await click('#codexChat [data-platform=back]');
      await wait(show(input), 'unchanged project draft');
      assert.equal(await js('document.querySelector("' + input + '").value'), 'draft-' + project);
      enabled = false;
      const choose = async index => {
        await click(agentTrigger);
        await wait(show('#actionMenu [role=menuitem]'), 'agent menu');
        await wait('document.querySelector("#actionMenu")?.getAnimations().every(a=>a.playState!=="running")', 'agent menu settled');
        const item = '#actionMenu [role=menuitem]:nth-of-type(' + index + ')';
        assert.match(await js('document.querySelector(' + JSON.stringify(item) + ').textContent'), index === 2 ? /Codex/ : index === 5 ? /角色|profiles/i : /委派|Delegate/);
        await click(item);
      };
      const direct = '#codexChat .ac-prompt';
      await click(agentTrigger);
      await wait(show('#actionMenu'), 'agent choices');
      await key('Escape');
      assert.equal(await js('document.activeElement.matches("' + agentTrigger + '")'), true);
      await choose(2);
      await wait(show(direct), 'central Codex chat');
      await wait('!document.querySelector(".agent-conversations").hasAttribute("aria-busy")', 'independent history');
      assert.equal(await js(show(input)), false);
      assert.equal(await js('pt.view()'), project === 'A' ? 'runtime' : 'chat');
      await fill(direct, 'separate-' + project);
      await shot(prefix + '-direct');
      await click('#codexChat [data-platform=back]');
      await wait(show(input), 'back to original Pi');
      assert.equal(await js('document.querySelector("' + input + '").value'), 'draft-' + project);
      await choose(2);
      assert.equal(await js('document.querySelector("' + direct + '").value'), 'separate-' + project);
      await click('#codexChat [data-platform=back]');
      await choose(5);
      await receipt(show('[data-profile-action=from-input]'), 'profiles loaded');
      await click('[data-profile-action=from-input]');
      await wait('document.querySelector("[data-area=profiles] [data-field=duty]")?.value === "draft-' + project + '"', 'local editable draft');
      await shot(prefix + '-role');
      await click('[data-platform=back]');
      await choose(3);
      await wait(show('.agent-workspace-surface .ap-material summary'), 'inline delegation');
      await wait(show('[data-ad=refresh]'), 'delegation ready');
      assert.equal(await js('document.querySelector("#rightPane")?.hidden === false'), true);
      assert.equal(await js('document.querySelector(".agent-workspace-surface .ac-prompt")'), null);
      await click('.ap-material summary');
      await click('[data-platform=use-draft]');
      assert.equal(await js('document.querySelector("[data-platform=note]").value'), 'draft-' + project);
      await click('[data-platform=preview]');
      await wait(show('[data-platform=attach]'), 'draft preview');
      await click('[data-platform=attach]');
      await shot(prefix + '-side');
      await click('.ap-material summary');
      await click('[data-platform=clear]');
      await fill('[data-platform=files]', 'notice.txt');
      await click('[data-platform=back]');
      await wait('document.querySelector("#rightPane").hidden', 'hide inline workspace');
      await choose(3);
      await wait(show('[data-platform=files]'), 'restore same panel');
      assert.equal(await js('document.querySelector("[data-platform=files]").value'), 'notice.txt');
      await click('[data-platform=back]');
      await sleep(250);
      const before = f.calls.length;
      await click('#projectTasks');
      await wait(show('.pt-collaborate'), 'tasks');
      assert.equal(f.calls.length, before);
      await shot(prefix + '-entry');
      await click('.pt-collaborate');
      await wait(show('.ap-material summary'), 'material');
      await wait('!document.querySelector(".agent-conversations").hasAttribute("aria-busy")', 'history loaded');
      assert.equal(await js('document.querySelector(".ac-error").hidden'), true);
      await shot(prefix + '-chat');
      assert.equal(f.calls.length, before + 1);
      await click('.ap-material summary');
      await fill('[data-platform=files]', 'notice.txt');
      await click('[data-platform=preview]');
      await wait(show('[data-platform=attach]'), 'attach');
      assert.equal(await js('pt.body().includes("Example ' + (project === 'A' ? 0 : 2) + '")'), true);
      await shot(prefix + '-material');
      await click('[data-platform=attach]');
      await click('[data-conversation=new]');
      await fill('[data-conversation=prompt]', 'Notes · 请核对选定材料');
      assert.equal(launches.length, report.probes);
      reason = undefined;
      await click('[data-conversation=probe]');
      await wait('document.querySelector(".ac-hint[role=status]:not([hidden])")?.textContent.includes("Magpie") && !document.querySelector("[data-conversation=probe]").disabled', 'disabled host');
      assert.equal(await js('document.querySelector("[data-conversation=review]").disabled'), true);
      assert.match(await js('pt.body()'), /尚未启用 Magpie|Magpie is not enabled/);
      await click('.ac-setup summary');
      assert.match(await js('pt.body()'), /PI_GUI_REVIEW_PROJECT.*PI_GUI_CODEX_CONFIG/s);
      report.probes++;
      assert.equal(launches.length, report.probes);
      await shot(prefix + '-disabled');
      for (const [code, pattern] of [
        ['invalid_configuration', /Magpie 配置无效|Invalid Magpie configuration/],
        ['storage_unverified', /存储目录的安全性|storage could not be verified/],
        ['profile_changed', /配置已变更|Profile changed/],
      ]) {
        reason = code;
        await click('[data-conversation=probe]');
        await wait('!document.querySelector("[data-conversation=probe]").disabled', code);
        assert.match(await js('pt.body()'), pattern);
        assert.equal(await js('document.querySelector("[data-conversation=review]").disabled'), true);
        assert.equal(launches.length, ++report.probes);
      }
      async function cancelDeparture(action, destination) {
        const calls = f.calls.length;
        await js('pt.originalPrompt = document.querySelector("[data-conversation=prompt]"); true');
        await action();
        await wait('!document.querySelector("#confirmLayer").hidden || pt.view()!=="tasks"', destination);
        assert.equal(await js('pt.view()'), 'tasks', destination + ' must wait for consent');
        assert.equal(await js('document.activeElement.matches("#confirmCard .btn:not(.danger)")'), true);
        if (['extensions', 'switch'].includes(destination)) await shot(prefix + '-' + destination + '-confirm');
        await click('#confirmCard .btn:not(.danger)');
        await wait('document.querySelector("#confirmLayer").hidden', 'cancel ' + destination);
        assert.equal(await js('pt.view()'), 'tasks');
        assert.equal(await js('pt.originalPrompt === document.querySelector("[data-conversation=prompt]")'), true);
        assert.equal(await js('document.querySelector("[data-conversation=prompt]").value'), 'Notes · 请核对选定材料');
        assert.equal(await js('document.querySelector("[data-platform=files]").value'), 'notice.txt');
        assert.match(await js('document.querySelector(".ap-material summary").innerText'), /1/);
        assert.equal(f.calls.length, calls, 'cancel must not remount collaboration');
      }
      await cancelDeparture(() => click('#navExtensions'), 'extensions');
      assert.equal(await js('document.activeElement.id'), 'navExtensions');
      await cancelDeparture(() => click('#navGlobalMore'), 'settings');
      await cancelDeparture(async () => {
        for (const type of ['keyDown', 'keyUp']) {
          await cdp.send('Input.dispatchKeyEvent', { type, code: 'Digit4', key: '4', modifiers: 1, windowsVirtualKeyCode: 52 });
        }
      }, 'Alt+4');
      const sidebar = id => '.pj-sess[data-conversation-id="' + id + '"] .pj-sess-primary';
      const sibling = sidebar(f.b.conversationId);
      if (project === 'A') {
        await wait(show(sibling), 'same-project session B');
        await cancelDeparture(() => click(sibling), 'switch');
      } else {
        await cancelDeparture(() => js('import("/palette-model.js").then(m => m.registeredCommands().find(c => c.id === "view.processes").run())'), 'processes');
        await js('extensionTest.classic("confirm",{id:"approval-guard",title:"Pending",message:"Fixture"})');
        await wait(show('#btnPendingClassicApproval'), 'pending approval');
        await cancelDeparture(() => click('#btnPendingClassicApproval'), 'approval');
        await js('extensionTest.emit({type:"extension_ui_expired",id:"approval-guard",bridgeRun:1})');
      }
      await click('[data-platform=pi]');
      await wait(show('#confirmCard button'), 'discard confirmation');
      await key('Escape');
      await wait('document.querySelector("#confirmLayer").hidden', 'kept');
      assert.equal(await js('document.querySelector("[data-conversation=prompt]").value'), 'Notes · 请核对选定材料');
      await click('.ap-material summary');
      assert.equal(await js('document.querySelector("[data-platform=files]").value'), 'notice.txt');
      await key('Escape');
      await wait(show('#confirmCard button'), 'discard confirmation again');
      await js('[...document.querySelectorAll("#confirmCard button")].find(b=>/舍弃|Discard/.test(b.textContent)).click()');
      await wait(show('.pt-collaborate'), 'discard');
      assert.equal(await js('document.activeElement.matches(".pt-collaborate")'), true);
      await click('.pt-collaborate');
      await wait(show('[data-conversation=new]'), 'new draft');
      await click('[data-conversation=new]');
      await fill('[data-conversation=prompt]', 'message only');
      await click('#navExtensions');
      await wait(show('#confirmCard .btn.danger'), 'discard message only');
      await click('#confirmCard .btn.danger');
      await wait('pt.view()==="extensions" && !!document.querySelector("#extensionsTabInstalled")', 'extensions after consent');
      assert.equal(await js('document.querySelector(".agent-platform")'), null);
      assert.equal(await js('document.querySelector("#navExtensions").getAttribute("aria-current")'), 'page');
      await click('#projectTasks');
      await click('.pt-collaborate');
      await wait(show('.ap-material summary'), 'reopen');
      assert.equal(await js('document.querySelector("[data-conversation=prompt]").value'), '');
      await key('Escape');
      await wait(show('.pt-collaborate'), 'back');
      await click('.pt-collaborate');
      await wait(show('[data-platform=pi]'), 'direct Pi return');
      await click('[data-platform=pi]');
      await wait(show(input), 'chat');
      assert.equal(await js('document.querySelector("' + input + '").value'), 'draft-' + project);
      await wait('document.activeElement.matches("' + input + '")', 'Pi composer focus');
      assert.equal(await js('document.querySelector(".agent-platform")'), null);
      if (project === 'classic') {
        await click('#navGlobalMore');
        await click('#navPlanner');
        await click('.pt-collaborate');
        await click('.ap-material summary');
        await fill('[data-platform=files]', 'material-only.txt');
        await click('#navAppearance');
        await wait(show('#confirmCard .btn.danger'), 'settings detail');
        await key('Escape');
        assert.equal(await js('pt.view()'), 'planner');
        assert.equal(await js('document.querySelector("[data-platform=files]").value'), 'material-only.txt');
        await click('#navAppearance');
        await click('#confirmCard .btn.danger');
        await wait(show('.appearance-card'), 'settings detail after consent');
        assert.equal(await js('document.querySelector("#navAppearance").getAttribute("aria-current")'), 'page');
        assert.equal(await js('document.querySelector(".agent-platform")'), null);
      }
      if (project === 'A') {
        await click('#projectTasks');
        await click('.pt-collaborate');
        await click('.ap-material summary');
        await fill('[data-platform=files]', 'unsent.txt');
        await click(sibling);
        await wait(show('#confirmCard .btn.danger'), 'discard material only');
        await click('#confirmCard .btn.danger');
        await wait('pt.view()==="runtime" && document.querySelector(".pj-sess.on")?.dataset.conversationId===pt.ids.B', 'selected B');
        await click(sidebar(f.a.conversationId));
        await wait('document.querySelector(".pj-sess.on")?.dataset.conversationId===pt.ids.A', 'selected A');
        await click('#projectTasks');
        await click('.pt-collaborate');
        assert.equal(await js('document.querySelector("[data-platform=files]").value'), '');
      }
      console.log(project, theme, 'pass');
    }
    assert.deepEqual(driver.blocked, []);
    assert.deepEqual(launches, Array.from({ length: 4 }, () => ['simulation', ...Array(4).fill('driver')]).flat());
    assert.deepEqual(report.errors, []);
    assert.deepEqual(fs.readdirSync(f.dataDir), []);
    enabled = true;
    const prompt = '[data-conversation=prompt]';
    await wait('!document.querySelector(".agent-conversations").hasAttribute("aria-busy")', 'project history loaded');
    await click('[data-conversation=new]');
    await wait('document.querySelector("[data-conversation=prompt]")?.offsetWidth > 0 && ' +
      '!document.querySelector(".agent-conversations").hasAttribute("aria-busy")', 'draft editor ready');
    await click('[data-conversation=probe]');
    await wait('!document.querySelector("[data-field=codex-model]").disabled', 'simulation enabled');
    await click('[data-field=codex-model]');
    await click('.ac-model-option[data-value=offline]');
    await click('.ap-material summary');
    await fill('[data-platform=files]', 'notice.txt');
    await click('[data-platform=preview]');
    await wait(show('[data-platform=attach]'), 'material for simulation');
    await click('[data-platform=attach]');
    async function send(text, expected) {
      await fill(prompt, text);
      await wait('!document.querySelector("[data-conversation=review]").disabled', 'review enabled');
      await click('[data-conversation=review]');
      await receipt('document.querySelector("[data-conversation=confirm]")?.offsetWidth > 0 && ' +
        '!document.querySelector("[data-conversation=confirm]").disabled', 'verified review');
      assert.match(await js('pt.body()'), /确认模拟发送/);
      if (turns.length) {
        assert.match(await js('document.querySelector(".ac-summary").innerText'), /续接原会话/);
        assert.equal(await js('document.querySelector(".ac-handoff").open'), false);
      }
      await click('[data-conversation=confirm]');
      await receipt('pt.body().includes(' + JSON.stringify(expected) + ') && !document.querySelector("textarea.ac-prompt").readOnly', expected);
    }
    await send('请核对材料。', '第一轮已核对');
    assert.match(turns[0].messages[0].text, /Example 0/);
    await click('.ap-material summary');
    await click('[data-platform=clear]');
    await click('.ap-material summary');
    await send('reject', '未接收消息');
    assert.equal(await js('document.querySelector("textarea.ac-prompt").value'), 'reject');
    assert.doesNotMatch(await js('pt.body()'), /结果未知/);
    await send('请再次核对。', '第二轮已核对');
    assert.equal(turns[1].messages[0].text, '请再次核对。');
    await click('[data-platform=back]');
    await wait(show('.pt-collaborate'), 'back to tasks');
    enabled = false;
    const count = launches.length;
    await click('.pt-collaborate');
    await wait('!document.querySelector("[data-field=codex-history]").disabled', 'history without probe');
    await click('[data-field=codex-history]');
    await click('.ds-picker-option');
    await wait('pt.body().includes("第二轮已核对")', 'reopen history');
    assert.match(await js('pt.body()'), /第一轮已核对/);
    assert.equal(launches.length, count);
    assert.equal(turns.length, 2);
    assert.deepEqual(f.actions, []);
    assert.equal(await js('document.querySelector("[data-conversation=review]").disabled'), true);
    await shot('A-light-history');
    await click('[data-platform=pi]');
    await wait(show('.rtc-agent-workspace'), 'return to A');
    await click('#codexThreads button');
    await wait(show('#codexChat .ac-prompt'), 'sidebar restores independent chat');
    assert.equal(await js('document.querySelector(".ac-prompt").value'), 'separate-A');
    await click('[data-conversation=refresh]');
    await receipt('document.querySelectorAll("#codexThreads button").length === 2', 'history joined sidebar');
    await click('#codexThreads button:last-of-type');
    await receipt('pt.body().includes("第二轮已核对")', 'sidebar opens history');
    assert.equal(launches.length, count);
    enabled = true;
    await click('[data-conversation=probe]');
    await wait('!document.querySelector("[data-conversation=probe]").disabled', 'recheck');
    await send('独立续聊。', '独立续聊。');
    assert.equal(turns.length, 3);
    assert.equal(turns[2].messages[0].text, '独立续聊。');
    await shot('A-light-resumed');
    await click('#codexChat [data-platform=back]');
    await click('.rtc-agent-workspace');
    await wait(show('#actionMenu'), 'open agents');
    await key('Home');
    await key('ArrowDown');
    await key('ArrowDown');
    await key('Enter');
    await wait(show('[data-platform=profiles]'), 'open delegation from keyboard');
    await wait('!document.querySelector("[data-ad=refresh]").disabled', 'loaded records');
    assert.equal(await js('document.querySelector("[data-platform=files]").value'), 'notice.txt');
    await click('[data-platform=clear]');
    await click('[data-platform=use-draft]');
    await click('[data-platform=preview]');
    await wait(show('[data-platform=attach]'), 'review excerpt');
    await click('[data-platform=attach]');
    await click('[data-platform=profiles]');
    await wait(show('[data-ad=codex]'), 'offline reviewer');
    await fill('[data-ad=codex]', '检查这段摘录');
    await wait('!document.querySelector("[data-ad=delegate]").disabled', 'ready for delegation');
    await click('[data-ad=delegate]');
    await click('[data-platform=back]');
    await receipt('document.querySelector(".agent-progress")?.innerText.includes("待带回")', 'receipt in parent');
    assert.equal(reviews.length, 1);
    assert.match(reviews[0], /draft-A/);
    assert.doesNotMatch(reviews[0], /独立续聊|separate-A|notice.txt/);
    assert.deepEqual(f.actions, []);
    await shot('A-light-progress');
    await click('.agent-progress button');
    await receipt('!!document.querySelector("[data-batch] .ad-text")?.offsetWidth && pt.body().includes("独立意见已就绪")', 'inspect returned review');
    await shot('A-light-returned');
    await click('[data-platform=back]');
    await js('pt.focus("B").then(()=>true)');
    await wait('document.querySelector(".pj-sess.on")?.dataset.conversationId===pt.ids.B', 'B');
    assert.equal(await js(show('.agent-progress')), false);
    assert.equal(await js(show('#codexThreads')), false);
    await js('pt.focus("A").then(()=>true)');
    await wait('document.querySelector(".pj-sess.on")?.dataset.conversationId===pt.ids.A', 'A restored');
    await wait(show('.agent-progress'), 'return to A with receipt');
    await click('.agent-progress button');
    await wait(show('[data-batch] .ad-text'), 'A restored with review');
    // A new epoch alone can represent the same native path. Simulate the
    // previous sibling returned by branchBoundary on a real fork as well.
    f.a.branchBoundary = 'prior-sibling';
    f.a.branchEpoch++;
    await js('(async()=>{const {runtimeStore,refreshRuntimeViews}=await import("/runtime-state.js");runtimeStore.get(pt.ids.A).branchEpoch++;refreshRuntimeViews();return true})()');
    await wait('!document.querySelector(".agent-workspace-surface")', 'old branch cleared');
    assert.equal(await js(show('.agent-progress')), false);
    await click('.rtc-agent-workspace');
    await wait(show('#actionMenu [role=menuitem]'), 'branch agent menu');
    await wait('document.querySelector("#actionMenu")?.getAnimations().every(a=>a.playState!=="running")', 'branch menu settled');
    assert.equal(await js(`(() => {
      const action = document.querySelector('#actionMenu [role=menuitem]:nth-of-type(3)');
      const { x, y, width, height } = action.getBoundingClientRect();
      return action.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })()`), true, 'branch warning must not intercept the menu click');
    await screenshot(path.join(out, 'A-light-branch-menu.png'));
    await click('#actionMenu [role=menuitem]:nth-of-type(3)');
    await wait(show('[data-platform=files]'), 'branch draft restored');
    assert.equal(await js('document.querySelector("[data-platform=note]").value'), 'draft-A');
    assert.match(await js('document.querySelector(".ap-material summary").textContent'), /选择材料|Choose material/);
    await wait('document.querySelector("[data-ad=refresh]")?.getAttribute("aria-busy")==="false"', 'new branch read');
    assert.equal(await js(show('[data-batch]')), false);
    await shot('A-light-branch-restored');
    await click('[data-platform=back]');
    // The same live parent can lose its branch read during admission. Verify
    // the HTTP refusal reaches both the summary and the recovered editor.
    const roles = require('./fixtures/agent-teams.cjs').roles.slice(0, 1)
      .map(role => ({ ...role, profile: 'codex', model: 'offline' }));
    const saved = await f.request(f.a, 'teams', 'act', { type: 'savePreset', name: '复核', roles, revision: 0 });
    assert.ok(saved.ok, saved.code);
    await click('.rtc-agent-workspace');
    await wait(show('#actionMenu [role=menuitem]'), 'team menu');
    await wait('document.querySelector("#actionMenu").getAnimations().every(a=>a.playState!=="running")', 'team menu settled');
    await click('#actionMenu [role=menuitem]:nth-of-type(4)');
    const team = '[data-area=teams] ';
    await receipt(show(team + '[data-team=automatic]'), 'team ready');
    await click(team + '.ap-material > summary');
    await fill(team + '[data-platform=files]', 'notice.txt');
    await click(team + '[data-platform=preview]');
    await wait(show(team + '[data-platform=attach]'), 'team material');
    await click(team + '[data-platform=attach]');
    await click(team + '[data-team=automatic]');
    await wait(show(team + '[data-team=review-issue]'), 'review open');
    await wait('document.querySelector("[data-area=teams]").getAnimations({subtree:true})' +
      '.every(a=>a.playState!=="running" || !Number.isFinite(a.effect.getComputedTiming().endTime))', 'review form settled');
    await fill(team + '[data-team=review-issue]', '核对材料');
    assert.ok(await js('document.activeElement.matches("[data-team=review-issue]") && document.activeElement.value==="核对材料"'));
    await click(team + '[data-team=preview-review]');
    await wait(show(team + '[data-team=approve-review]'), 'explicit review confirmation');
    await click(team + '[data-team=approve-review]');
    historyAvailable = false;
    await click(team + '[data-team=send-review]');
    await receipt('document.querySelector(".agent-progress")?.innerText.includes("团队审阅未受理")', 'proven refusal');
    historyAvailable = true;
    await click(team + '[data-team=refresh]');
    await receipt('document.querySelector("[data-team=review-issue]")?.value==="核对材料"', 'review draft recovered');
    assert.equal(await js('!!document.querySelector("[data-team=send-review]")'), false);
    await click('[data-platform=back]');
    await wait(show('.agent-progress button'), 'refusal in composer');
    assert.match(await js('document.querySelector(".agent-progress").innerText'), /团队审阅未受理/);
    await shot('A-light-review-refused');
    assert.equal(reviews.length, 1);
    assert.deepEqual(f.actions, []);
    enabled = true;
    await click('.rtc-agent-workspace');
    await wait(show('#actionMenu [role=menuitem]'), 'profile menu');
    await wait('document.querySelector("#actionMenu").getAnimations().every(a=>a.playState!=="running")', 'profile menu settled');
    await click('#actionMenu [role=menuitem]:nth-of-type(5)');
    const profile = '[data-area=profiles] ';
    await receipt(show(profile + '[data-profile-action=detect]'), 'return to role');
    await click(profile + '[data-profile-action=detect]');
    await receipt('!document.querySelector("[data-area=profiles] [data-field=model]").disabled', 'authorized catalog');
    await fill(profile + '[data-field=name]', '引用审阅');
    await fill(profile + '[data-field=duty]', '核实引用');
    await click(profile + '[data-field=model]');
    await wait(show('[role=option][data-value=offline]'), 'verified model option');
    await click('[role=option][data-value=offline]');
    await click(profile + '[data-profile-action=save]');
    await receipt(show(profile + '[data-profile-action=remove]'), 'profile persisted');
    await shot('A-light-role-saved');
    await click('[data-platform=back]');
    const composer = '#runtimeView .rtc-composer textarea';
    await fill(composer, '核对这段材料 @引用');
    await receipt(show('.ui3-inline-item[data-command-id^="role:"]'), 'role mention');
    await screenshot(path.join(out, 'A-light-mention.png'));
    await click('.ui3-inline-item[data-command-id^="role:"]');
    await key('Enter');
    await receipt(show('[data-ad=invite]'), 'stage invitation');
    assert.equal(reviews.length, 1);
    await shot('A-light-invitation');
    await click('[data-ad=cancel-invite]');
    await click('[data-platform=back]');
    assert.equal(reviews.length, 1);
    assert.deepEqual(f.actions, []);
    await settingsWorkflow();
    assert.equal(reviews.length, 1);
    assert.deepEqual(f.actions, []);
    assert.deepEqual(driver.blocked, []);
    assert.deepEqual(report.errors, []);
    report.completedTurns = turns.length;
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
