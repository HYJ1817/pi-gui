'use strict';
/* Regression coverage for the remaining settings select/row migrations. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const pub = path.resolve(__dirname, '../public');
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(entry, { full = false } = {}) {
  const dom = new JSDOM(full ? fs.readFileSync(path.join(pub, 'index.html'), 'utf8') : '<!doctype html><body></body>', {
    url: 'http://fixture/', runScripts: 'outside-only',
  });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.fetch = async () => ({ ok: true, json: async () => ({ ok: true, providers: {}, keyStates: {} }) });
  w.eval(bundle(path.join(pub, entry)).code);
  return { dom, w, d: w.document };
}
function rect(node) { node.getBoundingClientRect = () => ({ left: 30, right: 250, top: 30, bottom: 64, width: 220, height: 34 }); }
function press(w, node, key, extra = {}) {
  const event = new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
  node.dispatchEvent(event); return event;
}
function menu(d, trigger) { return d.getElementById(trigger.getAttribute('aria-controls')); }
function choose(w, trigger, value) {
  rect(trigger); trigger.click();
  const option = [...menu(w.document, trigger).querySelectorAll('[role="option"]')].find(node => node.dataset.value === value);
  assert.ok(option, `choice ${value} exists`); option.click();
}

test('Browser Profile uses the shared picker and preserves current tab URL, catalog updates and disposal', async () => {
  const { dom, w, d } = fixture('browser-tabs-toolbar.js');
  const calls = [];
  const viewport = d.createElement('div'); viewport.id = 'fixtureBrowser';
  const ui = w.createBrowserTabsToolbar({ createTab: async id => { calls.push(['create', id]); return { ok: true, tabId: 'new' }; },
    navigate: async (url, id) => { calls.push(['navigate', url, id]); return { ok: true }; } }, viewport);
  d.body.append(ui.row, ui.profile, viewport);
  try {
    assert.equal(d.querySelectorAll('select').length, 0);
    const trigger = ui.profile.querySelector('button'); assert.ok(trigger);
    ui.setProfiles({ available: true, defaultProfileId: 'one', profiles: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] });
    ui.update({ activeTabId: 'old', tabs: [{ id: 'old', profileId: 'one', url: 'https://fixture.test/page', title: 'Fixture' }] });
    assert.equal(trigger.dataset.value, 'one');
    choose(w, trigger, 'two'); await tick(); await tick();
    assert.deepEqual(calls, [['create', 'two'], ['navigate', 'https://fixture.test/page', 'new']]);
    assert.equal(trigger.dataset.value, 'one', 'selection does not relabel a current tab before its owner changes it');
    ui.setProfiles({ available: false, profiles: [] }); assert.equal(trigger.disabled, true);
    ui.setProfiles({ available: true, defaultProfileId: 'one', profiles: [{ id: 'one', name: 'Renamed' }] });
    assert.match(trigger.textContent, /Renamed/);
    rect(trigger); trigger.click(); ui.dispose(); assert.equal(d.querySelector('.pi-anchored-menu'), null);
  } finally { ui.dispose(); dom.window.close(); }
});

test('fallback picker retains provider identities through catalog reorder, primary changes, empty options and reset', async () => {
  const { dom, w, d } = fixture('ui/fallback-settings.js');
  try {
    let primary = { providerId: 'a', modelId: 'primary' };
    const a = { providerId: 'a', modelId: 'primary', name: 'Primary' }, b = { providerId: 'b', modelId: 'x/y', name: 'Same' }, c = { providerId: 'c', modelId: 'x/y', name: 'Same' };
    w.S.models = [a, b, c];
    const editor = w.createFallbackSettings({ enabled: false, chain: [] }, () => primary); d.body.append(editor.element);
    assert.equal(d.querySelector('select'), null);
    const trigger = d.querySelector('.ds-picker-trigger'); assert.ok(trigger); rect(trigger);
    assert.match(trigger.textContent, /b/); assert.equal(editor.valid(), true);
    w.S.models = [a, c, b]; d.querySelector('[data-fallback-add]').click();
    assert.equal(editor.value().chain[0].providerId, 'b', 'the option identity is captured when the list is drawn');
    await tick(); d.querySelector('[data-fallback-add]').click();
    assert.equal(editor.value().chain[1].providerId, 'c'); assert.equal(trigger.disabled, true);
    primary = c; editor.refresh(); assert.equal(editor.valid(), false);
    editor.reset({ enabled: false, chain: [] }); assert.equal(editor.valid(), true); assert.equal(editor.value().chain.length, 0);
    editor.dispose(); assert.equal(editor.element.isConnected, false);
  } finally { dom.window.close(); }
});

test('project settings uses shared pickers and saves the selected model and thinking level unchanged', async () => {
  const { dom, w, d } = fixture('project-config.js', { full: true });
  const calls = [];
  const response = body => ({ ok: true, status: 200, json: async () => body });
  w.S.hasProject = true;
  w.S.cwd = 'C:/fixture/project';
  w.S.workspaceGeneration = 7;
  w.S.models = [
    { provider: 'p', id: 'saved', providerId: 'p', modelId: 'saved', name: 'Saved', input: ['text'] },
    { provider: 'q', id: 'new', providerId: 'q', modelId: 'new', name: 'New', input: ['text'] },
  ];
  w.fetch = async (input, options = {}) => {
    const call = { path: String(input), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null };
    calls.push(call);
    if (call.path !== '/api/project-config') throw Error(`Unexpected request: ${call.path}`);
    if (call.method === 'PUT') return response({ ok: true, config: call.body, warnings: [] });
    return response({
      ok: true, hasProject: true, cwd: w.S.cwd, revision: 'picker-fixture',
      config: { version: 2, model: { provider: 'p', id: 'saved' }, thinking: 'off',
        instructions: '', ignore: [], commands: [], fallback: { enabled: false, chain: [] } },
      defaults: {}, thinkingLevels: ['off', 'high'], env: {}, limits: { instructions: 32768 }, warnings: [],
    });
  };
  try {
    await w.openProjectSettings();
    await tick();
    assert.equal(d.querySelectorAll('#modalCard select').length, 0);
    const pickers = [...d.querySelectorAll('#modalCard .project-config-picker')];
    assert.equal(pickers.length, 2);
    const modelTrigger = pickers[0].querySelector('.ds-picker-trigger');
    const thinkingTrigger = pickers[1].querySelector('.ds-picker-trigger');
    assert.equal(modelTrigger.dataset.value, '1', 'the persisted model remains selected');
    assert.equal(thinkingTrigger.dataset.value, 'off', 'the persisted thinking level remains selected');
    choose(w, modelTrigger, '2');
    choose(w, thinkingTrigger, 'high');
    await tick();
    [...d.querySelectorAll('#modalCard button')].find(button => button.textContent === '保存').click();
    await tick();
    const saved = calls.find(call => call.method === 'PUT');
    assert.ok(saved, 'the project settings save reached the existing API');
    assert.equal(saved.body.expectedRevision, 'picker-fixture');
    assert.deepEqual(saved.body.model, { provider: 'q', id: 'new' });
    assert.equal(saved.body.thinking, 'high');

    await w.openProjectSettings();
    await tick();
    const reopenedModel = d.querySelector('#modalCard .project-config-picker .ds-picker-trigger');
    rect(reopenedModel);
    reopenedModel.click();
    assert.ok(d.querySelector('.pi-anchored-menu'), 'picker menu is open before modal closure');
    d.querySelector('#modalCard .modal-actions .btn:nth-child(2)').click();
    await tick();
    assert.equal(d.querySelector('.pi-anchored-menu'), null, 'closing the settings modal destroys portaled picker menus');
  } finally {
    dom.window.close();
  }
});

for (const [entry, factory, inputSelector] of [
  ['ui/font-picker.js', 'createFontPicker', '.settings-font-search-input'],
  ['ui/theme-picker.js', 'createThemePicker', '.settings-theme-search input'],
]) {
  test(`${factory}: Home/End, form Tab, IME and live refresh preserve the original search input`, async () => {
    const { dom, w, d } = fixture(entry);
    let resolveFonts;
    const picker = w[factory]({ value: 'dark', loadFonts: () => new Promise(resolve => { resolveFonts = resolve; }) });
    const after = d.createElement('button'); after.textContent = 'After';
    d.body.append(picker.element, after); rect(picker.trigger);
    try {
      press(w, picker.trigger, ' ');
      const input = d.querySelector(inputSelector); assert.ok(input); assert.equal(d.activeElement, input);
      press(w, input, 'End');
      let options = [...d.querySelectorAll('[role="option"]')];
      assert.equal(input.getAttribute('aria-activedescendant'), options.at(-1).id);
      press(w, input, 'Home'); options = [...d.querySelectorAll('[role="option"]')];
      assert.equal(input.getAttribute('aria-activedescendant'), options[0].id);
      const stateBefore = picker._state().query;
      input.dispatchEvent(new w.CompositionEvent('compositionstart', { bubbles: true }));
      input.value = '输入'; input.setSelectionRange(1, 1);
      input.dispatchEvent(new w.InputEvent('input', { data: '输入', isComposing: true, bubbles: true }));
      assert.equal(picker._state().query, stateBefore, 'unfinished composition is not used as the filter');
      if (resolveFonts) { resolveFonts({ status: 'ok', fonts: ['Fixture Sans'] }); await tick(); }
      if (entry === 'ui/font-picker.js') {
        assert.doesNotMatch(d.querySelector('.settings-font-list').textContent, /Fixture Sans/,
          'a live catalog refresh waits until composition ends');
      }
      assert.equal(d.querySelector(inputSelector), input); assert.equal(input.value, '输入');
      assert.equal(input.selectionStart, 1); assert.equal(d.activeElement, input);
      press(w, input, 'Escape', { isComposing: true }); assert.equal(picker.trigger.getAttribute('aria-expanded'), 'true');
      input.dispatchEvent(new w.CompositionEvent('compositionend', { data: '输入', bubbles: true }));
      assert.equal(picker._state().query, '输入');
      press(w, input, 'Tab'); assert.equal(d.activeElement, after, 'Tab advances from the field, not the portaled list');
      picker.trigger.click(); press(w, d.querySelector(inputSelector), 'Escape'); assert.equal(d.activeElement, picker.trigger);
    } finally { picker.destroy(); dom.window.close(); }
  });
}

test('an asynchronous rejected picker choice does not steal focus after the user moves to another field', async () => {
  const { dom, w, d } = fixture('ui/picker.js');
  let resolve;
  const picker = w.createPicker({ value: 'a', options: [{ value: 'a' }, { value: 'b' }], onSelect: () => new Promise(r => { resolve = r; }) });
  const other = d.createElement('input'); d.body.append(picker.element, other);
  try { choose(w, picker.trigger, 'b'); other.focus(); resolve(false); await tick(); assert.equal(d.activeElement, other); assert.equal(picker._state().value, 'a'); }
  finally { picker.destroy(); dom.window.close(); }
});

test('an async choice cannot overwrite a newer live option refresh', async () => {
  const { dom, w, d } = fixture('ui/picker.js');
  let resolve;
  const picker = w.createPicker({ value: 'a', options: [{ value: 'a' }, { value: 'b' }], onSelect: () => new Promise(r => { resolve = r; }) });
  d.body.append(picker.element);
  try {
    choose(w, picker.trigger, 'b');
    picker.setOptions([{ value: 'c' }, { value: 'd' }], { value: 'c' });
    resolve(true);
    await tick();
    assert.equal(picker._state().value, 'c');
    assert.equal(picker.trigger.disabled, false);
  } finally {
    picker.destroy();
    dom.window.close();
  }
});

test('Appearance and About ordinary settings rows opt into the shared flat form without dividers', async () => {
  for (const [entry, fn] of [['appearance.js', 'openAppearance'], ['about.js', 'openAboutSettings']]) {
    const { dom, w, d } = fixture(entry, { full: true });
    try {
      let card;
      w[fn]({ fontLoader: async () => ({ status: 'unavailable', fonts: [] }), present(build) { card = d.createElement('div'); d.body.append(card); build(card, () => {}); } });
      const rows = [...card.querySelectorAll('.ds-settings-row')]; assert.ok(rows.length >= 3);
      for (const row of rows) assert.ok(row.matches('.ds-settings-row-flat.ds-settings-row-flat-no-divider'), row.textContent);
      await tick();
    } finally { dom.window.close(); }
  }
});

test('all regular detail pages inherit the same width and responsive padding from their shared owner', () => {
  const css = fs.readFileSync(path.join(pub, 'styles.css'), 'utf8');
  const shared = css.match(/\.settings-detail > \.settings-detail-card\.modal-card\s*\{([^}]+)\}/)[1];
  assert.match(shared, /max-width:\s*var\(--settings-detail-content-max, 880px\)/);
  assert.doesNotMatch(css, /\.settings-detail > \.settings-detail-card\.(?:about|browser)-settings-card\s*\{[^}]*max-width/);
  assert.match(css, /@media\s*\(max-width:\s*900px\)\s*\{\s*\.settings-detail,[\s\S]*?padding-inline:\s*var\(--ui-space-4\)/);
  const shortcuts = fs.readFileSync(path.join(pub, 'ui/shortcut-help.js'), 'utf8');
  assert.match(shortcuts, /shortcut-row ds-settings-row ds-settings-row-flat ds-settings-row-flat-no-divider/);
  assert.match(shortcuts, /shortcut-context-row ds-settings-row ds-settings-row-flat ds-settings-row-flat-no-divider/);
});
