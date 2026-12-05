'use strict';

/* C6 shared selected-layer motion contract.
 *
 * jsdom does not calculate layout, so rectangles and WAAPI are controlled by
 * this fixture. It verifies ownership, timing, interruption and cleanup; real
 * Chromium/Electron still owns visual and native-surface acceptance.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const rect = (left, top, width, height) => ({
  x: left, y: top, left, top, width, height,
  right: left + width, bottom: top + height,
  toJSON() { return { left, top, width, height }; },
});

function setup({ reduced = false } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  global.window = window;
  global.document = window.document;
  global.Element = window.Element;
  const animations = [];
  const observers = [];
  const mutationObservers = [];
  const mediaListeners = new Set();
  const listeners = new Map();
  const media = {
    matches: reduced,
    addEventListener(type, listener) { if (type === 'change') mediaListeners.add(listener); },
    removeEventListener(type, listener) { if (type === 'change') mediaListeners.delete(listener); },
    set(value) {
      this.matches = value;
      for (const listener of [...mediaListeners]) listener({ matches: value });
    },
  };
  window.matchMedia = () => media;
  window.ResizeObserver = class ResizeObserverFixture {
    constructor(callback) { this.callback = callback; this.targets = new Set(); this.disconnected = false; observers.push(this); }
    observe(target) { this.targets.add(target); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.disconnected = true; this.targets.clear(); }
    deliver() { this.callback([...this.targets].map(target => ({ target })), this); }
  };
  const NativeMutationObserver = window.MutationObserver;
  window.MutationObserver = class MutationObserverFixture extends NativeMutationObserver {
    constructor(callback) { super(callback); this.disconnected = false; mutationObservers.push(this); }
    disconnect() { this.disconnected = true; super.disconnect(); }
  };
  const trackListeners = (target, types) => {
    const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target);
    target.addEventListener = (type, listener, options) => {
      if (types.has(type)) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(listener);
      }
      return add(type, listener, options);
    };
    target.removeEventListener = (type, listener, options) => {
      if (types.has(type)) listeners.get(type)?.delete(listener);
      return remove(type, listener, options);
    };
  };
  trackListeners(window, new Set(['pagehide', 'resize']));
  trackListeners(window.document, new Set(['visibilitychange']));
  window.Element.prototype.animate = function animate(keyframes, options) {
    const animation = {
      element: this, keyframes, options, cancelled: false, finished: false,
      onfinish: null, oncancel: null,
      cancel() { this.cancelled = true; this.oncancel?.(); },
      finish() { this.finished = true; this.onfinish?.(); },
    };
    animations.push(animation);
    return animation;
  };
  return {
    dom, window, animations, observers, mutationObservers, media, mediaListeners,
    listenerCount: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

async function createControl(world, items, { selectedSelector = '.choice[aria-selected="true"]', targetFor = item => item, kind = 'surface' } = {}) {
  const { window } = world;
  const host = window.document.getElementById('host');
  const list = window.document.createElement('div');
  list.className = 'choice-list';
  list.getBoundingClientRect = () => rect(10, 20, 420, 40);
  host.append(list);
  for (const item of items) list.append(item.node);
  const { createSelectionMotion } = await import('../public/ui/selection-motion.js');
  const motion = createSelectionMotion(list, { selectedSelector, targetFor, kind });
  return { host, list, motion, get marker() { return list.querySelector('.selection-motion-indicator'); } };
}

function choice(window, { id, selected = false, box }) {
  const node = window.document.createElement('button');
  node.className = 'choice';
  node.dataset.id = id;
  node.setAttribute('aria-selected', String(selected));
  node.getBoundingClientRect = () => box;
  return { node, setBox(value) { box = value; }, box: () => box };
}

const flushMutations = async () => { await Promise.resolve(); await Promise.resolve(); };

test('selected geometry moves as one inert layer with bounded distance-based timing', async () => {
  const world = setup();
  const { window, animations } = world;
  const first = choice(window, { id: 'first', selected: true, box: rect(20, 26, 60, 28) });
  const second = choice(window, { id: 'second', box: rect(260, 26, 100, 28) });
  const control = await createControl(world, [first, second]);

  assert.equal(control.marker, null, 'static state keeps the original background CSS untouched');
  assert.equal(world.observers.length, 0, 'resting controls install no observers');
  assert.equal(world.mediaListeners.size, 0, 'resting controls install no media listeners');
  assert.equal(world.mutationObservers.length, 0, 'resting controls install no mutation observers');
  assert.equal(world.listenerCount(), 0, 'resting controls install no document or window listeners');

  control.motion.capture();
  first.node.setAttribute('aria-selected', 'false');
  second.node.setAttribute('aria-selected', 'true');
  control.motion.sync();

  assert.equal(control.marker.getAttribute('aria-hidden'), 'true');
  assert.equal(control.marker.inert, true);
  assert.equal(control.marker.style.left, '250px');
  assert.equal(control.marker.style.top, '6px');
  assert.equal(control.marker.style.width, '100px');
  assert.equal(control.marker.style.height, '28px');
  assert.equal(control.marker.style.transformOrigin, '0px 0px', 'inverted geometry uses the measured top-left, including unequal label widths');
  assert.equal(animations.length, 1);
  assert.equal(animations[0].element, control.marker);
  assert.equal(animations[0].options.duration, 294);
  assert.equal(animations[0].options.easing, 'cubic-bezier(.22, 1, .36, 1)');
  assert.match(animations[0].keyframes[0].transform, /translate3d\(-240px, 0px, 0px\)/);
  assert.equal(control.marker.style.left, '250px');
  assert.equal(control.marker.style.width, '100px');
  assert.equal(first.node.getAttribute('aria-selected'), 'false', 'ARIA changes are owner-owned and immediate');
  assert.equal(second.node.getAttribute('aria-selected'), 'true', 'ARIA changes are owner-owned and immediate');
  assert.match(animations[0].keyframes[1].transform, /scale\(0\.696, 1\.08\)/, 'the leading edge gets a restrained stretch');
  assert.equal(world.observers.length, 1, 'observation exists only during active motion');
  assert.equal(world.mutationObservers.length, 1);
  assert.ok(world.listenerCount() > 0);
  const background = { transitionProperty: 'background-color', cancelled: false, cancel() { this.cancelled = true; } };
  const foreground = { transitionProperty: 'color', cancelled: false, cancel() { this.cancelled = true; } };
  second.node.getAnimations = () => [background, foreground];
  control.motion.sync({ animate: false });
  assert.equal(animations[0].cancelled, false, 'same-target owner updates retain current playback');
  animations[0].finish();
  assert.equal(control.marker, null, 'the temporary marker is removed at rest');
  assert.equal(second.node.hasAttribute('data-selection-motion-active'), false, 'original static CSS is restored');
  assert.equal(first.node.hasAttribute('data-selection-motion-departing'), false);
  assert.equal(background.cancelled, true, 'restoring static selection cannot restart a transparent-to-background fade');
  assert.equal(foreground.cancelled, false, 'unrelated foreground feedback stays owner-owned');
  assert.ok(world.observers.every(observer => observer.disconnected));
  assert.ok(world.mutationObservers.every(observer => observer.disconnected));
  assert.equal(world.listenerCount(), 0);
  assert.equal(world.mediaListeners.size, 0);
  control.motion.dispose();
  world.dom.window.close();
});

test('a rapid second selection cancels stale motion and starts from the current drawn rectangle', async () => {
  const world = setup();
  const { window, animations } = world;
  const first = choice(window, { id: 'first', selected: true, box: rect(20, 26, 60, 28) });
  const second = choice(window, { id: 'second', box: rect(180, 26, 80, 28) });
  const control = await createControl(world, [first, second]);
  let visual = first.box();

  control.motion.capture();
  first.node.setAttribute('aria-selected', 'false');
  second.node.setAttribute('aria-selected', 'true');
  control.motion.sync();
  control.marker.getBoundingClientRect = () => visual;
  visual = rect(110, 26, 84, 28);
  control.motion.capture();
  second.node.setAttribute('aria-selected', 'false');
  first.node.setAttribute('aria-selected', 'true');
  control.motion.sync();

  assert.equal(animations.length, 2);
  assert.equal(animations[0].cancelled, true);
  assert.match(animations[1].keyframes[0].transform, /translate3d\(90px, 0px, 0px\)/);
  assert.match(animations[1].keyframes[0].transform, /scale\(1\.4, 1\)/);
  animations[0].finish();
  assert.equal(animations[1].cancelled, false, 'a late completion cannot clear its successor');
  control.motion.dispose();
  world.dom.window.close();
});

test('reduced motion skips marker, observers and media listeners', async () => {
  const world = setup({ reduced: true });
  const { window, animations, observers, mediaListeners } = world;
  const first = choice(window, { id: 'first', selected: true, box: rect(20, 26, 60, 28) });
  const second = choice(window, { id: 'second', box: rect(90, 26, 120, 28) });
  const control = await createControl(world, [first, second]);
  control.motion.capture();
  first.node.setAttribute('aria-selected', 'false');
  second.node.setAttribute('aria-selected', 'true');
  control.motion.sync();

  assert.equal(animations.length, 0);
  assert.equal(control.marker, null);
  assert.equal(second.node.getAttribute('aria-selected'), 'true');
  assert.equal(mediaListeners.size, 0);
  assert.equal(observers.length, 0, 'reduced motion settles without installing observers');
  control.motion.dispose();
  assert.equal(mediaListeners.size, 0);
  assert.ok(observers.every(observer => observer.disconnected));
  assert.equal(control.list.querySelector('.selection-motion-indicator'), null);
  assert.equal(first.node.hasAttribute('data-selection-motion-active'), false);
  assert.equal(second.node.hasAttribute('data-selection-motion-active'), false);
  world.dom.window.close();
});

test('resize and tab mutations settle to live geometry without replaying selection', async () => {
  const world = setup();
  const { window, animations, observers } = world;
  const first = choice(window, { id: 'first', selected: true, box: rect(20, 26, 60, 28) });
  const second = choice(window, { id: 'second', box: rect(90, 26, 120, 28) });
  const control = await createControl(world, [first, second]);
  control.motion.capture();
  second.node.setAttribute('aria-selected', 'true');
  first.node.setAttribute('aria-selected', 'false');
  control.motion.sync();
  assert.equal(animations.length, 1);
  animations[0].finish();

  second.setBox(rect(120, 26, 140, 28));
  control.motion.sync({ animate: false });
  assert.equal(control.marker, null);
  assert.equal(animations.length, 1, 'resize cannot replay a selected transition');

  const third = choice(window, { id: 'third', box: rect(280, 26, 40, 28) });
  control.list.append(third.node);
  control.motion.sync({ animate: false });
  assert.equal(animations.length, 1, 'adding a tab alone cannot animate selection');
  control.motion.dispose();
  world.dom.window.close();
});

test('segmented controls commit radio state immediately while the shared marker moves', async () => {
  const world = setup();
  const { window, animations } = world;
  const { createSegmentedControl } = await import('../public/ui/primitives.js');
  const control = createSegmentedControl({
    value: 'one', ariaLabel: 'Fixture choices',
    options: [{ value: 'one', label: 'One' }, { value: 'two', label: 'A wider two' }],
  });
  window.document.getElementById('host').append(control.element);
  const [first, second] = control.element.querySelectorAll('.ds-segment-item');
  control.element.getBoundingClientRect = () => rect(10, 20, 180, 32);
  first.getBoundingClientRect = () => rect(13, 23, 64, 26);
  second.getBoundingClientRect = () => rect(79, 23, 104, 26);
  control.setValue('one');
  control.setValue('two');

  assert.equal(control.getValue(), 'two');
  assert.equal(first.getAttribute('aria-checked'), 'false');
  assert.equal(second.getAttribute('aria-checked'), 'true');
  assert.equal(first.tabIndex, -1);
  assert.equal(second.tabIndex, 0);
  assert.equal(second.getAttribute('data-selection-motion-active'), 'true');
  assert.equal(animations.length, 1);
  control.dispose();
  world.dom.window.close();
});

test('a connected group removed during motion cancels and releases transient ownership without dispose', async () => {
  const world = setup();
  const { window, animations, observers, mediaListeners } = world;
  const first = choice(window, { id: 'first', selected: true, box: rect(20, 26, 60, 28) });
  const second = choice(window, { id: 'second', box: rect(180, 26, 80, 28) });
  const control = await createControl(world, [first, second]);
  control.motion.capture();
  first.node.setAttribute('aria-selected', 'false');
  second.node.setAttribute('aria-selected', 'true');
  control.motion.sync();
  assert.equal(animations.length, 1);
  assert.equal(mediaListeners.size, 1);
  assert.ok(observers.some(observer => !observer.disconnected));

  control.host.remove();
  await flushMutations();
  assert.equal(animations[0].cancelled, true);
  assert.equal(animations[0].onfinish, null, 'detached hosts release the WAAPI finish callback');
  assert.equal(animations[0].oncancel, null, 'detached hosts release the WAAPI cancel callback');
  assert.equal(control.marker, null);
  assert.equal(mediaListeners.size, 0);
  assert.ok(observers.every(observer => observer.disconnected));
  assert.ok(world.mutationObservers.every(observer => observer.disconnected));
  assert.equal(world.listenerCount(), 0);
  assert.equal(second.node.hasAttribute('data-selection-motion-active'), false);
  world.dom.window.close();
});

test('theme changes settle active selection motion and release transient watchers', async () => {
  const world = setup();
  const { window, animations, observers, mediaListeners } = world;
  const first = choice(window, { id: 'first', selected: true, box: rect(20, 26, 60, 28) });
  const second = choice(window, { id: 'second', box: rect(180, 26, 80, 28) });
  const control = await createControl(world, [first, second]);
  control.motion.capture();
  first.node.setAttribute('aria-selected', 'false');
  second.node.setAttribute('aria-selected', 'true');
  control.motion.sync();
  assert.equal(animations.length, 1);

  window.document.documentElement.dataset.theme = 'light';
  await flushMutations();
  assert.equal(animations[0].cancelled, true);
  assert.equal(animations[0].onfinish, null);
  assert.equal(animations[0].oncancel, null);
  assert.equal(control.marker, null);
  assert.equal(second.node.hasAttribute('data-selection-motion-active'), false);
  assert.equal(mediaListeners.size, 0);
  assert.ok(observers.every(observer => observer.disconnected));
  assert.equal(world.listenerCount(), 0);
  control.motion.dispose();
  world.dom.window.close();
});

test('page visibility, host hiding and resize cancel playback and restore static state immediately', async () => {
  for (const interrupt of ['hidden page', 'hidden host', 'host resize']) {
    const world = setup();
    const { window, animations, observers, mediaListeners } = world;
    const first = choice(window, { id: 'first', selected: true, box: rect(20, 26, 60, 28) });
    const second = choice(window, { id: 'second', box: rect(180, 26, 80, 28) });
    const control = await createControl(world, [first, second]);
    control.motion.capture();
    first.node.setAttribute('aria-selected', 'false');
    second.node.setAttribute('aria-selected', 'true');
    control.motion.sync();
    if (interrupt === 'hidden page') {
      Object.defineProperty(window.document, 'visibilityState', { configurable: true, value: 'hidden' });
      window.document.dispatchEvent(new window.Event('visibilitychange'));
    } else if (interrupt === 'hidden host') {
      control.host.setAttribute('hidden', '');
      await flushMutations();
    } else {
      control.list.getBoundingClientRect = () => rect(10, 20, 300, 40);
      observers[0].deliver();
    }
    assert.equal(animations[0].cancelled, true, interrupt);
    assert.equal(control.marker, null, interrupt);
    assert.equal(second.node.hasAttribute('data-selection-motion-active'), false, interrupt);
    assert.equal(mediaListeners.size, 0, interrupt);
    assert.ok(observers.every(observer => observer.disconnected), interrupt);
    assert.equal(world.listenerCount(), 0, interrupt);
    control.motion.dispose();
    world.dom.window.close();
  }
});

test('all selected-tab owners and segmented controls delegate their visual layer to the helper', () => {
  const owners = [
    'public/ui/secondary-surface.js',
    'public/files-tabs.js',
    'public/browser-tabs-toolbar.js',
    'public/terminal-tabs.js',
    'public/ui/primitives.js',
  ];
  for (const file of owners) {
    const source = fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
    assert.match(source, /selection-motion\.js/, `${file} must import the shared owner`);
    assert.match(source, /createSelectionMotion/, `${file} must register its tab group`);
  }
});
