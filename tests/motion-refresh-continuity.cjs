const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

function world({ attachments = false } = {}) {
  const dom = new JSDOM('<!doctype html><main id="list"></main>', {
    url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window, list = w.document.getElementById('list'), animations = [];
  const media = new w.EventTarget(); media.matches = false; w.matchMedia = () => media;
  const nativeStyle = w.getComputedStyle.bind(w);
  const current = node => animations.findLast(a => a.element === node && !a.cancelled);
  w.getComputedStyle = node => {
    const style = nativeStyle(node), a = current(node);
    return new Proxy(style, { get(target, key) {
      if (key === 'opacity' && a) return String(a.opacity);
      if (key === 'transform' && a) return `matrix(1, 0, 0, 1, ${a.dx}, ${a.dy})`;
      return Reflect.get(target, key);
    } });
  };
  w.Element.prototype.animate = function (frames, options) {
    const a = { element: this, frames, options, cancelled: false, dx: 0, dy: 0,
      opacity: frames[0].opacity ?? 1, currentTime: 0,
      cancel() { this.cancelled = true; }, finish() { this.onfinish?.(); } };
    animations.push(a); return a;
  };
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const a = current(this);
    const top = [...(this.parentElement?.children || [])].slice(0, this.parentElement ? [...this.parentElement.children].indexOf(this) : 0)
      .reduce((n, node) => n + (node.rowHeight || 40), 0) + (a?.dy || 0);
    const left = 10 + (a?.dx || 0), height = this.rowHeight || 40;
    if (this.hidden || this.closest('[hidden]')) return { left, top, width: 0, height: 0 };
    return { left, top, width: 200, height, right: left + 200, bottom: top + height };
  };
  w.eval(bundle(path.join(__dirname, attachments ? '../public/attachment-view.js' : '../public/ui/layout-motion.js')).code);
  const motion = !attachments && w.createLayoutMotion(list, { itemSelector: ':scope > [data-key]', keyFor: node => node.dataset.key });
  function add(key) { const row = w.document.createElement('div'); row.dataset.key = key; row.textContent = key; list.append(row); return row; }
  function entry(key = 'a') { let row; motion.update(() => { row = add(key); }, { animate: true }); return { row, a: current(row) }; }
  const close = () => { motion?.dispose?.(); dom.window.close(); };
  return { dom, w, list, animations, media, motion, add, entry, current, close };
}

test('ordinary text, status and count refresh preserves the running WAAPI handle and cleanup callback', () => {
  const f = world(), { row, a } = f.entry();
  a.currentTime = 87; a.opacity = .37; a.dy = 2;
  const finish = a.onfinish;
  f.motion.update(() => { row.textContent = 'Uploading 37% (1)'; });
  assert.equal(a.cancelled, false); assert.equal(a.currentTime, 87);
  assert.equal(a.onfinish, finish); assert.equal(f.current(row), a);
  assert.equal(f.animations.length, 1); assert.equal(f.w.getComputedStyle(row).opacity, '0.37');
  a.finish(); assert.equal(a.cancelled, true); f.close();
});

test('an explicitly animated but geometrically unchanged refresh preserves an entry instead of replaying it', () => {
  const f = world(), { row, a } = f.entry(); a.opacity = .24; a.dy = 3;
  f.motion.update(() => row.setAttribute('aria-busy', 'false'), { animate: true });
  assert.equal(a.cancelled, false); assert.equal(f.animations.length, 1); f.close();
});

test('real attachment upload progress and parse completion keep their original outer node and entry animation', () => {
  const f = world({ attachments: true }), options = { imageBlocked: false, remove() {} };
  const file = { id: 'upload-1', name: '说明.md', size: 100, loading: true };
  f.w.renderAttachmentTray(f.list, [], options);
  f.w.renderAttachmentTray(f.list, [file], { ...options, animateLayout: true });
  const row = f.list.firstElementChild, a = f.current(row); assert.ok(a);
  a.opacity = .31; a.dy = 2.5; a.currentTime = 70;
  file.size = 137;
  f.w.renderAttachmentTray(f.list, [file], options);
  assert.equal(f.list.firstElementChild, row); assert.equal(a.cancelled, false);
  file.loading = false; file.kind = 'text'; file.text = '# Parsed';
  f.w.renderAttachmentTray(f.list, [file], options);
  assert.equal(row.dataset.state, 'ready'); assert.equal(a.cancelled, false);
  assert.equal(f.animations.length, 1); assert.equal(a.options.duration, 280);
  a.finish(); assert.equal(a.cancelled, true); f.close();
});

for (const kind of ['session status', 'skill description', 'extension description']) {
  test(`${kind} refresh with unchanged order retains animation and node identity`, () => {
    const f = world(), { row, a } = f.entry();
    a.currentTime = 93; a.opacity = .48;
    f.motion.update(() => { row.replaceChildren(f.w.document.createTextNode(kind)); });
    assert.equal(f.list.firstElementChild, row); assert.equal(a.cancelled, false);
    assert.equal(a.currentTime, 93); assert.equal(f.animations.length, 1); f.close();
  });
}

test('insertion during an entry takes over its current visual position AND opacity, with stale callback isolation', () => {
  const f = world(), { row, a } = f.entry(); a.opacity = .42; a.dy = 2.25;
  const staleFinish = a.onfinish, before = row.getBoundingClientRect();
  f.motion.update(() => f.list.prepend(f.add('b')), { animate: true, animateExits: true });
  const next = f.current(row);
  assert.notEqual(next, a); assert.equal(a.cancelled, true);
  assert.equal(next.frames[0].opacity, .42); assert.equal(next.frames[1].opacity, 1);
  assert.equal(next.frames[0].transform, `translate(0px, ${before.top - 40}px)`);
  assert.equal(next.options.duration, 320);
  staleFinish(); assert.equal(next.cancelled, false);
  assert.equal(f.current(f.list.firstElementChild).options.duration, 280); f.close();
});

test('a size-changing content refresh retargets an affected running row without authorizing unrelated entrances', () => {
  const f = world(); const first = f.add('first'), { row, a } = f.entry();
  a.opacity = .63; a.dy = 1.5;
  f.motion.update(() => { first.rowHeight = 75; first.textContent = 'Wrapped description'; });
  const next = f.current(row); assert.notEqual(next, a); assert.equal(a.cancelled, true);
  assert.equal(next.frames[0].opacity, .63); assert.equal(next.frames[0].transform, 'translate(0px, -33.5px)');
  assert.equal(f.animations.length, 2); f.close();
});

test('continuous reorders retarget from each current painted frame', () => {
  const f = world(), a = f.add('a'), b = f.add('b');
  f.motion.update(() => f.list.prepend(b), { animate: true });
  const old = f.current(a); old.dy = -11; old.opacity = 1;
  const before = a.getBoundingClientRect().top;
  f.motion.update(() => f.list.prepend(a), { animate: true });
  const next = f.current(a); assert.equal(old.cancelled, true);
  assert.equal(next.frames[0].transform, `translate(0px, ${before}px)`);
  assert.equal(next.options.duration, 320); f.close();
});

test('removing an entering item creates an exit at its current opacity and cleans removed nodes and copies', () => {
  const f = world(), { row, a } = f.entry(); a.opacity = .18; a.dy = 3;
  f.motion.update(() => row.remove(), { animate: true, animateExits: true });
  const clone = f.w.document.querySelector('.pi-layout-motion-exit'), exit = f.current(clone);
  assert.equal(a.cancelled, true); assert.ok(clone); assert.equal(exit.frames[0].opacity, .18);
  assert.equal(clone.style.top, '3px'); assert.equal(exit.options.duration, 280);
  f.motion.update(() => {}); assert.equal(exit.cancelled, false);
  exit.finish(); assert.equal(clone.isConnected, false); f.close();
});

test('zero opacity is retained when an entering item immediately becomes an exit', () => {
  const f = world(), { row, a } = f.entry(); a.opacity = 0;
  f.motion.update(() => row.remove(), { animate: true, animateExits: true });
  assert.equal(f.current(f.w.document.querySelector('.pi-layout-motion-exit')).frames[0].opacity, 0); f.close();
});

for (const event of ['pi-gui:session-switch', 'pi-gui:workspace-generation', 'scroll']) {
  test(`${event} immediately cancels active motion and exits`, () => {
    const f = world(), { row, a } = f.entry();
    f.motion.update(() => { f.add('b'); row.remove(); }, { animate: true, animateExits: true });
    f.w.document.dispatchEvent(new f.w.Event(event));
    assert.equal(a.cancelled, true); assert.ok(f.animations.every(item => item.cancelled));
    assert.equal(f.w.document.querySelector('.pi-layout-motion-exit'), null); f.close();
  });
}

test('reduced motion, resize, drag suspension and disposal still release current handles', () => {
  const f = world(); let a = f.entry('a').a;
  f.media.matches = true; f.media.dispatchEvent(new f.w.Event('change')); assert.equal(a.cancelled, true);
  const count = f.animations.length; f.motion.update(() => f.add('b'), { animate: true }); assert.equal(f.animations.length, count);
  f.media.matches = false; a = f.entry('c').a;
  f.w.dispatchEvent(new f.w.Event('resize')); assert.equal(a.cancelled, true);
  a = f.entry('d').a; const resume = f.motion.suspend(); assert.equal(a.cancelled, true); resume();
  a = f.entry('e').a; f.motion.dispose(); assert.equal(a.cancelled, true); f.close();
});

test('loss of identity or visibility releases the affected handle after a DOM mutation', async () => {
  const f = world(), { row, a } = f.entry(); delete row.dataset.key;
  await new Promise(resolve => f.w.setTimeout(resolve, 0)); assert.equal(a.cancelled, true);
  const second = f.entry('b'); second.row.hidden = true;
  await new Promise(resolve => f.w.setTimeout(resolve, 0)); assert.equal(second.a.cancelled, true); f.close();
});

test('a padded tray first ResizeObserver notification does not confuse content and border box widths', () => {
  const f = world(); let notify;
  f.w.ResizeObserver = class { constructor(callback) { notify = callback; } observe() {} disconnect() {} };
  f.list.style.padding = '0 20px';
  const { a } = f.entry();
  notify([{ target: f.list, contentRect: { width: 160 } }]);
  assert.equal(a.cancelled, false, 'initial content-box delivery is not a real resize');
  const rect = f.list.getBoundingClientRect.bind(f.list);
  f.list.getBoundingClientRect = () => ({ ...rect(), width: 240 });
  notify([{ target: f.list, contentRect: { width: 200 } }]);
  assert.equal(a.cancelled, true, 'a real border-box width change still releases the handle'); f.close();
});

test('scrolling a sibling conversation stream cannot cancel a fixed attachment tray, while its own scroller still cancels', () => {
  const f = world(), { a } = f.entry();
  const stream = f.w.document.createElement('section'); f.w.document.body.append(stream);
  stream.dispatchEvent(new f.w.Event('scroll'));
  assert.equal(a.cancelled, false, 'a sibling follow/anchor write does not move the tray');
  f.list.dispatchEvent(new f.w.Event('scroll'));
  assert.equal(a.cancelled, true, 'scrolling the animated list still releases its current visual resources'); f.close();
});
