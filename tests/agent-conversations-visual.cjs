'use strict';
// Opt-in real browser. All conversation and billing data are synthetic.
const fs = require('node:fs');
const checkWorkbench = require('./fixtures/agent-workbench-visual.cjs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const { testTemp } = require('./fixtures/test-temp.cjs');

const world = testTemp('pi-conversations-browser-', { evidence: true });
const out = path.join(world, 'evidence');
fs.mkdirSync(out);
const pub = path.resolve(__dirname, '../public');
const css = fs.readFileSync(path.join(pub, 'index.html'), 'utf8').match(/<link[^>]*rel="stylesheet"[^>]*>/g);
const page = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' + css.join('\n') +
  '<style>body{display:grid;place-items:center;background:var(--ds-bg-secondary)}' +
  '#panel{width:780px;height:100vh;overflow:auto;background:var(--ds-bg-dock)}' +
  '@media(max-width:720px){#panel{width:340px}}</style><main id="panel"></main></html>';

function measure() {
  const container = document.querySelector('#panel');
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
  const samples = [], targets = [];
  const pop = document.querySelector('#composerPopover:not([hidden]) .ac-model-menu');
  const background = rgb(getComputedStyle(container).backgroundColor);
  for (const selector of ['h3', '.ac-hint', '[role=status]:not([hidden])', '.ac-summary', '.ac-error', '.ac-user', '.ac-material', '.ac-empty', '.ac-results', '.ac-details summary', '.ac-facts .ds-settings-row-label', 'textarea',
    '.btn.primary:not(:disabled)', '[data-conversation=confirm]', ':focus-visible', '.ac-model-name',
    '.ac-execution summary', '.ac-execution-info', '.ac-handoff summary', '.ac-handoff pre',
    '.ac-handoff .btn', '#composerPopover .model-rail-name',
    '#composerPopover .ac-results', '#composerPopover .ac-model-option .pi-text',
    '#composerPopover .ac-model-option .pi-sub', '#composerPopover .ui3-model-search']) {
    const scope = selector.startsWith('#composerPopover') ? document : container;
    if (scope === document && !pop) continue;
    const node = [...scope.querySelectorAll(selector)].find(n => n.offsetWidth);
    if (!node) continue;
    const style = getComputedStyle(node);
    let bg = background;
    const parents = [];
    for (let el = node; el && el !== container; el = el.parentElement) parents.unshift(el);
    for (const el of parents) bg = blend(rgb(getComputedStyle(el).backgroundColor), bg);
    const fg = blend(rgb(style.color), bg);
    const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
    const ratio = contrast(fg, bg);
    const outlineRatio = style.outlineStyle === 'none' ? null : contrast(rgb(style.outlineColor), background);
    samples.push({ selector, ratio, fg, bg, outlineRatio, outline: style.outline, width: node.offsetWidth, height: node.offsetHeight,
      font: style.fontFamily, weight: style.fontWeight, radius: style.borderRadius });
  }
  if (pop) {
    for (const el of pop.querySelectorAll('input, button:not([hidden])')) {
      const { x, y, width, height } = el.getBoundingClientRect();
      if (!width || !height) continue;
      const hit = el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      targets.push({ kind: el.classList[0], x, y, width, height, hit, focused: el === document.activeElement });
    }
  }
  const summary = container.querySelector('.ac-summary');
  const rect = summary.getBoundingClientRect();
  return { viewport: [innerWidth, innerHeight], width: container.clientWidth, dpr: devicePixelRatio,
    ...(rect.height && { summary: summary.innerText, top: rect.top, bottom: rect.bottom }),
    focus: document.activeElement.dataset.conversation || document.activeElement.dataset.field,
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, theme: document.documentElement.dataset.theme, language: document.documentElement.lang,
    overflow: container.scrollWidth - container.clientWidth, samples, targets,
    clipped: [...container.querySelectorAll('button,textarea,summary,pre,.ac-summary')].some(n => n.scrollWidth > n.clientWidth + 1) };
}

async function fixture() {
  const { mountConversations } = await import('/agent-conversations.js');
  window.lang = await import('/ui-language.js');
  window.mount = async () => {
    const model = 'demo-small';
    const row = { id: 'history-1', title: 'Project notes', model, revision: 0, cleanupPending: false, status: 'idle' };
    const lost = { ...row, id: 'history-3', title: 'Exit check', cleanupPending: true,
      cleanupRetryable: false, revision: 1, live: null, turns: [
        { turnId: '1', prompt: 'Review the summary.', text: 'The summary is ready.', status: 'completed' },
      ] };
    const closed = { ...row, id: 'history-2', title: 'Unknown delivery', status: 'unknown', turns: [], live: null };
    let active, finish;
    window.items = [];
    window.submissions = 0;
    window.owner = mountConversations(panel, {
      material: () => ({ text: '# Design\n' + 'scope-'.repeat(35), digest: 'a'.repeat(64),
        included: [{}], excluded: [], truncated: false }),
      invoke: async (method, params) => {
        if (method === 'probe') return new Promise(resolve => {
          window.checked = local => resolve({ available: true, evidence: {
            source: 'codex', transport: 'stdio', scope: 'dedicated', handshake: 'yes', catalog: 'yes',
            account: local ? 'local' : 'yes', production: true },
            models: local ? ['workbuddy/deepseek-v4.1-flash', 'raccoon/sn-deepseek-v4-1-flash-1214']
              .map(id => ({ id, name: id })) : [{ id: 'other', name: 'Baseline' }, { id: model, name: 'Demo Small' }] });
        });
        if (method === 'read') {
          if (window.fail) throw Error('storage');
          if (!params.id) return { items };
          return params.id === row.id ? active : params.id === lost.id ? lost : closed;
        }
        if (method === 'cleanup' && active.cleanupRetryable) {
          active = { ...active, cleanupPending: false, cleanupRetryable: false };
          items = [active, closed, lost];
          return { released: true };
        }
        if (method === 'submit') {
          window.submissions++;
          if (window.submissions === 2) {
            if (document.documentElement.dataset.theme === 'light') throw Error('native_rejected');
            active = { ...active, commandId: params.commandId, cleanupPending: true, cleanupRetryable: true,
              sendError: 'native_rejected' };
            items = [active, closed, lost];
            throw Error('cleanup_pending');
          }
          if (window.submissions === 3) {
            if (params.id !== row.id || params.revision !== 1) throw Error('conflict');
            active = { ...row, commandId: params.commandId, revision: 2, live: null,
              turns: [...active.turns, { turnId: '2', prompt: params.prompt, text: 'Follow-up answer.', status: 'completed' }] };
            items = [active, closed, lost];
            return active;
          }
          active = { ...row, commandId: params.commandId, status: 'running', turns: [],
            live: { text: 'Partial answer', commandId: params.commandId, denied: 1 } };
          items = [active, closed, lost];
          return new Promise(resolve => {
            finish = () => {
              active = { ...row, revision: 1, turns: [{ turnId: '1', prompt: params.prompt, text: 'First answer.\n' +
                'Response '.repeat(320), status: 'completed', denied: 1, materialDigest: 'a'.repeat(64) }], live: null };
              items = [active, closed, lost];
              resolve(active);
            };
            window.finish = finish;
          });
        }
        throw Error('invalid_request');
      },
    });
    await owner.ready;
    await document.fonts.ready;
    panel.scrollTop = 0;
    return true;
  };
  return true;
}

async function main() {
  let origin, driver;
  const report = { source: 'mountConversations, local synthetic invoke, keyboard and mouse', platform: process.platform,
    checks: [], files: Object.fromEntries(['agent-conversations.js', 'agent-selector.js', 'agent-conversations.css', 'index.html',
      'agent-model-menu.js', 'agent-model-list.js', 'agent-handoff.js', 'ui3-model.css', 'ui/icons.js', 'ui/popover.js'].map(name =>
      [name, createHash('sha256').update(fs.readFileSync(path.join(pub, name))).digest('hex')])) };
  const server = http.createServer((req, res) => {
    if (req.url === '/') { res.setHeader('content-type', 'text/html'); return res.end(page); }
    const mime = { '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2' }[path.extname(req.url)];
    const file = path.resolve(pub, '.' + req.url);
    if (!mime || !/^\/[a-zA-Z0-9./_-]+$/.test(req.url) || !file.startsWith(pub + path.sep) || !fs.existsSync(file)) {
      res.writeHead(404); return res.end();
    }
    res.setHeader('content-type', mime);
    res.end(fs.readFileSync(file));
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + server.address().port;
    const env = { TEMP: world, TMP: world };
    for (const key of ['Path', 'SystemRoot', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData',
      'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'windir', 'SystemDrive', 'PROCESSOR_ARCHITECTURE', 'OS', 'NUMBER_OF_PROCESSORS']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    driver = await launchChromium({ world, profile: path.join(world, 'profile'), env, baseUrl: origin });
    const { cdp, evaluate, wait, click, key, fill, screenshot } = driver;
    report.browser = (await cdp.send('Browser.getVersion')).product;
    await cdp.send('Page.navigate', { url: origin + '/' });
    await wait('document.readyState === "complete" && !!document.querySelector("#panel")', 'fixture ready');
    await evaluate('(' + fixture.toString() + ')()');
    const sel = name => '[data-conversation="' + name + '"]';
    const model = '[data-field=codex-model]';
    const history = '[data-field=codex-history]';
    const open = '!!document.querySelector(".ds-picker-menu:not([inert]) .ds-picker-option")';
    const act = name => click(sel(name));
    const check = async expression => assert(await evaluate(expression), expression);
    for (const [width, height, language, scale] of [[1320, 820, 'zh-CN', 1], [700, 600, 'zh-CN', 1], [700, 600, 'en', 1.2]]) {
      for (const theme of ['light', 'dark']) {
        const name = [width, language, theme].join('-');
        const shot = async state => {
          const picker = state === 'picker' ? '.ds-picker-menu' : /^workbench-(picker|no-match|search|favorites|providers)$/.test(state)
            ? '#composerPopover:not([hidden])' : '';
          if (!picker) await wait('!document.querySelector(".ds-picker-menu,.ac-model-menu")', 'picker exit');
          else await wait('document.querySelector("' + picker + '")?.getAnimations({subtree:true}).every(a=>a.playState!=="running")', 'picker settled');
          await evaluate('document.fonts.ready.then(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))');
          const data = await evaluate('(' + measure.toString() + ')()');
          report.checks.push({ name, state, scale, ...data });
          await screenshot(path.join(out, name + '-' + state + '.png'));
          if (state === 'focus') assert(data.samples.find(s => s.selector === ':focus-visible')?.outlineRatio >= 3);
          assert.equal(data.overflow, 0, name + state);
          assert.equal(data.clipped, false, name + state);
          for (const sample of data.samples) assert(sample.ratio >= 4.5, JSON.stringify({ name, state, sample }));
          if (picker.startsWith('#composerPopover')) {
            assert(data.targets.some(target => target.focused), name + state + ' menu focus');
            for (const target of data.targets) assert(target.hit && target.width >= 22 && target.height >= 22,
              JSON.stringify({ name, state, target }));
          }
        };
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion',
          value: language === 'en' ? 'reduce' : 'no-preference' }] });
        await evaluate('lang.setUiLanguage("' + language + '");document.documentElement.dataset.theme="' + theme +
          '";document.documentElement.style.setProperty("--font-scale","' + scale + '");mount()');
        await driver.hover(sel('new'));
        await shot('empty');
        const pressed = await driver.press(sel('new'));
        await check('panel.querySelector("[data-conversation=new]").matches(":active")');
        await driver.release(pressed);
        await act('probe');
        await shot('loading');
        await evaluate('checked();true');
        await click(model);
        await wait(open, 'pointer picker');
        await key('Escape');
        await check('document.activeElement.dataset.field === "codex-model"');
        await key('Enter');
        await wait('document.activeElement.matches(".ds-picker-option")', 'keyboard focus');
        await key('ArrowDown');
        await check('document.activeElement.dataset.value === "demo-small"');
        await shot('picker');
        await check('(()=>{const r=document.querySelector(".ds-picker-menu").getBoundingClientRect();' +
          'return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight})()');
        await key('Enter');
        await check('panel.querySelector("[data-field=codex-model]").dataset.value === "demo-small"');
        await click(model);
        await wait('document.activeElement.matches(".ds-picker-option")', 'option focused');
        await key('Tab');
        await check('document.activeElement.tagName === "TEXTAREA" && !(' + open + ')');
        await fill(sel('prompt'), language === 'en' ? 'Review the attached design.' : '请评审所附的设计。');
        await key('Tab');
        await check('document.activeElement.matches("[data-conversation=review]:focus-visible")');
        await shot('focus');
        await key('Enter');
        await shot('review');
        await check('panel.querySelector(".ac-summary").innerText.includes("OpenAI")');
        await act('edit');
        await act('probe');
        await evaluate('checked(true);true');
        for (const [id, provider] of [['workbuddy/deepseek-v4.1-flash', 'WorkBuddy'],
          ['raccoon/sn-deepseek-v4-1-flash-1214', '小浣熊']]) {
          await click(model);
          await wait(open, 'Magpie picker');
          await click('.ds-picker-option[data-value="' + id + '"]');
          await act('review');
          await shot(id.split('/')[0]);
          const { summary, top, bottom } = report.checks.at(-1);
          assert.ok(top >= 0 && bottom <= height, 'provider disclosure in viewport');
          assert.ok(summary.includes(id) && summary.includes(provider) && summary.includes('Magpie'));
          assert.ok(!summary.includes('OpenAI'));
          assert.match(summary, language === 'en'
            ? /quota.*independent chat.*current question.*attached material.*selected text.*other project files.*cannot write files or call tools/s
            : /额度.*独立会话.*上下文.*当前问题.*附加材料.*仅允许所选文本.*不发送项目其他文件.*不能写入文件或调用工具/s);
          await check('window.submissions === 0');
          await act('edit');
        }
        await act('probe');
        await evaluate('checked(false);true');
        await click(model);
        await wait(open, 'original picker');
        await click('.ds-picker-option[data-value=demo-small]');
        await act('review');
        await check('!panel.querySelector(".ac-summary").innerText.includes("Magpie")');
        await act('confirm');
        await wait('panel.innerText.includes("Partial answer")', 'command-bound poll');
        await shot('partial');
        await evaluate('finish();true');
        await wait('panel.innerText.includes("First answer")', 'terminal');
        await check('panel.querySelector(".ac-log").scrollTop > 0');
        await shot('completed');
        await fill(sel('prompt'), 'What should I check next?');
        await act('review');
        await act('confirm');
        if (theme === 'dark') {
          await wait('!panel.querySelector("[data-conversation=cleanup]").disabled', 'cleanup available');
          await check('/清理尚未确认|cleanup is unconfirmed/.test(panel.innerText) && /未接收|did not accept/.test(panel.innerText)');
          await shot('refused-pending');
          await act('cleanup');
        }
        await wait('!panel.querySelector("[data-conversation=review]").disabled', 'refusal recovered');
        await check('panel.querySelector("textarea").value === "What should I check next?"');
        await check('/未接收|did not accept/.test(panel.innerText) && !/结果未知|Delivery is uncertain/.test(panel.innerText)');
        await shot('refused');
        await fill(sel('prompt'), 'Please check the summary.');
        await act('review');
        await act('confirm');
        await wait('panel.innerText.includes("Follow-up answer.")', 'second turn');
        await check('window.submissions === 3 && panel.innerText.includes("First answer")');
        await shot('followup');
        await click(history);
        await click('textarea.ac-prompt');
        await check('!(' + open + ')');
        await click(history);
        await click('.ds-picker-option[data-value=history-2]');
        await check('panel.querySelector("[data-conversation=review]").hidden');
        await shot('unknown');
        await click(history);
        await click('.ds-picker-option[data-value=history-3]');
        await wait('panel.querySelector("textarea").readOnly', 'lost cleanup receipt');
        await check('panel.querySelector("[data-conversation=cleanup]").disabled && panel.querySelector("[data-conversation=review]").hidden');
        await check('/人工确认|Manually confirm/.test(panel.innerText)');
        await shot('read-only');
        await evaluate('window.fail=true');
        await act('refresh');
        await shot('error');
        await evaluate('window.fail=false');
        await checkWorkbench(driver, state => shot(state === 'picker' ? 'workbench-picker' : 'workbench-' + state));
        console.log(name, 'passed');
      }
    }
    assert.equal(driver.consoleStructure.some(e => e.type === 'exception'), false);
    assert.deepEqual(driver.blocked, []);
    report.passed = true;
  } finally {
    if (driver) report.cleanup = await driver.close();
    server.close();
    fs.writeFileSync(path.join(world, 'report.json'), JSON.stringify(report, null, 2));
    console.log(world);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
