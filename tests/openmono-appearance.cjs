'use strict';
/* Actual Appearance rows and picker interactions. jsdom verifies ownership and
 * failure atomicity; it does not establish font rendering or layout. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const installFontWidths = require('./fixtures/font-widths.cjs');

const pub = path.resolve(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const code = bundle(path.join(pub, 'appearance.js')).code;
let checks = 0;

async function check(label, fn) {
  await fn();
  console.log(`ok ${++checks} - ${label}`);
}

function paint(window) {
  return new Promise((resolve) => window.setTimeout(resolve, 40));
}

function storage() {
  const map = new Map();
  const denied = new Set();
  return {
    map, denied,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) {
      if (denied.has(key)) throw new Error('fixture storage denied');
      map.set(key, String(value));
    },
    removeItem(key) { map.delete(key); },
  };
}

async function page({ initial = {}, deferredFonts = false } = {}) {
  const dom = new JSDOM(html, { url: 'http://appearance.fixture/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  installFontWidths(w, {
    Arial: { width: char => char === 'i' ? 16 : 38 },
    Consolas: { width: 37 },
    'Courier New': { width: 39 }
  });
  // Session-title/editor reads remain offline fixtures; the three font rows
  // still use the complete production Appearance module graph.
  w.fetch = async () => ({ ok: true, json: async () => ({ ok: true, settings: { autoEnabled: true } }) });
  w.eval(code);
  const store = storage();
  const roles = {
    ui: { row: 'appearance-font-row', key: w.FONT_STORAGE_KEY, token: '--font-sans', alias: '--ui-font-sans', default: w.DEFAULT_FONT_STACK, label: 'Allo + MiSans' },
    code: { row: 'appearance-code-font-row', key: w.CODE_FONT_STORAGE_KEY, token: '--font-mono', alias: '--ui-font-mono', default: w.DEFAULT_CODE_FONT_STACK, label: 'OpenMono' },
    terminal: { row: 'appearance-terminal-font-row', key: w.TERMINAL_FONT_STORAGE_KEY, token: '--font-terminal', alias: '--ui-font-terminal', default: w.DEFAULT_TERMINAL_FONT_STACK, label: 'OpenMono Nerd' },
  };
  for (const [kind, value] of Object.entries(initial)) store.setItem(roles[kind].key, value);
  let card;
  let close;
  let closed = false;
  const fontRequests = [];
  w.openAppearance({
    storage: store,
    fontLoader: () => deferredFonts
      ? new Promise((resolve) => fontRequests.push(resolve))
      : Promise.resolve({ status: 'ok', fonts: ['Arial', 'Consolas', 'Courier New', '微软雅黑'] }),
    present(build, dispose) {
      card = w.document.createElement('section');
      w.document.body.appendChild(card);
      close = () => {
        if (closed) return;
        closed = true;
        card.remove();
        dispose?.();
      };
      build(card, close);
    },
  });
  for (const role of Object.values(roles)) {
    role.element = card.querySelector(`.${role.row}`);
    role.trigger = role.element.querySelector('.settings-font-trigger');
    role.reset = role.element.querySelector('.appearance-font-control > button');
    role.trigger.getBoundingClientRect = () => ({ x: 100, y: 100, top: 100, bottom: 132, left: 100, right: 340, width: 240, height: 32, toJSON() {} });
  }
  const snapshot = () => Object.fromEntries(Object.entries(roles).map(([kind, role]) => [kind, {
    saved: store.getItem(role.key),
    token: w.document.documentElement.style.getPropertyValue(role.token),
    alias: w.document.documentElement.style.getPropertyValue(role.alias),
    label: role.trigger.textContent.trim(),
    resetDisabled: role.reset.disabled,
  }]));
  await paint(w);
  return {
    w, dom, store, roles, card, snapshot, fontRequests,
    async pick(kind, label) {
      roles[kind].trigger.click();
      await paint(w);
      const menus = [...w.document.querySelectorAll('.settings-font-menu-anchored')];
      const menu = menus.find((node) => node.id === roles[kind].trigger.getAttribute('aria-controls'));
      assert.ok(menu, `${kind}: picker must open`);
      const input = menu.querySelector('input');
      input.value = label;
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
      const option = [...menu.querySelectorAll('.settings-font-option')]
        .find((node) => node.querySelector('.settings-font-option-label')?.textContent.trim() === label);
      assert.ok(option, `${kind}: missing ${label}`);
      option.click();
      await paint(w);
      assert.equal(roles[kind].trigger.getAttribute('aria-expanded'), 'false');
    },
    close,
    destroy() { close(); w.close(); },
  };
}

(async () => {
  await check('Appearance exposes three independent default rows and reset states', async () => {
    const fixture = await page();
    try {
      assert.equal(fixture.card.querySelectorAll('.settings-font-picker').length, 3);
      assert.equal(fixture.card.querySelectorAll('select').length, 0);
      for (const role of Object.values(fixture.roles)) {
        assert.equal(role.trigger.textContent.trim(), role.label);
        assert.equal(role.reset.disabled, true);
        assert.equal(fixture.store.getItem(role.key), null, 'implicit defaults must not be persisted on open');
        assert.equal(fixture.w.document.documentElement.style.getPropertyValue(role.token), role.default);
        assert.equal(fixture.w.document.documentElement.style.getPropertyValue(role.alias), role.default);
      }
    } finally { fixture.destroy(); }
  });

  for (const kind of ['code', 'ui', 'terminal']) {
    await check(`${kind} picker clicks save and apply only that role, and its reset is independent`, async () => {
      const fixture = await page();
      try {
        let terminalEvents = 0;
        fixture.w.document.addEventListener('pi-gui:terminal-font-change', () => terminalEvents++);
        // Give both neighbours persisted, nondefault choices so an accidental
        // reset of them cannot hide behind implicit defaults.
        for (const neighbour of Object.keys(fixture.roles).filter((value) => value !== kind)) {
          await fixture.pick(neighbour, 'Courier New');
        }
        const before = fixture.snapshot();
        const previousEvents = terminalEvents;
        await fixture.pick(kind, 'Consolas');
        const selected = fixture.snapshot();
        const role = fixture.roles[kind];
        assert.match(selected[kind].saved, /Consolas/);
        assert.equal(selected[kind].saved, selected[kind].token);
        assert.equal(selected[kind].saved, selected[kind].alias);
        assert.equal(selected[kind].label, 'Consolas');
        assert.equal(selected[kind].resetDisabled, false);
        for (const neighbour of Object.keys(fixture.roles).filter((value) => value !== kind)) {
          assert.deepEqual(selected[neighbour], before[neighbour]);
        }
        assert.equal(terminalEvents - previousEvents, kind === 'terminal' ? 1 : 0);
        role.reset.click();
        await paint(fixture.w);
        const reset = fixture.snapshot();
        assert.equal(reset[kind].saved, role.default);
        assert.equal(reset[kind].token, role.default);
        assert.equal(reset[kind].alias, role.default);
        assert.equal(reset[kind].label, role.label);
        assert.equal(reset[kind].resetDisabled, true);
        for (const neighbour of Object.keys(fixture.roles).filter((value) => value !== kind)) {
          assert.deepEqual(reset[neighbour], selected[neighbour]);
        }
        assert.equal(terminalEvents - previousEvents, kind === 'terminal' ? 2 : 0);
      } finally { fixture.destroy(); }
    });
  }

  for (const kind of ['ui', 'code', 'terminal']) {
    await check(`${kind} denied selection and denied reset preserve saved values, labels and all role tokens`, async () => {
      const fixture = await page();
      try {
        for (const role of Object.keys(fixture.roles)) await fixture.pick(role, 'Courier New');
        const before = fixture.snapshot();
        let terminalEvents = 0;
        fixture.w.document.addEventListener('pi-gui:terminal-font-change', () => terminalEvents++);
        fixture.store.denied.add(fixture.roles[kind].key);
        // Exercise write rejection using a selectable candidate for this role.
        await fixture.pick(kind, kind === 'ui' ? 'Arial' : 'Consolas');
        assert.deepEqual(fixture.snapshot(), before);
        assert.ok(fixture.card.querySelector('.appearance-status').classList.contains('is-error'));
        assert.match(fixture.card.querySelector('.appearance-status').textContent, /字体未能保存/);
        fixture.roles[kind].reset.click();
        await paint(fixture.w);
        assert.deepEqual(fixture.snapshot(), before);
        assert.equal(terminalEvents, 0, 'denied writes must not notify terminal views');
        fixture.store.denied.delete(fixture.roles[kind].key);
      } finally { fixture.destroy(); }
    });
  }

  for (const [name, saved] of [['explicit system', ''], ['historical custom', '"Historical UI", "MiSans", sans-serif']]) {
    await check(`${name} UI preference survives opening Appearance and changing both mono roles`, async () => {
      const fixture = await page({ initial: { ui: saved } });
      try {
        const before = fixture.snapshot().ui;
        // Existing UI migration expands historical empty v2 to its explicit
        // system stack. Preserve that choice instead of asserting raw bytes.
        assert.equal(before.saved, saved || fixture.w.SYSTEM_FONT_STACK);
        assert.equal(before.token, saved || fixture.w.SYSTEM_FONT_STACK);
        assert.equal(before.alias, saved || fixture.w.SYSTEM_FONT_STACK);
        assert.equal(before.label, saved ? 'Historical UI' : '跟随系统');
        await fixture.pick('code', 'Consolas');
        await fixture.pick('terminal', 'Courier New');
        assert.deepEqual(fixture.snapshot().ui, before);
        fixture.roles.code.reset.click();
        fixture.roles.terminal.reset.click();
        await paint(fixture.w);
        assert.deepEqual(fixture.snapshot().ui, before);
      } finally { fixture.destroy(); }
    });
  }

  await check('legacy proportional terminal preference is retained but unavailable to mouse and keyboard selection', async () => {
    const fixture = await page({ initial: { terminal: 'Arial' } });
    try {
      const terminal = fixture.roles.terminal;
      const before = fixture.snapshot();
      assert.equal(before.terminal.label, 'Arial');
      assert.equal(before.terminal.saved, 'Arial');
      terminal.trigger.click();
      await paint(fixture.w);
      const menu = fixture.w.document.getElementById(terminal.trigger.getAttribute('aria-controls'));
      const input = menu.querySelector('input');
      input.value = 'Arial';
      input.dispatchEvent(new fixture.w.Event('input', { bubbles: true }));
      assert.equal(menu.querySelector('[role="option"]'), null);
      assert.equal(input.hasAttribute('aria-activedescendant'), false);
      input.dispatchEvent(new fixture.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      assert.deepEqual(fixture.snapshot(), before);
      terminal.reset.click();
      await paint(fixture.w);
      assert.equal(fixture.snapshot().terminal.saved, terminal.default);
    } finally { fixture.destroy(); }
  });

  await check('page disposal destroys all three open picker menus and ignores late font enumeration', async () => {
    const fixture = await page({ deferredFonts: true });
    try {
      assert.equal(fixture.fontRequests.length, 3);
      const labels = Object.values(fixture.roles).map((role) => role.trigger.textContent);
      for (const role of Object.values(fixture.roles)) role.trigger.click();
      assert.equal(fixture.w.document.querySelectorAll('.settings-font-menu-anchored').length, 3);
      fixture.close();
      assert.equal(fixture.w.document.querySelector('.pi-anchored-menu'), null);
      assert.equal(fixture.card.querySelectorAll('.settings-font-picker').length, 0);
      for (const role of Object.values(fixture.roles)) {
        assert.equal(role.trigger.hasAttribute('aria-controls'), false);
        assert.equal(role.trigger.hasAttribute('aria-expanded'), false);
      }
      for (const resolve of fixture.fontRequests) resolve({ status: 'ok', fonts: ['Late Fixture'] });
      await paint(fixture.w);
      assert.deepEqual(Object.values(fixture.roles).map((role) => role.trigger.textContent), labels);
      assert.equal(fixture.w.document.querySelector('.pi-anchored-menu'), null);
      assert.equal(fixture.store.map.size, 0);
    } finally { fixture.destroy(); }
  });

  console.log(`\nOpenMono Appearance interactions: ${checks}/${checks}`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
