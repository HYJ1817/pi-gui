'use strict';
/* Local surface preferences: no network, Pi, desktop writes or real user data. */
const strict = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const pub = path.resolve(__dirname, '../public');
let groups = 0;
let assertions = 0;
const assert = new Proxy(strict, { get(target, key) {
  return typeof target[key] === 'function' ? (...args) => { assertions++; return target[key](...args); } : target[key];
} });
function check(name, run) { run(); console.log(`ok ${++groups} - ${name}`); }
function plain(value) { return JSON.parse(JSON.stringify(value)); }
function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values, writes: [], failRead: false, failWrite: false,
    getItem(key) { if (this.failRead) throw new Error('fixture read denied'); return values.get(key) ?? null; },
    setItem(key, value) { if (this.failWrite) throw new Error('fixture write denied'); this.writes.push([key, String(value)]); values.set(key, String(value)); }
  };
}
function load(entry = 'surface-preferences.js', setup, html = '<!doctype html><html><body></body></html>') {
  const dom = new JSDOM(html, { url: 'http://fixture/', runScripts: 'outside-only', pretendToBeVisual: true });
  setup?.(dom.window);
  dom.window.eval(bundle(path.join(pub, entry)).code);
  return dom;
}
function fixture(initial = {}) {
  const dom = load();
  const w = dom.window;
  const store = storage(initial);
  const root = w.document.documentElement;
  const controller = w.createSurfacePreferences({ storage: store, root, eventTarget: w });
  return { dom, w, store, root, controller };
}
function storageEvent(w, key, area = null, newValue = '40') {
  // Custom injected stores are not browser Storage objects, so construct the
  // event shape without asking jsdom to coerce the fixture into a native store.
  const event = new w.Event('storage');
  Object.defineProperties(event, { key: { value: key }, storageArea: { value: area }, newValue: { value: newValue } });
  w.dispatchEvent(event);
}

(async () => {
  const normal = load();
  const n = normal.window;
  const key = n.SURFACE_OPACITY_KEY;
  check('contract: local key, default 80, range 40–100, integer step', () => {
    assert.equal(typeof key, 'string');
    assert.ok(key.length > 0);
    assert.deepEqual([n.SURFACE_OPACITY_DEFAULT, n.SURFACE_OPACITY_MIN, n.SURFACE_OPACITY_MAX, n.SURFACE_OPACITY_STEP], [80, 40, 100, 1]);
  });
  check('valid numeric values round then clamp', () => {
    for (const [input, expected] of [[40, 40], [60, 60], [80, 80], [100, 100], [60.49, 60], [60.5, 61], [-1, 40], [900, 100], [' 61 ', 61], ['42.5', 43], ['-10', 40], ['100.1', 100]]) {
      assert.equal(n.normalizeSurfaceOpacity(input), expected, String(input));
    }
  });
  check('invalid storage data cannot become zero, NaN, hex or exponent preferences', () => {
    for (const input of [null, undefined, true, false, {}, [], '', ' ', 'nope', 'NaN', 'Infinity', '0x50', '8e1', '80%', '+60', '.6', '60.', NaN, Infinity, -Infinity]) {
      assert.equal(n.normalizeSurfaceOpacity(input), 80, String(input));
    }
  });
  check('reads do not write, missing and corrupt values fall back to 80', () => {
    const store = storage();
    assert.equal(n.readSurfaceOpacity(store), 80);
    store.values.set(key, 'bad');
    assert.equal(n.readSurfaceOpacity(store), 80);
    store.values.set(key, '60');
    assert.equal(n.readSurfaceOpacity(store), 60);
    assert.equal(store.writes.length, 0);
  });
  check('getItem failure, absent storage and throwing localStorage getter safely default', () => {
    const store = storage(); store.failRead = true;
    assert.equal(n.readSurfaceOpacity(store), 80);
    assert.equal(n.readSurfaceOpacity(null), 80);
    Object.defineProperty(n, 'localStorage', { configurable: true, get() { throw new Error('fixture unavailable'); } });
    assert.equal(n.readSurfaceOpacity(), 80);
    const c = n.createSurfacePreferences();
    assert.deepEqual(plain(c.snapshot()), { opacity: 80, persisted: false });
    c.dispose();
  });
  check('apply changes only background token and full-opacity filter selector state', () => {
    const root = n.document.documentElement;
    root.style.color = 'red';
    assert.equal(n.applySurfaceOpacity('61.5'), 62);
    assert.equal(root.style.getPropertyValue('--ds-glass-opacity'), '62%');
    assert.equal(root.dataset.surfaceOpacity, '62');
    assert.equal(root.style.opacity, '');
    assert.equal(root.style.color, 'red');
    assert.equal(n.applySurfaceOpacity(100, null), 100);
  });
  normal.window.close();

  {
    const f = fixture({ [key]: '60' });
    const { w, store, controller: c, root } = f;
    check('initialization restores saved opacity without a persistence write', () => {
      assert.deepEqual(plain(c.snapshot()), { opacity: 60, persisted: true });
      assert.equal(root.dataset.surfaceOpacity, '60');
      assert.equal(store.writes.length, 0);
    });
    const snapshots = [];
    const stop = c.subscribe(value => snapshots.push(value));
    check('subscribe immediately returns a detached snapshot', () => {
      assert.equal(snapshots.length, 1);
      snapshots[0].opacity = 90;
      assert.equal(c.snapshot().opacity, 60);
    });
    check('commit persists before painting, not a deferred change event', () => {
      const write = store.setItem;
      store.setItem = function (name, value) {
        assert.equal(root.dataset.surfaceOpacity, '60');
        return write.call(this, name, value);
      };
      assert.deepEqual(plain(c.setOpacity('71.5')), { ok: true, opacity: 72, persisted: true });
      store.setItem = write;
      assert.deepEqual(store.writes.at(-1), [key, '72']);
      assert.equal(root.style.getPropertyValue('--ds-glass-opacity'), '72%');
      assert.equal(snapshots.at(-1).opacity, 72);
    });
    check('write rejection accurately reports failure and retains committed appearance', () => {
      store.failWrite = true;
      assert.deepEqual(plain(c.setOpacity(40)), { ok: false, opacity: 72, persisted: false });
      assert.equal(root.dataset.surfaceOpacity, '72');
      assert.equal(store.values.get(key), '72');
      assert.equal(snapshots.at(-1).persisted, false);
    });
    check('reset recovers after a storage failure and persists 80', () => {
      store.failWrite = false;
      assert.deepEqual(plain(c.reset()), { ok: true, opacity: 80, persisted: true });
      assert.equal(root.dataset.surfaceOpacity, '80');
      assert.equal(store.values.get(key), '80');
    });
    check('cross-window storage event reads newest data, not stale newValue', () => {
      store.values.set(key, '99');
      storageEvent(w, key, store, '41');
      assert.equal(c.snapshot().opacity, 99);
      assert.equal(root.dataset.surfaceOpacity, '99');
    });
    check('unrelated keys and storage areas do not change the surface', () => {
      store.values.set(key, '40');
      storageEvent(w, 'other', store);
      storageEvent(w, key, storage());
      assert.equal(c.snapshot().opacity, 99);
    });
    check('storage clear and malformed remote values restore documented default', () => {
      store.values.delete(key);
      storageEvent(w, null, store);
      assert.equal(c.snapshot().opacity, 80);
      store.values.set(key, '{}');
      storageEvent(w, key, store);
      assert.equal(c.snapshot().opacity, 80);
      store.failRead = true;
      storageEvent(w, key, store);
      assert.equal(c.snapshot().persisted, false);
      assert.equal(root.dataset.surfaceOpacity, '80');
      store.failRead = false;
    });
    check('unsubscribe and dispose prevent future callbacks, writes and storage changes', () => {
      stop();
      const notifications = snapshots.length;
      c.setOpacity(60);
      assert.equal(snapshots.length, notifications);
      c.dispose(); c.dispose();
      const writes = store.writes.length;
      assert.equal(c.setOpacity(40).ok, false);
      assert.equal(store.writes.length, writes);
      store.values.set(key, '41');
      storageEvent(w, key, store);
      assert.equal(root.dataset.surfaceOpacity, '60');
      let called = false; c.subscribe(() => { called = true; });
      assert.equal(called, false);
    });
    check('recreated controller restores the persisted preference', () => {
      const reopened = w.createSurfacePreferences({ storage: store, root, eventTarget: w });
      assert.equal(reopened.snapshot().opacity, 41);
      assert.equal(root.dataset.surfaceOpacity, '41');
      reopened.dispose();
    });
    f.dom.window.close();
  }
  {
    const f = load(); const w = f.window;
    check('application initialization is idempotent and shares Appearance owner', () => {
      w.localStorage.setItem(key, '60');
      const first = w.initSurfacePreferences();
      assert.equal(w.initSurfacePreferences(), first);
      assert.equal(w.surfacePreferences(), first);
      assert.equal(first.snapshot().opacity, 60);
      assert.equal(first.setOpacity(100).ok, true);
      assert.equal(w.localStorage.getItem(key), '100');
      first.dispose();
    });
    f.window.close();
  }
  {
    const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
    let requests = 0;
    const f = load('appearance.js', w => {
      w.fetch = async () => { requests++; throw new Error('fixture offline'); };
    }, html);
    const w = f.window;
    const store = storage({ [key]: '60' });
    let card; let close;
    function open() {
      w.openAppearance({ storage: store, fontLoader: async () => ({ status: 'ok', fonts: ['Arial'] }), present(build, dispose) {
        card = w.document.createElement('section'); w.document.body.append(card);
        let closed = false;
        close = () => { if (!closed) { closed = true; dispose(); card.remove(); } };
        build(card, close);
      } });
    }
    open();
    // Only existing session-title/editor initialization may query a fixture API.
    await new Promise(resolve => w.setTimeout(resolve, 0));
    const networkBefore = requests;
    let slider = card.querySelector('.appearance-surface-row input[type="range"]');
    let reset = card.querySelector('.appearance-surface-row button[aria-label*="80%"]');
    check('Appearance uses shared row/slider with accessible 40–100 step 1 control', () => {
      assert.ok(card.querySelector('.appearance-body.ds-settings-card'));
      assert.deepEqual([slider.min, slider.max, slider.step, slider.value], ['40', '100', '1', '60']);
      assert.equal(slider.getAttribute('aria-label'), '毛玻璃不透明度');
      assert.equal(slider.getAttribute('aria-valuetext'), '60%');
      assert.equal(card.querySelector('.appearance-surface-row .ds-slider-val').textContent, '60%');
      assert.equal(reset.disabled, false);
    });
    check('Appearance input applies and saves immediately; reset saves 80 without server calls', () => {
      slider.value = '40'; slider.dispatchEvent(new w.Event('input', { bubbles: true }));
      assert.equal(store.values.get(key), '40');
      assert.equal(w.document.documentElement.dataset.surfaceOpacity, '40');
      assert.equal(slider.getAttribute('aria-valuetext'), '40%');
      reset.click();
      assert.equal(slider.value, '80');
      assert.equal(store.values.get(key), '80');
      assert.equal(reset.disabled, true);
      assert.equal(requests, networkBefore);
    });
    check('Appearance storage failure rolls the slider/value back and shows truthful error', () => {
      store.failWrite = true;
      slider.value = '41'; slider.dispatchEvent(new w.Event('input', { bubbles: true }));
      assert.equal(slider.value, '80');
      assert.equal(w.document.documentElement.dataset.surfaceOpacity, '80');
      assert.equal(card.querySelector('.appearance-surface-row .ds-slider-val').textContent, '80%');
      const status = card.querySelector('.appearance-status');
      assert.equal(status.hidden, false);
      assert.ok(status.classList.contains('is-error'));
      assert.match(status.textContent, /未能保存.*恢复/);
      assert.equal(store.values.get(key), '80');
    });
    check('closing Appearance removes handlers; reopen restores last saved value', () => {
      store.failWrite = false;
      close();
      const writes = store.writes.length;
      slider.value = '99'; slider.dispatchEvent(new w.Event('input')); reset.click();
      assert.equal(store.writes.length, writes);
      open();
      slider = card.querySelector('.appearance-surface-row input');
      reset = card.querySelector('.appearance-surface-row button[aria-label*="80%"]');
      assert.equal(slider.value, '80');
      store.values.set(key, '61'); storageEvent(w, key, store);
      assert.equal(slider.value, '61');
      assert.equal(slider.getAttribute('aria-valuetext'), '61%');
      close();
    });
    f.window.close();
  }
  console.log(`surface-preferences: ${groups}/${groups} groups, ${assertions} assertions passed (no layout claims).`);
})().catch(error => { console.error(error); process.exitCode = 1; });
