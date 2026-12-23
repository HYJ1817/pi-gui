/* Optional offline source-render check. Uses installed Electron, an isolated
 * profile and a local protocol handler. No server, Pi binary or account. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fixture = require('./extension-ui-fixture.cjs');
const pub = path.resolve(__dirname, '../public');
const origin = 'https://extension-ui.invalid';

if (!process.versions.electron) {
  const { testTemp } = require('./fixtures/test-temp.cjs');
  const root = testTemp('pi-extension-ui-render-', { evidence: true });
  const env = { ...process.env, PI_EXTENSION_UI_PROFILE: root };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename, '--user-data-dir=' + root, '--force-device-scale-factor=1'],
    { stdio: 'inherit', windowsHide: true, env });
  child.on('error', error => { console.error(error); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow, session } = require('electron');
  const profile = process.env.PI_EXTENSION_UI_PROFILE;
  app.setPath('userData', profile);
  app.commandLine.appendSwitch('disable-background-networking');
  const evidence = path.join(profile, 'evidence');
  const results = { cases: [], errors: [], versions: { electron: process.versions.electron, chrome: process.versions.chrome },
    platform: process.platform, entry: 'public/index.html', fixture: 'tests/extension-ui-fixture.cjs',
    base: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: pub, encoding: 'utf8', windowsHide: true }).trim(), sources: {} };
  fs.mkdirSync(evidence);
  console.log('Extension UI render evidence', evidence);
  function response(body, type) { return new Response(body, { headers: { 'Content-Type': type, 'Cache-Control': 'no-store' } }); }
  function asset(request) {
    const url = new URL(request.url);
    if (url.origin !== origin) return new Response(null, { status: 403 });
    const name = url.pathname.slice(1) || 'index.html';
    if (name === 'fixture.js') return response('(' + fixture.toString() + ')()', 'text/javascript');
    const file = path.resolve(pub, name);
    if (!file.startsWith(pub + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return new Response(null, { status: 404 });
    }
    const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml',
      '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json' };
    let data = fs.readFileSync(file);
    if (/\.(html|js|css)$/.test(name)) {
      results.sources[name] = createHash('sha256').update(data).digest('hex');
    }
    if (name === 'index.html') data = data.toString('utf8').replace('<script type="module" src="/app.js">',
      '<script src="/fixture.js"></script><script type="module" src="/app.js">');
    return response(data, mime[path.extname(name)] || 'application/octet-stream');
  }
  async function scenario({ runtime, theme, language }) {
    const { S } = await import('/state.js');
    const { focusRuntimeById } = await import('/runtime-nav.js');
    const { seedRuntimeSnapshot } = await import('/runtime-state.js');
    const { showChat } = await import('/ui/workspace-surface.js');
    const { setUiLanguage } = await import('/ui-language.js');
    const f = window.extensionTest;
    const deadline = Date.now() + 10000;
    while (!f.sources.length || S.state?.sessionId !== 'classic' || S.bridgeState !== 'ready') {
      if (Date.now() >= deadline) throw Error('fixture did not reach a bound Classic session');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    for (const item of f.sessions) item.kind = 'worktree';
    seedRuntimeSnapshot({ backendInstance: 'backend', items: f.sessions });
    document.documentElement.dataset.theme = theme;
    setUiLanguage(language);
    if (runtime) await focusRuntimeById('A'); else showChat();
    const host = document.querySelector(runtime ? '#runtimeView' : '#chatComposer');
    const input = host.querySelector(runtime ? '.rtc-composer > textarea' : '#input');
    const send = host.querySelector(runtime ? '.rtc-send' : '#btnSend');
    const emit = runtime ? (method, fields) => f.runtime('A', method, fields) : f.classic;
    const en = language === 'en';
    input.value = en ? 'Keep my notes.' : '保留我刚写的内容。';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    emit('setStatus', { statusKey: 'progress', statusText: en ? '3 checks complete' : '3 项检查完成' });
    emit('setTitle', { title: en ? 'Review' : '复审' });
    emit('notify', { message: en ? 'One change needs review.' : '还有一项修改待复审。', notifyType: 'warning' });
    emit('setWidget', { widgetKey: 'top', widgetLines: [en ? 'Next step: verify the draft' : '下一步核实交接稿'] });
    emit('setWidget', { widgetKey: 'bottom', widgetPlacement: 'belowEditor', widgetLines: [en ? 'Draft only' : '草稿仅供编辑'] });
    const suggested = en ? 'Check the empty project case.' : '补一条空项目回归测试。';
    emit('set_editor_text', { text: suggested });
    const above = host.querySelector('.extension-ui-above'), below = host.querySelector('.extension-ui-below');
    const buttons = [...above.querySelectorAll('.extension-ui-actions button')];
    const geometry = element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return { x, y, width, height, hit: Boolean(hit && element.contains(hit)) };
    };
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const styles = getComputedStyle(document.documentElement);
    const measure = () => ({ above: geometry(above), below: geometry(below), input: geometry(input), send: geometry(send),
      buttons: buttons.map(geometry), overflow: Math.max(...[above, below, document.documentElement].map(el => el.scrollWidth - el.clientWidth)) });
    const original = input.value;
    window.exerciseExtensionUi = async () => {
      emit('setWidget', { widgetKey: 'bottom', widgetPlacement: 'belowEditor', widgetLines: ['X'.repeat(512)] });
      emit('setStatus', { statusKey: 'progress', statusText: 'Y'.repeat(512) });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      input.dispatchEvent(new CompositionEvent('compositionstart'));
      const disabled = buttons[0].disabled && buttons[1].disabled;
      input.dispatchEvent(new CompositionEvent('compositionend'));
      buttons[0].focus();
      return { long: measure(), disabled, enabled: !buttons[0].disabled && !buttons[1].disabled };
    };
    window.extensionUiButton = selector => buttons[1].matches(selector);
    window.finishExtensionUiTest = () => {
      const combined = input.value === original + '\n' + suggested;
      const sent = f.commands.some(c => ['prompt', 'follow_up', 'steer', 'extension_ui_response'].includes(c.type));
      return { combined, sent, focused: document.activeElement === input };
    };
    // Intercept only the new read/write acknowledgements. Commands still
    // pass through the production menu, picker, queue and receipt handlers.
    const requests = [], copied = [], fallback = window.fetch;
    const item = f.sessions[0];
    const turnEvent = event => f.emit(runtime ? { type: 'runtime_event', owner: item.owner,
      execution: item.execution, eventSequence: ++item.eventSequence, event }
      : { bridgeRun: 1, legacyOwner: f.legacyOwner, _seq: S.seq + 1,
        executionClassic: { branchEpoch: 2, sessionId: 'classic', observedAt: Date.now() }, ...event });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => copied.push(value) } });
    window.fetch = async (url, options = {}) => {
      const body = options.body && typeof options.body === 'string' && JSON.parse(options.body);
      const cmd = url === '/api/command' ? body : body?.command;
      const reply = data => ({ ok: true, json: async () => ({ ok: true, ...data }) });
      if (url === '/api/compaction-summary') {
        requests.push({ type: 'read', owner: body.owner.sessionId, epoch: body.branchEpoch });
        return reply({ leafId: 'feedcafe', summary: { entryId: 'ab120034', originalEntryId: 'ed120034',
          source: 'pi', tokensBefore: 12345, truncated: true, olderEntryId: 'adeacafe',
          text: (en ? 'Keep the failure case. <b>Literal</b>\n' : '保留失败用例。<b>纯文本</b>\n').repeat(60) } });
      }
      if (!['compact', 'steer', 'follow_up', 'prompt'].includes(cmd?.type)) return fallback(url, options);
      requests.push({ type: cmd.type, owner: body.owner?.sessionId ?? JSON.parse(options.headers['X-Pi-Gui-Owner']).sessionId,
        epoch: cmd.branchEpoch, instructions: cmd.customInstructions, message: cmd.message });
      if (!runtime) setTimeout(() => turnEvent({ type: 'response', id: cmd.id, command: cmd.type, success: true,
        data: { disposition: 'queued' } }), 0);
      return reply({ disposition: 'queued' });
    };
    const waitFor = async (predicate, label) => {
      const end = Date.now() + 3000;
      while (!predicate()) {
        if (Date.now() > end) throw Error('Timed out: ' + label);
        await new Promise(resolve => setTimeout(resolve, 16));
      }
    };
    const stable = async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all(document.getAnimations().filter(a => Number.isFinite(a.effect?.getTiming().iterations)
        && a.effect.getComputedTiming().endTime < 600).map(a => a.finished.catch(() => {})));
    };
    const find = s => document.querySelector(s);
    const click = s => {
      const el = find(s);
      if (!el || el.disabled) throw Error('Unavailable action: ' + s);
      el.click();
    };
    const edit = (el, text) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); };
    const draft = original + '\n' + suggested;
    window.checkActions = async action => {
      let controls = [];
      if (action === 'instructions') {
        turnEvent({ type: 'queue_update', count: 0 });
        click('#btnMore'); click('#btnCompactInstructions');
        const instructions = find('#compactionInstructions');
        if (!instructions) throw Error('Missing instructions dialog: ' + find('#toasts').textContent);
        edit(instructions, en ? 'Keep the failing test.' : '保留失败用例。');
        controls = [instructions, ...document.querySelectorAll('.compaction-dialog .modal-actions button')];
      } else if (action === 'summary') {
        click('.compaction-dialog .primary');
        await waitFor(() => !find('.compaction-dialog'), 'compact accepted');
        click('#btnMore'); click('#btnCompactionSummaries');
        await waitFor(() => find('.compaction-reference button'), 'summary references');
        click('.compaction-reference:last-child button');
        controls = [...document.querySelectorAll('.compaction-dialog button:not([hidden])')];
      } else if (action === 'delivery') {
        click('.compaction-dialog .modal-actions button:last-child');
        if (input.value !== draft) throw Error('Compaction changed the draft');
        if (runtime) {
          item.activity = 'running'; item.revision++;
          seedRuntimeSnapshot({ backendInstance: 'backend', items: f.sessions });
        }
        turnEvent({ type: 'agent_start', classicTurnId: 'turn-1' });
        turnEvent({ type: 'message_start', message: { role: 'user', content: 'Review' } });
        const picker = host.querySelector('.composer-delivery');
        await waitFor(() => picker && !picker.hidden && !picker.disabled, 'active turn picker');
        picker.focus(); picker.click();
        controls = [picker, ...document.querySelectorAll('#composerPopover .pop-item')];
      } else if (action === 'choose') {
        click('#composerPopover .pop-item:nth-child(2)');
        input.focus();
      } else if (action === 'held') {
        await waitFor(() => find('.rtc-queue-now'), 'local queue');
        controls = [find('.rtc-queue-now'), find('.rtc-queue-cancel'), send];
      } else if (action === 'receipt') {
        if (runtime) click('.rtc-queue-now');
        await waitFor(() => requests.some(c => c.type === 'follow_up') && !input.value, 'follow-up receipt');
        controls = [input, send];
      }
      await stable();
      const text = find('.compaction-text');
      return { action, controls: controls.map(geometry), requests, copied,
        selected: host.querySelector('.composer-delivery')?.textContent,
        literal: text && !text.querySelector('b') && text.textContent.includes('<b>') && text.scrollHeight > text.clientHeight,
        focused: document.activeElement?.id || document.activeElement?.className,
        overflow: document.documentElement.scrollWidth - innerWidth };
    };
    return { viewport: [innerWidth, innerHeight], theme: document.documentElement.dataset.theme, language: document.documentElement.lang,
      dpr: devicePixelRatio, fontScale: styles.getPropertyValue('--font-scale'), opacity: styles.getPropertyValue('--ds-glass-opacity'),
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, controls: buttons.map(b => b.textContent),
      title: document.title, layout: measure() };
  }
  let win;
  async function run() {
    await app.whenReady();
    session.defaultSession.protocol.handle('https', asset);
    session.defaultSession.protocol.handle('http', () => new Response(null, { status: 403 }));
    win = new BrowserWindow({ show: false, useContentSize: true, width: 1320, height: 820,
      webPreferences: { nodeIntegration: false, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    win.webContents.on('console-message', details => {
      if (details.level === 'error') results.errors.push(String(details.message).slice(0, 300));
    });
    const debuggerApi = win.webContents.debugger;
    const key = async (key, windowsVirtualKeyCode) => {
      for (const type of ['keyDown', 'keyUp']) {
        const text = key === 'Enter' && type === 'keyDown' ? '\r' : '';
        await debuggerApi.sendCommand('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode, text });
      }
    };
    for (const runtime of [false, true]) for (const [width, height] of [[1320, 820], [700, 600]]) {
      for (const theme of ['dark', 'light']) {
        const language = theme === 'light' ? 'en' : 'zh-CN';
        const name = [runtime ? 'runtime' : 'classic', width, theme, language].join('-');
        win.setContentSize(width, height);
        await win.loadURL(origin + '/');
        if (!debuggerApi.isAttached()) debuggerApi.attach('1.3');
        await debuggerApi.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
        const options = { runtime, theme, language };
        const row = await win.webContents.executeJavaScript('(' + scenario.toString() + ')(' + JSON.stringify(options) + ')');
        results.cases.push({ name, row });
        fs.writeFileSync(path.join(evidence, name + '.png'), (await win.webContents.capturePage()).toPNG());
        Object.assign(row, await win.webContents.executeJavaScript('window.exerciseExtensionUi()'));
        assert.ok(row.disabled && row.enabled, name + ' composition guard');
        await key('Tab', 9);
        row.tabFocus = await win.webContents.executeJavaScript('window.extensionUiButton(":focus-visible")');
        assert.ok(row.tabFocus, name + ' Tab focus');
        if (width === 1320) await key('Enter', 13);
        else {
          const target = row.long.buttons[1];
          const mouse = (type, props = {}) => debuggerApi.sendCommand('Input.dispatchMouseEvent', {
            type, x: target.x + target.width / 2, y: target.y + target.height / 2, ...props,
          });
          await mouse('mouseMoved');
          row.hover = await win.webContents.executeJavaScript('window.extensionUiButton(":hover")');
          await mouse('mousePressed', { button: 'left', clickCount: 1 });
          row.pressed = await win.webContents.executeJavaScript('window.extensionUiButton(":active")');
          await mouse('mouseReleased', { button: 'left', clickCount: 1 });
          assert.ok(row.hover && row.pressed, name + ' pointer states');
        }
        Object.assign(row, await win.webContents.executeJavaScript('window.finishExtensionUiTest()'));
        assert.deepEqual(row.viewport, [width, height]);
        assert.equal(row.theme, theme);
        assert.deepEqual(row.controls, language === 'en' ? ['Use', 'Append', 'Ignore'] : ['采用', '追加', '忽略']);
        for (const layout of [row.layout, row.long]) {
          assert.ok(layout.above.y + layout.above.height <= layout.input.y + 1);
          assert.ok(layout.below.y >= layout.input.y + layout.input.height - 1);
          assert.ok(layout.overflow <= 1, name + ' horizontal overflow');
          for (const target of [layout.send, layout.input, ...layout.buttons]) {
            assert.ok(target.hit && target.width && target.height, name + ' unreachable control ' + JSON.stringify(target));
          }
        }
        assert.equal(row.combined && row.focused && !row.sent, true);
        row.actions = [];
        const step = async action => {
          const state = await win.webContents.executeJavaScript('window.checkActions(' + JSON.stringify(action) + ')');
          row.actions.push(state);
          if (action !== 'choose') fs.writeFileSync(path.join(evidence, name + '-' + action + '.png'),
            (await win.webContents.capturePage()).toPNG());
          assert.ok(state.controls.every(c => c.hit && c.width && c.height), name + ' ' + action + ' hit test');
          assert.ok(state.overflow <= 1, name + ' ' + action + ' overflow');
          return state;
        };
        assert.equal((await step('instructions')).focused, 'compactionInstructions');
        const summary = await step('summary');
        assert.equal(summary.literal, true);
        assert.deepEqual(summary.copied, ['gui_history_read {"entryId":"ed120034"}']);
        assert.deepEqual(summary.requests.map(r => [r.type, r.epoch]), [['compact', 2], ['read', 2]]);
        assert.equal(summary.requests[0].instructions, language === 'en' ? 'Keep the failing test.' : '保留失败用例。');
        assert.equal((await step('delivery')).controls.length, 3);
        assert.equal((await step('choose')).selected, language === 'en' ? 'After this turn' : '本轮结束后');
        await key('Enter', 13);
        if (runtime) assert.equal((await step('held')).requests.length, 2);
        const end = await step('receipt');
        assert.deepEqual(end.requests.map(c => c.type), ['compact', 'read', 'follow_up']);
        assert.ok(end.requests.every(c => c.owner === (runtime ? 's-A' : 'classic')));
        assert.match(end.requests[2].message, language === 'en' ? /Keep my notes/ : /保留我刚写的内容/);
        console.log('ok', name);
      }
    }
    assert.deepEqual(results.errors, []);
  }
  let exitCode = 0;
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('Render test timed out')), 90000));
  Promise.race([run(), timeout]).catch(error => { exitCode = 1; results.failure = error.message; console.error(error); }).finally(() => {
    fs.writeFileSync(path.join(evidence, 'report.json'), JSON.stringify(results, null, 2));
    win?.destroy(); app.exit(exitCode);
  });
}
