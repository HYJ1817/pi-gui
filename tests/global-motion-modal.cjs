'use strict';
// Lifecycle/WAAPI ownership, not rendering evidence. No real Pi or network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const checks = [];
const test = (name, run) => checks.push({ name, run });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function main() {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const { window } = dom;
  global.window = window;
  global.document = window.document;
  const animations = [], mediaListeners = new Set();
  let reduced = false;
  window.matchMedia = () => ({ get matches() { return reduced; }, addEventListener: (_, fn) => mediaListeners.add(fn), removeEventListener: (_, fn) => mediaListeners.delete(fn) });
  const actualStyle = window.getComputedStyle.bind(window);
  window.getComputedStyle = (node, pseudo) => {
    const style = actualStyle(node);
    const animation = animations.findLast(item => item.node === node && !item.cancelled && item.options.pseudoElement === pseudo);
    return new Proxy(style, { get(target, key) {
      if (key === 'transform' && animation?.frame?.transform) return animation.frame.transform;
      if (key === 'opacity' && animation?.frame?.opacity !== undefined) return String(animation.frame.opacity);
      return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
    } });
  };
  window.Element.prototype.animate = function(frames, options) {
    const item = { node: this, frames, options, cancelled: false, frame: { ...frames[0] }, onfinish: null, oncancel: null,
      cancel() { this.cancelled = true; this.oncancel?.(); },
      finish() { if (!this.cancelled) { this.frame = { ...this.frames.at(-1) }; this.onfinish?.(); } },
    };
    animations.push(item);
    return item;
  };
  const rect = (x, y, width, height) => ({ x, y, left: x, top: y, right: x + width, bottom: y + height, width, height });
  const card = document.getElementById('modalCard'), layer = document.getElementById('modal');
  const confirmCard = document.getElementById('confirmCard'), confirmLayer = document.getElementById('confirmLayer');
  card.getBoundingClientRect = () => rect(300, 200, 440, 300);
  confirmCard.getBoundingClientRect = () => rect(350, 250, 440, 220);
  const source = document.createElement('button'); source.textContent = 'Resource details'; document.body.append(source);
  source.getBoundingClientRect = () => rect(60, 80, 240, 100);
  const modal = await import('../public/ui/modal.js');
  const { panels } = await import('../public/state.js');
  const live = () => animations.filter(item => !item.cancelled);
  const geometry = () => live().findLast(item => item.node.classList.contains('modal-motion-geometry'));
  const finish = () => { for (const item of [...live()]) item.finish(); };
  const open = (options = {}, hook) => modal.openModal(node => { node.innerHTML = '<h3 id="detail-title">Details</h3><button id="modal-done">Done</button><button>Other</button>'; }, hook, options);
  const key = (value, shiftKey = false) => { const event = new window.KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true }); document.dispatchEvent(event); return event; };
  const reset = () => { modal.dismissConfirm(); modal.closeModal(); window.dispatchEvent(new window.Event('resize')); reduced = false; animations.length = 0; source.hidden = false; source.focus(); };

  test('ordinary Modal animates geometry and veil without fading its glass owner', () => {
    open();
    assert.ok(geometry(), 'opening Modal must create a cancellable geometry animation');
    assert.equal(geometry().options.duration, 320);
    assert.ok(live().some(item => item.node === layer && item.options.pseudoElement === '::before'));
    assert.ok(!live().some(item => item.node === card || (item.node === layer && !item.options.pseudoElement)));
    assert.equal(card.dataset.material, 'glass');
    assert.equal(document.activeElement.id, 'modal-done');
    finish(); assert.equal(live().length, 0);
    assert.equal(card.parentElement, layer, 'temporary geometry is removed after settlement');
    assert.equal(document.activeElement.id, 'modal-done', 'settlement retains keyboard focus');
  });
  test('close synchronously releases ownership and focus during a strictly inert visual exit', () => {
    let calls = 0; open({}, () => calls++);
    const owned = document.createElement('div'); card.append(owned); panels.providers = owned;
    modal.closeModal();
    assert.equal(layer.hidden, true); assert.equal(card.childElementCount, 0);
    assert.equal(panels.providers, null); assert.equal(modal.modalSurfaceMeta(), null);
    assert.equal(calls, 1); assert.equal(document.activeElement, source);
    const exit = document.querySelector('.modal-motion-exit'); assert.ok(exit);
    assert.equal(exit.inert, true); assert.equal(exit.getAttribute('aria-hidden'), 'true');
    assert.equal(exit.style.pointerEvents, 'none');
    assert.equal(exit.querySelector('[id],[name],[aria-labelledby],[aria-describedby],[aria-controls],[for],[href],[onclick]'), null);
    assert.ok([...exit.querySelectorAll('button,input,textarea,select')].every(node => node.disabled && node.tabIndex === -1));
    assert.equal(key('Tab').defaultPrevented, false);
    finish(); assert.equal(document.querySelector('.modal-motion-exit'), null);
    assert.equal(live().length, 0); assert.equal(mediaListeners.size, 0);
  });
  test('midpoint reverse and rapid reopen take over the actual rendered frame', () => {
    open(); geometry().frame.transform = 'matrix(0.97, 0, 0, 0.97, 0, 4)';
    modal.closeModal(); assert.equal(geometry().frames[0].transform, 'matrix(0.97, 0, 0, 0.97, 0, 4)');
    geometry().frame.transform = 'matrix(0.95, 0, 0, 0.95, 0, 6)';
    open(); assert.equal(geometry().frames[0].transform, 'matrix(0.95, 0, 0, 0.95, 0, 6)');
    assert.equal(document.querySelectorAll('.modal-motion-exit').length, 0); finish();
  });
  test('details map the real visible source rectangle with distinct timing', () => {
    open({ motionSource: source }); const motion = geometry();
    assert.equal(motion.options.duration, 380);
    assert.match(motion.frames[0].transform, /-340px/); assert.match(motion.frames[0].transform, /-220px/);
    assert.match(motion.frames[0].transform, /0\.545/); finish();
  });
  test('hidden, disconnected, zero-sized and offscreen sources never fabricate origins', () => {
    for (const invalid of [null, Object.assign(document.createElement('button'), { getBoundingClientRect: () => rect(5, 5, 10, 10) }), source]) {
      if (invalid === source) source.hidden = true;
      open({ motionSource: invalid }); assert.equal(geometry().options.duration, 320);
      assert.match(geometry().frames[0].transform, /scale\(0\.96\)/);
    }
    source.hidden = false;
    for (const box of [rect(5, 5, 0, 10), rect(-800, -600, 10, 10)]) {
      const original = source.getBoundingClientRect; source.getBoundingClientRect = () => box;
      open({ motionSource: source }); assert.equal(geometry().options.duration, 320); source.getBoundingClientRect = original;
    }
  });
  test('dangerous nested Confirm preserves safe focus, trap and immediate settlement', async () => {
    open(); finish(); const parentButton = document.activeElement;
    const result = modal.confirmModal({ title: 'Delete?', danger: true, message: 'Cannot undo.' });
    assert.equal(geometry().options.duration, 280); assert.equal(document.activeElement.textContent, '取消');
    assert.ok(!live().some(item => confirmCard.contains(item.node)), 'confirmation facts are visible from the first frame');
    assert.equal(key('Enter').defaultPrevented, true);
    const buttons = confirmCard.querySelectorAll('button'); buttons[buttons.length - 1].focus(); key('Tab');
    assert.equal(document.activeElement, buttons[0]); buttons[0].click();
    assert.equal(confirmLayer.hidden, true); assert.equal(layer.hidden, false);
    assert.equal(await result, false); assert.equal(document.activeElement, parentButton);
  });
  test('late approval cannot settle or mutate a replacement confirmation', async () => {
    let answer;
    const old = modal.confirmModal({ title: 'Old', onDecide: () => new Promise(resolve => { answer = resolve; }) });
    confirmCard.querySelector('.btn.primary').click(); assert.equal(confirmCard.getAttribute('aria-busy'), 'true');
    key('Escape'); assert.equal(confirmLayer.hidden, false);
    const next = modal.confirmModal({ title: 'Replacement' }); assert.equal(await old, false);
    answer({ ok: true }); await tick(); assert.equal(confirmCard.querySelector('h3').textContent, 'Replacement');
    assert.equal(confirmLayer.hidden, false); modal.dismissConfirm(); assert.equal(await next, false);
  });
  test('input/select approval facts stay visible with the same safe confirmation timing', () => {
    open({ surface: 'approval' });
    assert.equal(geometry().options.duration, 280);
    assert.ok(!live().some(item => card.contains(item.node)), 'approval content must not fade away');
  });
  test('failed async Escape cancellation remains fail-closed and supports explicit retry', async () => {
    let attempts = 0;
    const result = modal.confirmModal({ title: 'Approval', onDecide: async answer => { assert.equal(answer, 'cancel'); return ++attempts === 1 ? { ok: false, error: 'Try again' } : { ok: true }; } });
    key('Escape'); await tick(); assert.equal(confirmLayer.hidden, false); assert.match(confirmCard.textContent, /Try again/);
    key('Escape'); await tick(); assert.equal(await result, 'cancel'); assert.equal(confirmLayer.hidden, true);
  });
  test('rapid replacements preserve instance-bound close and globally bound exits to one', () => {
    let oldClose; modal.openModal((node, close) => { oldClose = close; node.textContent = 'Old'; });
    open(); oldClose(); assert.equal(layer.hidden, false); assert.match(card.textContent, /Details/);
    for (let i = 0; i < 5; i++) { modal.closeModal(); open(); }
    modal.closeModal(); assert.equal(document.querySelectorAll('.modal-motion-exit').length, 1);
    modal.confirmModal({ title: 'Nested' }); modal.dismissConfirm();
    assert.equal(document.querySelectorAll('.modal-motion-exit').length, 1); finish(); assert.equal(live().length, 0);
  });
  test('exit copies omit native bindings, executable handlers and DOM identity', () => {
    modal.openModal(node => { node.innerHTML = '<h3 id="x">Native</h3><iframe src="about:blank"></iframe><webview></webview><object></object><button name="decision" onclick="window.bad=true">Go</button><a href="#x" aria-controls="x">Link</a>'; });
    modal.closeModal(); const exit = document.querySelector('.modal-motion-exit'); assert.ok(exit);
    assert.equal(exit.querySelector('iframe,webview,object,embed,script,[onclick],[id],[name],[href],[aria-controls]'), null); finish();
  });
  for (const type of ['blur', 'resize', 'scroll', 'pagehide']) test(type + ' clears visual resources without changing business state', () => {
    open(); (type === 'scroll' ? document : window).dispatchEvent(new window.Event(type));
    assert.equal(live().length, 0); assert.equal(layer.hidden, false); assert.equal(card.parentElement, layer);
    modal.closeModal(); (type === 'scroll' ? document : window).dispatchEvent(new window.Event(type));
    assert.equal(document.querySelector('.modal-motion-exit'), null); assert.equal(live().length, 0); assert.equal(mediaListeners.size, 0);
  });
  test('reduced motion skips entry/exit and changing preference cancels active handles', () => {
    reduced = true; open(); assert.equal(live().length, 0); modal.closeModal(); assert.equal(document.querySelector('.modal-motion-exit'), null);
    reduced = false; open(); assert.ok(live().length); reduced = true;
    for (const handler of [...mediaListeners]) handler({ matches: true });
    assert.equal(live().length, 0); assert.equal(mediaListeners.size, 0); assert.equal(layer.hidden, false);
  });
  test('page visibility cancellation clears a visual exit without delaying close semantics', () => {
    open(); modal.closeModal(); assert.ok(document.querySelector('.modal-motion-exit'));
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(document.querySelector('.modal-motion-exit'), null); assert.equal(live().length, 0);
    assert.equal(layer.hidden, true); assert.equal(mediaListeners.size, 0);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });
  test('destroyed source/dialog releases active handles and observers', async () => {
    open({ motionSource: source }); source.remove(); await tick(); assert.equal(live().length, 0); document.body.append(source);
    open(); layer.remove(); await tick(); assert.equal(live().length, 0); assert.equal(mediaListeners.size, 0); document.body.append(layer);
  });
  test('unsupported WAAPI is an immediate visual fallback with no lost focus or retained resources', () => {
    const animate = window.Element.prototype.animate;
    window.Element.prototype.animate = () => { throw new Error('fixture unsupported keyframe effect'); };
    try {
      open(); assert.equal(layer.hidden, false); assert.equal(card.parentElement, layer);
      assert.equal(document.activeElement.id, 'modal-done'); assert.equal(mediaListeners.size, 0);
      modal.closeModal(); assert.equal(layer.hidden, true); assert.equal(document.querySelector('.modal-motion-exit'), null);
      assert.equal(document.activeElement, source); assert.equal(mediaListeners.size, 0);
    } finally { window.Element.prototype.animate = animate; }
  });
  test('native Browser visibility suppresses the exit image without extending native occlusion', () => {
    const pane = document.getElementById('rightPane');
    const wasHidden = pane.hidden, oldSurface = pane.dataset.surface;
    pane.hidden = false; pane.dataset.surface = 'browser';
    const viewport = document.createElement('div'); viewport.className = 'rp-viewport'; pane.append(viewport);
    open(); modal.closeModal();
    assert.equal(layer.hidden, true);
    assert.equal(document.querySelector('.modal-motion-exit'), null);
    assert.equal(live().length, 0);
    viewport.remove(); pane.hidden = wasHidden;
    if (oldSurface === undefined) delete pane.dataset.surface;
    else pane.dataset.surface = oldSurface;
  });
  test('opening Browser after modal close synchronously cancels an already running exit image', () => {
    open(); modal.closeModal(); assert.ok(document.querySelector('.modal-motion-exit'));
    document.dispatchEvent(new window.CustomEvent('pi-gui:right-pane', { detail: { open: true, surface: 'browser' } }));
    assert.equal(document.querySelector('.modal-motion-exit'), null);
    assert.equal(live().length, 0);
    assert.equal(mediaListeners.size, 0);
  });
  let passed = 0;
  for (const check of checks) {
    reset();
    try { await check.run(); passed++; console.log('PASS ' + check.name); }
    catch (error) { console.error('FAIL ' + check.name + ': ' + error.message); }
  }
  reset(); dom.window.close();
  console.log(`Global motion modal: ${passed}/${checks.length}; failed=${checks.length - passed}; skipped=0`);
  if (passed !== checks.length) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
