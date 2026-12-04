/* Independent presentation preferences; jsdom contracts, not font rendering proof. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const installFontWidths = require('./fixtures/font-widths.cjs');
const ROOT = path.resolve(__dirname, '..');
const dom = new JSDOM('', { url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
installFontWidths(w, {
  Consolas: { width: 37 },
  'Unknown Brand': { width: 38 },
  'Looks Mono': { width: char => char === 'i' ? 18 : 39 },
  'Two Cell Symbols': { width: 38, symbols: { '↚': 76, '∤': 76 } },
  'Variable Bold': { width: (char, font) => font.includes('700 ') ? 41 : 38 },
  'Variable Bold Italic': { width: (char, font) => font.includes('italic 700 ') ? 42 : 38 },
  'Wide Fallback': { width: 32 }
});
w.eval(bundle(path.join(ROOT, 'public/fonts.js')).code);
let checks = 0;
function check(label, run) { run(); console.log(`ok ${++checks} - ${label}`); }
function storage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { map, getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) };
}
try {
  check('new installations have three independent bundled defaults', () => {
    const store = storage();
    assert.equal(w.readFontPreference(store).value, w.DEFAULT_FONT_STACK);
    assert.equal(w.readCodeFontPreference(store).value, w.DEFAULT_CODE_FONT_STACK);
    assert.equal(w.readTerminalFontPreference(store).value, w.DEFAULT_TERMINAL_FONT_STACK);
    assert.equal(store.map.size, 0, 'reads must not persist implicit migration');
  });
  check('old v2 explicit system and custom UI preferences survive mono defaults', () => {
    for (const ui of ['', '"Consolas", "Microsoft YaHei", sans-serif']) {
      const store = storage({ [w.FONT_STORAGE_KEY]: ui, [w.LEGACY_FONT_STORAGE_KEY]: 'mono' });
      assert.equal(w.readFontPreference(store).value, ui || w.SYSTEM_FONT_STACK);
      assert.equal(w.readCodeFontPreference(store).value, w.DEFAULT_CODE_FONT_STACK);
      assert.equal(w.readTerminalFontPreference(store).value, w.DEFAULT_TERMINAL_FONT_STACK);
    }
  });
  check('each preference write and reset changes only its own storage key', () => {
    const store = storage();
    const code = w.writeCodeFontPreference('"Consolas"', store);
    const terminal = w.writeTerminalFontPreference('"Courier New"', store);
    w.writeFontPreference(w.SYSTEM_FONT_STACK, store);
    assert.equal(w.readCodeFontPreference(store).value, code);
    assert.equal(w.readTerminalFontPreference(store).value, terminal);
    w.writeCodeFontPreference('', store);
    assert.equal(w.readCodeFontPreference(store).value, w.DEFAULT_CODE_FONT_STACK);
    assert.equal(w.readTerminalFontPreference(store).value, terminal);
    assert.equal(w.readFontPreference(store).value, w.SYSTEM_FONT_STACK);
    w.writeTerminalFontPreference('', store);
    assert.equal(w.readTerminalFontPreference(store).value, w.DEFAULT_TERMINAL_FONT_STACK);
  });
  check('mono custom families retain CJK and a final monospace fallback', () => {
    for (const kind of ['code', 'terminal']) {
      const options = w.buildFontOptions(['Consolas'], '', kind);
      assert.equal(options[0].value, kind === 'code' ? w.DEFAULT_CODE_FONT_STACK : w.DEFAULT_TERMINAL_FONT_STACK);
      const selected = options.find(option => option.label === 'Consolas');
      assert.match(selected.value, /MiSans/);
      assert.match(selected.value, /monospace$/);
      assert.equal(w.normalizeFontValue(selected.value, kind), selected.value);
    }
  });
  check('font roles keep UI choices and admit only measured matching families in mono menus', () => {
    const installed = ['Consolas', 'Unknown Brand', 'Looks Mono', 'Two Cell Symbols', 'Variable Bold', 'Variable Bold Italic', 'Wide Fallback',
      'Unavailable Mono', 'Allo', 'MiSans', 'OpenMono', 'OpenMono Nerd'];
    const labels = kind => w.buildFontOptions(installed, '', kind).map(option => option.label);
    assert.ok(labels('ui').includes('Looks Mono'));
    for (const family of ['Allo + MiSans', 'OpenMono', 'OpenMono Nerd', 'MiSans', '跟随系统']) {
      assert.ok(labels('ui').includes(family), family);
    }
    assert.deepEqual(Array.from(labels('code')).sort(),
      ['Consolas', 'OpenMono', 'OpenMono Nerd', 'Two Cell Symbols', 'Unknown Brand', 'Variable Bold', 'Variable Bold Italic', 'Wide Fallback'].sort());
    assert.deepEqual(Array.from(labels('terminal')).sort(), ['Consolas', 'OpenMono Nerd', 'Unknown Brand'].sort());
  });
  check('a saved unsupported mono choice is restored but cannot be reselected', () => {
    const saved = w.systemStackForFamily('Looks Mono', 'terminal');
    const store = storage({ [w.TERMINAL_FONT_STORAGE_KEY]: saved });
    const active = w.readTerminalFontPreference(store).value;
    assert.equal(active, saved);
    assert.ok(!w.buildFontOptions(['Looks Mono'], active, 'terminal').some(option => option.value === active));
    assert.equal(store.map.get(w.TERMINAL_FONT_STORAGE_KEY), saved);
  });
  check('unavailable mono faces fall back to platform monospace before proportional CJK', () => {
    for (const stack of [w.DEFAULT_CODE_FONT_STACK, w.DEFAULT_TERMINAL_FONT_STACK,
      w.normalizeFontValue('"Unavailable Font"', 'code'), w.normalizeFontValue('"Unavailable Font"', 'terminal')]) {
      assert.ok(stack.indexOf('Consolas') > 0, 'a named platform monospace fallback is required');
      assert.ok(stack.indexOf('Consolas') < stack.indexOf('MiSans'), 'MiSans must not render fallback ASCII');
      assert.match(stack, /monospace$/);
    }
  });
  check('font application keeps role tokens isolated and terminal notifies live views', () => {
    const root = w.document.documentElement;
    w.applyFontPreference(w.SYSTEM_FONT_STACK);
    w.applyCodeFontPreference(w.DEFAULT_CODE_FONT_STACK);
    let changed = 0;
    const onChange = event => { changed++; assert.equal(event.detail.value, w.DEFAULT_TERMINAL_FONT_STACK); };
    w.document.addEventListener('pi-gui:terminal-font-change', onChange);
    w.applyTerminalFontPreference(w.DEFAULT_TERMINAL_FONT_STACK);
    assert.equal(changed, 1);
    assert.equal(root.style.getPropertyValue('--font-sans'), w.SYSTEM_FONT_STACK);
    assert.equal(root.style.getPropertyValue('--ui-font-mono'), w.DEFAULT_CODE_FONT_STACK);
    assert.equal(root.style.getPropertyValue('--font-mono'), w.DEFAULT_CODE_FONT_STACK);
    assert.equal(root.style.getPropertyValue('--font-terminal'), w.DEFAULT_TERMINAL_FONT_STACK);
    w.document.removeEventListener('pi-gui:terminal-font-change', onChange);
  });
  check('blocking initialization agrees with module normalization and restart restores all roles', () => {
    const init = fs.readFileSync(path.join(ROOT, 'public/theme-init.js'), 'utf8');
    const values = [null, '', '"Consolas"', '"Noto Mono", monospace', '\u0000Mono\u0007', 'X'.repeat(520)];
    for (const value of values) {
      const next = new JSDOM('', { url: 'http://fixture.invalid/', runScripts: 'outside-only' });
      try {
        for (const key of [w.CODE_FONT_STORAGE_KEY, w.TERMINAL_FONT_STORAGE_KEY]) if (value !== null) next.window.localStorage.setItem(key, value);
        next.window.eval(init);
        const store = next.window.localStorage;
        assert.equal(next.window.document.documentElement.style.getPropertyValue('--font-mono'), w.readCodeFontPreference(store).value);
        assert.equal(next.window.document.documentElement.style.getPropertyValue('--font-terminal'), w.readTerminalFontPreference(store).value);
      } finally { next.window.close(); }
    }
  });
  check('a failed role read does not block the other saved preference', () => {
    const store = storage({ [w.TERMINAL_FONT_STORAGE_KEY]: '"Consolas"' });
    const get = store.getItem;
    store.getItem = key => { if (key === w.CODE_FONT_STORAGE_KEY) throw new Error('denied'); return get(key); };
    assert.equal(w.readCodeFontPreference(store).value, w.DEFAULT_CODE_FONT_STACK);
    assert.match(w.readTerminalFontPreference(store).value, /Consolas/);
  });
  console.log(`\nOpenMono preferences: ${checks}/${checks} checks passed.`);
} finally { w.close(); }
