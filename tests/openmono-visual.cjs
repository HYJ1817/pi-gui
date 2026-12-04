/* Opt-in, offline font evidence. Production modules/CSS in an isolated fixture,
 * not full desktop-app or real PTY acceptance. All writable data is in TEMP.
 * Canonical --check-driver starts no browser/server and reads no user data. */
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2), has = flag => argv.includes(flag);
const option = flag => { const at = argv.indexOf(flag); return at >= 0 ? argv[at + 1] : null; };
const PUB = path.resolve(ROOT, option('--public-root') || 'public');
const json = JSON.stringify, sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const MATRIX = [1320, 700].flatMap(width => ['dark', 'light'].flatMap(theme => [1, 1.5].map(dpr => ({
  width, height: width === 1320 ? 820 : 600, theme, dpr,
}))));
const ICONS = '\ue0b0\uf120\uf121\uf07b';
const SOURCE = 'const answer = 42; // English \u4e2d\u6587\nconst compare = (value) => value === 42; // -> \u4e2d\u6587\nconsole.log("Hello \u4f60\u597d", answer);\n';
const DIFF = 'diff --git a/font-fixture.js b/font-fixture.js\n--- a/font-fixture.js\n+++ b/font-fixture.js\n@@ -1 +1 @@\n-const value = "before 之前";\n+const value = "after 之后";';

function ensureTempWorld(value) {
  const target = path.resolve(value), temp = path.resolve(os.tmpdir());
  const inside = (base, file) => { const rel = path.relative(base, file); return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
  if (!inside(temp, target) || target === ROOT || target.startsWith(ROOT + path.sep)) throw Error('fixture_world_must_be_inside_temp');
  if (!inside(fs.realpathSync(temp), fs.realpathSync(target))) throw Error('fixture_world_resolves_outside_temp');
  return target;
}
function successfulExit(code, report) {
  return code === 0 && report?.executionComplete !== false && report?.summary?.failed === 0 && report.summary.passed > 0;
}
function fontHit(fonts, family) {
  const pattern = family === 'OpenMono' ? /^OpenMono(?!.*Nerd)/i : family === 'OpenMono Nerd' ? /^OpenMono.*Nerd/i : new RegExp('^' + family, 'i');
  return Array.isArray(fonts) && fonts.some(font => font.isCustomFont === true && font.glyphCount > 0
    && (pattern.test(font.familyName || '') || pattern.test(font.postScriptName || '')));
}
function twoCellAligned(state) {
  return state?.cursorX === 6 && state?.cells?.map(cell => cell.width).join(',') === '1,2,0,2,0,1'
    && state.cells.map(cell => cell.codepoint).join(',') === '65,20013,0,25991,0,66'
    && Number.isFinite(state.cursorErrorPx) && state.cursorErrorPx <= 1.1;
}
function stableTerminal(before, after) {
  return before.identity === after.identity && before.digest === after.digest && before.cursorX === after.cursorX
    && (before.baseY || 0) + before.cursorY === (after.baseY || 0) + after.cursorY && before.viewportY === after.viewportY && before.selectionLength === after.selectionLength;
}
function canvasSummary(samples) {
  return { measurements: samples.filter(item => item.operation === 'measureText').length,
    draws: samples.filter(item => item.operation === 'fillText' || item.operation === 'strokeText').length,
    fonts: [...new Set(samples.map(item => item.font))],
    nerdMeasured: samples.some(item => item.operation === 'measureText' && /OpenMono.*Nerd/i.test(item.font)) };
}
function monospaceFallback(fonts, geometry) {
  return Array.isArray(fonts) && fonts.some(font => font.glyphCount > 0 && !font.isCustomFont)
    && !fonts.some(font => font.glyphCount > 0 && /MiSans|OpenMono/i.test(font.familyName || ''))
    && Number.isFinite(geometry?.i) && geometry.i > 0 && Number.isFinite(geometry?.w)
    && Math.abs(geometry.i - geometry.w) <= .1;
}

// Runs only in loopback Chromium. Observe the real adapter and Terminal;
// test instrumentation does not replace rendering, font lookup or buffer state.
async function rendererFixture(fixture) {
  const fonts = await import('/fonts.js'), theme = await import('/theme.js');
  const { md } = await import('/markdown.js'), { diffHtml } = await import('/diff.js');
  const { mount: mountText } = await import('/file-preview/text.js');
  const { openAppearance } = await import('/appearance.js'), { openLogs } = await import('/logs.js');
  const { Terminal } = await import('/vendor/xterm/xterm.mjs');
  const { createXtermTerminal } = await import('/terminal-xterm.js');
  const terminals = [], adapters = [], canvas = [];
  let sequence = 0, cleanup = [], disposePage = null;
  const originalOpen = Terminal.prototype.open;
  Terminal.prototype.open = function (...args) { terminals.push(this); this.__fixtureIdentity = ++sequence; return originalOpen.apply(this, args); };
  for (const Context of [globalThis.CanvasRenderingContext2D, globalThis.OffscreenCanvasRenderingContext2D].filter(Boolean)) for (const operation of ['measureText', 'fillText', 'strokeText']) {
    const original = Context.prototype[operation];
    Context.prototype[operation] = function (text, ...args) {
      if (canvas.length < 20000) canvas.push({ operation, font: this.font,
        glyphCount: Array.from(String(text)).length, hasCjk: /[\u3400-\u9fff]/u.test(String(text)),
        hasNerd: Array.from(String(text)).some(char => { const cp = char.codePointAt(0); return cp >= 0xe000 && cp <= 0xf8ff; }) });
      return original.call(this, text, ...args);
    };
  }
  const stage = document.querySelector('#fixtureStage');
  const node = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text) el.textContent = text; return el; };
  const present = (build, dispose) => { const card = node('div', 'settings-detail-card'); stage.append(card); disposePage = dispose; build(card, () => {}); };
  function clear() { disposePage?.(); disposePage = null; for (const fn of cleanup) fn(); cleanup = []; stage.replaceChildren(); }
  function splitProbe(root, kind) {
    if (!root) throw Error('missing_production_probe_' + kind);
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), parts = [];
    let text; while ((text = walk.nextNode())) parts.push(text);
    let ascii = false, cjk = false;
    for (const part of parts) {
      const fragment = document.createDocumentFragment();
      for (const piece of part.data.match(/[\x20-\x7e]+|[\u3400-\u9fff]+|[^\x20-\x7e\u3400-\u9fff]+/gu) || []) {
        const span = node('span', '', piece);
        if (!ascii && /^[\x20-\x7e]+$/u.test(piece) && /[A-Za-z]/u.test(piece)) { span.dataset.probe = kind + '-ascii'; ascii = true; }
        if (!cjk && /^[\u3400-\u9fff]+$/u.test(piece)) { span.dataset.probe = kind + '-cjk'; cjk = true; }
        fragment.append(span);
      }
      part.replaceWith(fragment);
    }
    return { ascii, cjk };
  }
  const markdownBlock = 'const text = "Block code \u4e2d\u6587";\nconst compare = (value) => value === 42; // ->\nconsole.log(text, 123);';
  const write = (adapter, text) => new Promise(resolve => adapter.write(text, resolve));
  async function openSurface(name) {
    clear();
    if (name === 'settings') {
      openAppearance({ present, fontLoader: async () => ({ status: 'unavailable', fonts: [] }) });
    } else if (name === 'code') {
      const message = node('article', 'msg assistant'), body = node('div', 'msg-body assistant-text');
      body.innerHTML = md('English prose \u4e2d\u6587\u6b63\u6587 0123456789 with `inline_ascii_123`\u3002\n\n```js\n' + markdownBlock + '\n```');
      message.append(body); stage.append(message);
      splitProbe(body.querySelector('p'), 'prose'); splitProbe(body.querySelector('p code'), 'inline'); splitProbe(body.querySelector('pre code'), 'block');
      const files = node('section', 'files-surface'), toolbar = node('div', 'files-preview-head'), host = node('div', 'files-preview-content');
      files.append(toolbar, host); stage.append(files);
      const controller = new AbortController();
      const result = await mountText({ host, toolbar, request: { path: 'font-fixture.js' }, meta: { name: 'font-fixture.js' }, state: {},
        resources: { signal: controller.signal, isCurrent: () => true, own: fn => cleanup.push(fn) },
        access: { bytes: async () => new TextEncoder().encode(fixture.source) }, error: () => { throw Error('production_source_renderer_failed'); } });
      cleanup.push(() => { controller.abort(); result.dispose(); });
    } else if (name === 'diff') {
      const host = node('section', 'changes'); host.innerHTML = diffHtml(fixture.diff); stage.append(host);
      splitProbe(host.querySelector('.d-add'), 'diff');
      // The session-change path has no exported leaf renderer. This exact owner
      // class fixture proves CSS/font hits, not the session-change panel flow.
      const pathRow = node('div', 'session-change-path', 'src/font-fixture-中文.js'); stage.append(pathRow); splitProbe(pathRow, 'changes');
      openLogs({ present, initialTab: 'logs' });
      await new Promise(resolve => setTimeout(resolve, 100));
      splitProbe(stage.querySelector('.ui5-log-event'), 'log');
      splitProbe(stage.querySelector('.ui5-log-detail-json'), 'log-detail');
    } else if (name === 'terminal') {
      for (let i = 0; i < 2; i++) {
        const surface = node('section', 'terminal-surface'), host = node('div', 'term-host'); surface.append(host); stage.append(surface);
        const adapter = createXtermTerminal(host); adapters.push(adapter); cleanup.push(() => adapter.dispose());
        await write(adapter, '\x1b[?1049h\x1b[?1049lOpenMono terminal \x1b[31m0123456789\x1b[0m\r\nChinese \u4e2d\u6587 / Nerd ' + fixture.icons + ' \x1b[1mBoldANSI\x1b[22m \x1b[3mItalicANSI\x1b[23m\r\nA\u4e2d\u6587B');
      }
      terminals[terminals.length - 2].focus();
    } else throw Error('unknown_fixture_surface');
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (name === 'code') splitProbe(stage.querySelector('.fp-text-source'), 'source');
  }
  function state(term) {
    const buffer = term.buffer.active, lines = [];
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i), text = line?.translateToString(true) || '';
      if (line?.isWrapped && lines.length) lines[lines.length - 1] += text; else lines.push(text);
    }
    while (lines.length && !lines.at(-1)) lines.pop();
    let digest = 2166136261;
    for (const char of lines.join('\n')) digest = Math.imul(digest ^ char.codePointAt(0), 16777619) >>> 0;
    return { identity: term.__fixtureIdentity, digest: digest.toString(16), cursorX: buffer.cursorX, cursorY: buffer.cursorY,
      viewportY: buffer.viewportY, baseY: buffer.baseY, selectionLength: term.getSelection().length,
      selectionPosition: term.getSelectionPosition() || null, cols: term.cols, rows: term.rows, fontFamily: term.options.fontFamily,
      cellWidth: term._core._renderService.dimensions.css.cell.width,
      renderedFamily: getComputedStyle(term.element.querySelector('.xterm-rows')).fontFamily };
  }
  function terminalEvidence() {
    return terminals.slice(-2).map(term => {
      const buffer = term.buffer.active, line = buffer.getLine(buffer.baseY + buffer.cursorY);
      const cells = Array.from({ length: 6 }, (_, index) => { const cell = line.getCell(index); return { width: cell.getWidth(), codepoint: cell.getChars().codePointAt(0) || 0 }; });
      const cursor = term.element.querySelector('.xterm-cursor'), screen = term.element.querySelector('.xterm-screen').getBoundingClientRect();
      const cellWidth = term._core._renderService.dimensions.css.cell.width;
      const actualX = cursor ? cursor.getBoundingClientRect().left - screen.left : NaN;
      return { ...state(term), cells, rendererKind: term.element.querySelector('.xterm-rows') ? 'dom' : 'other',
        cellWidth, cursorErrorPx: Math.abs(actualX - buffer.cursorX * cellWidth), cursorRendered: Boolean(cursor),
        actualCursorX: actualX, expectedCursorX: buffer.cursorX * cellWidth };
    });
  }
  async function updateTerminals() {
    const active = terminals.slice(-2), alternate = 'Consolas, "MiSans", monospace';
    for (const [index, term] of active.entries()) {
      await write(adapters[adapters.length - 2 + index], '\r\n' + Array.from({ length: 70 }, (_, n) => 'fixture row ' + n).join('\r\n'));
      term.scrollToLine(2); term.select(0, 3, 7);
    }
    const before = active.map(state), measuredBefore = canvas.length;
    active[1].element.parentElement.hidden = true;
    fonts.writeTerminalFontPreference(alternate); fonts.applyTerminalFontPreference(alternate);
    await document.fonts.ready; await new Promise(resolve => setTimeout(resolve, 120));
    const alternateState = active.map(state);
    fonts.writeTerminalFontPreference(fonts.DEFAULT_TERMINAL_FONT_STACK); fonts.applyTerminalFontPreference(fonts.DEFAULT_TERMINAL_FONT_STACK);
    await document.fonts.ready; await new Promise(resolve => setTimeout(resolve, 120));
    const hiddenUpdated = active[1].options.fontFamily === fonts.DEFAULT_TERMINAL_FONT_STACK;
    active[1].element.parentElement.hidden = false;
    adapters.at(-1).fit(); active[1].refresh(0, active[1].rows - 1);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { before, alternate: alternateState, after: active.map(state), hiddenUpdated, newMeasurements: canvas.slice(measuredBefore) };
  }
  function preferences() {
    return { ui: fonts.readFontPreference().value, code: fonts.readCodeFontPreference().value,
      terminal: fonts.readTerminalFontPreference().value, scale: fonts.readFontScale(),
      applied: ['--font-sans', '--font-mono', '--ui-font-mono', '--font-terminal'].map(name => ({ name,
        value: getComputedStyle(document.documentElement).getPropertyValue(name).trim() })) };
  }
  const selectionEvidence = () => {
    const text = selector => { const range = document.createRange(); range.selectNodeContents(document.querySelector(selector)); return range.toString(); };
    const source = [...document.querySelectorAll('.fp-text-source')].map(el => { const range = document.createRange(); range.selectNodeContents(el); return range.toString(); }).join('\n');
    return { markdown: text('.assistant-text pre code') === markdownBlock, source: source === fixture.source, inline: text('.assistant-text p code') === 'inline_ascii_123', operatorsPresent: /=>/.test(source) && /===/.test(source) && /->/.test(source) };
  };
  window.__openmono = { fonts, theme, openSurface, terminalEvidence, updateTerminals, preferences, selectionEvidence, canvas,
    reset: () => { fonts.writeFontPreference(''); fonts.applyFontPreference(''); fonts.writeCodeFontPreference(''); fonts.applyCodeFontPreference('');
      fonts.writeTerminalFontPreference(''); fonts.applyTerminalFontPreference(''); },
    defaults: { ui: fonts.DEFAULT_FONT_STACK, code: fonts.DEFAULT_CODE_FONT_STACK, terminal: fonts.DEFAULT_TERMINAL_FONT_STACK } };
  document.documentElement.dataset.fixtureReady = 'true';
}

function fixtureHtml() {
  const index = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const styles = [...index.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)].map(match => match[0]).join('\n');
  const skeleton = index.match(/<body[^>]*>([\s\S]*)<\/body>/i)[1].replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>OpenMono offline production-module fixture</title><script src="/theme-init.js"></script>' + styles
    + '<link rel="stylesheet" href="/file-preview/preview.css">'
    + '<style>body{display:block!important;overflow:auto!important;margin:0}.fixture-stage{box-sizing:border-box;padding:20px;width:100%;min-height:100vh}.fixture-stage>.settings-detail-card{margin:0 auto;max-width:1000px}.fixture-stage>.msg{margin:0 0 16px;max-width:100%}.fixture-stage>.files-surface{height:190px;display:flex;flex-direction:column}.fixture-stage .files-preview-content{display:flex;min-height:0;flex:1}.fixture-stage>.changes{max-width:100%;margin-bottom:16px}.fixture-stage>.terminal-surface{display:block;position:relative;height:250px;margin-bottom:16px;padding:12px;background:var(--ds-bg-inset)}.fixture-stage .term-host{height:100%;width:100%}.fixture-stage .ui5-logs-list{max-height:260px;overflow:auto}</style>'
    + '<body><div hidden inert aria-hidden="true">' + skeleton + '</div><main id="fixtureStage" class="fixture-stage"></main><script type="module" src="/__openmono_fixture.mjs"></script></body></html>';
}
const logEntry = { timestamp: '2026-01-01T00:00:00.000Z', level: 'ERROR', source: 'renderer', event: 'font_fixture_event',
  code: 'fixture_only', details: { count: 42, note: 'English 中文' } };
async function serve(world) {
  const fixtureScript = `(${rendererFixture.toString()})(${json({ source: SOURCE, diff: DIFF, icons: ICONS })}).catch(error=>{window.__openmonoFixtureError={name:error.name,message:error.message,stack:error.stack};document.documentElement.dataset.fixtureError='true';});`;
  const requests = { unexpectedApi: 0, writeApi: 0, missingAssets: 0, blockedFontRequests: 0 };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET') { requests.writeApi++; res.writeHead(405); res.end(); return; }
      const body = url.pathname === '/api/session-titles/settings' ? { ok: true, settings: { autoEnabled: true }, capability: { supported: false } }
        : url.pathname === '/api/logs/status' ? { ok: true, enabled: false, files: [], recentErrors: [], retentionDays: 7, maxTotalMB: 20, mode: 'normal' }
        : url.pathname === '/api/logs/entries' ? { ok: true, entries: [logEntry], more: false, nextCursor: null }
        : null;
      if (!body) requests.unexpectedApi++;
      res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(json(body || { ok: false, code: 'fixture_route_unavailable' })); return;
    }
    if (has('--font-failure-probe') && url.pathname.startsWith('/fonts/openmono/')) { requests.blockedFontRequests++; res.writeHead(404); res.end(); return; }
    if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(fixtureHtml()); return; }
    if (url.pathname === '/__openmono_fixture.mjs') { res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }); res.end(fixtureScript); return; }
    const file = path.resolve(PUB, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(PUB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { requests.missingAssets++; res.writeHead(404); res.end(); return; }
    const type = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); fs.createReadStream(file).pipe(res);
  });
  const portFile = path.join(world, 'fixture-port.json');
  const port = has('--restart-check') ? JSON.parse(fs.readFileSync(portFile, 'utf8')).port : 0;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  fs.writeFileSync(portFile, json({port:server.address().port}));
  return { server, requests, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function checkDriver() {
  let count = 0;
  const check = async (label, fn) => { await fn(); console.log(`ok ${++count} - ${label}`); };
  await check('TEMP root and repository paths are refused before writes', () => { assert.throws(() => ensureTempWorld(os.tmpdir())); assert.throws(() => ensureTempWorld(ROOT)); });
  await check('an owned TEMP world is accepted', () => { const world = fs.mkdtempSync(path.join(os.tmpdir(), 'openmono-driver-')); try { assert.equal(ensureTempWorld(world), world); } finally { fs.rmdirSync(world); } });
  await check('matrix covers wide/narrow dark/light at DPR 1/1.5', () => { assert.equal(MATRIX.length, 8); for (const width of [700, 1320]) for (const theme of ['dark', 'light']) for (const dpr of [1, 1.5]) assert.ok(MATRIX.some(cfg => cfg.width === width && cfg.theme === theme && cfg.dpr === dpr)); });
  await check('platform font proof refuses declarations and zero glyphs', () => { for (const value of [null, [], [{ familyName: 'OpenMono', isCustomFont: false, glyphCount: 1 }], [{ familyName: 'OpenMono', isCustomFont: true, glyphCount: 0 }]]) assert.equal(fontHit(value, 'OpenMono'), false); });
  await check('code proof refuses Nerd-only hits and accepts custom OpenMono', () => { assert.equal(fontHit([{ familyName: 'OpenMono Nerd', isCustomFont: true, glyphCount: 4 }], 'OpenMono'), false); assert.ok(fontHit([{ familyName: 'OpenMono', isCustomFont: true, glyphCount: 4 }], 'OpenMono')); assert.ok(fontHit([{ familyName: 'OpenMono Nerd', isCustomFont: true, glyphCount: 4 }], 'OpenMono Nerd')); });
  const good = { cursorX: 6, cells: [65, 20013, 0, 25991, 0, 66].map((codepoint, i) => ({ codepoint, width: [1, 2, 0, 2, 0, 1][i] })), cursorErrorPx: 0.25 };
  await check('CJK alignment accepts two cells per ideograph and measured cursor', () => assert.equal(twoCellAligned(good), true));
  await check('one-cell CJK, wrong cursor and absent geometry fail', () => {
    assert.equal(twoCellAligned({ ...good, cells: good.cells.map((cell, i) => ({ ...cell, width: i === 1 ? 1 : cell.width })) }), false);
    for (const cursorErrorPx of [NaN, null, 2]) assert.equal(twoCellAligned({ ...good, cursorErrorPx }), false);
    assert.equal(twoCellAligned({ ...good, cursorX: 5 }), false);
  });
  const stable = { identity: 1, digest: 'fixture', cursorX: 7, cursorY: 2, viewportY: 3, selectionLength: 4 };
  await check('terminal update rejects recreation, content/cursor/scroll/selection loss', () => {
    assert.equal(stableTerminal(stable, { ...stable }), true);
    for (const key of Object.keys(stable)) assert.equal(stableTerminal(stable, { ...stable, [key]: 'changed' }), false, key);
  });
  await check('canvas evidence does not mistake options for measurements', () => {
    assert.equal(canvasSummary([]).nerdMeasured, false);
    assert.equal(canvasSummary([{ operation: 'fillText', font: '12px OpenMono Nerd' }]).nerdMeasured, false);
    assert.equal(canvasSummary([{ operation: 'measureText', font: '12px OpenMono Nerd' }]).nerdMeasured, true);
  });
  await check('zero draws remain zero rather than fabricating canvas render proof', () => {
    assert.deepEqual(canvasSummary([{ operation: 'measureText', font: '12px OpenMono Nerd' }]), { measurements: 1, draws: 0, fonts: ['12px OpenMono Nerd'], nerdMeasured: true });
  });
  await check('blocked-font proof requires actual system glyphs and equal nonzero i/W advances', () => {
    const system = [{ familyName: 'Consolas', isCustomFont: false, glyphCount: 4 }];
    assert.equal(monospaceFallback(system, { i: 30, w: 30 }), true);
    for (const geometry of [{ i: 12, w: 48 }, { i: 0, w: 0 }, {}, { i: 30, w: NaN }]) assert.equal(monospaceFallback(system, geometry), false);
    assert.equal(monospaceFallback([{ familyName: 'MiSans', isCustomFont: true, glyphCount: 4 }], { i: 30, w: 30 }), false);
    assert.equal(monospaceFallback([], { i: 30, w: 30 }), false);
  });
  await check('production stylesheet order is reused without app backend', () => {
    const html = fixtureHtml(); assert.ok(html.indexOf('/tokens.css') < html.indexOf('/styles.css'));
    assert.match(html, /theme-init\.js/); assert.match(html, /file-preview\/preview\.css/);
    assert.doesNotMatch(html, /src="\/(?:app|main)\.js"/);
  });
  await check('renderer fixture parses without browser/import/network execution', () => { new Function('return (' + rendererFixture.toString() + ');'); });
  await check('production Markdown, source, diff, settings, logs and terminal owners', () => {
    const code = rendererFixture.toString();
    for (const owner of ['/markdown.js', '/diff.js', '/file-preview/text.js', '/appearance.js', '/terminal-xterm.js', '/logs.js']) assert.ok(code.includes(owner));
  });
  await check('fixture covers CJK, ASCII and Nerd codepoints without real paths', () => {
    assert.match(SOURCE, /中文/); assert.match(SOURCE, /42/); assert.equal(Array.from(ICONS).length, 4);
    assert.doesNotMatch(SOURCE + DIFF, /C:\\|Users|auth\.json/);
  });
  await check('zero process exit cannot turn failed or absent reports into a pass', () => {
    for (const report of [null, {}, {summary:{passed:10,failed:1}}, {executionComplete:false,summary:{passed:10,failed:0}}]) assert.equal(successfulExit(0,report),false);
    assert.equal(successfulExit(1,{summary:{passed:10,failed:0}}),false); assert.equal(successfulExit(0,{executionComplete:true,summary:{passed:10,failed:0}}),true);
  });
  await check('code selection fixture includes non-ligature operator sequences', () => {for (const op of ['=>','===','->']) assert.ok(SOURCE.includes(op));});
  console.log(`OpenMono visual driver: ${count}/${count} checks passed (driver only; no visual/font-hit proof).`);
}

async function until(test, label, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await test()) return; await sleep(60); }
  throw Error('timeout_' + label);
}
async function platformFonts(page, selector) {
  const { root } = await page.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) return [];
  const result = await page.send('CSS.getPlatformFontsForNode', { nodeId });
  return result.fonts.map(font => ({ familyName: font.familyName, postScriptName: font.postScriptName,
    isCustomFont: font.isCustomFont, glyphCount: font.glyphCount }));
}
async function run(page, world, host, engine) {
  if (has('--restart-check')) return verifyProcessRestart(page, world, host);
  if (has('--font-failure-probe')) return observeFontFailure(page, world, host, engine);
  const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
  const report = { schema: 1, engine, platform: process.platform, versions: process.versions,
    source: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
    diffSha256: sha256(execFileSync('git', ['diff', '--no-ext-diff', '--binary', 'HEAD'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })),
    driverSha256: sha256(fs.readFileSync(__filename)), publicRoot: PUB === path.join(ROOT, 'public') ? 'source-public' : 'explicit-public-root',
    publicInputs: ['fonts.js', 'terminal-xterm.js', 'appearance.js', 'tokens.css', 'theme-init.js'].map(file => ({ file, sha256: sha256(fs.readFileSync(path.join(PUB, file))) })),
    fixture: 'production CSS and modules; synthetic content; no app backend, real PTY, Pi or user data',
    dpi: engine === 'electron' ? 'Electron per-process --force-device-scale-factor; OS display settings and webContents zoom unchanged' : 'Chromium deviceScaleFactor 1/1.5 emulation; OS DPI unchanged',
    scopeLimits: ['Renderer fixture, not full production application launch', 'Session-change path uses production CSS class; complete panel interaction not covered',
      'xterm 6 DOM renderer: glyph fonts via CDP; canvas counts observed without claiming nonexistent canvas drawing',
      'OS display setting, hardware DPI and real PTY behavior not covered'], checks: [], captures: [], failures: [], fontHits: [] };
  function check(ok, label, detail) { report.checks.push({ label, passed: Boolean(ok), detail }); if (!ok) report.failures.push(label); }
  const evaluate = page.evaluate;
  async function boot(cfg, reset = false) {
    await page.configure(cfg); await page.navigate(host.baseUrl);
    await page.wait(`document.documentElement.dataset.fixtureReady==='true'||document.documentElement.dataset.fixtureError==='true'`, 'fixture_boot');
    if (await evaluate(`document.documentElement.dataset.fixtureError==='true'`)) {
      const error = await evaluate('window.__openmonoFixtureError'); throw Error('renderer_fixture_boot_failed: ' + error.stack);
    }
    await evaluate(`(async()=>{const f=window.__openmono;await f.theme.setThemePreference(${json(cfg.theme)});if(${reset})f.reset();})()`);
    await page.send('DOM.enable'); await page.send('CSS.enable');
  }
  async function hit(kind, family, cfg) {
    const selector = `[data-probe="${kind}"]`, fonts = await platformFonts(page, selector);
    const style = await evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e)return null;const c=getComputedStyle(e);return{family:c.fontFamily,size:c.fontSize,weight:c.fontWeight,lineHeight:c.lineHeight};})()`);
    report.fontHits.push({ kind, expected: family, configuration: cfg, style, fonts });
    check(fontHit(fonts, family), `${cfg.width}/${cfg.theme}/${cfg.dpr}: ${kind} actual ${family} glyphs`, fonts);
  }
  async function capture(surface, cfg) {
    const id = `${engine}-${cfg.width}-${cfg.theme}-dpr${cfg.dpr}-${surface}`, file = path.join(world, id + '.png');
    const metrics = await evaluate(`({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,overflow:document.documentElement.scrollWidth>innerWidth+1})`);
    check(metrics.width === cfg.width && metrics.height === cfg.height && Math.abs(metrics.dpr - cfg.dpr) < .01, id + ': measured viewport and DPR', metrics);
    check(!metrics.overflow, id + ': no viewport horizontal overflow', metrics);
    await page.screenshot(file); report.captures.push({ id, file: path.basename(file), metrics });
  }
  try {
    const matrix = MATRIX.filter(cfg => (!process.versions.electron || cfg.dpr === Number(option('--native-dpr') || 1)) && (!has('--quick') || cfg.width === 1320));
    for (const cfg of matrix) {
      await boot(cfg, true);
      for (const surface of ['settings', 'code', 'diff', 'terminal']) {
        await evaluate(`window.__openmono.openSurface(${json(surface)})`);
        if (surface === 'settings') {
          const rows = await evaluate(`['.appearance-font-row','.appearance-code-font-row','.appearance-terminal-font-row'].map(s=>Boolean(document.querySelector(s+' .settings-font-trigger')))`);
          check(rows.every(Boolean), `${cfg.width}/${cfg.theme}/${cfg.dpr}: three independent production pickers`, rows);
        } else if (surface === 'code') {
          await hit('prose-ascii', 'Allo', cfg); await hit('prose-cjk', 'MiSans', cfg);
          for (const kind of ['inline', 'block', 'source']) await hit(kind + '-ascii', 'OpenMono', cfg);
          for (const kind of ['block', 'source']) await hit(kind + '-cjk', 'MiSans', cfg);
          const selected = await evaluate('window.__openmono.selectionEvidence()');
          check(Object.values(selected).every(Boolean), `${cfg.width}/${cfg.theme}/${cfg.dpr}: production selection preserves operators and Chinese`, selected);
        } else if (surface === 'diff') {
          for (const kind of ['diff', 'changes', 'log', 'log-detail']) await hit(kind + '-ascii', 'OpenMono', cfg);
          await hit('diff-cjk', 'MiSans', cfg);
        } else {
          await evaluate(`(()=>{const rows=document.querySelectorAll('.xterm-rows');for(const [index,row]of [...rows].entries()){const spans=[...row.querySelectorAll('span')];const ascii=spans.find(s=>s.textContent.includes('OpenMono'));const cjk=spans.find(s=>s.textContent.includes('中'));const icon=spans.find(s=>/[\ue000-\uf8ff]/u.test(s.textContent));const bold=spans.find(s=>s.textContent.includes('BoldANSI'));const italic=spans.find(s=>s.textContent.includes('ItalicANSI'));if(bold)bold.dataset.probe='terminal-'+index+'-bold';if(italic)italic.dataset.probe='terminal-'+index+'-italic';if(ascii)ascii.dataset.probe='terminal-'+index+'-ascii';if(cjk)cjk.dataset.probe='terminal-'+index+'-cjk';if(icon)icon.dataset.probe='terminal-'+index+'-icon';}})()`);
          for (let i = 0; i < 2; i++) { await hit(`terminal-${i}-ascii`, 'OpenMono Nerd', cfg); await hit(`terminal-${i}-icon`, 'OpenMono Nerd', cfg); await hit(`terminal-${i}-cjk`, 'MiSans', cfg);
            for (const style of ['bold', 'italic']) {
              const styleFonts = await platformFonts(page, `[data-probe="terminal-${i}-${style}"]`);
              check(styleFonts.some(font => font.isCustomFont && font.glyphCount > 0 && font.postScriptName === 'OpenMonoNerd-' + (style === 'bold' ? 'Bold' : 'Italic')), `${cfg.width}/${cfg.theme}/${cfg.dpr}: terminal ${i} real Nerd ${style} face`, styleFonts);
            }
          }
          const state = await evaluate(`window.__openmono.terminalEvidence()`);
          for (const [i, entry] of state.entries()) check(twoCellAligned(entry), `${cfg.width}/${cfg.theme}/${cfg.dpr}: terminal ${i} CJK cells/cursor`, entry);
          const canvas = canvasSummary(await evaluate('window.__openmono.canvas'));
          check(canvas.nerdMeasured, `${cfg.width}/${cfg.theme}/${cfg.dpr}: xterm actually measures Nerd family`, canvas);
        }
        await capture(surface, cfg);
      }
      const change = await evaluate('window.__openmono.updateTerminals()');
      check(change.hiddenUpdated, `${cfg.width}/${cfg.theme}/${cfg.dpr}: hidden terminal updates font preference`, { hiddenUpdated: change.hiddenUpdated });
      for (let i = 0; i < 2; i++) {
        check(stableTerminal(change.before[i], change.alternate[i]) && stableTerminal(change.before[i], change.after[i]), `${cfg.width}/${cfg.theme}/${cfg.dpr}: live font update preserves terminal ${i}`, change);
        check(change.alternate[i].fontFamily !== change.before[i].fontFamily && /OpenMono.*Nerd/i.test(change.after[i].fontFamily), `${cfg.width}/${cfg.theme}/${cfg.dpr}: both live terminal font options update`, change.after[i]);
      }
    }
    await preferenceChecks();
    check(host.requests.writeApi === 0, 'fixture performed no API writes', host.requests);
    report.executionComplete = true;
    if (page.diagnostics) report.desktop = page.diagnostics();
    if (process.versions.electron) report.electronExecutable = { sha256:sha256(fs.readFileSync(process.execPath)), version:process.versions.electron, distribution:process.env.ELECTRON_OVERRIDE_DIST_PATH?'explicit-offline-copy':'resolved-installed-dist' };
  } catch (error) {
    report.executionComplete = false;
    check(false, 'requested rendering matrix completed', { errorType: error.name });
    throw error;
  } finally {
    report.summary = { passed: report.checks.filter(item => item.passed).length, failed: report.failures.length, screenshots: report.captures.length };
    fs.writeFileSync(path.join(world, 'report.json'), json(report, null, 2) + '\n');
    console.log(json({ evidence: world, ...report.summary }));
  }
  if (report.failures.length) throw Error('font_acceptance_failed_' + report.failures.length);

  async function preferenceChecks() {
    const cfg = MATRIX[0]; await boot(cfg, true); await evaluate(`window.__openmono.openSurface('settings')`);
    const before = await evaluate('window.__openmono.preferences()');
    await page.click('.appearance-code-font-row .settings-font-trigger');
    await page.wait(`!!document.querySelector('.settings-font-option')`, 'code_font_menu');
    await evaluate(`(()=>{const label=[...document.querySelectorAll('.settings-font-option-label')].find(e=>e.textContent==='OpenMono Nerd');if(!label)throw Error('missing_compatible_code_option');label.closest('.settings-font-option').click();})()`);
    const codeChanged = await evaluate('window.__openmono.preferences()');
    check(codeChanged.code !== before.code && codeChanged.ui === before.ui && codeChanged.terminal === before.terminal, 'code picker changes only code preference', { before, after: codeChanged });
    await evaluate(`(()=>{const x=window.__openmono,f=x.fonts;f.writeFontPreference(f.LEGACY_SANS_STACK);f.applyFontPreference(f.LEGACY_SANS_STACK);f.writeTerminalFontPreference('Consolas, "MiSans", monospace');f.applyTerminalFontPreference('Consolas, "MiSans", monospace');f.writeFontScale(120);f.applyFontScale(120);})()`);
    const custom = await evaluate('window.__openmono.preferences()');
    check(custom.code === codeChanged.code && custom.ui !== before.ui && custom.terminal !== before.terminal && custom.scale === 120, 'UI/code/terminal/scale preferences remain independent', custom);
    await page.navigate(host.baseUrl); await page.wait(`document.documentElement.dataset.fixtureReady==='true'`, 'reload');
    const reloaded = await evaluate('window.__openmono.preferences()');
    check(json(reloaded) === json(custom), 'production theme-init reapplies independent values on reload', reloaded);
    await page.restart(); await page.navigate(host.baseUrl); await page.wait(`document.documentElement.dataset.fixtureReady==='true'`, 'browser_restart');
    const restarted = await evaluate('window.__openmono.preferences()');
    check(json(restarted) === json(custom), 'independent preferences survive new Chromium renderer/window', restarted);
    await evaluate(`window.__openmono.openSurface('settings')`);
    for (const [role, row, label] of [['code', '.appearance-code-font-row', '编程字体'], ['terminal', '.appearance-terminal-font-row', '终端字体'], ['ui', '.appearance-font-row', '界面字体']]) {
      const old = await evaluate('window.__openmono.preferences()');
      await page.click(`${row} button[aria-label="恢复${label}默认值"]`);
      const next = await evaluate('window.__openmono.preferences()');
      const defaultValue = await evaluate(`window.__openmono.defaults.${role}`);
      check(next[role] === defaultValue && ['ui', 'code', 'terminal'].filter(key => key !== role).every(key => old[key] === next[key]), `${role} reset button affects only its own preference`, next);
    }
    const reset = await evaluate('({preferences:window.__openmono.preferences(),defaults:window.__openmono.defaults})');
    check(['ui', 'code', 'terminal'].every(key => reset.preferences[key] === reset.defaults[key]), 'separate reset restores bundled defaults', reset);
    check(reset.preferences.scale === 120, 'font reset preserves independent font scale', reset.preferences);
    if (process.versions.electron) {
      await evaluate(`(()=>{const f=window.__openmono.fonts;f.writeFontPreference(${json(custom.ui)});f.applyFontPreference(${json(custom.ui)});f.writeCodeFontPreference(${json(custom.code)});f.applyCodeFontPreference(${json(custom.code)});f.writeTerminalFontPreference(${json(custom.terminal)});f.applyTerminalFontPreference(${json(custom.terminal)});})()`);
      await page.flushStorage();
      fs.writeFileSync(path.join(world, 'restart-expected.json'), json(custom));
    }
  }
}

async function observeFontFailure(page, world, host, engine) {
  await page.configure(MATRIX[0]); await page.navigate(host.baseUrl);
  await page.wait(`document.documentElement.dataset.fixtureReady==='true'`, 'font_failure_fixture');
  await page.send('DOM.enable'); await page.send('CSS.enable');
  const measure = selector => page.evaluate(`(()=>{const e=document.querySelector(${json(selector)}),c=new OffscreenCanvas(100,100).getContext('2d'),s=getComputedStyle(e);c.font=s.fontSize+' '+s.fontFamily;return{family:s.fontFamily,fontSize:s.fontSize,i:c.measureText('iiii').width,w:c.measureText('WWWW').width,spanWidth:e.getBoundingClientRect().width,spanCharacters:e.textContent.length};})()`);
  await page.evaluate(`window.__openmono.openSurface('code')`);
  const codeFonts = await platformFonts(page, '[data-probe="block-ascii"]');
  const codeGeometry = await measure('[data-probe="block-ascii"]');
  await page.screenshot(path.join(world, 'font-failure-code.png'));
  await page.evaluate(`window.__openmono.openSurface('terminal')`);
  await page.evaluate(`(()=>{const e=[...document.querySelectorAll('.xterm-rows span')].find(e=>e.textContent.includes('OpenMono'));e.dataset.probe='fallback-ascii';})()`);
  const asciiFonts = await platformFonts(page,'[data-probe="fallback-ascii"]');
  const geometry = { ...await measure('[data-probe="fallback-ascii"]'), cjk: await page.evaluate('window.__openmono.terminalEvidence()') };
  const file=path.join(world,'font-failure-terminal.png');await page.screenshot(file);
  const checks = [
    { label: 'bundled OpenMono requests were actually refused', passed: host.requests.blockedFontRequests >= 2 },
    { label: 'code fallback renders system monospace ASCII', passed: monospaceFallback(codeFonts, codeGeometry) },
    { label: 'terminal fallback renders system monospace ASCII', passed: monospaceFallback(asciiFonts, geometry) },
    { label: 'terminal fallback retains CJK two-cell cursor alignment', passed: geometry.cjk.length === 2 && geometry.cjk.every(twoCellAligned) },
    { label: 'font-failure fixture performed no API writes', passed: host.requests.writeApi === 0 },
  ];
  const report={engine,scope:'blocked official OpenMono font responses; production code and terminal modules in offline synthetic fixture',codeFonts,codeGeometry,asciiFonts,geometry,requests:host.requests,screenshots:['font-failure-code.png',path.basename(file)],checks,summary:{passed:checks.filter(c=>c.passed).length,failed:checks.filter(c=>!c.passed).length}};
  fs.writeFileSync(path.join(world,'font-failure-report.json'),json(report,null,2)+'\n');
  console.log(json({evidence:world,probe:'blocked-openmono-fonts',...report.summary,codeFonts,asciiFonts,codeGeometry,geometry}));
  if (report.summary.failed) throw Error('blocked_font_fallback_failed_' + report.summary.failed);
}

async function verifyProcessRestart(page, world, host) {
  const file = path.join(world, 'report.json'), report = JSON.parse(fs.readFileSync(file, 'utf8'));
  const expected = JSON.parse(fs.readFileSync(path.join(world, 'restart-expected.json'), 'utf8'));
  try {
    await page.navigate(host.baseUrl); await page.wait(`document.documentElement.dataset.fixtureReady==='true'`, 'process_restart');
    const actual = await page.evaluate('window.__openmono.preferences()');
    const passed = json(expected) === json(actual);
    report.checks.push({label:'independent font preferences survive a complete Electron process restart',passed,detail:{expected,actual}});
    if (!passed) report.failures.push('complete Electron process restart preferences');
    await page.evaluate('window.__openmono.reset()'); await page.flushStorage();
  } catch (error) { report.failures.push('complete Electron process restart completed'); throw error; }
  finally {
    report.summary = {passed:report.checks.filter(item=>item.passed).length,failed:report.failures.length,screenshots:report.captures.length};
    fs.writeFileSync(file,json(report,null,2)+'\n'); console.log(json({evidence:world,restart:'complete-process',...report.summary}));
  }
  if (report.failures.length) throw Error('process_restart_acceptance_failed');
}

async function electronPage(world, host) {
  const { app, BrowserWindow } = require('electron');
  const stage = value => fs.writeFileSync(path.join(world, 'electron-stage.json'), json({stage:value,at:Date.now()}));
  stage('before-ready');
  app.setPath('userData', path.join(world, 'userData'));
  app.on('window-all-closed', () => {});
  await app.whenReady(); stage('ready');
  let win, current = MATRIX[0], networkBlocked = 0;
  async function create() {
    stage('before-window');
    win = new BrowserWindow({ width: 1320, height: 820, useContentSize: true, show: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.url.startsWith(host.baseUrl + '/') || ['about:', 'data:', 'devtools:'].some(scheme => details.url.startsWith(scheme));
      if (!allowed) networkBlocked++;
      callback({ cancel: !allowed });
    });
    stage('window-created'); win.webContents.debugger.attach('1.3'); stage('debugger-attached');
  }
  await create();
  const evaluate = expression => win.webContents.executeJavaScript(expression);
  const send = (method, params = {}) => win.webContents.debugger.sendCommand(method, params);
  const configure = async cfg => {
    stage('before-configure'); current = cfg; win.setContentSize(cfg.width, cfg.height); win.webContents.setZoomFactor(1);
    stage('configured');
  };
  return { evaluate, send, configure, navigate: async url => { stage('before-navigate'); await win.loadURL(url); stage('navigated'); },
    wait: (expression, label) => until(() => evaluate(expression).catch(() => false), label),
    screenshot: async file => { const image = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(file, Buffer.from(image.data, 'base64')); },
    click: async selector => {
      const point = await evaluate(`(()=>{const e=document.querySelector(${json(selector)});if(!e)throw Error('missing_click_target');e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
    },
    restart: async () => { const session = win.webContents.session; await session.flushStorageData(); win.destroy(); await create(); await configure(current); },
    flushStorage: () => win.webContents.session.flushStorageData(),
    close: async () => { win.destroy(); }, diagnostics: () => ({ networkBlocked, sandbox: 'normal', electronWindowVisible: true }) };
}

async function chromiumPage(world, host) {
  const { launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
  const profile = path.join(world, 'chromium-profile'); fs.mkdirSync(profile, { recursive: true });
  let browser = await launchChromium({ world, profile, baseUrl: host.baseUrl, env: { ...process.env } }), current = MATRIX[0];
  return { evaluate: expression => browser.evaluate(expression), send: (method, params) => browser.cdp.send(method, params),
    navigate: async url => { await browser.cdp.send('Page.navigate', { url }); },
    wait: (expression, label) => until(() => browser.evaluate(expression).catch(() => false), label),
    configure: async cfg => { current = cfg; await browser.cdp.send('Emulation.setDeviceMetricsOverride', { width: cfg.width, height: cfg.height, deviceScaleFactor: cfg.dpr, mobile: false }); },
    screenshot: file => browser.screenshot(file), click: selector => browser.click(selector),
    restart: async () => { await browser.close(); browser = await launchChromium({ world, profile, baseUrl: host.baseUrl, env: { ...process.env } });
      await browser.cdp.send('Emulation.setDeviceMetricsOverride', { width: current.width, height: current.height, deviceScaleFactor: current.dpr, mobile: false }); },
    close: () => browser.close() };
}
async function main() {
  const world = ensureTempWorld(process.env.OPENMONO_WORLD || fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-openmono-')));
  if (!has('--chromium') && !process.versions.electron) {
    const env = {};
    for (const key of ['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP','ELECTRON_OVERRIDE_DIST_PATH']) if (process.env[key]) env[key] = process.env[key];
    Object.assign(env, { OPENMONO_WORLD: world, HOME: path.join(world,'home'), USERPROFILE: path.join(world,'home'), APPDATA: path.join(world,'home/AppData/Roaming'), LOCALAPPDATA: path.join(world,'home/AppData/Local') });
    const scales = option('--native-dpr') ? [Number(option('--native-dpr'))] : has('--quick') ? [1] : [1, 1.5];
    for (const scale of scales) {
      const childWorld = path.join(world, 'dpr-' + scale); fs.mkdirSync(childWorld, {recursive:true});
      const childArgs = [...argv]; if (!option('--native-dpr')) childArgs.push('--native-dpr', String(scale));
      const child = spawn(require('electron'), [__filename, ...childArgs], { cwd: childWorld, env: {...env, OPENMONO_WORLD:childWorld}, stdio: 'inherit', windowsHide: true });
      const code = await new Promise(resolve => { child.once('error', () => resolve(1)); child.once('exit', (code, signal) => { console.log(json({electronExit:code,signal,evidence:childWorld})); resolve(code ?? 1); }); });
      const reportFile = path.join(childWorld, 'report.json');
      if (!successfulExit(code, fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile,'utf8')) : null)) { process.exitCode = 1; return; }
      if (!has('--restart-check')) {
        const restart = spawn(require('electron'), [__filename, ...childArgs, '--restart-check'], {cwd:childWorld,env:{...env,OPENMONO_WORLD:childWorld},stdio:'inherit',windowsHide:true});
        const restartCode = await new Promise(resolve=>{restart.once('error',()=>resolve(1));restart.once('exit',code=>resolve(code??1));});
        if (!successfulExit(restartCode,JSON.parse(fs.readFileSync(reportFile,'utf8')))) { process.exitCode=1; return; }
      }
    }
    return;
  }
  if (process.versions.electron) { const { app } = require('electron'); app.commandLine.appendSwitch('force-device-scale-factor', String(Number(option('--native-dpr') || 1))); app.setPath('userData', path.join(world, 'userData')); app.on('window-all-closed', () => {}); }
  const host = await serve(world); let page;
  try {
    page = process.versions.electron ? await electronPage(world, host) : await chromiumPage(world, host);
    await run(page, world, host, process.versions.electron ? 'electron' : 'chromium');
  } finally {
    await page?.close(); await new Promise(resolve => host.server.close(resolve));
  }
}
(has('--check-driver') ? checkDriver() : main()).then(() => { if (process.versions.electron) require('electron').app.exit(process.exitCode || 0); }).catch(error => { console.error(error.stack); process.exitCode = 1; if (process.versions.electron) require('electron').app.exit(1); });
