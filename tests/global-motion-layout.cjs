const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

function world() {
  const dom = new JSDOM('<!doctype html><main id="list"><div id="a" data-key="a"><button id="a-button">A</button></div><div id="b" data-key="b">B</div></main>', {
    runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window: w } = dom;
  const animations = [];
  const media = new w.EventTarget();
  media.matches = false;
  w.matchMedia = () => media;
  w.Element.prototype.animate = function (frames, options) {
    const animation = {
      element: this, frames, options, cancelled: false,
      cancel() { this.cancelled = true; },
      finish() { this.onfinish?.(); },
    };
    animations.push(animation);
    return animation;
  };
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const parent = this.parentElement;
    const index = parent ? [...parent.children].indexOf(this) : 0;
    const top = Number.isFinite(this.visualTop) ? this.visualTop : index * 40;
    return { x: 10, y: top, left: 10, top, right: 210, bottom: top + 30, width: 200, height: 30 };
  };
  w.eval(bundle(path.join(__dirname, '../public/ui/layout-motion.js')).code);
  const list = w.document.getElementById('list');
  const byKey = key => list.querySelector(`[data-key="${key}"]`);
  const motion = w.createLayoutMotion(list, {
    itemSelector: '[data-key]',
    keyFor: node => node.dataset.key,
  });
  return { dom, w, list, byKey, motion, media, animations };
}

function reorder(list, keys) {
  for (const key of keys) list.append(list.querySelector(`[data-key="${key}"]`));
}

test('layout FLIP animates only retained stable-key nodes whose position changed', () => {
  const { dom, list, byKey, motion, animations } = world();
  motion.update(() => {}, { animate: true });
  assert.equal(animations.length, 0, 'initial/layout-stable render does not animate');

  motion.update(() => reorder(list, ['b', 'a']), { animate: true });
  assert.equal(animations.length, 2);
  assert.deepEqual(animations.map(item => item.element.dataset.key).sort(), ['a', 'b']);
  assert.equal(animations.find(item => item.element === byKey('a')).frames[0].transform, 'translate(0px, -40px)');
  assert.equal(animations.find(item => item.element === byKey('b')).frames[0].transform, 'translate(0px, 40px)');
  assert.equal(animations[0].options.fill, 'both');

  motion.update(() => reorder(list, ['a', 'b']));
  assert.equal(animations.length, 2, 'callers opt in; an ordinary refresh does not animate');
  assert.ok(animations.every(item => item.cancelled), 'a non-animated render settles existing motion');
  motion.dispose();
  dom.window.close();
});

test('an explicitly animated insertion fades a new stable-key node without replaying existing rows', () => {
  const { dom, w, list, motion, animations } = world();
  motion.update(() => {
    const row = w.document.createElement('div');
    row.dataset.key = 'c';
    row.textContent = 'C';
    list.append(row);
  }, { animate: true });
  const entry = animations.find(item => item.element.dataset.key === 'c');
  assert.ok(entry);
  assert.equal(entry.frames[0].opacity, 0);
  assert.equal(entry.frames[0].transform, 'translateY(4px)');
  assert.equal(entry.options.duration, 280);
  assert.equal(animations.filter(item => item.element.dataset.key === 'a' || item.element.dataset.key === 'b').length, 0);
  assert.equal(entry.options.fill, 'both');
  motion.dispose();
  dom.window.close();
});

test('layout token and reorder timing stay inside the requested perceptible ranges', () => {
  const { dom, w, list, animations } = world();
  list.style.setProperty('--motion-duration-layout', '900ms');
  const motion = w.createLayoutMotion(list, {
    itemSelector: '[data-key]', keyFor: node => node.dataset.key, reorderDuration: 900,
  });
  motion.update(() => {
    const row = w.document.createElement('div');
    row.dataset.key = 'c';
    list.append(row);
  }, { animate: true });
  assert.equal(animations.find(item => item.element.dataset?.key === 'c').options.duration, 300);

  motion.update(() => reorder(list, ['c', 'b', 'a']), { animate: true });
  const moved = animations.filter(item => item.element.dataset?.key && ['a', 'b', 'c'].includes(item.element.dataset.key));
  assert.ok(moved.filter(item => !item.cancelled).every(item => item.options.duration === 360));
  motion.dispose();
  dom.window.close();
});

test('an interrupted transaction samples the painted rect before cancelling its old animation', () => {
  const { dom, w, list, byKey, motion, animations } = world();
  motion.update(() => reorder(list, ['b', 'a']), { animate: true });
  const old = animations.find(item => item.element === byKey('a'));
  byKey('a').visualTop = 31;
  let sampledWhileOldAnimationActive = false;
  const original = w.HTMLElement.prototype.getBoundingClientRect;
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this === byKey('a') && !old.cancelled) sampledWhileOldAnimationActive = true;
    return original.call(this);
  };

  motion.update(() => { delete byKey('a').visualTop; reorder(list, ['a', 'b']); }, { animate: true });
  const next = animations.filter(item => item.element === byKey('a')).at(-1);
  assert.equal(sampledWhileOldAnimationActive, true);
  assert.equal(old.cancelled, true);
  assert.equal(next.frames[0].transform, 'translate(0px, 31px)');
  old.finish();
  assert.equal(next.cancelled, false, 'a stale finish cannot cancel the current transaction');
  motion.cancel();
  assert.ok(animations.every(item => item.cancelled));
  dom.window.close();
});

test('reduced motion and unsupported WAAPI skip rect reads and exit cloning', () => {
  const { dom, w, list, media, motion } = world();
  const row = list.firstElementChild;
  const originalRect = row.getBoundingClientRect;
  let rectReads = 0;
  row.getBoundingClientRect = (...args) => { rectReads++; return originalRect.apply(row, args); };
  const originalClone = w.Node.prototype.cloneNode;
  let cloneReads = 0;
  w.Node.prototype.cloneNode = function (...args) { cloneReads++; return originalClone.apply(this, args); };

  media.matches = true;
  motion.update(() => row.remove(), { animate: true, animateExits: true });
  assert.equal(rectReads, 0);
  assert.equal(cloneReads, 0);

  media.matches = false;
  delete w.Element.prototype.animate;
  motion.update(() => list.append(row), { animate: true, animateExits: true });
  assert.equal(rectReads, 0);
  assert.equal(cloneReads, 0);
  motion.dispose();
  dom.window.close();
});

test('eligible exit snapshots are inert, hidden, sanitized, and cleaned up', () => {
  const { dom, w, list, motion, animations } = world();
  list.firstElementChild.querySelector('button').setAttribute('onclick', 'window.fixtureExecuted = true');
  const image = w.document.createElement('img'); image.src = 'https://fixture.invalid/duplicate-request';
  const frame = w.document.createElement('iframe'); frame.src = 'https://fixture.invalid/embedded-view';
  list.firstElementChild.append(image, frame);
  const exiting = list.firstElementChild;
  motion.update(() => exiting.remove(), { animate: true, animateExits: true });
  const clone = w.document.querySelector('.pi-layout-motion-exit');
  assert.ok(clone, 'eligible exit has a visual-only copy');
  assert.equal(clone.id, '');
  assert.equal(clone.querySelector('[id]'), null);
  assert.equal(clone.getAttribute('aria-hidden'), 'true');
  assert.equal(clone.inert, true);
  assert.equal(clone.hasAttribute('inert'), true);
  assert.equal(clone.style.pointerEvents, 'none');
  assert.equal(clone.querySelector('button').disabled, true);
  assert.equal(clone.querySelector('[onclick], img, iframe'), null);
  const exit = animations.find(item => item.element === clone);
  exit.finish();
  assert.equal(clone.isConnected, false);
  assert.equal(exit.cancelled, true);
  motion.cancel();
  assert.equal(animations.every(item => item.cancelled), true);
  motion.dispose();
  dom.window.close();
});

test('exit snapshots remove form associations, executable handlers, and embedded resources', () => {
  const { dom, w, list, motion } = world();
  const row = list.firstElementChild;
  let customConnections = 0;
  w.customElements.define('layout-exit-probe', class extends w.HTMLElement {
    connectedCallback() { customConnections++; }
  });
  row.innerHTML = [
    '<form action="https://fixture.invalid/submit">',
    '<label for="exit-field">Field</label>',
    '<input id="exit-field" name="field" form="outside" contenteditable="true" style="background-image:url(https://fixture.invalid/background.png);color:red">',
    '<a href="https://fixture.invalid/link" onclick="window.fixtureExecuted = true">Link</a>',
    '</form>',
    '<style>@import url(https://fixture.invalid/import.css);</style>',
    '<base href="https://fixture.invalid/">',
    '<meta http-equiv="refresh" content="0;url=https://fixture.invalid/refresh">',
    '<video poster="https://fixture.invalid/poster"><source src="https://fixture.invalid/movie"><track src="https://fixture.invalid/captions"></video>',
    '<audio src="https://fixture.invalid/audio"></audio>',
    '<picture><source srcset="https://fixture.invalid/picture.webp"><img src="https://fixture.invalid/picture.png"></picture>',
    '<object data="https://fixture.invalid/object"><embed src="https://fixture.invalid/embed"></object>',
    '<webview src="https://fixture.invalid/webview"></webview>',
    '<iframe src="https://fixture.invalid/frame"></iframe>',
    '<script>window.fixtureExecuted = true</script>',
    '<link rel="stylesheet" href="https://fixture.invalid/stylesheet.css">',
  ].join('');
  row.append(w.document.createElement('layout-exit-probe'));
  const originalConnections = customConnections;
  motion.update(() => row.remove(), { animate: true, animateExits: true });
  const clone = w.document.querySelector('.pi-layout-motion-exit');
  assert.ok(clone);
  assert.equal(clone.hasAttribute('inert'), true);
  const unsafe = 'form[action], [form], [name], [for], [contenteditable], [href], [onclick], [is], style, base, meta, video, audio, source, track, object, embed, webview, iframe, img, script, link, layout-exit-probe';
  assert.equal(clone.matches(unsafe), false);
  assert.equal(clone.querySelector(unsafe), null);
  assert.equal(clone.querySelector('input')?.disabled, true);
  assert.equal(clone.querySelector('[id]'), null);
  assert.equal(customConnections, originalConnections, 'a custom-element clone cannot run connected lifecycle code');
  motion.dispose();
  dom.window.close();
});

test('a later list transaction preserves an in-flight exit snapshot at its current frame', () => {
  const { dom, w, list, motion, animations } = world();
  const row = list.firstElementChild;
  motion.update(() => row.remove(), { animate: true, animateExits: true });
  const clone = w.document.querySelector('.pi-layout-motion-exit');
  const exit = animations.find(item => item.element === clone);
  assert.ok(clone?.isConnected);
  assert.ok(exit);

  motion.update(() => {
    const added = w.document.createElement('div');
    added.dataset.key = 'c';
    added.textContent = 'C';
    list.append(added);
  }, { animate: true, animateExits: true });

  assert.equal(clone.isConnected, true, 'an unrelated update must not drop the visual currently exiting');
  assert.equal(exit.cancelled, false, 'the original exit animation continues instead of restarting');
  assert.equal(w.document.querySelectorAll('.pi-layout-motion-exit').length, 1);
  assert.ok(animations.find(item => item.element.dataset?.key === 'c'), 'new rows still get their own entry animation');
  motion.cancel();
  assert.equal(clone.isConnected, false);
  assert.equal(exit.cancelled, true);
  motion.dispose();
  dom.window.close();
});

test('non-animated removal never creates an exit snapshot', () => {
  const { dom, list, motion } = world();
  const row = list.firstElementChild;
  motion.update(() => row.remove(), { animate: false, animateExits: true });
  assert.equal(list.ownerDocument.querySelector('.pi-layout-motion-exit'), null);
  motion.dispose();
  dom.window.close();
});

test('enabling reduced motion immediately clears active exit snapshots', () => {
  const { dom, list, motion, media, animations, w } = world();
  const row = list.firstElementChild;
  motion.update(() => row.remove(), { animate: true, animateExits: true });
  const clone = w.document.querySelector('.pi-layout-motion-exit');
  const exit = animations.find(item => item.element === clone);
  assert.ok(clone?.isConnected);
  media.matches = true;
  media.dispatchEvent(new w.Event('change'));
  assert.equal(clone.isConnected, false);
  assert.equal(exit.cancelled, true);
  motion.dispose();
  dom.window.close();
});

test('detached animated nodes and containers release their own motion resources', async () => {
  const { dom, w, list, byKey, motion, animations } = world();
  motion.update(() => reorder(list, ['b', 'a']), { animate: true });
  const animationA = animations.find(item => item.element === byKey('a'));
  const animationB = animations.find(item => item.element === byKey('b'));
  byKey('a').remove();
  await new Promise(resolve => w.setTimeout(resolve, 0));
  assert.equal(animationA.cancelled, true);
  assert.equal(animationB.cancelled, false);
  list.remove();
  await new Promise(resolve => w.setTimeout(resolve, 0));
  assert.equal(animationB.cancelled, true);
  assert.equal(dom.window.document.querySelector('.pi-layout-motion-exit'), null);
  dom.window.close();
});

test('layout observers exist only while a FLIP or exit animation is active', () => {
  const { dom, w, list, motion } = world();
  const nativeObserve = w.MutationObserver.prototype.observe;
  const nativeDisconnect = w.MutationObserver.prototype.disconnect;
  let observes = 0;
  let disconnects = 0;
  w.MutationObserver.prototype.observe = function (...args) {
    observes++;
    return nativeObserve.apply(this, args);
  };
  w.MutationObserver.prototype.disconnect = function (...args) {
    disconnects++;
    return nativeDisconnect.apply(this, args);
  };
  assert.equal(observes, 0, 'idle list motion has no observer');
  motion.update(() => reorder(list, ['b', 'a']), { animate: true });
  assert.equal(observes, 1, 'multiple item animations share one transient observer');
  motion.cancel();
  assert.equal(disconnects, 1, 'cancel disconnects the observer when the transaction ends');
  motion.dispose();
  dom.window.close();
});

test('suspending layout motion keeps the final real DOM placement without a clone or animation', () => {
  const { dom, list, motion, animations } = world();
  const resume = motion.suspend();
  motion.update(() => reorder(list, ['b', 'a']), { animate: true, animateExits: true });
  assert.deepEqual([...list.children].map(row => row.dataset.key), ['b', 'a']);
  assert.equal(animations.length, 0);
  assert.equal(list.querySelector('.pi-layout-motion-exit'), null);
  resume();
  motion.dispose();
  dom.window.close();
});

test('workspace tab reorders animate only labels and release drag suspension before final placement', async () => {
  const fs = require('node:fs');
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), {
    url: 'http://127.0.0.1/', pretendToBeVisual: true,
  });
  const { window } = dom;
  Object.assign(global, { window, document: window.document, localStorage: window.localStorage,
    sessionStorage: window.sessionStorage, CustomEvent: window.CustomEvent, MutationObserver: window.MutationObserver,
    requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window) });
  window.matchMedia = () => ({ matches: false });
  const animations = [];
  window.Element.prototype.animate = function (frames, options) {
    const animation = { element: this, frames, options, cancel() { this.cancelled = true; } };
    animations.push(animation); return animation;
  };
  const nativeRect = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (!this.matches('.work-surface-tab')) return nativeRect.call(this);
    const left = [...this.parentElement.children].indexOf(this) * 100;
    return { left, top: 0, width: 100, height: 28, right: left + 100, bottom: 28 };
  };
  const { S } = await import('../public/state.js');
  S.workspaceGeneration = 1;
  const { initRightPane } = await import('../public/right-pane.js');
  const surfaces = await import('../public/ui/secondary-surface.js');
  surfaces.configureSecondaryPane(initRightPane(), { getScope: () => 'fixture', getIdentity: () => 'fixture' });
  let mounts = 0, disposals = 0;
  const open = id => surfaces.openSecondarySurface(id, (host, view) => {
    mounts++; host.textContent = id; view.onDispose(() => disposals++);
  }, { label: id });
  const first = open('motion-first'), second = open('motion-second');
  for (const animation of animations) animation.onfinish?.();
  animations.length = 0;
  const descriptors = surfaces.secondaryTabs();
  const firstId = descriptors.find(tab => tab.view === 'motion-first').id;
  const secondId = descriptors.find(tab => tab.view === 'motion-second').id;
  const firstNode = document.querySelector(`[data-tab-id="${firstId}"]`);
  const secondNode = document.querySelector(`[data-tab-id="${secondId}"]`);
  surfaces.moveSecondarySurface(secondId, firstId);
  assert.equal(animations.length, 2, 'the final label positions receive FLIP');
  assert.ok(animations.every(item => item.element.matches('.work-surface-tab')));
  assert.equal(mounts, 2); assert.equal(disposals, 0);
  firstNode.ondragstart({ target: firstNode, dataTransfer: { setData() {} } });
  assert.ok(animations.every(item => item.cancelled), 'drag start releases in-flight label transforms');
  const beforeDrop = animations.length;
  secondNode.ondrop({ preventDefault() {}, clientX: 0 });
  assert.equal(animations.length, beforeDrop + 2, 'drop resumes before the real placement transaction');
  assert.equal(first.isCurrent(), true); assert.equal(second.isCurrent(), true);
  assert.equal(disposals, 0, 'layout never owns a Surface instance');
  surfaces.configureSecondaryPane(null);
  dom.window.close();
});
