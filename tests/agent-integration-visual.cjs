'use strict';
// Optional real Chromium exercise against the manual service and temporary Git.
const fs = require('node:fs');
const path = require('node:path');
const { proposalFixture: createPlatform } = require('./agent-integration-proposals.cjs');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { fixture, digest } = require('./agent-integration-manual.cjs');
const world = testTemp('pi-integration-browser-', { evidence: true });
const out = path.join(world, 'evidence');
fs.mkdirSync(out);
const pub = path.resolve(__dirname, '../public');
const css = fs.readFileSync(path.join(pub, 'index.html'), 'utf8').match(/<link[^>]*rel="stylesheet"[^>]*>/g);
assert(css.some(tag => tag.includes('agent-integration.css')));
const page = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' + css.join('\n') +
  '<style>body{display:grid;place-items:center;background:var(--ds-bg-secondary)}' +
  '#panel{width:780px;height:100vh;overflow:auto;background:var(--ds-bg-dock)}' +
  '@media(max-width:720px){#panel{width:340px}}</style><main id="panel"></main></html>';

function measure() {
  const container = document.querySelector('#panel');
  const pane = container.querySelector('.ap-pane:not([hidden])') || container;
  const rgb = color => {
    const c = document.createElement('canvas').getContext('2d');
    c.fillStyle = color;
    c.fillRect(0, 0, 1, 1);
    return [...c.getImageData(0, 0, 1, 1).data];
  };
  const blend = (a, b) => a.slice(0, 3).map((v, i) => v * a[3] / 255 + b[i] * (1 - a[3] / 255));
  function luminance(color) {
    const [r, g, b] = color.map(n => n / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return r * .2126 + g * .7152 + b * .0722;
  }
  const samples = [];
  const background = rgb(getComputedStyle(container).backgroundColor);
  for (const selector of ['h3', '.ai-hint', '.ai-error', '.ai-accepted', '.ai-code', '.ai-model', '[data-integration=outgoing]', 'summary', 'textarea', 'textarea:enabled', '.btn.primary:not(:disabled)', ':focus-visible']) {
    const node = [...container.querySelectorAll(selector)].find(n => n.offsetWidth);
    if (!node) continue;
    const style = getComputedStyle(node);
    const bg = blend(rgb(style.backgroundColor), background), fg = blend(rgb(style.color), bg);
    const ratio = (Math.max(luminance(fg), luminance(bg)) + .05) / (Math.min(luminance(fg), luminance(bg)) + .05);
    samples.push({ selector, ratio, fg, bg, outline: style.outline, width: node.offsetWidth, height: node.offsetHeight,
      font: style.fontFamily, weight: style.fontWeight, radius: style.borderRadius });
  }
  return { viewport: [innerWidth, innerHeight], width: container.clientWidth, dpr: devicePixelRatio,
    theme: document.documentElement.dataset.theme, language: document.documentElement.lang,
    overflow: Math.max(container.scrollWidth - container.clientWidth, pane.scrollWidth - pane.clientWidth),
    paneWidth: pane.clientWidth, samples,
    clipped: [...container.querySelectorAll('button,textarea,summary,pre')].some(n => n.scrollWidth > n.clientWidth + 1) };
}

async function main() {
  let driver;
  const report = { source: 'manual panel then platform tabs with P2 dispatch and simulated turns via isolated loopback fixture', platform: process.platform, checks: [],
    files: Object.fromEntries([pub, path.resolve(__dirname, '../server/agent-integration')].flatMap(dir =>
      fs.readdirSync(dir).filter(name => dir !== pub || name.startsWith('agent-integration') || name === 'agent-platform.js').map(name =>
        [name, createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex')]))) };
  const platform = await createPlatform({ world, assets(req, res) {
    if (req.url === '/') { res.setHeader('content-type', 'text/html'); return res.end(page); }
    const mime = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' }[path.extname(req.url)];
    const file = path.resolve(pub, '.' + req.url);
    if (!mime || !/^\/[a-zA-Z0-9./_-]+$/.test(req.url) || !file.startsWith(pub + path.sep) || !fs.existsSync(file)) {
      res.writeHead(404); return res.end();
    }
    res.setHeader('content-type', mime);
    res.end(fs.readFileSync(file));
  } });
  try {
    const { a, baseUrl: origin } = platform;
    const { files, cwd, write } = await fixture(a.workspace.cwd);
    const before = digest(cwd);
    const otherWindow = async (method, params) => {
      const response = await platform.request(a, 'integration', method, params);
      assert.equal(response.status, 200);
      assert.equal(response.result.ok, true);
      return response.result;
    };
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), env: process.env, baseUrl: origin });
    const { cdp, evaluate, wait, click, key, fill, screenshot } = driver;
    report.browser = (await cdp.send('Browser.getVersion')).product;
    await cdp.send('Page.navigate', { url: origin + '/' });
    await wait('document.readyState === "complete" && !!document.querySelector("#panel")', 'fixture ready');
    await evaluate('(async()=>{window.api=await import("/agent-integration.js");window.lang=await import("/ui-language.js");' +
      'window.app=await import("/agent-platform.js");window.mount=async(withAgents=false)=>{window.owner?.dispose();const call=async(area,method,params={})=>{' +
      'const response=await fetch("/api/agent-platform",{method:"POST",headers:' +
      JSON.stringify({ 'x-pi-gui-token': 'fixture', 'content-type': 'application/json', 'x-pi-gui-planner-conversation': a.conversationId }) +
      ',body:JSON.stringify({...'+ JSON.stringify({ owner: a.owner, workspace: a.workspace, branchEpoch: a.branchEpoch }) +
      ',area,method,params})});const body=await response.json();const result=body.result||body;' +
      'if(result.ok===false)throw Error(result.code);return result};' +
      'window.owner=withAgents?app.mountAgentPlatform(panel,{invoke:call,onBack(){}}):' +
      'api.mountAgentIntegration(panel,{invoke:(method,p)=>call("integration",method,p)});' +
      'await owner.ready;await document.fonts.ready;panel.scrollTop=0;return true};return true})()');
    const selector = name => '[data-integration="' + name + '"]';
    const act = async name => {
      await click(selector(name));
      await wait('!panel.querySelector("[aria-busy=true]")', name);
    };
    const includes = async text => assert((await evaluate('panel.innerText')).includes(text), text);
    for (const [width, height, language, scale] of [[1320, 820, 'zh-CN', 1], [700, 600, 'zh-CN', 1], [700, 600, 'en', 1.2]]) {
      for (const theme of ['light', 'dark']) {
        const name = [width, language, theme].join('-');
        const shot = async state => {
          await evaluate('document.fonts.ready.then(()=>true)');
          const data = await evaluate('(' + measure.toString() + ')()');
          report.checks.push({ name, state, scale, ...data });
          await screenshot(path.join(out, name + '-' + state + '.png'));
          assert.equal(data.overflow, 0, name + state);
          assert.equal(data.clipped, false, name + state);
          for (const sample of data.samples) assert(sample.ratio >= 4.5, JSON.stringify({ name, state, sample }));
        };
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await evaluate('lang.setUiLanguage("' + language + '");document.documentElement.dataset.theme="' + theme +
          '";document.documentElement.style.setProperty("--font-scale","' + scale + '");mount()');
        await act('resume');
        await includes(language === 'en' ? 'No pending copies' : '没有待处理的副本');
        await fill(selector('paths'), '../outside');
        await driver.hover(selector('inspect'));
        assert.equal(await evaluate('panel.querySelector("[data-integration=inspect]").matches(":hover")'), true);
        const pressed = await driver.press(selector('inspect'));
        assert.equal(await evaluate('panel.querySelector("[data-integration=inspect]").matches(":active")'), true);
        await driver.release(pressed);
        await wait('!!panel.querySelector("[role=alert]")', 'selection error');
        await includes(language === 'en' ? 'project-relative' : '普通相对路径');
        await shot('error');
        await fill(selector('paths'), files.join('\n'));
        await key('Tab');
        assert.equal(await evaluate('document.activeElement.dataset.integration'), 'inspect');
        assert.equal(await evaluate('document.activeElement.matches(":focus-visible")'), true);
        const focus = await evaluate(`(() => {
          const s = getComputedStyle(document.activeElement);
          return { outline: s.outline, width: parseFloat(s.outlineWidth), style: s.outlineStyle,
            background: getComputedStyle(panel).backgroundColor };
        })()`);
        assert(focus.width >= 2 && focus.style !== 'none');
        (report.keyboard ||= []).push({ name, ...focus });
        await key('Enter');
        await wait('!!panel.querySelector("[data-integration=prepare]")', 'baseline');
        await shot('baseline');
        await act('prepare');
        await fill(selector('left'), 'LEFT\nbeta\nA ending\n');
        await fill(selector('right'), 'RIGHT\nbeta\nB ending\n');
        assert.equal(await evaluate('panel.querySelector("[data-integration=compare]").disabled'), true);
        await act('file-1');
        await act('file-0');
        assert.equal(await evaluate('panel.querySelector("[data-integration=left]").value'), 'LEFT\nbeta\nA ending\n');
        await act('save-left');
        await act('save-right');
        await act('compare');
        await includes(language === 'en' ? 'Conflicts 1' : '冲突 1');
        assert.equal(await evaluate('!!panel.querySelector("[data-integration=preview]")'), false);
        await evaluate('mount()');
        await act('resume');
        await includes(language === 'en' ? 'Conflict on line 1' : '第 1 行有冲突');
        await act('next-0');
        await includes(language === 'en' ? 'Conflict on line 3' : '第 3 行有冲突');
        await includes('A ending');
        await includes('B ending');
        await evaluate('panel.querySelector("[data-integration=analysis]").scrollIntoView({block:"center"})');
        await shot('conflict');
        await key('Tab', true);
        assert.equal(await evaluate('document.activeElement.dataset.integration'), 'back-0');
        await key('Enter');
        await includes(language === 'en' ? 'Conflict on line 1' : '第 1 行有冲突');
        await act('file-1');
        await act('next-0');
        await act('locate-left-0');
        assert.deepEqual(await evaluate('[document.activeElement.dataset.integration,document.activeElement.selectionStart,document.activeElement.selectionEnd]'),
          ['left', 10, 18]);
        await fill(selector('left'), 'LEFT\nbeta\ngamma\n');
        await act('save-left');
        await fill(selector('right'), 'alpha\nRIGHT\ngamma\n');
        await act('save-right');
        const snapshot = await otherWindow('recover');
        await act('file-1');
        await act('previous-right');
        await includes(language === 'en' ? 'Loaded as a draft' : '已取回为草稿');
        assert.equal(await evaluate('panel.querySelector("[data-integration=right]").value'), 'RIGHT\nbeta\nB ending\n');
        assert.equal(await evaluate('panel.querySelector("[data-integration=previous-left]").disabled'), true);
        assert.equal(await evaluate('panel.querySelector("[data-integration=compare]").disabled'), true);
        assert.deepEqual(await otherWindow('recover'), snapshot);
        await shot('restored');
        await act('resume');
        await act('resume');
        await act('compare');
        await includes(language === 'en' ? 'Conflicts 0' : '冲突 0');
        await act('archive');
        await act(theme === 'dark' ? 'reverse' : 'preview');
        assert.equal(await evaluate('!!panel.querySelector("[data-integration=archive-note]")'), false);
        await includes(theme === 'dark' ? 'B → A' : 'A → B');
        assert.equal(await evaluate('!!panel.querySelector("[data-integration=accept]")'), false);
        await evaluate('mount()');
        await act('resume');
        await act('retest');
        await includes(language === 'en' ? 'Verified candidate bytes' : '重测通过');
        await click(selector('candidate-0') + ' summary');
        await evaluate('panel.scrollTop=panel.scrollHeight;true');
        assert.equal(await evaluate('panel.querySelector("[data-integration=candidate-0] pre").innerText'), 'LEFT\nRIGHT\ngamma\n');
        await shot('candidate');
        await act(theme === 'dark' ? 'revise' : 'accept');
        await evaluate('mount()');
        await act('resume');
        await includes(theme === 'dark' ? (language === 'en' ? 'Changes requested' : '要求修改') :
          (language === 'en' ? 'Accepted manually' : '人工验收通过'));
        await evaluate('panel.scrollTop=panel.scrollHeight;true');
        await shot('decision');
        if (theme === 'light') {
          const { id, revision } = await otherWindow('recover');
          await fill(selector('left'), 'unsaved text');
          await otherWindow('save', { id, revision, side: 'right', index: 0, text: 'second window', confirm: true });
          await act('save-left');
          await includes(language === 'en' ? 'Copies changed' : '副本已更新');
          assert.equal(await evaluate('panel.querySelector("[data-integration=left]").value'), 'unsaved text');
          assert.equal(await evaluate('!!panel.querySelector(".ai-accepted")'), false);
          assert.equal(await evaluate('panel.querySelector("[data-integration=save-left]").disabled'), true);
          assert.equal(await evaluate('panel.querySelector("[data-integration=archive]").disabled'), true);
          await shot('stale-draft');
          await act('resume');
          await act('cancel');
          assert.equal(await evaluate('panel.querySelector("[data-integration=left]").value'), 'unsaved text');
          await act('resume');
          await act('resume');
          assert.equal(await evaluate('panel.querySelector("[data-integration=right]").value'), 'second window');
          assert.equal(await evaluate('!!panel.querySelector("[data-integration=retest]")'), false);
        } else {
          const original = fs.readFileSync(path.join(cwd, files[1]));
          write(files[1], 'external edit');
          const changed = digest(cwd);
          await act('retest');
          await includes(language === 'en' ? 'Baseline changed' : '基线已变化');
          assert.equal(await evaluate('!!panel.querySelector("[data-integration=analysis]")'), false);
          await act('resume');
          assert.equal(await evaluate('!!panel.querySelector("textarea")'), false);
          await includes(language === 'en' ? 'new baseline' : '新基线');
          await shot('baseline-drift');
          assert.equal(digest(cwd), changed);
          write(files[1], original);
        }
        await act('archive');
        await act('archive');
        await includes(language === 'en' ? 'Archived.' : '已归档');
        const start = platform.inputs.length;
        await evaluate('mount(true)');
        await click('[data-value="integration"]');
        await wait('!!panel.querySelector("[data-integration=paths]")', 'integration tab');
        await fill(selector('paths'), files.join('\n'));
        await act('inspect');
        await act('prepare');
        const goal = language === 'en' ? 'Improve one line. Preserve the other lines.' : '改进一行文字，保留其他行。';
        const view = async (target, state) => {
          await evaluate('panel.querySelector("[data-integration=' + target + ']").scrollIntoView({block:"center"})');
          await shot(state);
        };
        assert.equal(await evaluate('panel.querySelector("[data-integration=proposal-preview]").disabled'), true);
        platform.control.profiles[1].available = false;
        await fill(selector('proposal-goal'), goal);
        await act('proposal-preview');
        await includes(language === 'en' ? 'available model' : '需各有可用模型');
        await view('proposals', 'unavailable');
        platform.control.profiles[1].available = true;
        await fill(selector('proposal-goal'), 'apiKey=fixture-only');
        await act('proposal-preview');
        await act('proposal-send');
        await includes(language === 'en' ? 'Nothing sent' : '未派发');
        assert.equal(platform.inputs.length, start);
        assert.equal(await evaluate('owner.hasDraft()'), true);
        assert.equal(await evaluate('!!panel.querySelector("[data-integration=proposal-send]")'), false);
        assert.equal(await evaluate('document.activeElement.getAttribute("role")'), 'alert');
        await key('Tab');
        assert.equal(await evaluate('document.activeElement.dataset.integration'), 'proposal-goal');
        assert.equal(await evaluate('document.activeElement.value'), 'apiKey=fixture-only');
        await view('proposals', 'rejected');
        await fill(selector('proposal-goal'), goal);
        await act('proposal-preview');
        await includes(language === 'en' ? 'Cost unknown' : '费用未知');
        const wire = await evaluate('panel.querySelector("[data-integration=outgoing]").textContent');
        assert(wire.includes(goal));
        assert(!wire.includes(files[1]));
        await view('outgoing', 'outgoing');
        await act('proposal-cancel');
        assert.equal(await evaluate('document.activeElement.dataset.integration'), 'proposal-goal');
        await key('Tab');
        assert.equal(await evaluate('document.activeElement.dataset.integration'), 'proposal-preview');
        await key('Enter');
        await wait('!!panel.querySelector("[data-integration=proposal-send]")', 'confirmation');
        assert.equal(await evaluate('document.activeElement.dataset.integration'), 'outgoing');
        await key('Tab');
        assert.equal(await evaluate('document.activeElement.dataset.integration'), 'proposal-send');
        assert.equal(await evaluate('document.activeElement.matches(":focus-visible")'), true);
        await key('Tab', true);
        assert.equal(await evaluate('document.activeElement.dataset.integration'), 'outgoing');
        assert.equal(platform.inputs.length, start);
        const send = selector('proposal-send');
        await driver.hover(send);
        assert.equal(await evaluate('panel.querySelector("[data-integration=proposal-send]").matches(":hover")'), true);
        let release;
        platform.control.hold = new Promise(resolve => { release = resolve; });
        try {
          const pressedSend = await driver.press(send);
          assert.equal(await evaluate('panel.querySelector("[data-integration=proposal-send]").matches(":active")'), true);
          await driver.release(pressedSend);
          await wait('!!panel.querySelector("[data-integration=proposal-send][aria-busy=true]:disabled")', 'sending');
          assert.equal(await evaluate('panel.querySelector("[data-integration=outgoing]").textContent'), wire);
          await view('proposals', 'sending');
        } finally { release(); }
        await wait('!panel.querySelector("[aria-busy=true]")', 'two proposals');
        assert.equal(platform.inputs.length, start + 2);
        assert(platform.inputs.slice(start).every(input => input.text === wire));
        await includes('fixture/pi-reader');
        await includes('fixture/codex-reader');
        assert.equal(await evaluate('document.activeElement.matches("[data-integration=proposals] pre")'), true);
        assert.equal((await otherWindow('recover')).revision, 0);
        assert.equal(await evaluate('owner.hasDraft()'), true);
        await view('proposals', 'proposals');
        await click('[data-value="conversations"]');
        await click('[data-value="integration"]');
        assert.equal(await evaluate('panel.querySelector("[data-integration=left]").value'), platform.control.answers.pi);
        await act('save-left');
        const left = await otherWindow('recover');
        assert.equal(left.revision, 1);
        assert.deepEqual(left.right, left.baseline);
        await view('right', 'one-saved');
        await act('save-right');
        await act('compare');
        await act('preview');
        assert.equal((await otherWindow('recover')).candidate.files[0].text, 'PI change\r\nCODEX change\r\ngamma\r\n');
        await act('archive');
        await act('archive');
        await fill(selector('paths'), files[0]);
        await act('inspect');
        await act('prepare');
        await fill(selector('proposal-goal'), goal);
        await act('proposal-preview');
        const answers = { ...platform.control.answers };
        platform.control.answers.codex = '';
        if (theme === 'dark') platform.control.answers.pi = '';
        await act('proposal-send');
        await includes(language === 'en' ? 'do not resend' : '勿重发');
        assert.equal((await otherWindow('recover')).revision, 0);
        await view('proposals', theme === 'dark' ? 'unknown' : 'partial');
        platform.control.answers = answers;
        await act('archive');
        await act('archive');
        assert.equal(platform.inputs.length, start + 4);
        assert.equal(platform.slots.size, 0);
        await evaluate('owner.dispose();true');
        console.log(name, 'passed');
      }
    }
    await evaluate('window.pending=api.mountAgentIntegration(panel,{invoke:()=>new Promise(resolve=>window.resolvePending=resolve)});true');
    assert.equal(await evaluate('!!panel.querySelector("[aria-busy=true]")'), true);
    await evaluate('mount()');
    await evaluate('resolvePending({manual:false});pending.ready.then(()=>true)');
    assert.equal(await evaluate('panel.querySelectorAll("[data-integration=paths]").length'), 1);
    assert.equal(digest(cwd), before);
    report.sourceUnchanged = true;
    report.agentActions = platform.actions.length;
    report.simulatedTurns = platform.inputs.length;
    report.blockedRequests = driver.blocked.length;
    assert.deepEqual(platform.actions, []);
    assert.deepEqual(driver.blocked, []);
    assert.equal(driver.consoleStructure.some(e => e.type === 'exception'), false);
  } finally {
    if (driver) report.cleanup = await driver.close();
    await platform.close();
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(out);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
