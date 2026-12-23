'use strict';
// Observer only: production main creates the app, renderer and real backend.
// No route replacement, artificial native messages, or BrowserWindows.
const f = {
  async state() {
    const { runtimeStore } = await import('/runtime-state.js');
    const root = document.querySelector('#runtimeView .runtime-conversation');
    const record = runtimeStore.get(root?.dataset.conversationId);
    const assistant = root?.querySelectorAll('.rtc-output .rtc-assistant-text');
    return {
      conversationId: root?.dataset.conversationId,
      owner: record?.owner,
      provisional: record?.item.provisional === true,
      streaming: record?.item.activity === 'running' || record?.settled === false,
      connected: document.querySelector('#connText')?.textContent.includes('已连接') === true,
      uncertainSubmission: !!root?.querySelector('.html-widget-submissions:not([hidden]) > p:not([hidden])'),
      widgets: [...document.querySelectorAll('.html-artifact:has(.html-widget-bar)')]
        .filter(n => !n.classList.contains('html-widget-panel'))
        .map(n => ({
          id: n.dataset.artifactId,
          state: n.dataset.state,
          version: n.querySelector('.html-widget-bar button')?.textContent,
        })),
      text: root?.querySelector('.rtc-output')?.textContent?.slice(-4000),
      assistant: assistant?.[assistant.length - 1]?.textContent.trim().slice(-256),
    };
  },
  historyPage() {
    return [...document.querySelectorAll('#runtimeView .rtc-history-message')].map(row => ({
      id: row.dataset.historyMessageId,
      role: row.dataset.role,
      marker: row.textContent.match(/LOCAL_(?:CREATE_WIDGET|HISTORY_(?:QUESTION|RESPONSE)_[0-9]+)/)?.[0],
    }));
  },
  chartGeometry() {
    const svg = document.querySelector('svg#chart');
    if (!(svg instanceof SVGSVGElement)) return [];
    return [...svg.querySelectorAll('rect,path,circle,line,polygon,polyline,ellipse')]
      .filter(node => !node.closest('defs,clipPath,mask') && node.getClientRects().length)
      .map(node => {
        const { x, y, width, height } = node.getBBox();
        return [
          node.localName,
          x,
          y,
          width,
          height,
          node.getAttribute('d'),
          node.getAttribute('points'),
          node.getAttribute('transform'),
        ];
      });
  },
  point(selector) {
    const node = document.querySelector(selector);
    if (!node) throw Error('target_missing');
    node.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = node.getBoundingClientRect();
    const x = r.x + r.width / 2,
      y = r.y + r.height / 2;
    if (r.width < 1 || r.height < 1) throw Error('target_not_visible');
    return { x, y, hit: node.contains(document.elementFromPoint(x, y)) };
  },
  visit() {
    document
      .querySelector('.html-artifact:has(.html-widget-bar)')
      ?.scrollIntoView({ block: 'center', behavior: 'instant' });
  },
  frameState() {
    return {
      ready: document.documentElement.dataset.fullClientReady === 'true',
      widgetId: window.pi?.widget?.id,
      version: window.pi?.widget?.version,
      state: window.pi?.state?.get(),
      status: document.querySelector('#submission-status')?.textContent,
      receipt: document.querySelector('#receipt')?.textContent,
      attempts: Number(document.querySelector('#receipt')?.dataset.attempts || 0),
      done: document.querySelector('#done')?.checked,
      parameter: document.querySelector('#parameter')?.value,
      chart: document.querySelector('#chart-value')?.textContent,
      repair: document.querySelector('#repair-status')?.textContent,
      svg: document.querySelector('svg#chart') instanceof SVGSVGElement,
      legacy: document.querySelector('#legacy-result')?.textContent,
      width: innerWidth,
      height: innerHeight,
      scrollY,
      timeOrigin: performance.timeOrigin,
      note: document.querySelector('#note')?.value,
    };
  },
  framePoint(selector) {
    const node = document.querySelector(selector);
    if (!node) throw Error('frame_target_missing');
    node.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = node.getBoundingClientRect();
    const x = r.x + r.width / 2,
      y = r.y + r.height / 2;
    return { x, y, width: r.width, height: r.height, hit: node.contains(document.elementFromPoint(x, y)) };
  },
  frameRect(title = 'Full Client Requirements') {
    const e = [...document.querySelectorAll('iframe.html-artifact-frame')].find(n => n.title === title);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  },
  frameHit(title, x, y) {
    return document.elementFromPoint(x, y)?.closest('iframe')?.title === title;
  },
  frameBounds() {
    const root = document.documentElement,
      send = document.getElementById('send').getBoundingClientRect();
    return { client: root.clientWidth, scroll: root.scrollWidth, sendLeft: send.left, sendRight: send.right };
  },
  submission(marker) {
    const output = document.querySelector('#runtimeView .rtc-output');
    const row = [...output.querySelectorAll('.html-widget-submission')].find(n =>
      n.firstElementChild?.textContent.includes(marker)
    );
    const detail = row?.querySelector('details');
    return (
      !!detail &&
      !detail.open &&
      detail.querySelector('pre')?.textContent.includes(marker) &&
      !output.innerText.includes('[pi-gui-widget-submission:v1]')
    );
  },
  async model() {
    const { runtimeStore } = await import('/runtime-state.js');
    const owner = runtimeStore.get(
      document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId
    )?.owner;
    const r = await (
      await import('/api.js')
    ).runtimeSessionAction({ action: 'read', owner, command: { type: 'get_state' } });
    return { provider: r.data?.model?.provider, id: r.data?.model?.id };
  },
  async sessions() {
    await (await import('/sessions.js')).refreshSidebarSessions();
  },
  async theme(mode) {
    await (await import('/theme.js')).setThemePreference(mode);
  },
  geometry() {
    return {
      workPanel: document.querySelector('#btnWorkPanel')?.getAttribute('aria-expanded') === 'true',
      width: innerWidth,
      height: innerHeight,
      dpr: devicePixelRatio,
      theme: document.documentElement.dataset.theme,
    };
  },
};
const source = fn => fn.toString().replace(/^(async\s+)?[\w]+\(/, '$1function(');
function validate() {
  for (const fn of Object.values(f)) new (require('node:vm').Script)('(' + source(fn) + ')');
  return Object.keys(f).length;
}
module.exports = { validate };
if (process.versions.electron && process.env.PI_GUI_FULL_CLIENT_OBSERVER === '1')
  start().catch(() => require('electron').app.exit(1));
async function start() {
  const fs = require('node:fs'),
    path = require('node:path');
  const { app, BrowserWindow } = require('electron');
  const h = require('./visual-replies-support.cjs'),
    support = require('./html-widget-full-client-support.cjs');
  const world = h.validateWorld(process.env.VISUAL_REPLIES_WORLD, process.env.VISUAL_REPLIES_TEMP_ROOT),
    phase = process.env.PI_GUI_FULL_CLIENT_PHASE;
  for (const [name, dir] of Object.entries({
    home: 'home',
    appData: 'appdata',
    userData: 'profile',
    sessionData: 'profile',
    temp: 'tmp',
    logs: 'logs',
    crashDumps: 'logs',
  }))
    app.setPath(name, path.join(world, dir));
  const file = path.join(world, 'evidence/full-client-' + phase + '.json');
  const report = {
    schemaVersion: 1,
    phase,
    completed: false,
    checks: [],
    failed: 0,
    passed: 0,
    shots: [],
    observations: [],
    submittedPrompts: 0,
  };
  let win,
    stage = 'production-main';
  const save = () => h.saveJson(file, report);
  const check = (id, pass, details) => {
    report.checks.push({ id, pass: !!pass, ...(details ? { details } : {}) });
    save();
    console.log((pass ? 'PASS ' : 'FAIL ') + id);
    if (!pass) throw Error('check_failed');
  };
  // A version change can replace a WebFrameMain while a probe is in flight.
  // The enclosing polling deadline cannot interrupt a pending IPC promise.
  async function evaluate(target, code) {
    const main = target === win.webContents;
    let timer;
    try {
      return await Promise.race([
        target.executeJavaScript(code, true),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error(main ? 'renderer_probe_timeout' : 'frame_probe_timeout')), 8000);
        }),
      ]);
    } catch (error) {
      if (error.message === 'renderer_probe_timeout' || error.message === 'frame_probe_timeout') {
        report.observations.push({
          id: error.message,
          stage,
          attached: main || win.webContents.mainFrame.framesInSubtree.includes(target),
        });
        save();
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  const read = (fn, ...args) => evaluate(win.webContents, '(' + source(fn) + ')(...' + JSON.stringify(args) + ')');
  const until = async (fn, label, ms = 30000) => {
    if (stage !== label) console.log('STAGE ' + label);
    stage = label;
    report.stage = label;
    save();
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return;
      await h.sleep(120);
    }
    throw Error('condition_timeout');
  };
  const pointer = async point => {
    for (const type of ['mousePressed', 'mouseReleased'])
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type,
        x: point.x,
        y: point.y,
        button: 'left',
        clickCount: 1,
      });
  };
  const click = async selector => {
    let p,
      last,
      stable = 0;
    await until(async () => {
      try {
        p = await read(f.point, selector);
      } catch {
        stable = 0;
        return false;
      }
      if (!p.hit)
        await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
      const key = JSON.stringify(p);
      stable = key === last ? stable + 1 : 0;
      last = key;
      return p.hit && stable >= 4;
    }, 'target-stable');
    await pointer(p);
  };
  const shot = async name => {
    await read(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    const png = (await win.webContents.capturePage()).toPNG();
    const namePart = phase + '-' + name + '.png';
    fs.writeFileSync(path.join(world, 'evidence', namePart), png, { flag: 'wx' });
    report.shots.push({ file: namePart, sha256: h.hashText(png), bytes: png.length, ...(await read(f.geometry)) });
    save();
  };
  const frame = async () => {
    for (const sub of win.webContents.mainFrame.framesInSubtree) {
      if (sub === win.webContents.mainFrame || sub.url !== 'about:srcdoc') continue;
      try {
        const value = await evaluate(sub, '(' + source(f.frameState) + ')()');
        if (value.ready) return { sub, value };
      } catch (error) {
        if (error.message === 'frame_probe_timeout' && win.webContents.mainFrame.framesInSubtree.includes(sub))
          throw error;
      }
    }
    return null;
  };
  const frameState = async () => (await frame())?.value;
  const frameClick = async (selector, selected = null, title = 'Full Client Requirements') => {
    const sub = selected || (await frame())?.sub;
    if (!sub) throw Error('widget_frame_missing');
    if (!selected) await read(f.visit);
    let p,
      last,
      stable = 0;
    await until(async () => {
      const local = await evaluate(sub, '(' + source(f.framePoint) + ')(' + JSON.stringify(selector) + ')');
      const rect = await read(f.frameRect, title);
      if (!rect) return false;
      p = { x: rect.x + local.x, y: rect.y + local.y };
      const key = JSON.stringify(p);
      stable = key === last ? stable + 1 : 0;
      last = key;
      return (
        stable >= 4 &&
        local.hit &&
        p.x > rect.x &&
        p.x < rect.x + rect.width &&
        p.y > rect.y &&
        p.y < rect.y + rect.height &&
        (await read(f.frameHit, title, p.x, p.y))
      );
    }, 'frame-pointer-stable');
    report.observations.push({ id: 'pointer-' + selector.slice(1), point: p });
    await pointer(p);
  };
  const insert = async text => {
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      modifiers: 2,
    });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      modifiers: 2,
    });
    await win.webContents.debugger.sendCommand('Input.insertText', { text });
  };
  const key = async (key, code, keyCode) => {
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
    });
    await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: keyCode,
    });
  };
  const submit = async text => {
    if (++report.submittedPrompts > 9) throw Error('prompt_budget_exceeded');
    await click('#runtimeView .rtc-composer textarea');
    await until(
      () => read(() => document.activeElement === document.querySelector('#runtimeView .rtc-composer textarea')),
      'composer-real-focus'
    );
    await insert(text);
    await until(
      () => read(value => document.querySelector('#runtimeView .rtc-composer textarea')?.value === value, text),
      'composer-text-inserted'
    );
    await until(() => read(() => !document.querySelector('#runtimeView .rtc-send')?.disabled), 'send-enabled');
    await click('#runtimeView .rtc-send');
    await until(
      () => read(() => document.querySelector('#runtimeView .rtc-composer textarea')?.value === ''),
      'composer-admitted'
    );
  };
  const settle = async (label, condition) =>
    until(
      async () => {
        await read(f.visit);
        const state = await read(f.state);
        return !state.streaming && (await condition(state, await frameState()));
      },
      label,
      phase.startsWith('local-') ? 45000 : 300000
    );
  // A click replaces the srcdoc. Wait for the host's new ready card before
  // probing that document, then independently match the in-frame version.
  const waitForVersion = (version, label) =>
    until(async () => {
      const { widgets } = await read(f.state);
      if (widgets.length !== 1 || widgets[0].state !== 'ready' || widgets[0].version !== 'v' + version) return false;
      return (await frameState())?.version === version;
    }, label);
  const pinFirst = async () => {
    await click('.html-widget-bar button[aria-haspopup="menu"]');
    await until(
      () =>
        read(() => [...document.querySelectorAll('[role="menuitem"]')].some(n => /^v1(?:\s|$)/.test(n.textContent))),
      'history-menu'
    );
    const historyPoint = await read(() => {
      const n = [...document.querySelectorAll('[role="menuitem"]')].find(n => /^v1(?:\s|$)/.test(n.textContent));
      const r = n.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await pointer(historyPoint);
    await waitForVersion(1, 'historical-v1');
  };
  const session = async conversationId => {
    await read(f.sessions);
    await require('./session-row-click.cjs')(
      { read: code => evaluate(win.webContents, code), until, win },
      '.pj-sess[data-conversation-id="' + conversationId + '"] .pj-sess-primary'
    );
    await until(async () => (await read(f.state)).conversationId === conversationId, 'session-selected');
  };
  // This phase uses previously generated HTML. The parent requires zero model
  // requests and the same source and driver hashes at exit.
  async function checkStoredLayout(saved) {
    await until(async () => (await read(f.state)).owner?.sessionId, 'runtime-ready', 60000);
    if ((await read(f.state)).conversationId !== saved.conversationId) await session(saved.conversationId);
    await until(async () => (await frameState())?.widgetId === saved.widgetId, 'restored-external-widget');
    if ((await read(f.geometry)).workPanel) await click('#workPanelClose');
    if (await read(() => document.querySelector('#btnSidebarCollapse')?.getBoundingClientRect().width > 0)) {
      await click('#btnSidebarCollapse');
    }
    check(
      'stored-widget-real-pi-native-owner',
      (await read(f.state)).owner.sessionId === saved.sessionId && (await frameState()).version === saved.version
    );
    const original = (await frame()).sub;
    for (const mode of ['dark', 'light'])
      for (const width of [700, 1320]) {
        win.setContentSize(width, width === 700 ? 600 : 820);
        await read(f.theme, mode);
        const before = (await frameState()).state.done;
        await frameClick('#done');
        await until(async () => (await frameState()).state.done === !before, 'real-checklist-toggle');
        const geometry = await read(f.geometry);
        check(
          'visible-pointer-' + mode + '-' + width,
          geometry.theme === mode && !geometry.workPanel && Math.abs(geometry.width - width) < 4
        );
        await shot(mode + '-' + width);
        const bounds = await evaluate(original, '(' + source(f.frameBounds) + ')()');
        check(
          'no-widget-overflow-' + mode + '-' + width,
          bounds.scroll <= bounds.client && bounds.sendLeft >= 0 && bounds.sendRight <= bounds.client,
          bounds
        );
      }
    await click('.html-widget-panel-toggle');
    await until(() => read(() => !!document.querySelector('.html-widget-panel iframe')), 'panel-open');
    await click('.html-widget-surface .rp-head [aria-label="返回消息中的组件"]');
    await until(
      () => read(() => !document.querySelector('.html-widget-surface') && document.querySelector('#rightPane').hidden),
      'panel-return'
    );
    check('return-restores-closed-workspace', !(await read(f.geometry)).workPanel && (await frame()).sub === original);
    await shot('returned');
  }
  app.once('will-quit', () => {
    report.quitObserved = true;
    save();
  });
  save();
  require(path.join(h.ROOT, 'electron/main.cjs'));
  try {
    await app.whenReady();
    await until(
      () => {
        win = BrowserWindow.getAllWindows().find(w =>
          w.webContents.getURL().startsWith('http://127.0.0.1:' + process.env.PORT + '/')
        );
        return !!win;
      },
      'production-window',
      60000
    );
    if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    win.webContents.debugger.attach('1.3');
    win.setContentSize(1320, 820);
    const prefs = win.webContents.getLastWebPreferences();
    report.runtime = {
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      sandbox: prefs.sandbox,
      contextIsolation: prefs.contextIsolation,
      nodeIntegration: prefs.nodeIntegration,
      webSecurity: prefs.webSecurity,
      productionMain: true,
    };
    check(
      'normal-sandbox-production-main',
      prefs.sandbox &&
        prefs.contextIsolation &&
        !prefs.nodeIntegration &&
        prefs.webSecurity &&
        !app.commandLine.hasSwitch('no-sandbox')
    );
    await until(
      async () => {
        const s = await read(f.state);
        return s.connected && s.conversationId && (s.owner?.sessionId || s.provisional);
      },
      'production-ready',
      60000
    );
    check(
      'production-preload-renderer-no-node',
      await read(() => window.piGuiDesktop?.isDesktop === true && typeof require === 'undefined')
    );
    const checkpoint = path.join(world, 'full-client-checkpoint.json');
    if (phase.startsWith('layout-')) {
      await checkStoredLayout(JSON.parse(fs.readFileSync(checkpoint, 'utf8')));
    } else if (phase === 'local-exercise') {
      await submit('LOCAL_CREATE_WIDGET');
      await settle('local-native-created', (_s, w) => w?.version === 1 && w.ready);
      const initial = await frameState(),
        owner = (await read(f.state)).owner;
      check('local-real-pi-native-widget', support.nativeSnapshot(world, owner.sessionId).refs.length === 1);
      await frameClick('#done');
      await until(async () => (await frameState())?.state.done === true, 'local-state-saved');
      await submit('LOCAL_HOLD');
      await until(() => fs.existsSync(path.join(world, 'local-model-holding')), 'local-model-holding');
      await until(async () => (await read(f.state)).streaming, 'local-agent-busy');
      const sessionA = (await read(f.state)).conversationId;
      await click('#btnTopbarNew');
      await until(async () => (await read(f.state)).conversationId !== sessionA, 'local-concurrent-b');
      await submit('LOCAL_CREATE_WIDGET');
      await settle('local-concurrent-b-widget', (_s, w) => w?.ready && w.version === 1);
      check(
        'parallel-runtime-b-widget-isolated',
        (await frameState()).widgetId !== initial.widgetId && (await frameState()).state.done === false
      );
      await frameClick('#note');
      await insert('LOCAL_SESSION_B_OK');
      await frameClick('#send');
      await settle('local-concurrent-b-submit', (_s, w) => w?.status === 'LOCAL_SESSION_B_OK' && w.version === 2);
      check('parallel-session-b-submit-own-widget', true);
      await shot('parallel-b');
      await session(sessionA);
      await until(
        async () => (await read(f.state)).streaming && (await frameState())?.widgetId === initial.widgetId,
        'local-return-a-still-busy'
      );
      check('parallel-a-running-state-retained', (await frameState()).state.done === true);
      await click('#runtimeView .rtc-stop');
      await settle('local-stop-settled', (_s, w) => w?.widgetId === initial.widgetId && w.state.done);
      check(
        'stop-real-pi-preserves-widget-state',
        support
          .nativeEntries(world, owner.sessionId)
          .some(e => e.message?.role === 'assistant' && e.message.stopReason === 'aborted')
      );
      await shot('stopped');
      await submit('LOCAL_PROVIDER_ERROR');
      await settle('local-provider-error-settled', (_s, w) => w?.state.done);
      const hadError = () =>
        support
          .nativeEntries(world, owner.sessionId)
          .some(e => e.message?.role === 'assistant' && e.message.stopReason === 'error');
      await until(() => hadError(), 'local-provider-native-error');
      await until(
        () =>
          read(() => {
            const node = document.querySelector('#runtimeView .turn-outcome[data-state="failed"]');
            return !!node?.getBoundingClientRect().height && !!node.textContent.trim();
          }),
        'local-provider-error-visible'
      );
      check('real-pi-503-visible-error-and-state-retained', hadError() && (await frameState()).state.done === true);
      await read(() =>
        document
          .querySelector('#runtimeView .turn-outcome[data-state="failed"]')
          ?.scrollIntoView({ block: 'center', behavior: 'instant' })
      );
      await shot('provider-error');
      await submit('LOCAL_RECOVERY_CHAT');
      await settle('local-error-recovery', s => s.text?.includes('LOCAL_RECOVERY_CHAT_DONE'));
      check('model-error-next-turn-recovers', true);
      await win.webContents.debugger.sendCommand('Network.enable');
      await win.webContents.debugger.sendCommand('Network.emulateNetworkConditions', {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
      });
      await win.webContents.session.closeAllConnections();
      await until(async () => !(await read(f.state)).connected, 'actual-transport-disconnected', 20000);
      check('actual-renderer-backend-disconnect', true);
      await shot('disconnected');
      const before = support.nativeSnapshot(world, owner.sessionId).userSubmissions;
      await frameClick('#note');
      await insert('LOCAL_RECONNECTED_OK');
      await frameClick('#save');
      await until(async () => (await frameState())?.receipt === 'SAVE_REJECTED', 'offline-save-rejected', 20000);
      check('offline-state-write-failed-without-submission', (await frameState()).attempts === 0);
      await frameClick('#send');
      await until(async () => (await frameState())?.receipt === 'SEND_REJECTED', 'offline-submit-rejected', 20000);
      check(
        'offline-widget-submit-no-native-dispatch',
        (await frameState()).attempts === 1 && support.nativeSnapshot(world, owner.sessionId).userSubmissions === before
      );
      await win.webContents.debugger.sendCommand('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      await until(async () => (await read(f.state)).connected, 'actual-transport-reconnected', 30000);
      await until(async () => (await frameState())?.state.done === true, 'reconnect-retained-state');
      await frameClick('#note');
      await insert('LOCAL_RECONNECTED_OK');
      await frameClick('#save');
      await until(async () => (await frameState())?.state.note === 'LOCAL_RECONNECTED_OK', 'reconnect-save');
      check(
        'reconnect-does-not-automatically-submit',
        support.nativeSnapshot(world, owner.sessionId).userSubmissions === before
      );
      await frameClick('#send');
      await settle('local-reconnected-submit', (_s, w) => w?.status === 'LOCAL_RECONNECTED_OK' && w.version === 2);
      check(
        'reconnect-explicit-resubmit-once',
        support.nativeSnapshot(world, owner.sessionId).userSubmissions === before + 1
      );
      fs.writeFileSync(
        path.join(world, 'full-client-checkpoint.json'),
        JSON.stringify({
          conversationId: (await read(f.state)).conversationId,
          sessionId: owner.sessionId,
          widgetId: initial.widgetId,
          version: 2,
        }),
        { flag: 'wx' }
      );
      await shot('reconnected');
    } else if (phase === 'local-history') {
      const saved = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
      if ((await read(f.state)).conversationId !== saved.conversationId) await session(saved.conversationId);
      await until(
        () =>
          read(() =>
            document.querySelector('#runtimeView .rtc-output')?.textContent.includes('LOCAL_HISTORY_RESPONSE_140')
          ),
        'long-history-latest'
      );
      const history = await read(async conversationId => {
        const value = await (
          await fetch('/api/runtime-sessions?conversationId=' + encodeURIComponent(conversationId))
        ).json();
        return {
          messages: value.messages?.length,
          truncated: value.execution?.truncated,
          timeline: value.execution?.timeline?.length,
        };
      }, saved.conversationId);
      report.observations.push({ id: 'native-long-history', ...history });
      check(
        'official-native-long-history-bounded-projection',
        history.messages >= 280 && history.truncated === true && history.timeline === 240
      );
      await click('#navSearch');
      await click('#projectSidebar .pj-search-input');
      await win.webContents.debugger.sendCommand('Input.insertText', { text: 'LOCAL_CREATE_WIDGET' });
      await until(
        () => read(() => !!document.querySelector('#projectSidebar .pj-sr-hit[data-match-type="user"]')),
        'native-history-search-hit'
      );
      await click('#projectSidebar .pj-sr-hit[data-match-type="user"]');
      await until(
        () => read(() => !!document.querySelector('#runtimeView [data-history-page="next"]')),
        'native-history-first-page'
      );
      const first = await read(f.historyPage);
      check(
        'native-widget-history-page-rendered',
        first.length === 20 && first.some(row => row.marker === 'LOCAL_CREATE_WIDGET')
      );
      await shot('history-first');
      await click('#runtimeView [data-history-page="next"]');
      const next = await read(f.historyPage);
      check(
        'native-history-next-page',
        next.length === 20 &&
          next.every(row => row.marker?.startsWith('LOCAL_HISTORY_')) &&
          next.every(
            row => !first.some(previous => previous.marker === row.marker || (row.id && previous.id === row.id))
          ) &&
          (await read(() => document.activeElement.dataset.historyPage === 'next'))
      );
      await click('#runtimeView [data-history-page="prev"]');
      check('native-history-previous-page', JSON.stringify(await read(f.historyPage)) === JSON.stringify(first));
      await click('#runtimeView [data-history-page="recent"]');
      await until(
        () =>
          read(() =>
            document.querySelector('#runtimeView .rtc-output')?.textContent.includes('LOCAL_HISTORY_RESPONSE_140')
          ),
        'history-return-recent'
      );
      check(
        'native-history-recent-clears-page',
        await read(() => !document.querySelector('#runtimeView [data-history-page="next"]'))
      );
      if (await read(() => !!document.querySelector('#projectSidebar .pj-search-input'))) await click('#navSearch');
      check('bounded-recent-window-clipped-original-widget', !(await frameState()));
      await submit('LOCAL_OPEN_WIDGET');
      await settle('long-history-widget-reopened', (_s, w) => w?.widgetId === saved.widgetId && w.state.done === true);
      check('long-history-widget-open-state-restored', (await frameState()).version === 2);
      await shot('long-history-widget');
      const before = support.nativeSnapshot(world, saved.sessionId).refs.at(-1);
      await click('#btnMore');
      await until(
        () => read(() => document.querySelector('.modal-list .modal-item:nth-child(6)')?.textContent === '压缩上下文'),
        'production-compact-menu'
      );
      await click('.modal-list .modal-item:nth-child(6)');
      await until(
        () => support.nativeEntries(world, saved.sessionId).some(e => e.type === 'compaction'),
        'real-pi-compaction-persisted',
        30000
      );
      check('real-pi-compaction-native-entry', true);
      const priorCount = support.nativeEntries(world, saved.sessionId).length;
      await submit('LOCAL_OPEN_WIDGET');
      await settle(
        'post-compaction-widget-restored',
        (_s, w) =>
          w?.widgetId === saved.widgetId &&
          w.state.done === true &&
          support
            .nativeEntries(world, saved.sessionId)
            .slice(priorCount)
            .some(
              ({ message }) =>
                message?.role === 'toolResult' &&
                message.toolName === 'html_widget' &&
                !message.isError &&
                message.details?.ok === true &&
                message.details.reopened === true &&
                message.details.artifact?.id === before.id &&
                message.details.artifact.widgetId === saved.widgetId &&
                message.details.artifact.widgetVersion === 2
            )
      );
      check(
        'compaction-preserves-widget-native-identity-state',
        (await read(f.state)).owner.sessionId === saved.sessionId && (await frameState()).version === 2
      );
      await frameClick('#done');
      await until(async () => (await frameState())?.state.done === false, 'post-compaction-real-interaction');
      check('post-compaction-widget-interactive', true);
      await shot('post-compaction');
      const live = (await frame()).sub;
      await submit('LOCAL_CHANGE_STATE');
      await settle('agent-state-update', (_s, w) => w?.done === true && w.state.done === true);
      check(
        'agent-change-state-keeps-live-document',
        (await frame()).sub === live &&
          (await frameState()).version === 2 &&
          support.nativeSnapshot(world, saved.sessionId).actions.some(x => x.action === 'change_state' && x.ok)
      );
      await pinFirst();
      const pinned = (await frame()).sub;
      await submit('LOCAL_RESTORE_WIDGET');
      await settle(
        'restore-published-while-pinned',
        () => support.nativeSnapshot(world, saved.sessionId).refs.at(-1)?.version === 3
      );
      check(
        'agent-restore-does-not-displace-history',
        (await frame()).sub === pinned && (await frameState()).version === 1
      );
      await click('.html-widget-bar button:nth-of-type(2)');
      await waitForVersion(3, 'restored-latest');
      const restored = await frameState();
      check(
        'restored-source-keeps-current-business-state',
        restored.widgetId === saved.widgetId &&
          restored.status === 'LOCAL_WIDGET_INITIAL' &&
          restored.done &&
          restored.state.note === 'LOCAL_RECONNECTED_OK' &&
          (await read(f.state)).widgets.length === 1
      );
      await shot('restored-source');
    } else if (phase === 'exercise') {
      const original = (await read(f.state)).conversationId;
      await submit(support.createPrompt);
      await settle('model-created-widget', (_s, w) => w?.ready && w.version === 1);
      const initial = await frameState(),
        native = support.nativeSnapshot(world, (await read(f.state)).owner.sessionId);
      report.observations.push({ id: 'initial-native', native });
      save();
      const model = await read(f.model);
      check('external-model-selected', model.provider === process.env.PI_PROVIDER && model.id === process.env.PI_MODEL);
      check(
        'native-help-list-make-and-real-chart',
        native?.actions &&
          ['help', 'list', 'make'].every(a => native.actions.some(x => x.action === a && x.ok)) &&
          initial.svg &&
          native.refs.length === 1
      );
      check('initial-state-real-backend', initial.state.done === false && initial.state.parameter === 3);
      await shot('created');
      let legacy;
      await until(async () => {
        await read(() =>
          document
            .querySelector('iframe[title="Legacy compatibility"]')
            ?.scrollIntoView({ block: 'center', behavior: 'instant' })
        );
        for (const sub of win.webContents.mainFrame.framesInSubtree) {
          if (sub === win.webContents.mainFrame || sub.url !== 'about:srcdoc') continue;
          try {
            if (await evaluate(sub, '!!document.querySelector("#legacy-action")')) {
              legacy = sub;
              return true;
            }
          } catch {}
        }
        return false;
      }, 'legacy-real-frame');
      await frameClick('#legacy-action', legacy, 'Legacy compatibility');
      await until(
        () => evaluate(legacy, 'document.querySelector("#legacy-result")?.textContent==="LEGACY_CLICK_OK"'),
        'legacy-pointer-result'
      );
      check('ordinary-html-real-model-pointer-compatible', await evaluate(legacy, 'typeof window.pi==="undefined"'));
      await shot('legacy-pointer');
      await frameClick('#done');
      await until(async () => (await frameState())?.state?.done === true, 'checklist-persisted');
      const chartGeometry = () => frame().then(({ sub }) => evaluate(sub, '(' + source(f.chartGeometry) + ')()'));
      const chartBefore = await chartGeometry();
      await frameClick('#parameter');
      await insert('7');
      await key('Tab', 'Tab', 9);
      await until(async () => (await frameState())?.state?.parameter === 7, 'chart-persisted');
      const chartAfter = await chartGeometry();
      check(
        'real-svg-redrawn-after-parameter-change',
        chartBefore.length > 0 && chartAfter.length > 0 && JSON.stringify(chartAfter) !== JSON.stringify(chartBefore),
        { before: h.hashText(JSON.stringify(chartBefore)), after: h.hashText(JSON.stringify(chartAfter)) }
      );
      check(
        'pointer-chart-and-checklist-real-state',
        (await frameState()).done === true && String((await frameState()).chart).includes('7')
      );
      await frameClick('#note');
      await insert('IDLE_POINTER_OK');
      await frameClick('#send');
      await settle('idle-submission-same-widget', (_s, w) => w?.status === 'IDLE_POINTER_OK' && w.version >= 2);
      const second = support.nativeSnapshot(world, (await read(f.state)).owner.sessionId);
      check(
        'pointer-pi-send-native-echo-and-same-id',
        second.idleEcho &&
          new Set(second.refs.map(r => r.widgetId)).size === 1 &&
          second.refs.at(-1).widgetId === initial.widgetId
      );
      check(
        'state-survives-source-update',
        (await frameState()).state.done && (await frameState()).state.parameter === 7
      );
      check('submission-summary-details-collapsed', await read(f.submission, 'IDLE_POINTER_OK'));
      await shot('idle-v2');
      await frameClick('#crash');
      await h.sleep(1400);
      await submit(support.repairPrompt);
      await settle('actual-error-model-repair', (_s, w) => w?.repair === 'REPAIR_OK' && w.version >= 3);
      const repaired = support.nativeSnapshot(world, (await read(f.state)).owner.sessionId);
      report.observations.push({ id: 'repair-native', native: repaired });
      check(
        'actual-js-error-errors-frames-run-repair',
        repaired.actions.some(x => x.action === 'errors' && x.ok && x.realErrorObserved) &&
          repaired.actions.some(x => x.action === 'frames' && x.ok) &&
          repaired.actions.some(x => x.action === 'run' && x.ok && x.runMatched)
      );
      await frameClick('#crash');
      await until(async () => (await frameState()).receipt === 'REPAIR_OK', 'repaired-real-button');
      await shot('repaired-v3');
      fs.writeFileSync(path.join(world, 'delay-next-list'), 'armed', { flag: 'wx' });
      await submit(
        'Call html_widget list exactly once now. Do not change the widget. Then answer FULL_CLIENT_BUSY_FINISHED.'
      );
      await until(() => fs.existsSync(path.join(world, 'list-delay-started')), 'busy-tool-gate', 90000);
      check('real-agent-busy-before-pointer-submit', (await read(f.state)).streaming);
      await frameClick('#note');
      await insert('BUSY_POINTER_OK');
      await frameClick('#send');
      await until(async () => (await frameState())?.receipt === 'queued', 'real-busy-receipt', 10000);
      check('busy-pointer-submit-queued', true);
      check('queued-receipt-without-uncertain-notice', (await read(f.state)).uncertainSubmission === false);
      await shot('busy-queued');
      await settle('busy-followup-same-widget', (_s, w) => w?.status === 'BUSY_POINTER_OK' && w.version >= 4);
      const busy = support.nativeSnapshot(world, (await read(f.state)).owner.sessionId);
      check(
        'busy-native-echo-and-v1-to-v4',
        busy.busyEcho && new Set(busy.refs.map(r => r.widgetId)).size === 1 && busy.refs.at(-1).version >= 4
      );
      await pinFirst();
      check('history-pinned-v1', (await frameState()).status === 'INITIAL');
      await shot('history-v1');
      await click('.html-widget-bar button:nth-of-type(2)');
      await waitForVersion(busy.refs.at(-1).version, 'back-latest');
      check('history-return-latest', (await frameState()).status === 'BUSY_POINTER_OK');
      const realm = (await frame()).sub,
        realmOrigin = (await frameState()).timeOrigin;
      await frameClick('#note');
      await insert('UNSAVED_REALM');
      const previouslyHidden = await read(() => document.querySelector('#rightPane').hidden);
      await click('.html-widget-panel-toggle');
      await until(() => read(() => !!document.querySelector('.html-widget-panel iframe')), 'panel-open');
      check(
        'panel-same-frame',
        (await frame()).sub === realm &&
          (await frameState()).timeOrigin === realmOrigin &&
          (await frameState()).note === 'UNSAVED_REALM'
      );
      await click('.html-widget-panel .html-artifact-expand');
      await until(() => read(() => !!document.querySelector('.html-artifact-surface[open]')), 'panel-fullscreen');
      check(
        'panel-fullscreen-same-frame',
        (await frame()).sub === realm &&
          (await frameState()).timeOrigin === realmOrigin &&
          (await frameState()).note === 'UNSAVED_REALM'
      );
      await shot('panel-fullscreen');
      await click('.html-artifact-surface[open] [aria-label="关闭全屏"]');
      await until(() => read(() => !document.querySelector('.html-artifact-surface[open]')), 'fullscreen-closed');
      await click('[aria-label="返回消息中的组件"]');
      await until(() => read(() => !document.querySelector('.html-widget-panel iframe')), 'panel-closed');
      check(
        'panel-inline-same-frame',
        (await frame()).sub === realm &&
          (await frameState()).timeOrigin === realmOrigin &&
          (await frameState()).note === 'UNSAVED_REALM'
      );
      check(
        'panel-return-visibility-and-focus',
        await read(
          hidden =>
            document.querySelector('#rightPane').hidden === hidden &&
            document.activeElement === document.querySelector('.html-widget-panel-toggle'),
          previouslyHidden
        )
      );
      for (const theme of ['dark', 'light'])
        for (const width of [700, 1320]) {
          win.setContentSize(width, width === 700 ? 600 : 820);
          await read(f.theme, theme);
          await read(f.visit);
          await h.sleep(250);
          const geo = await read(f.geometry);
          check('render-' + theme + '-' + width, geo.theme === theme && (await frameState()).svg);
          await shot(theme + '-' + width);
        }
      win.setContentSize(1320, 820);
      const saved = {
        conversationId: original,
        sessionId: (await read(f.state)).owner.sessionId,
        widgetId: initial.widgetId,
        version: (await frameState()).version,
        state: (await frameState()).state,
      };
      await click('#btnTopbarNew');
      await until(async () => (await read(f.state)).conversationId !== original, 'session-b');
      const secondId = (await read(f.state)).conversationId;
      check('session-b-no-leaked-widget', !(await frameState()));
      await submit('Answer only FULL_CLIENT_ORDINARY_CHAT_OK, without calling any tool.');
      await settle(
        'ordinary-chat-b',
        s => s.conversationId === secondId && s.assistant === 'FULL_CLIENT_ORDINARY_CHAT_OK'
      );
      const reply = support
        .nativeEntries(world, (await read(f.state)).owner.sessionId)
        .findLast(e => e.message?.role === 'assistant')?.message;
      check(
        'ordinary-chat-stream-compatible',
        reply?.stopReason === 'stop' &&
          reply.content.some(p => p.type === 'text' && p.text.trim() === 'FULL_CLIENT_ORDINARY_CHAT_OK')
      );
      await shot('ordinary-chat');
      await submit(support.createPrompt);
      await settle('session-b-independent-widget', (_s, w) => w?.ready && w.version === 1);
      const widgetB = await frameState();
      check(
        'two-native-sessions-independent-widget-state',
        widgetB.widgetId !== saved.widgetId && widgetB.state.done === false && widgetB.state.parameter === 3
      );
      await frameClick('#note');
      await insert('SESSION_B_POINTER_OK');
      await frameClick('#send');
      await settle('session-b-pointer-followup', (_s, w) => w?.status === 'SESSION_B_POINTER_OK' && w.version >= 2);
      check('session-b-own-submit-and-update', true);
      await shot('session-b-widget');
      await session(original);
      await settle('session-a-return', (_s, w) => w?.widgetId === saved.widgetId && w?.state.done === true);
      check(
        'a-b-a-state-and-native-owner',
        (await read(f.state)).owner.sessionId === saved.sessionId &&
          (await frameState()).state.parameter === 7 &&
          (await frameState()).status === 'BUSY_POINTER_OK'
      );
      saved.secondConversationId = secondId;
      fs.writeFileSync(checkpoint, JSON.stringify(saved), { flag: 'wx' });
      await shot('a-b-a-restored');
    } else {
      const saved = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
      if ((await read(f.state)).conversationId !== saved.conversationId) await session(saved.conversationId);
      await settle('cold-restart-widget', (_s, w) => w?.widgetId === saved.widgetId && w.version === saved.version);
      const current = await frameState();
      check(
        'cold-restart-native-id-version-state',
        current.state.done === true && current.state.parameter === 7 && current.status === 'BUSY_POINTER_OK'
      );
      await frameClick('#done');
      await until(async () => (await frameState())?.state.done === false, 'restart-interaction');
      check('cold-restart-real-widget-interaction', true);
      await shot('cold-restart');
    }
    report.completed = true;
  } catch (error) {
    report.failed++;
    report.failure = {
      stage,
      code: /^[a-z][a-z0-9_-]{1,100}$/.test(error.message || '') ? error.message : 'full_client_observer_failed',
      name: error.name,
    };
    save();
    try {
      const state = await read(f.state);
      report.failure.facts = {
        conversationSelected: !!state.conversationId,
        owner: !!state.owner?.sessionId,
        streaming: state.streaming,
        connected: state.connected,
        widgets: state.widgets,
      };
      report.failure.frame = await frameState();
      report.failure.native = support.nativeSnapshot(world, (await read(f.state)).owner.sessionId);
    } catch {}
    try {
      await shot('failure');
    } catch {}
  } finally {
    try {
      report.cleanup = await read(require('./visual-replies-electron.cjs').renderer.closeOwners);
    } catch {
      report.cleanup = { confirmed: false };
    }
    if (!report.cleanup.confirmed) {
      report.failed++;
      report.completed = false;
    }
    report.passed = report.checks.filter(x => x.pass).length;
    fs.writeFileSync(path.join(world, 'full-client-ready-' + phase), 'ready', { flag: 'wx' });
    try {
      await until(
        () => fs.existsSync(path.join(world, 'full-client-witness-' + phase)),
        'parent-process-witness',
        30000
      );
    } catch {
      report.failed++;
      report.completed = false;
    }
    report.endedAt = new Date().toISOString();
    save();
    app.quit();
    setTimeout(() => app.exit(1), 20000).unref();
  }
}
