/* C2 model / thinking surface motion contract.
 *
 * This is a lifecycle fixture rather than a pixel test. jsdom cannot lay out
 * the page, so the fake WAAPI below lets us hold an exit frame open and prove
 * that business visibility, interaction state and stale callbacks remain
 * separate when the same persistent popover is reopened.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const regressions = [];
function regression(name, fn) {
  try { fn(); console.log(`  ok  ${name}`); }
  catch (error) { regressions.push(name); console.error(` FAIL ${name}: ${error.message}`); }
}

async function main() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <button id="btnModel" aria-controls="composerPopover" aria-expanded="false">Model</button>
    <button id="btnThink" aria-controls="composerPopover" aria-expanded="false">Think</button>
  </body></html>`, { url: 'http://localhost:7788', pretendToBeVisual: true });
  const w = dom.window;
  global.window = w;
  global.document = w.document;
  const css = document.createElement('style');
  const productionCSS = fs.readFileSync(path.resolve(__dirname, '../public/ui3-model.css'), 'utf8');
  css.textContent = '.pop { padding: 5px; border-radius: 12px; overflow: auto; }\n'
    + '.model-pane-head, .model-pane-list { opacity: 1; }\n'
    + productionCSS.match(/#composerPopover\.model-mode\s*\{[^}]+\}/)[0];
  document.head.appendChild(css);
  const motionListeners = new Set();
  const motionMedia = {
    matches: false,
    addEventListener(type, listener) { if (type === 'change') motionListeners.add(listener); },
    removeEventListener(type, listener) { if (type === 'change') motionListeners.delete(listener); },
    setReduced(value) {
      this.matches = value;
      for (const listener of motionListeners) listener({ matches: value });
    },
  };
  w.matchMedia = () => motionMedia;

  const animations = [];
  w.HTMLElement.prototype.animate = function animate(keyframes, options) {
    const animation = {
      onfinish: null,
      oncancel: null,
      cancelled: false,
      simulatedFrame: null,
      cancel() { this.cancelled = true; },
      finish() { this.onfinish?.(); },
    };
    animations.push({ node: this, animation, keyframes, options });
    return animation;
  };
  const getComputedStyle = w.getComputedStyle.bind(w);
  w.getComputedStyle = (node, pseudo) => {
    const style = getComputedStyle(node, pseudo);
    const active = [...animations].reverse().find((entry) => entry.node === node
      && !entry.animation.cancelled && entry.animation.simulatedFrame);
    if (!active) return style;
    return new Proxy(style, {
      get(target, property) {
        if (property === 'getPropertyValue') return target.getPropertyValue.bind(target);
        if (property === 'height' && active.animation.simulatedFrame.height) return active.animation.simulatedFrame.height;
        if (property === 'transform' && active.animation.simulatedFrame.transform) return active.animation.simulatedFrame.transform;
        if (property === 'opacity' && active.animation.simulatedFrame.opacity) return active.animation.simulatedFrame.opacity;
        return Reflect.get(target, property, target);
      },
    });
  };

  const mod = await import(pathToFileURL(path.resolve(__dirname, '../public/ui/popover.js')).href);
  const anchor = document.getElementById('btnModel');
  let anchorRect = { left: 100, right: 180, top: 420, bottom: 448, width: 80, height: 28 };
  anchor.getBoundingClientRect = () => anchorRect;
  Object.defineProperty(mod.pop, 'offsetWidth', { configurable: true, value: 240 });
  Object.defineProperty(mod.pop, 'offsetHeight', { configurable: true, value: 160 });
  mod.pop.getBoundingClientRect = () => ({
    left: Number.parseFloat(mod.pop.style.left) || 0,
    top: Number.parseFloat(mod.pop.style.top) || 0,
    right: (Number.parseFloat(mod.pop.style.left) || 0) + mod.pop.offsetWidth,
    bottom: (Number.parseFloat(mod.pop.style.top) || 0) + mod.pop.offsetHeight,
    width: mod.pop.offsetWidth,
    height: mod.pop.offsetHeight,
  });

  const checks = [];
  const check = (name, fn) => {
    fn();
    checks.push(name);
    console.log(`  ok  ${name}`);
  };

  mod.pop.innerHTML = '<div class="model-menu-search">search</div><div class="model-menu-body">models</div>';
  const modelRows = document.createElement('div');
  modelRows.className = 'model-pane-list';
  for (let index = 0; index < 24; index++) {
    const row = document.createElement('button');
    row.className = 'ui3-model-item';
    row.textContent = `Model ${index}`;
    modelRows.appendChild(row);
  }
  mod.pop.appendChild(modelRows);
  mod.openPop(anchor, { model: true });
  check('open starts an anchored surface animation', () => {
    assert.equal(mod.popVisible(), true);
    assert.equal(mod.pop.hidden, false);
    assert.equal(anchor.getAttribute('aria-expanded'), 'true');
    assert.match(mod.pop.style.transformOrigin, /100%$/);
    assert.ok(animations.length > 0);
  });

  const firstExitCount = animations.length;
  const entranceContent = animations.find(({ node }) => node === modelRows);
  entranceContent.animation.simulatedFrame = { opacity: '.42' };
  mod.pop.style.transform = 'matrix(1, 0, 0, 1, 0, 4)';
  mod.closePop();
  const firstExitEntry = animations.slice(firstExitCount).findLast?.(({ node }) => node.hasAttribute?.('data-motion-exit-copy'))
    || [...animations.slice(firstExitCount)].reverse().find(({ node }) => node.hasAttribute?.('data-motion-exit-copy'));
  const firstExit = firstExitEntry?.animation;
  const exitCopy = firstExitEntry?.node;
  const exitContent = animations.slice(firstExitCount).find(({ node }) => node === exitCopy.querySelector('.model-pane-list'));
  regression('exit root keeps ID-dependent production shell styles after identity removal', () => {
    assert.equal(w.getComputedStyle(exitCopy).padding, '0px');
    assert.equal(w.getComputedStyle(exitCopy).overflow, 'hidden');
    assert.equal(w.getComputedStyle(exitCopy).borderRadius, 'var(--ds-composer-radius)');
  });
  check('close synchronously hides and clears the live popover, leaving only an inert visual copy', () => {
    assert.equal(mod.popVisible(), false);
    assert.equal(mod.pop.hidden, true);
    assert.equal(mod.pop.innerHTML, '');
    assert.equal(mod.pop.inert, false);
    assert.equal(exitCopy.inert, true);
    assert.equal(exitCopy.getAttribute('aria-hidden'), 'true');
    assert.equal(exitCopy.style.pointerEvents, 'none');
    assert.equal(anchor.getAttribute('aria-expanded'), 'false');
    assert.equal(firstExitEntry.keyframes[0].transform, 'matrix(1, 0, 0, 1, 0, 4)', 'exit starts from the sampled visual frame');
    assert.equal(exitContent.keyframes[0].opacity, '0.42');
    assert.equal(exitCopy.hasAttribute('id'), false);
    assert.equal(exitCopy.querySelector('[id], [name], [popover], [autofocus], [onload], [onclick]'), null);
    assert.ok(!exitCopy.querySelector('input, button, select, textarea'), 'the visual copy cannot contain native controls');
    assert.equal(exitCopy.querySelectorAll('.ui3-model-item, .pop-item').length, 16, 'large searches must stay bounded in the visual copy');
    assert.ok(firstExit, 'an exit animation should be held by the fixture');
  });

  exitContent.animation.simulatedFrame = { opacity: '.17' };
  mod.pop.innerHTML = '<div class="model-menu-search">search</div><div class="model-menu-body">models</div>';
  mod.pop.appendChild(modelRows);
  mod.openPop(anchor, { model: true });
  check('reopen restores interaction and takes over the same persistent node', () => {
    assert.equal(mod.popVisible(), true);
    assert.equal(mod.pop.hidden, false);
    assert.equal(mod.pop.inert, false);
    assert.equal(mod.pop.hasAttribute('aria-hidden'), false);
    assert.equal(mod.pop.style.pointerEvents, '');
    assert.equal(anchor.getAttribute('aria-expanded'), 'true');
    assert.equal(document.querySelector('[data-motion-exit-copy]'), null);
    const takeover = animations.slice(firstExitCount).findLast?.(({ node }) => node === mod.pop)
      || [...animations.slice(firstExitCount)].reverse().find(({ node }) => node === mod.pop);
    assert.equal(takeover.keyframes[0].transform, 'matrix(1, 0, 0, 1, 0, 4)', 'reopen must start at the sampled exit frame');
    assert.equal(animations.findLast(({ node }) => node === modelRows).keyframes[0].opacity, '.17');
  });

  firstExit?.finish();
  check('stale exit completion cannot hide a reopened instance', () => {
    assert.equal(mod.popVisible(), true);
    assert.equal(mod.pop.hidden, false);
    assert.equal(mod.pop.inert, false);
  });
  mod.pop.style.transform = '';

  mod.closePop({ restoreFocus: true });
  const finalExit = [...animations].reverse().find(({ node }) => node.hasAttribute?.('data-motion-exit-copy'))?.animation;
  finalExit?.finish();
  check('final exit cleans the persistent surface and restores focus', () => {
    assert.equal(mod.popVisible(), false);
    assert.equal(mod.pop.hidden, true);
    assert.equal(mod.pop.innerHTML, '');
    assert.equal(document.activeElement, anchor);
    assert.equal(mod.pop.style.pointerEvents, '');
    assert.equal(mod.pop.hasAttribute('aria-hidden'), false);
  });

  anchorRect = { left: 100, right: 180, top: 10, bottom: 38, width: 80, height: 28 };
  mod.pop.innerHTML = '<div class="model-menu-search">search</div><div class="model-menu-body">models</div>';
  mod.openPop(anchor, { model: true });
  check('near the viewport top the surface opens below its trigger', () => {
    assert.equal(mod.pop.style.transformOrigin.endsWith('0%'), true);
    assert.equal(Number.parseFloat(mod.pop.style.top), anchorRect.bottom + 8);
  });
  mod.closePop();
  regression('below exit returns toward the trigger with the same placement', () => {
    const entry = [...animations].reverse().find(({ node }) => node.hasAttribute?.('data-motion-exit-copy'));
    assert.equal(entry.keyframes[1].transform, 'translateY(-10px) scale(0.96)');
  });
  motionMedia.setReduced(true);
  check('reduced motion completes open and close immediately', () => {
    const before = animations.length;
    mod.openPop(anchor, { model: true });
    assert.equal(mod.popVisible(), true);
    assert.equal(animations.length, before, 'reduced motion must not start WAAPI animations');
    mod.closePop();
    assert.equal(mod.popVisible(), false);
    assert.equal(mod.pop.hidden, true);
    assert.equal(mod.pop.inert, false);
  });
  motionMedia.setReduced(false);

  const dismissalChecks = await testDismissal(mod, anchor, animations, w);

  const providerChecks = await testProviderDisclosure(mod, anchor, animations);

  const productionChecks = await testProductionProvider(mod, anchor, animations, w);
  const refreshChecks = await testModelRefresh(mod, anchor, animations, w);
  const scrollChecks = await testStreamScroll(mod, anchor, w);
  const total = checks.length + dismissalChecks + providerChecks + productionChecks + refreshChecks + scrollChecks + 2;
  console.log(`Global motion model: ${total - regressions.length}/${total} passed`);
  if (regressions.length) process.exitCode = 1;
}

async function testStreamScroll(mod, anchor, w) {
  const { renderModelPicker, renderThinkingPicker } = await import('../public/ui3-model-picker.js');
  const { createRuntimeModelPicker } = await import('../public/runtime-picker.js');
  const stream = document.createElement('div');
  stream.id = 'stream';
  const output = document.createElement('div');
  output.className = 'rtc-output';
  const composer = document.createElement('div');
  composer.className = 'rtc-composer';
  document.body.append(stream, output, composer);
  const style = document.createElement('style');
  style.textContent = fs.readFileSync(path.resolve(__dirname, '../public/ui3-composer.css'), 'utf8');
  document.head.append(style);
  regression('Classic reserves both edges to keep the reading column centered across first overflow', () => {
    assert.equal(w.getComputedStyle(stream).getPropertyValue('scrollbar-gutter'), 'stable both-edges');
  });
  const current = { provider: 'fixture', id: 'a', reasoning: true };
  const state = { available: true, models: [current], current, levels: ['off', 'high'], currentLevel: 'high' };
  const scroll = node => node.dispatchEvent(new w.Event('scroll')); // Captured, non-bubbling DOM scroll.
  const { search } = renderModelPicker({ ...state, anchor });
  search.focus();
  search.value = 'fi';
  search.setSelectionRange(1, 1);
  scroll(mod.pop.querySelector('.model-pane-list'));
  scroll(stream);
  regression('Classic stream follow and nested list scrolling preserve the live search and caret', () => {
    assert.equal(mod.popVisible(), true);
    assert.equal(document.activeElement, search);
    assert.equal(search.selectionStart, 1);
    assert.equal(anchor.getAttribute('aria-expanded'), 'true');
  });
  renderModelPicker({ ...state, anchor });
  document.dispatchEvent(new w.Event('pi-gui:session-switch'));
  regression('a session change dismisses the picker even when its trigger stays mounted', () => {
    assert.equal(mod.popVisible(), false);
    assert.equal(anchor.getAttribute('aria-expanded'), 'false');
  });
  const thinking = document.getElementById('btnThink');
  thinking.getBoundingClientRect = anchor.getBoundingClientRect;
  renderThinkingPicker({ levels: state.levels, current: 'high', model: current });
  scroll(stream);
  regression('thinking choices survive stream scrolling and Escape restores their trigger', () => {
    assert.equal(mod.popVisible(), true);
    assert.equal(document.activeElement.dataset.level, 'high');
    document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(document.activeElement, thinking);
    assert.equal(mod.popVisible(), false);
  });
  let session = 'A';
  const runtime = createRuntimeModelPicker({ getState: () => state, scope: () => session });
  composer.append(runtime.button);
  const rect = anchor.getBoundingClientRect();
  runtime.button.getBoundingClientRect = () => ({ ...rect });
  runtime.sync(); runtime.button.click();
  scroll(output);
  runtime.sync();
  regression('Runtime output follow keeps the unified picker until its scope changes', () => {
    assert.equal(mod.currentAnchor() === runtime.button, true);
    session = 'B'; runtime.sync();
    assert.equal(mod.popVisible(), false);
  });
  runtime.open();
  rect.top -= 10; rect.bottom -= 10;
  scroll(composer);
  regression('scroll moving the anchor immediately dismisses the picker', () => {
    assert.equal(mod.popVisible(), false);
    assert.equal(document.querySelector('[data-motion-exit-copy]'), null);
  });
  runtime.open();
  composer.hidden = true;
  scroll(output);
  regression('a hidden anchor cannot leave an orphaned picker on an unrelated scroll', () => {
    assert.equal(mod.popVisible(), false);
    assert.equal(runtime.button.getAttribute('aria-expanded'), 'false');
  });
  composer.hidden = false;
  runtime.open();
  composer.remove();
  scroll(stream);
  regression('scroll after anchor removal clears the picker without restoring lost focus', () => {
    assert.equal(mod.currentAnchor(), null);
    assert.equal(mod.pop.hidden, true);
  });
  runtime.dispose();
  stream.remove(); output.remove(); style.remove();
  return 8;
}

async function testModelRefresh(mod, anchor, animations, w) {
  const picker = await import(pathToFileURL(path.resolve(__dirname, '../public/ui3-model-picker.js')).href);
  anchor.getBoundingClientRect = () => ({ left: 360, right: 440, top: 420, bottom: 448, width: 80, height: 28 });
  const options = { anchor, models: [{ provider: 'fixture', id: 'english', name: 'English' }] };
  const { search } = picker.renderModelPicker(options);
  const stable = [mod.pop.style.left, mod.pop.style.top, mod.pop.style.transformOrigin];
  const bounds = mod.pop.getBoundingClientRect;
  mod.pop.getBoundingClientRect = () => ({ ...bounds(), width: 230.4, height: 153.6 });
  const entrance = animations.findLast(({ node }) => node === mod.pop).animation;
  search.focus();
  search.value = 'Eng';
  search.dispatchEvent(new w.InputEvent('input', { bubbles: true }));
  regression('typing mid-entrance uses layout size and keeps the active animation', () => {
    assert.deepEqual([mod.pop.style.left, mod.pop.style.top, mod.pop.style.transformOrigin], stable);
    assert.equal(entrance.cancelled, false);
  });
  mod.pop.getBoundingClientRect = bounds;
  const input = mod.pop.querySelector('.ui3-model-search');
  input.dispatchEvent(new w.CompositionEvent('compositionstart', { bubbles: true }));
  input.value = '英';
  input.dispatchEvent(new w.InputEvent('input', { bubbles: true, isComposing: true }));
  picker.renderModelPicker({ ...options, preserve: true, models: [...options.models,
    { provider: 'fixture', id: 'chinese', name: '英文模型' }] });
  const escape = () => document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  }));
  const composingEscape = escape();
  regression('composition survives input, async refresh and Escape with the same focused field', () => {
    assert.equal(composingEscape, false, 'prevent the browser search control from clearing composing text');
    assert.equal(mod.pop.querySelector('.ui3-model-search'), input);
    assert.equal(document.activeElement, input);
    assert.equal(input.value, '英');
    assert.equal(mod.pop.querySelector('.model-pane-count').textContent, '1', 'only the committed query filters during composition');
  });
  input.dispatchEvent(new w.CompositionEvent('compositionend', { bubbles: true, data: '英' }));
  const row = mod.pop.querySelector('[data-model-id="chinese"]');
  input.dispatchEvent(new w.InputEvent('input', { bubbles: true }));
  regression('composition commit filters the latest data once, then Escape clears and closes', () => {
    assert.ok(row);
    assert.equal(mod.pop.querySelector('[data-model-id="chinese"]'), row);
    escape();
    assert.equal(input.value, '');
    assert.equal(document.activeElement, input);
    assert.equal(mod.popVisible(), true);
    escape();
    assert.equal(mod.popVisible(), false);
    assert.equal(document.activeElement, anchor);
  });
  mod.closePop({ immediate: true });
  const other = document.getElementById('btnThink');
  other.getBoundingClientRect = () => ({ left: 420, right: 480, top: 8, bottom: 32, width: 60, height: 24 });
  picker.renderModelPicker(options);
  mod.pop.style.transform = 'matrix(0.97, 0, 0, 0.97, 0, 5)';
  mod.closePop();
  mod.pop.style.transform = '';
  picker.renderModelPicker({ ...options, anchor: other });
  regression('a different anchor starts its own entry frame and origin', () => {
    const entry = animations.findLast(({ node }) => node === mod.pop);
    assert.equal(entry.keyframes[0].transform, 'translateY(-10px) scale(0.96)');
    assert.match(mod.pop.style.transformOrigin, /0%$/);
    assert.equal(document.querySelector('[data-motion-exit-copy]'), null);
  });
  mod.closePop({ immediate: true });
  return 4;
}

async function testDismissal(mod, anchor, animations, w) {
  const check = (name, fn) => {
    fn();
    console.log(`  ok  ${name}`);
  };
  const outside = document.createElement('button');
  outside.textContent = 'Outside';
  document.body.appendChild(outside);
  mod.openPop(anchor, { model: true });
  outside.focus();
  const focusCopy = [...animations].reverse().find(({ node }) => node.hasAttribute?.('data-motion-exit-copy'));
  check('Tab focus leaving the menu synchronously closes it and leaves an inert copy', () => {
    assert.equal(mod.popVisible(), false);
    assert.equal(mod.pop.hidden, true);
    assert.equal(mod.pop.innerHTML, '');
    assert.equal(focusCopy.node.inert, true);
    assert.equal(focusCopy.node.style.pointerEvents, 'none');
  });
  focusCopy.animation.finish();

  mod.openPop(anchor, { model: true });
  outside.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
  const outsideCopy = [...animations].reverse().find(({ node }) => node.hasAttribute?.('data-motion-exit-copy'));
  check('outside press synchronously closes the live surface and keeps the visual copy inert', () => {
    assert.equal(mod.pop.hidden, true);
    assert.equal(outsideCopy.node.inert, true);
    assert.equal(outsideCopy.node.getAttribute('aria-hidden'), 'true');
    assert.equal(outsideCopy.node.style.pointerEvents, 'none');
  });
  outsideCopy.animation.finish();

  mod.openPop(anchor, { model: true });
  window.dispatchEvent(new w.Event('scroll'));
  check('scroll closes immediately and removes the visual copy', () => {
    assert.equal(mod.pop.hidden, true);
    assert.equal(document.querySelector('[data-motion-exit-copy]'), null);
  });

  mod.openPop(anchor, { model: true });
  window.dispatchEvent(new w.Event('resize'));
  check('resize closes immediately without leaving an exit animation', () => {
    assert.equal(mod.pop.hidden, true);
    assert.equal(document.querySelector('[data-motion-exit-copy]'), null);
  });

  mod.openPop(anchor, { model: true });
  window.dispatchEvent(new w.Event('blur'));
  check('window blur closes immediately without leaving an exit animation', () => {
    assert.equal(mod.pop.hidden, true);
    assert.equal(document.querySelector('[data-motion-exit-copy]'), null);
  });

  mod.openPop(anchor, { model: true });
  mod.closePop();
  const destroyedCopy = [...animations].reverse().find(({ node }) => node.hasAttribute?.('data-motion-exit-copy'));
  destroyedCopy.node.remove();
  await Promise.resolve();
  check('a removed visual copy releases its animation handles and observer', () => {
    assert.equal(destroyedCopy.animation.cancelled, true);
    assert.equal(document.querySelector('[data-motion-exit-copy]'), null);
  });
  return 6;
}

async function testProviderDisclosure(mod, anchor, animations) {
  const { pop } = mod;
  const picker = await import(pathToFileURL(path.resolve(__dirname, '../public/ui3-model-picker.js')).href);
  picker.renderModelPicker({
    anchor,
    models: [{ provider: 'fixture', id: 'model', name: 'Fixture' }],
    current: { provider: 'fixture', id: 'model', name: 'Fixture' },
  });
  const group = document.createElement('div');
  group.className = 'pop-model-group';
  group.dataset.provider = 'fixture';
  const header = document.createElement('button');
  header.className = 'pop-provider';
  header.setAttribute('aria-expanded', 'false');
  const container = document.createElement('div');
  container.className = 'pop-provider-models';
  container.hidden = true;
  const item = document.createElement('button');
  item.className = 'pop-item';
  item.textContent = 'Fixture';
  container.appendChild(item);
  Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 48 });
  group.append(header, container);
  pop.appendChild(group);

  const key = (value) => header.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: value, bubbles: true, cancelable: true,
  }));
  const check = (name, fn) => {
    fn();
    console.log(`  ok  ${name}`);
  };
  key('ArrowRight');
  const opening = [...animations].reverse().find(({ node }) => node === container)?.animation;
  if (opening) opening.simulatedFrame = { height: '24px' };
  check('provider group expands with a bounded height animation', () => {
    assert.equal(header.getAttribute('aria-expanded'), 'true');
    assert.equal(container.hidden, false);
    assert.equal(container.inert, false);
    assert.ok(opening);
  });
  key('ArrowLeft');
  const closingEntry = [...animations].reverse().find(({ node }) => node === container);
  const closing = closingEntry?.animation;
  check('provider group reverses from its current frame and is immediately inert', () => {
    assert.equal(opening.cancelled, true);
    assert.equal(header.getAttribute('aria-expanded'), 'false');
    assert.equal(container.hidden, false, 'visual collapse is still pending');
    assert.equal(container.inert, true);
    assert.equal(container.getAttribute('aria-hidden'), 'true');
    assert.equal(container.style.pointerEvents, 'none');
    assert.ok(closing);
    assert.equal(closingEntry.keyframes[0].height, '24px', 'reversal must start at the currently drawn group height');
  });
  closing.finish();
  check('provider close finishes hidden and clears temporary styles', () => {
    assert.equal(container.hidden, true);
    assert.equal(container.inert, true);
    assert.equal(container.style.overflow, '');
    assert.equal(container.style.pointerEvents, '');
  });
  key('ArrowRight');
  const pendingOpening = [...animations].reverse().find(({ node }) => node === container)?.animation;
  mod.closePop();
  check('popover close settles provider animation handles and leaves the expanded group usable on reopen', () => {
    assert.equal(pendingOpening.cancelled, true);
    assert.equal(container.hidden, false);
    assert.equal(container.inert, false);
    assert.equal(container.style.overflow, '');
    assert.equal(container.style.pointerEvents, '');
  });
  [...animations].reverse().find(({ node }) => node.hasAttribute?.('data-motion-exit-copy'))?.animation.finish();
  return 4;
}

async function testProductionProvider(mod, anchor, animations, w) {
  const picker = await import(pathToFileURL(path.resolve(__dirname, '../public/ui3-model-picker.js')).href);
  picker.renderModelPicker({ anchor, models: [
    { provider: 'first', id: 'a', name: 'First' },
    { provider: 'second', id: 'b', name: 'Second' },
  ], current: { provider: 'first', id: 'a' } });
  const before = animations.length;
  mod.pop.querySelector('[data-section="provider:second"]').click();
  const entry = animations.slice(before).find(({ node }) => node.classList.contains('model-pane'));
  regression('production provider rail animates its current content owner', () => {
    assert.equal(mod.pop.querySelector('.model-pane-title').textContent, 'second');
    assert.ok(entry, 'real rail click must animate the production pane');
  });
  if (entry) entry.animation.simulatedFrame = { transform: 'matrix(1, 0, 0, 1, 0, -3)' };
  const nextStart = animations.length;
  mod.pop.querySelector('[data-section="provider:first"]').click();
  const next = animations.slice(nextStart).find(({ node }) => node.classList.contains('model-pane'));
  regression('rapid production provider reversal samples the current frame', () => {
    assert.equal(entry?.animation.cancelled, true);
    assert.equal(next?.keyframes[0].transform, 'matrix(1, 0, 0, 1, 0, -3)');
  });
  if (next) next.animation.simulatedFrame = { transform: 'matrix(1, 0, 0, 1, 0, -5)' };
  picker.renderModelPicker({ anchor, preserve: true, models: [
    { provider: 'first', id: 'a', name: 'First refreshed' },
    { provider: 'second', id: 'b', name: 'Second' },
  ], current: { provider: 'first', id: 'a' } });
  regression('same-anchor model refresh keeps the active Provider transition and updates its content', () => {
    assert.equal(next.node, mod.pop.querySelector('.model-pane'));
    assert.equal(next.animation.cancelled, false);
    assert.match(next.node.textContent, /First refreshed/);
  });
  const contentAnimations = animations.filter(({ node }) => node.classList.contains('model-pane-head')
    || node.classList.contains('model-pane-list'));
  contentAnimations.slice(-2).forEach((item, index) => {
    item.animation.simulatedFrame = { opacity: index ? '.34' : '.59' };
  });
  mod.closePop();
  const closing = [...animations].reverse().find(({ node }) => node.hasAttribute?.('data-motion-exit-copy'));
  regression('closing during provider transition snapshots the visible pane and content frame', () => {
    const copyPane = closing?.node.querySelector('.model-pane');
    const copyHead = closing?.node.querySelector('.model-pane-head');
    const copyList = closing?.node.querySelector('.model-pane-list');
    assert.equal(copyPane?.style.transform, 'matrix(1, 0, 0, 1, 0, -5)');
    assert.equal(copyHead?.style.opacity, '0.59');
    assert.equal(copyList?.style.opacity, '0.34');
  });
  closing?.animation.finish();
  picker.renderModelPicker({ anchor, models: [
    { provider: 'first', id: 'a', name: 'First' },
    { provider: 'second', id: 'b', name: 'Second' },
  ], current: { provider: 'first', id: 'a' } });
  const stableSearchStart = animations.length;
  const stableSearch = mod.pop.querySelector('.ui3-model-search');
  stableSearch.value = 'First';
  stableSearch.dispatchEvent(new w.Event('input', { bubbles: true }));
  regression('search redraw on a stable pane remains immediate', () => {
    assert.equal(animations.slice(stableSearchStart).filter(({ node }) => node.classList.contains('model-pane')).length, 0);
  });
  stableSearch.value = '';
  stableSearch.dispatchEvent(new w.Event('input', { bubbles: true }));
  mod.pop.querySelector('[data-section="provider:second"]').click();
  animations.findLast(({ node }) => node.classList.contains('model-pane')).animation.finish();
  const settled = animations.length;
  mod.pop.querySelector('[data-section="provider:first"]').click();
  regression('a settled Provider switch starts its own staged reveal', () => {
    const reveal = animations.slice(settled).filter(({ node }) =>
      node.matches('.model-pane-head, .model-pane-list'));
    assert.deepEqual(reveal.map(({ keyframes, options }) => [keyframes[0].opacity, options.delay]), [[.2, 0], [.2, 20]]);
  });
  mod.closePop({ immediate: true });
  return 7;
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
