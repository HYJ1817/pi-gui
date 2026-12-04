'use strict';
/* Font lifecycle contracts for the actual xterm adapter. A small xterm fixture
 * exposes public calls and rejects any use after disposal; it does not claim
 * to prove browser font metrics or terminal rendering. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const pub = path.resolve(__dirname, '..', 'public');
const eventName = 'pi-gui:terminal-font-change';
const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-terminal-fonts-'));
let passed = 0;
let failed = 0;

const terminalFixture = `
export const terminals = [];
export class Terminal {
  constructor(options) {
    this.calls = [];
    this.cols = 80;
    this.rows = 24;
    this.disposed = false;
    this.buffer = { active: { viewportY: 2, baseY: 4 } };
    this.output = '';
    this.lines = ['first line', 'selection survives here', 'third line'];
    this.selection = null;
    this.options = new Proxy({ ...options }, {
      set: (target, key, value) => {
        this.record('option', key, value);
        // xterm 6 only emits changes when a value differs. In particular a
        // repeat fontFamily assignment cannot repair fallback measurements.
        if (target[key] !== value && key === 'fontFamily') this.record('measure');
        target[key] = value;
        return true;
      }
    });
    terminals.push(this);
  }
  record(...call) {
    if (this.disposed) throw new Error('xterm used after disposal');
    this.calls.push(call);
  }
  loadAddon(addon) { this.record('addon'); addon.activate(this); }
  open(container) { this.record('open'); this.container = container; }
  attachCustomKeyEventHandler(handler) { this.keyHandler = handler; }
  refresh(start, end) { this.record('refresh', start, end); }
  getSelectionPosition() { return this.selection; }
  getSelection() {
    if (!this.selection) return '';
    const { start, end } = this.selection;
    if (start.y === end.y) return (this.lines[start.y] || '').slice(start.x, end.x);
    const selected = [];
    for (let row = start.y; row <= end.y; row++) {
      selected.push((this.lines[row] || '').slice(row === start.y ? start.x : 0, row === end.y ? end.x : undefined));
    }
    return selected.join('\\n');
  }
  select(column, row, length) {
    this.record('select', column, row, length);
    this.selection = { start: { x: column, y: row }, end: { x: (column + length) % this.cols, y: row + Math.floor((column + length) / this.cols) } };
  }
  clearSelection() { this.record('clearSelection'); this.selection = null; }
  scrollToLine(line) { this.record('scrollToLine', line); this.buffer.active.viewportY = Math.min(line, this.buffer.active.baseY); }
  scrollToBottom() { this.record('scrollToBottom'); this.buffer.active.viewportY = this.buffer.active.baseY; }
  write(text, callback) { this.record('write', text); this.output += text; callback?.(); }
  clear() { this.record('clear'); this.output = ''; }
  reset() { this.record('reset'); this.output = ''; }
  dispose() { this.record('dispose'); this.disposed = true; }
}
`;
const fitFixture = `
export class FitAddon {
  activate(term) { this.term = term; }
  fit() {
    this.term.record('fit');
    if (this.term.nextSize) {
      this.term.cols = this.term.nextSize.cols;
      this.term.rows = this.term.nextSize.rows;
      this.term.nextSize = null;
      // xterm SelectionService clears on the public resize event. A resize
      // can also change scroll position, independently of buffer content.
      this.term.selection = null;
      this.term.buffer.active.viewportY = 0;
      this.term.afterFit?.();
    }
  }
}
`;

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok ${passed + failed} - ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`not ok ${passed + failed} - ${name}\n${error.stack}`);
  }
}

function environment(fontsMode = 'deferred') {
  const dom = new JSDOM('<!doctype html><html><body><div id="a"></div><div id="b" hidden></div></body></html>', {
    url: 'http://terminal-fonts.fixture/', pretendToBeVisual: true,
  });
  const { window } = dom;
  const { document } = window;
  const frames = new Map();
  let frameId = 0;
  window.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  window.cancelAnimationFrame = id => frames.delete(id);
  for (const container of document.querySelectorAll('#a, #b')) {
    container.getBoundingClientRect = () => container.hidden
      ? { width: 0, height: 0 }
      : { width: 800, height: 400 };
  }
  const requests = [];
  const listeners = new Set();
  const add = document.addEventListener.bind(document);
  const remove = document.removeEventListener.bind(document);
  document.addEventListener = (type, listener, ...args) => {
    if (type === eventName) listeners.add(listener);
    return add(type, listener, ...args);
  };
  document.removeEventListener = (type, listener, ...args) => {
    if (type === eventName) listeners.delete(listener);
    return remove(type, listener, ...args);
  };
  if (fontsMode !== 'absent') {
    Object.defineProperty(document, 'fonts', { value: {
      load(font, text) {
        if (fontsMode === 'throw') throw new Error('font load unavailable');
        const request = { font, text };
        requests.push(request);
        return new Promise((resolve, reject) => Object.assign(request, { resolve, reject }));
      },
    } });
  }
  global.window = window;
  global.document = document;
  global.getComputedStyle = window.getComputedStyle.bind(window);
  const views = [];
  return {
    dom, requests, listeners,
    frame() {
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback(0);
    },
    setFont(value) { document.documentElement.style.setProperty('--font-terminal', value); },
    event(value = 'event detail is not the CSS owner') {
      document.dispatchEvent(new window.CustomEvent(eventName, { detail: { value } }));
    },
    async finish(from = 0, to = requests.length, reject = false) {
      for (const request of requests.slice(from, to)) {
        if (reject) request.reject(new Error('fixture font failed'));
        else request.resolve([]);
      }
      await settle();
    },
    create(adapter, id = 'a') {
      const view = adapter.createXtermTerminal(document.getElementById(id));
      views.push(view);
      return view;
    },
    close() {
      for (const view of views) view.dispose();
      window.close();
      delete global.window;
      delete global.document;
      delete global.getComputedStyle;
    },
  };
}

(async () => {
  fs.mkdirSync(path.join(fixtureDir, 'vendor', 'xterm'), { recursive: true });
  fs.writeFileSync(path.join(fixtureDir, 'package.json'), '{"type":"module"}');
  fs.copyFileSync(path.join(pub, 'terminal-xterm.js'), path.join(fixtureDir, 'terminal-xterm.js'));
  fs.copyFileSync(path.join(pub, 'fonts.js'), path.join(fixtureDir, 'fonts.js'));
  fs.writeFileSync(path.join(fixtureDir, 'vendor', 'xterm', 'xterm.mjs'), terminalFixture);
  fs.writeFileSync(path.join(fixtureDir, 'vendor', 'xterm', 'addon-fit.mjs'), fitFixture);
  const adapter = await import(pathToFileURL(path.join(fixtureDir, 'terminal-xterm.js')).href);
  const { terminals } = await import(pathToFileURL(path.join(fixtureDir, 'vendor', 'xterm', 'xterm.mjs')).href);
  const fonts = await import(pathToFileURL(path.join(fixtureDir, 'fonts.js')).href);

  await check('constructor uses the terminal token independently from UI/code preferences', async () => {
    const env = environment();
    try {
      env.setFont('"Terminal Fixture", monospace');
      document.documentElement.style.setProperty('--ui-font-mono', '"Code Fixture", monospace');
      env.create(adapter);
      const term = terminals.at(-1);
      assert.equal(term.options.fontFamily, '"Terminal Fixture", monospace');
      assert.equal(term.options.fontWeight, 400);
      assert.equal(term.options.fontWeightBold, 700);
      assert.equal(term.calls.filter(([call]) => call === 'addon').length, 1, 'fit is the only addon');
      await env.finish();
    } finally { env.close(); }
  });

  await check('missing CSS token uses the shared terminal default', async () => {
    const env = environment('absent');
    try {
      env.create(adapter);
      assert.equal(typeof fonts.DEFAULT_TERMINAL_FONT_STACK, 'string');
      assert.equal(terminals.at(-1).options.fontFamily, fonts.DEFAULT_TERMINAL_FONT_STACK);
    } finally { env.close(); }
  });

  await check('production preference APIs update live terminals only for the terminal role', async () => {
    const env = environment('absent');
    try {
      env.create(adapter);
      const term = terminals.at(-1);
      const before = term.calls.length;
      fonts.applyFontPreference('"UI Fixture", sans-serif');
      fonts.applyCodeFontPreference('"Code Fixture", monospace');
      assert.equal(term.calls.length, before);
      assert.equal(term.options.fontFamily, fonts.DEFAULT_TERMINAL_FONT_STACK);
      fonts.applyTerminalFontPreference('"Terminal Preference Fixture", monospace');
      assert.equal(term.options.fontFamily, document.documentElement.style.getPropertyValue('--font-terminal'));
      assert.match(term.options.fontFamily, /^"Terminal Preference Fixture"/);
      assert.ok(term.calls.slice(before).some(([call]) => call === 'refresh'));
    } finally { env.close(); }
  });

  await check('initial regular/bold and icon loads precede a fresh measurement, fit and full refresh', async () => {
    const env = environment();
    try {
      env.setFont('"Delayed Fixture", monospace');
      const view = env.create(adapter);
      const term = terminals.at(-1);
      view.write('\x1b[31mbuffer survives\x1b[0m\r\n');
      const buffer = term.buffer;
      const before = term.calls.length;
      assert.equal(env.requests.length, 2);
      assert.deepEqual(env.requests.map(({ font }) => font), [
        '400 12.5px "Delayed Fixture", monospace',
        '700 12.5px "Delayed Fixture", monospace',
      ]);
      assert.ok(env.requests.every(({ text }) => /[\uE000-\uF8FF]/u.test(text)), 'include Nerd/Powerline glyphs');
      await env.finish(0, 1);
      assert.equal(term.calls.length, before, 'bold must also finish before font measurements');
      await env.finish(1);
      const calls = term.calls.slice(before);
      const measured = calls.findIndex(([call]) => call === 'measure');
      const fit = calls.findIndex(([call]) => call === 'fit');
      const refresh = calls.findIndex(([call]) => call === 'refresh');
      assert.ok(measured >= 0 && fit > measured && refresh > fit, JSON.stringify(calls));
      assert.deepEqual(calls[refresh], ['refresh', 0, 23]);
      assert.equal(term.options.fontFamily, '"Delayed Fixture", monospace');
      assert.equal(term.output, '\x1b[31mbuffer survives\x1b[0m\r\n');
      assert.equal(term.buffer, buffer);
      assert.equal(term.buffer.active.viewportY, 2);
      assert.equal(term.calls.some(([call]) => ['clear', 'reset', 'dispose'].includes(call)), false);
    } finally { env.close(); }
  });

  await check('live changes update every mounted tab including hidden tabs without recreating xterm', async () => {
    const env = environment();
    try {
      env.setFont('"Before Fixture", monospace');
      const start = terminals.length;
      const first = env.create(adapter);
      const second = env.create(adapter, 'b');
      first.write('first buffer');
      second.write('second buffer');
      await env.finish();
      const mounted = terminals.slice(start);
      const requestStart = env.requests.length;
      env.setFont('"After Fixture", monospace');
      env.event('"Untrusted Detail", serif');
      assert.equal(env.requests.length, requestStart + 4);
      assert.ok(mounted.every((term) => term.options.fontFamily === '"Before Fixture", monospace'));
      await env.finish(requestStart);
      assert.equal(terminals.length, start + 2);
      assert.ok(mounted.every((term) => term.options.fontFamily === '"After Fixture", monospace'));
      assert.deepEqual(mounted.map((term) => term.output), ['first buffer', 'second buffer']);
      assert.ok(mounted.every((term) => !term.disposed));
    } finally { env.close(); }
  });

  await check('hidden and zero-area views update font metrics but defer fit until real geometry is available', async () => {
    const env = environment();
    try {
      env.setFont('"First Fixture", monospace');
      const view = env.create(adapter, 'b');
      const term = terminals.at(-1);
      await env.finish();
      assert.equal(term.calls.some(([call]) => call === 'fit'), false, 'hidden initial view must not fit');
      const start = env.requests.length;
      env.setFont('"Next Fixture", monospace');
      env.event();
      await env.finish(start);
      assert.equal(term.options.fontFamily, '"Next Fixture", monospace');
      assert.ok(term.calls.some(([call]) => call === 'measure'));
      assert.equal(term.calls.some(([call]) => call === 'fit'), false, 'hidden font refresh must not fit');
      const container = document.getElementById('b');
      container.hidden = false;
      container.getBoundingClientRect = () => ({ width: 0, height: 100 });
      view.fit();
      assert.equal(term.calls.some(([call]) => call === 'fit'), false, 'zero-width visible view must not fit');
      container.getBoundingClientRect = () => ({ width: 800, height: 400 });
      view.fit();
      assert.equal(term.calls.filter(([call]) => call === 'fit').length, 1);
    } finally { env.close(); }
  });

  await check('live fit preserves a non-reflowed selection and scrolled viewport via public APIs', async () => {
    const env = environment('absent');
    try {
      env.setFont('"Before Fixture", monospace');
      env.create(adapter);
      const term = terminals.at(-1);
      term.select(0, 1, 9);
      assert.equal(term.getSelection(), 'selection');
      term.buffer.active.viewportY = 2;
      term.nextSize = { cols: 100, rows: 30 };
      env.setFont('"After Fixture", monospace');
      env.event();
      assert.equal(term.cols, 100);
      assert.equal(term.getSelection(), 'selection');
      assert.equal(term.buffer.active.viewportY, 2);
    } finally { env.close(); }
  });

  await check('showing a font-updated hidden view preserves selection and following the bottom', async () => {
    const env = environment('absent');
    try {
      const view = env.create(adapter, 'b');
      const term = terminals.at(-1);
      term.select(0, 1, 9);
      term.buffer.active.viewportY = term.buffer.active.baseY;
      env.setFont('"While Hidden Fixture", monospace');
      env.event();
      term.nextSize = { cols: 100, rows: 30 };
      document.getElementById('b').hidden = false;
      view.fit();
      assert.equal(term.getSelection(), 'selection');
      assert.equal(term.buffer.active.viewportY, term.buffer.active.baseY);
    } finally { env.close(); }
  });

  await check('viewport restoration waits for xterm resize scroll synchronization', async () => {
    const env = environment('absent');
    try {
      const view = env.create(adapter);
      const term = terminals.at(-1);
      env.frame();
      term.buffer.active.viewportY = 2;
      let viewportScroll = 2;
      // xterm 6 Buffer.resize updates ydisp immediately, while Viewport queues
      // its scrollTop sync after render. Public scrollToLine adds the ydisp
      // delta to that still-old scrollTop, rather than setting it absolutely.
      term.afterFit = () => {
        term.buffer.active.viewportY = 0;
        window.requestAnimationFrame(() => { viewportScroll = term.buffer.active.viewportY; });
      };
      term.scrollToLine = line => {
        term.record('scrollToLine', line);
        viewportScroll += line - term.buffer.active.viewportY;
        term.buffer.active.viewportY = viewportScroll;
      };
      term.nextSize = { cols: 100, rows: 30 };
      view.fit();
      assert.equal(term.buffer.active.viewportY, 4, 'fixture reproduces stale viewport scrollTop');
      env.frame();
      assert.equal(term.buffer.active.viewportY, 2, 'restore after the queued xterm sync');
    } finally { env.close(); }
  });

  await check('a selection is cleared when resized coordinates would select different text', async () => {
    const env = environment('absent');
    try {
      const view = env.create(adapter);
      const term = terminals.at(-1);
      term.select(0, 1, 9);
      term.nextSize = { cols: 100, rows: 30 };
      // Simulate a preceding wrapped row moving the old range elsewhere.
      term.afterFit = () => { term.lines[1] = 'different content'; };
      view.fit();
      assert.equal(term.getSelection(), '');
      assert.ok(term.calls.some(([call]) => call === 'clearSelection'));
    } finally { env.close(); }
  });

  for (const olderFirst of [false, true]) {
    await check(`only the latest font load applies when ${olderFirst ? 'older' : 'newer'} work completes first`, async () => {
      const env = environment();
      try {
        env.setFont('"Original Fixture", monospace');
        env.create(adapter);
        const term = terminals.at(-1);
        await env.finish();
        const older = env.requests.length;
        env.setFont('"Older Fixture", monospace');
        env.event();
        const newer = env.requests.length;
        env.setFont('"Newest Fixture", monospace');
        env.event();
        assert.equal(newer, older + 2);
        if (olderFirst) {
          await env.finish(older, newer);
          assert.equal(term.options.fontFamily, '"Original Fixture", monospace');
          await env.finish(newer);
        } else {
          await env.finish(newer);
          await env.finish(older, newer);
        }
        assert.equal(term.options.fontFamily, '"Newest Fixture", monospace');
        assert.ok(!term.calls.some((call) => call[0] === 'option' && call[2] === '"Older Fixture", monospace'));
      } finally { env.close(); }
    });
  }

  await check('disposal removes the font listener and pending loads cannot touch a dead or replacement instance', async () => {
    const env = environment();
    try {
      env.setFont('"Pending Fixture", monospace');
      const first = env.create(adapter);
      const oldTerm = terminals.at(-1);
      const pendingEnd = env.requests.length;
      assert.equal(env.listeners.size, 1);
      first.dispose();
      first.dispose();
      assert.equal(env.listeners.size, 0);
      const calls = oldTerm.calls.length;
      env.setFont('"Replacement Fixture", monospace');
      env.create(adapter);
      const replacement = terminals.at(-1);
      await env.finish(0, pendingEnd);
      assert.equal(oldTerm.calls.length, calls);
      assert.equal(replacement.options.fontFamily, '"Replacement Fixture", monospace');
      await env.finish(pendingEnd);
      const previousRequests = env.requests.length;
      env.event();
      assert.equal(env.requests.length, previousRequests + 2, 'only the replacement is subscribed');
      await env.finish(previousRequests);
    } finally { env.close(); }
  });

  await check('font failures keep the terminal usable and apply the fallback stack', async () => {
    const env = environment();
    try {
      env.setFont('"Failed Fixture", monospace');
      const view = env.create(adapter);
      const term = terminals.at(-1);
      await env.finish(0, env.requests.length, true);
      const requestStart = env.requests.length;
      env.setFont('"Failed Next Fixture", monospace');
      env.event();
      await env.finish(requestStart, env.requests.length, true);
      view.write('still usable');
      assert.equal(term.options.fontFamily, '"Failed Next Fixture", monospace');
      assert.equal(term.output, 'still usable');
      assert.ok(term.calls.some(([call]) => call === 'refresh'));
    } finally { env.close(); }
  });

  for (const mode of ['absent', 'throw']) {
    await check(`font loading API ${mode} still updates public font options and fits`, async () => {
      const env = environment(mode);
      try {
        env.setFont('"First Fixture", monospace');
        env.create(adapter);
        const term = terminals.at(-1);
        await settle();
        const before = term.calls.length;
        env.setFont('"Second Fixture", monospace');
        env.event();
        await settle();
        assert.equal(term.options.fontFamily, '"Second Fixture", monospace');
        assert.ok(term.calls.slice(before).some(([call]) => call === 'fit'));
        assert.ok(term.calls.slice(before).some(([call]) => call === 'refresh'));
      } finally { env.close(); }
    });
  }

  console.log(`\nTerminal font lifecycle: ${passed}/${passed + failed}`);
  process.exitCode = failed ? 1 : 0;
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  fs.rmSync(fixtureDir, { recursive: true, force: true });
});
