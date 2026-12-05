const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

function world(entry = 'ui/anchored-menu.js') {
  const dom = new JSDOM('<!doctype html><button id="trigger">Choose</button><button id="other">Other</button>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const animations = [];
  const media = new w.EventTarget();
  media.matches = false;
  w.matchMedia = () => media;
  w.Element.prototype.animate = function (frames, options) {
    const animation = { element: this, frames, options, cancelled: false, cancel() { this.cancelled = true; }, finish() { this.onfinish?.(); } };
    animations.push(animation);
    return animation;
  };
  const anchor = w.document.getElementById('trigger');
  anchor.getBoundingClientRect = () => ({ x: 40, y: 100, left: 40, top: 100, right: 180, bottom: 134, width: 140, height: 34 });
  w.eval(bundle(path.join(__dirname, '../public', entry)).code);
  return { w, dom, anchor, media, animations };
}

test('anchored close releases semantics immediately and a late exit cannot remove a reopened surface', () => {
  const { w, dom, anchor, animations } = world();
  const controller = w.createAnchoredMenu({ anchor, build(node) { node.innerHTML = '<button>Option</button>'; } });
  controller.open();
  const first = controller.element();
  controller.close();
  assert.equal(controller.isOpen(), false);
  assert.equal(anchor.hasAttribute('aria-controls'), false);
  assert.equal(first.inert, true, 'an exiting visual must leave keyboard and hit testing immediately');
  assert.equal(first.getAttribute('aria-hidden'), 'true');
  const oldCallbacks = animations.map(animation => animation.onfinish).filter(Boolean);
  controller.open();
  const second = controller.element();
  for (const finish of oldCallbacks) finish();
  assert.equal(second.isConnected, true);
  assert.equal(second.inert, false);
  assert.equal(w.document.querySelectorAll('#' + second.id).length, 1);
  controller.destroy();
  assert.equal(animations.every(animation => animation.cancelled), true);
  dom.window.close();
});

test('blur closes the anchored menu and destroy removes every visual', () => {
  const { w, dom, anchor } = world();
  const menu = w.createAnchoredMenu({ anchor, build(node) { node.innerHTML = '<button>Option</button>'; } });
  menu.open();
  w.dispatchEvent(new w.Event('blur'));
  assert.equal(menu.isOpen(), false);
  menu.destroy();
  assert.equal(w.document.querySelectorAll('.pi-anchored-menu').length, 0);
  dom.window.close();
});

test('an old action menu controller cannot close a new menu instance', () => {
  const { w, dom, anchor } = world('ui/action-menu.js');
  const old = w.openActionMenu(anchor, [{ label: 'Old' }]);
  const other = w.document.getElementById('other');
  w.openActionMenu(other, [{ label: 'New' }]);
  old.close();
  assert.equal(w.actionMenuOpen(), true);
  assert.equal(w.document.querySelector('#actionMenu .action-menu-label').textContent, 'New');
  w.closeActionMenu({ immediate: true });
  dom.window.close();
});

test('surface motion reverses from the painted matrix and cancels stale finish callbacks', () => {
  const { w, dom, anchor, animations } = world('ui/surface-motion.js');
  const panel = w.document.createElement('div');
  panel.innerHTML = '<button>Choice</button>';
  w.document.body.append(panel);
  const nativeStyle = w.getComputedStyle.bind(w);
  w.getComputedStyle = item => {
    const style = nativeStyle(item);
    if (item === panel) return { transform: 'matrix(0.97, 0, 0, 0.97, 0, -4)', getPropertyValue: name => style.getPropertyValue(name) };
    return style;
  };
  const motion = w.createSurfaceMotion(panel);
  motion.enter({ anchor, placement: 'above' });
  const oldFinish = animations[0].onfinish;
  let finished = 0;
  motion.exit(() => finished++);
  const exit = animations.findLast(animation => animation.element === panel);
  assert.equal(exit.frames[0].transform, 'matrix(0.97, 0, 0, 0.97, 0, -4)');
  oldFinish();
  assert.equal(finished, 0);
  exit.finish();
  assert.equal(finished, 1);
  assert.equal(animations.every(animation => animation.cancelled), true);
  assert.equal(panel.style.transformOrigin, '');
  dom.window.close();
});

test('reduced motion completes immediately and changing the preference settles an active exit', () => {
  const { w, dom, anchor, media, animations } = world('ui/surface-motion.js');
  const panel = w.document.createElement('div');
  w.document.body.append(panel);
  const motion = w.createSurfaceMotion(panel);
  media.matches = true;
  motion.enter({ anchor });
  assert.equal(animations.length, 0);
  media.matches = false;
  motion.enter({ anchor });
  let finished = 0;
  motion.exit(() => finished++);
  media.matches = true;
  media.dispatchEvent(new w.Event('change'));
  assert.equal(finished, 1);
  assert.equal(animations.every(animation => animation.cancelled), true);
  dom.window.close();
});

test('removing a surface during its animation cleans its handles without polling', async () => {
  const { w, dom, anchor, animations } = world('ui/surface-motion.js');
  const panel = w.document.createElement('div');
  w.document.body.append(panel);
  w.createSurfaceMotion(panel).enter({ anchor });
  panel.remove();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(animations.every(animation => animation.cancelled), true);
  dom.window.close();
});

test('a stable surface restores its cached anchor origin for reverse exit', () => {
  const { w, dom, anchor, animations } = world('ui/surface-motion.js');
  const panel = w.document.createElement('div');
  Object.defineProperty(panel, 'offsetWidth', { value: 200 });
  w.document.body.append(panel);
  const motion = w.createSurfaceMotion(panel);
  motion.enter({ anchor, placement: 'above' });
  const origin = panel.style.transformOrigin;
  animations[0].finish();
  assert.equal(panel.style.transformOrigin, '', 'settlement clears temporary inline style');
  motion.exit(() => {});
  assert.equal(panel.style.transformOrigin, origin, 'stable exit uses the actual last anchor origin');
  motion.cancel(); dom.window.close();
});

test('an offscreen anchor cannot leave a retiring node or scheduled focus behind', () => {
  const { w, dom, anchor, animations } = world();
  anchor.getBoundingClientRect = () => ({ left: 0, top: 900, bottom: 934, right: 100, height: 34, width: 100 });
  let after = 0;
  const menu = w.createAnchoredMenu({ anchor, onAfterClose() { after++; } });
  assert.equal(menu.open(), false);
  animations.forEach(animation => animation.finish());
  assert.equal(w.document.querySelectorAll('.pi-anchored-menu').length, 0);
  assert.equal(after, 1);
  menu.destroy(); dom.window.close();
});

test('reopening an action menu uses layout dimensions rather than a scaled drawing', () => {
  const { w, dom, anchor } = world('ui/action-menu.js');
  anchor.getBoundingClientRect = () => ({ left: 300, top: 100, right: 440, bottom: 134, width: 140, height: 34 });
  const original = w.Element.prototype.getBoundingClientRect;
  w.Element.prototype.getBoundingClientRect = function () {
    return this.classList.contains('action-menu') ? { left: 0, top: 0, width: 194, height: 116, bottom: 116, right: 194 } : original.call(this);
  };
  Object.defineProperty(w.HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return this.classList.contains('action-menu') ? 200 : 0; } });
  Object.defineProperty(w.HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.classList.contains('action-menu') ? 120 : 0; } });
  w.openActionMenu(anchor, [{ label: 'One' }]);
  w.closeActionMenu();
  w.openActionMenu(anchor, [{ label: 'One' }]);
  assert.equal(w.document.getElementById('actionMenu').style.left, '240px');
  w.closeActionMenu({ immediate: true }); dom.window.close();
});

test('usage refresh anchors against layout geometry during the same entrance', () => {
  const { w, dom, anchor, animations } = world('ui/usage-popover.js');
  anchor.getBoundingClientRect = () => ({ left: 940, top: 420, right: 980, bottom: 448, width: 40, height: 28 });
  Object.defineProperties(w.HTMLElement.prototype, {
    offsetWidth: { get() { return 340; } },
    offsetHeight: { get() { return 200; } },
  });
  const rect = w.HTMLElement.prototype.getBoundingClientRect;
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.id === 'messageUsagePopover' ? { width: 340, height: 200 } : rect.call(this);
  };
  w.toggleUsagePopover(anchor, [{ input: 12, output: 4 }]);
  const pop = w.document.getElementById('messageUsagePopover');
  const stable = [pop.style.left, pop.style.top, pop.style.transformOrigin];
  const entry = animations.find(animation => animation.element === pop);
  pop.getBoundingClientRect = () => ({ left: 690, top: 225, width: 319.6, height: 188 });
  w.updateUsagePopover(anchor, [{ input: 40, output: 20 }]);
  assert.deepEqual([pop.style.left, pop.style.top, pop.style.transformOrigin], stable);
  assert.equal(entry.cancelled, false);
  w.closeUsagePopover({ immediate: true });
  dom.window.close();
});

for (const entry of ['ui/popover.js', 'ui/usage-popover.js']) {
  for (const reason of ['immediate', 'reduced motion', 'unsupported WAAPI']) {
    test(`${entry} skips all exit cloning and style sampling on ${reason}`, () => {
      const { w, dom, anchor, media } = world(entry);
      const usage = entry.includes('usage');
      if (usage) w.toggleUsagePopover(anchor, [{ input: 12 }]);
      else {
        w.pop.innerHTML = '<button class="pop-item">Option</button>';
        w.openPop(anchor, { model: true });
      }
      if (reason === 'reduced motion') media.matches = true;
      if (reason === 'unsupported WAAPI') delete w.Element.prototype.animate;
      let clones = 0;
      let styleReads = 0;
      const clone = w.Node.prototype.cloneNode;
      const computed = w.getComputedStyle.bind(w);
      w.Node.prototype.cloneNode = function (deep) { clones++; return clone.call(this, deep); };
      w.getComputedStyle = (...args) => { styleReads++; return computed(...args); };
      const close = usage ? w.closeUsagePopover : w.closePop;
      close({ immediate: reason === 'immediate' });
      assert.equal(clones, 0);
      assert.equal(styleReads, 0);
      assert.equal(usage ? w.usagePopoverVisible() : w.popVisible(), false);
      assert.equal(w.document.getElementsByClassName(usage ? 'ui-usage-pop' : 'pop').length, 1);
      dom.window.close();
    });
  }
}
