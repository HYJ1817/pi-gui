/* Actual sidebar controller/DOM behavior. Pointer capture, viewport/media and
 * storage are injected; nothing reads real projects, Pi, models or user data.
 * jsdom proves lifecycle/ARIA, not CSS layout or native Electron hit testing. */
const strictAssert = require('node:assert/strict');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
let assertions = 0;
const assert = new Proxy(strictAssert, {
  apply(target, self, args) { assertions++; return Reflect.apply(target, self, args); },
  get(target, name) {
    const value = target[name];
    return typeof value === 'function' ? (...args) => { assertions++; return value(...args); } : value;
  },
});
const publicRoot = path.resolve(__dirname, '../public');
const controllerCode = bundle(path.join(publicRoot, 'ui/sidebar-layout.js')).code;
const paneCode = bundle(path.join(publicRoot, 'right-pane.js')).code;
let passed = 0;
let failed = 0;
async function check(name, run) {
  try { await run(); passed++; console.log(' ok ' + name); }
  catch (error) { failed++; console.error(' FAIL ' + name + ': ' + error.stack); }
}
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(options = {}) {
  const dom = new JSDOM(`<!doctype html><div class="app">
    <aside id="projectSidebar" class="project-sidebar"><button id="collapse">Collapse</button></aside>
    <div id="sidebarResizeHandle" hidden></div><main id="workspace"></main>
    <div id="globalRail" hidden></div><div id="rightPaneResizer"></div>
    <section id="rightPane" hidden><div class="rp-viewport"></div></section>
    </div><div id="modal" hidden></div><div id="confirmLayer" hidden></div>`, {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  const d = w.document;
  const sidebar = d.getElementById('projectSidebar');
  const handle = d.getElementById('sidebarResizeHandle');
  const root = d.documentElement;
  w.innerWidth = options.width ?? 1320;
  sidebar.hidden = Boolean(options.collapsed);
  if (options.rootWidth) root.style.setProperty('--ds-sidebar-width', options.rootWidth, 'important');
  // jsdom/cssstyle currently drops custom-property !important. Restore the
  // actual pre-init priority rather than pretending it implements Chromium CSS.
  const originalPriority = root.style.getPropertyPriority('--ds-sidebar-width');
  const media = new Map();
  w.matchMedia = query => {
    if (!media.has(query)) {
      const result = new w.EventTarget();
      result.matches = query === '(pointer: fine)' ? options.fine !== false : Boolean(options.coarse);
      media.set(query, result);
    }
    return media.get(query);
  };
  let frameId = 0;
  const frames = new Map();
  w.requestAnimationFrame = fn => { const id = ++frameId; frames.set(id, fn); return id; };
  w.cancelAnimationFrame = id => frames.delete(id);
  const flush = () => {
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback(0);
  };
  const observers = [];
  w.ResizeObserver = class {
    constructor(fn) { this.fn = fn; this.nodes = new Set(); observers.push(this); }
    observe(node) { this.nodes.add(node); }
    disconnect() { this.nodes.clear(); }
  };
  const writes = [];
  const reads = [];
  const data = new Map();
  let refuseWrite = Boolean(options.refuseWrite);
  if (options.stored !== undefined) data.set('width', options.stored);
  const storage = options.storage === undefined ? {
    getItem(key) { reads.push(key); return data.get('width') ?? null; },
    setItem(key, value) {
      if (refuseWrite) throw new Error('fixture refused');
      data.set('width', value); writes.push({ key, value });
    },
  } : options.storage;
  let captured = null;
  let releases = 0;
  handle.setPointerCapture = id => {
    if (options.captureThrows) throw new Error('fixture capture refused');
    captured = id;
  };
  handle.hasPointerCapture = id => id === captured;
  handle.releasePointerCapture = id => {
    captured = null;
    releases++;
    if (options.releaseThrows) throw new Error('fixture capture already gone');
    pointer('lostpointercapture', 0, { pointerId: id }); // Test synchronous reentry.
  };
  if (options.noCapture) handle.setPointerCapture = undefined;
  const listeners = [];
  function track(target) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    target.addEventListener = (type, fn, settings) => {
      listeners.push({ target, type, fn, settings }); return add(type, fn, settings);
    };
    target.removeEventListener = (type, fn, settings) => {
      const index = listeners.findIndex(item => item.target === target && item.type === type && item.fn === fn && item.settings === settings);
      if (index !== -1) listeners.splice(index, 1);
      return remove(type, fn, settings);
    };
  }
  // Track controller-owned listeners only; jsdom itself may add document events.
  w.eval(controllerCode);
  for (const target of [w, d, handle, ...media.values()]) track(target);
  // Create the two media objects before init so their listeners are also tracked.
  for (const query of ['(pointer: fine)', '(pointer: coarse)']) if (!media.has(query)) track(w.matchMedia(query));
  const control = w.initSidebarLayout({ sidebar, handle, storage,
    isCollapsed: options.isCollapsed || (() => sidebar.hidden), onPersistenceError: options.onPersistenceError });
  function pointer(type, x = 275, extra = {}, target = handle) {
    const event = new w.MouseEvent(type, {
      bubbles: true, cancelable: true, button: extra.button ?? 0,
      buttons: extra.buttons ?? (type === 'pointerup' ? 0 : 1), clientX: x,
    });
    for (const [key, value] of Object.entries({ pointerId: 7, pointerType: 'mouse', isPrimary: true, ...extra })) {
      Object.defineProperty(event, key, { value });
    }
    target.dispatchEvent(event);
    return event;
  }
  function key(key, extra = {}) {
    const event = new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
    handle.dispatchEvent(event);
    return event;
  }
  function click(target = handle, type = 'click', detail = 1) {
    const event = new w.MouseEvent(type, { bubbles: true, cancelable: true, detail });
    target.dispatchEvent(event);
    return event;
  }
  return {
    dom, w, d, sidebar, handle, root, control, pointer, key, click, frames, flush, writes, reads, media, listeners, observers, originalPriority,
    setRefuseWrite(value) { refuseWrite = value; },
    state: () => control.getState(),
    resize(width) { w.innerWidth = width; w.dispatchEvent(new w.Event('resize')); },
    mediaChange(query, matches) { const item = media.get(query); item.matches = matches; item.dispatchEvent(new w.Event('change')); },
    rootWidth: () => root.style.getPropertyValue('--ds-sidebar-width'),
    localWidth: () => sidebar.style.getPropertyValue('--ds-sidebar-width'),
    dragListeners: () => listeners.filter(item => item.target !== handle && ['blur', 'pagehide', 'visibilitychange', 'keydown'].includes(item.type)),
    releases: () => releases,
    close() { control?.dispose(); dom.window.close(); },
  };
}

function cleanDrag(f) {
  assert.equal(f.state().dragging, false);
  assert.equal(f.d.body.classList.contains('sidebar-resizing'), false);
  assert.equal(f.handle.classList.contains('is-dragging'), false);
  assert.equal(f.localWidth(), '');
  assert.equal(f.frames.size, 0);
  assert.equal(f.dragListeners().length, 0);
}

(async () => {
  await check('width normalizer rejects empty/non-numeric/types and clamps rounded preferences independently of viewport', () => {
    const f = fixture();
    try {
      for (const value of [null, undefined, '', '   ', 'NaN', 'Infinity', NaN, Infinity, {}, [], true, Symbol('fixture')]) {
        assert.equal(f.w.normalizeSidebarWidth(value), 275, String(value));
      }
      for (const [value, expected] of [[224, 224], [-1, 224], ['300.6', 301], [480, 480], [99999, 480]]) {
        assert.equal(f.w.normalizeSidebarWidth(value), expected);
      }
      assert.equal(f.w.sidebarWidthForViewport(480, 1000), 360);
      assert.equal(f.w.sidebarWidthForViewport(480, 900), 240);
      assert.equal(f.w.sidebarWidthForViewport(480, 901), 261);
      assert.equal(f.w.sidebarWidthForViewport(224, NaN), 224);
    } finally { f.close(); }
  });

  await check('preference read never writes; default/invalid/unavailable are distinct from stored', () => {
    const f = fixture();
    try {
      const read = f.w.readSidebarWidthPreference;
      assert.equal(read({ getItem: () => null }).status, 'default');
      assert.equal(read({ getItem: () => '' }).status, 'invalid');
      assert.equal(read({ getItem: () => '300' }).status, 'stored');
      assert.equal(read({ getItem: () => '300' }).width, 300);
      assert.equal(read({ getItem() { throw new Error('private'); } }).status, 'unavailable');
      assert.equal(read(null).status, 'unavailable');
      assert.equal(f.writes.length, 0);
      assert.equal(f.reads.length, 1);
      assert.throws(() => f.w.writeSidebarWidthPreference(300, null), /storage unavailable/);
      assert.throws(() => f.w.writeSidebarWidthPreference(300, { setItem() { throw new Error('refused'); } }), /refused/);
      const calls = [];
      assert.equal(f.w.writeSidebarWidthPreference(300.6, { setItem: (...args) => calls.push(args) }), 301);
      assert.equal(calls[0][0], f.w.SIDEBAR_WIDTH_STORAGE_KEY);
      assert.equal(calls[0][1], '301');
    } finally { f.close(); }
  });

  await check('init uses 275px, real separator ARIA and tab stop without changing collapsed owner or rail', () => {
    const f = fixture();
    try {
      assert.equal(f.state().preferredWidth, 275);
      assert.equal(f.rootWidth(), '275px');
      assert.equal(f.handle.getAttribute('role'), 'separator');
      assert.equal(f.handle.getAttribute('aria-orientation'), 'vertical');
      assert.equal(f.handle.getAttribute('aria-controls'), 'projectSidebar');
      assert.equal(f.handle.getAttribute('aria-valuemin'), '224');
      assert.equal(f.handle.getAttribute('aria-valuemax'), '480');
      assert.equal(f.handle.getAttribute('aria-valuenow'), '275');
      assert.equal(f.handle.getAttribute('aria-valuetext'), '275 像素');
      assert.ok(f.handle.getAttribute('aria-label'));
      assert.equal(f.handle.hidden, false);
      assert.equal(f.handle.tabIndex, 0);
      assert.equal(f.sidebar.hidden, false);
      assert.equal(f.d.getElementById('globalRail').hidden, true);
      assert.equal(f.writes.length, 0);
    } finally { f.close(); }
  });

  await check('saved preferred width survives desktop clamps, <=900 responsive geometry, settings and return to wide', () => {
    const f = fixture({ width: 1000, stored: '450' });
    try {
      assert.equal(f.state().preferredWidth, 450);
      assert.equal(f.state().effectiveWidth, 360);
      assert.equal(f.handle.getAttribute('aria-valuemax'), '360');
      f.sidebar.classList.add('settings-mode');
      f.control.reconcile();
      assert.equal(f.state().effectiveWidth, 360);
      for (const width of [900, 700]) {
        f.resize(width);
        assert.equal(f.state().effectiveWidth, 240);
        assert.equal(f.state().preferredWidth, 450);
        assert.equal(f.handle.hidden, true);
        assert.equal(f.handle.tabIndex, -1);
        assert.equal(f.handle.getAttribute('aria-disabled'), 'true');
      }
      f.resize(901);
      assert.equal(f.state().effectiveWidth, 261);
      f.resize(1320);
      assert.equal(f.state().effectiveWidth, 450);
      assert.equal(f.handle.hidden, false);
      assert.equal(f.writes.length, 0);
    } finally { f.close(); }
  });

  await check('mouse/pen primary desktop gating rejects touch, coarse, secondary buttons/pointers and modifiers', () => {
    const f = fixture();
    try {
      for (const extra of [{ pointerType: 'touch' }, { pointerType: '' }, { pointerType: 'unknown' }, { isPrimary: false }, { button: 2 }]) {
        assert.equal(f.pointer('pointerdown', 275, extra).defaultPrevented, false);
        cleanDrag(f);
      }
      f.mediaChange('(pointer: coarse)', true);
      assert.equal(f.handle.hidden, true);
      f.pointer('pointerdown');
      cleanDrag(f);
      f.mediaChange('(pointer: coarse)', false);
      f.mediaChange('(pointer: fine)', false);
      assert.equal(f.state().enabled, false);
      f.mediaChange('(pointer: fine)', true);
      assert.equal(f.pointer('pointerdown', 275, { pointerType: 'pen' }).defaultPrevented, true);
      assert.equal(f.state().dragging, true);
      f.pointer('pointercancel');
      cleanDrag(f);
    } finally { f.close(); }
  });

  for (const options of [{ noCapture: true }, { captureThrows: true }]) {
    await check('capture unavailable/refused starts no drag resource: ' + Object.keys(options)[0], () => {
      const f = fixture(options);
      try {
        const count = f.listeners.length;
        f.pointer('pointerdown');
        f.pointer('pointermove', 400);
        cleanDrag(f);
        assert.equal(f.listeners.length, count);
        assert.equal(f.writes.length, 0);
        assert.equal(f.rootWidth(), '275px');
      } finally { f.close(); }
    });
  }

  await check('RAF combines pointer moves on the aside only; commit writes root/preference once', () => {
    const f = fixture();
    try {
      let localWrites = 0;
      let rootWrites = 0;
      const localSet = f.sidebar.style.setProperty.bind(f.sidebar.style);
      f.sidebar.style.setProperty = (...args) => { localWrites++; return localSet(...args); };
      const rootSet = f.root.style.setProperty.bind(f.root.style);
      f.root.style.setProperty = (...args) => { rootWrites++; return rootSet(...args); };
      f.pointer('pointerdown');
      for (const x of [300, 320, 340, 365]) f.pointer('pointermove', x);
      assert.equal(f.frames.size, 1);
      assert.equal(f.rootWidth(), '275px');
      assert.equal(f.localWidth(), '');
      assert.equal(f.writes.length, 0);
      f.flush();
      assert.equal(f.localWidth(), '365px');
      assert.equal(f.rootWidth(), '275px');
      assert.equal(f.handle.getAttribute('aria-valuenow'), '365');
      assert.equal(f.state().preferredWidth, 275);
      assert.equal(localWrites, 1);
      assert.equal(rootWrites, 0);
      f.pointer('pointerup', 370);
      cleanDrag(f);
      assert.equal(f.rootWidth(), '370px');
      assert.equal(f.state().preferredWidth, 370);
      assert.equal(f.writes.length, 1);
      assert.equal(f.writes[0].value, '370');
      assert.equal(rootWrites, 1);
      assert.equal(f.releases(), 1);
    } finally { f.close(); }
  });

  await check('2px jitter and out/back gestures never rewrite the saved preferred width', () => {
    const f = fixture({ stored: '450', width: 1000 });
    try {
      f.pointer('pointerdown', 360);
      f.pointer('pointermove', 362);
      f.flush();
      assert.equal(f.localWidth(), '');
      f.pointer('pointerup', 362);
      cleanDrag(f);
      assert.equal(f.writes.length, 0);
      assert.equal(f.state().preferredWidth, 450);
      f.pointer('pointerdown', 360);
      f.pointer('pointermove', 500);
      f.flush();
      f.pointer('pointerup', 360);
      cleanDrag(f);
      assert.equal(f.state().preferredWidth, 450);
      assert.equal(f.writes.length, 0);
    } finally { f.close(); }
  });

  await check('pointerup flushes its final clientX even before the queued movement frame', () => {
    const f = fixture();
    try {
      f.pointer('pointerdown');
      f.pointer('pointermove', 300);
      f.pointer('pointerup', 390);
      cleanDrag(f);
      assert.equal(f.rootWidth(), '390px');
      assert.equal(f.writes[0].value, '390');
      f.pointer('pointerdown', 390);
      f.pointer('pointerup', 350);
      assert.equal(f.rootWidth(), '350px');
      assert.equal(f.writes.length, 2);
    } finally { f.close(); }
  });

  await check('drag starts from effective width and clamps both ends, unrelated pointer events are ignored', () => {
    const f = fixture({ width: 1000, stored: '450' });
    try {
      f.pointer('pointerdown', 360);
      f.pointer('pointermove', 0, { pointerId: 8 });
      f.pointer('pointercancel', 0, { pointerId: 8 });
      assert.equal(f.state().dragging, true);
      assert.equal(f.frames.size, 0);
      f.pointer('pointermove', 310);
      f.flush();
      assert.equal(f.state().effectiveWidth, 310);
      f.pointer('pointermove', -500);
      f.flush();
      assert.equal(f.state().effectiveWidth, 224);
      f.pointer('pointermove', 9999);
      f.flush();
      assert.equal(f.state().effectiveWidth, 360);
      f.pointer('pointerup', 300);
      cleanDrag(f);
      assert.equal(f.state().preferredWidth, 300);
      assert.equal(f.writes[0].value, '300');
    } finally { f.close(); }
  });

  for (const cause of ['pointercancel', 'lostpointercapture', 'blur', 'visibilitychange', 'pagehide', 'buttons-lost', 'Escape', 'collapse', 'resize', 'media', 'dispose']) {
    await check('cancel restores preference and releases capture/classes/frames/listeners: ' + cause, () => {
      const f = fixture({ stored: '320' });
      try {
        f.d.body.style.cursor = 'wait';
        f.d.body.style.userSelect = 'text';
        f.pointer('pointerdown', 320);
        f.pointer('pointermove', 380);
        f.flush();
        f.pointer('pointermove', 400);
        assert.equal(f.localWidth(), '380px');
        assert.equal(f.dragListeners().length, 4);
        if (['pointercancel', 'lostpointercapture'].includes(cause)) f.pointer(cause, 400);
        else if (cause === 'blur' || cause === 'pagehide') f.w.dispatchEvent(new f.w.Event(cause));
        else if (cause === 'visibilitychange') {
          Object.defineProperty(f.d, 'visibilityState', { value: 'hidden' });
          f.d.dispatchEvent(new f.w.Event('visibilitychange'));
        } else if (cause === 'buttons-lost') f.pointer('pointermove', 400, { buttons: 0 });
        else if (cause === 'Escape') assert.equal(f.key('Escape').defaultPrevented, true);
        else if (cause === 'collapse') { f.sidebar.hidden = true; f.control.reconcile(); }
        else if (cause === 'resize') f.resize(900);
        else if (cause === 'media') f.mediaChange('(pointer: coarse)', true);
        else f.control.dispose();
        cleanDrag(f);
        assert.equal(f.state().preferredWidth, 320);
        assert.equal(f.state().effectiveWidth, cause === 'resize' ? 240 : 320);
        assert.equal(f.writes.length, 0);
        assert.equal(f.d.body.style.cursor, 'wait');
        assert.equal(f.d.body.style.userSelect, 'text');
        if (cause !== 'dispose') assert.equal(f.rootWidth(), cause === 'resize' ? '240px' : '320px');
        assert.equal(f.releases(), 1);
      } finally { f.close(); }
    });
  }

  await check('release refusal and synchronous lostcapture reentry do not skip any local cleanup', () => {
    const f = fixture({ releaseThrows: true });
    try {
      f.pointer('pointerdown');
      f.pointer('pointermove', 350);
      f.pointer('pointerup', 350);
      cleanDrag(f);
      assert.equal(f.writes.length, 1);
      assert.equal(f.releases(), 1);
      assert.equal(f.state().preferredWidth, 350);
    } finally { f.close(); }
  });

  await check('drag click is suppressed before app handlers; next deliberate pointer gesture and keyboard click survive', () => {
    const f = fixture();
    try {
      let clicks = 0;
      f.d.querySelector('.app').onclick = () => clicks++;
      f.pointer('pointerdown');
      f.pointer('pointermove', 350);
      f.pointer('pointerup', 350);
      assert.equal(f.click(f.sidebar).defaultPrevented, true);
      assert.equal(clicks, 0);
      f.pointer('pointerdown', 350);
      f.pointer('pointerup', 400);
      f.click(f.sidebar, 'click', 0);
      assert.equal(clicks, 1, 'keyboard activation was swallowed');
      f.pointer('pointerdown', 0, {}, f.sidebar);
      f.click(f.sidebar);
      assert.equal(clicks, 2, 'the next intentional pointer click was swallowed');
      f.click();
      assert.equal(clicks, 2, 'rail click bubbled into application toggles');
    } finally { f.close(); }
  });

  await check('keyboard Arrow/Shift/Home/End and double-click use effective geometry and persist explicit changes', () => {
    const f = fixture();
    try {
      assert.equal(f.key('ArrowRight').defaultPrevented, true);
      assert.equal(f.state().preferredWidth, 287);
      f.key('ArrowLeft', { shiftKey: true });
      assert.equal(f.state().preferredWidth, 247);
      f.key('Home');
      assert.equal(f.state().preferredWidth, 224);
      f.key('End');
      assert.equal(f.state().preferredWidth, 480);
      const writes = f.writes.length;
      f.key('ArrowRight');
      f.key('ArrowLeft', { ctrlKey: true });
      f.key('ArrowLeft', { metaKey: true });
      f.key('ArrowLeft', { altKey: true });
      assert.equal(f.writes.length, writes);
      assert.equal(f.key('Enter').defaultPrevented, false);
      f.click(f.handle, 'dblclick', 2);
      assert.equal(f.state().preferredWidth, 275);
      assert.equal(f.rootWidth(), '275px');
      assert.equal(f.writes.length, writes + 1);
      f.resize(900);
      f.key('ArrowRight');
      f.click(f.handle, 'dblclick', 2);
      assert.equal(f.writes.length, writes + 1, 'disabled narrow rail changed preference');
    } finally { f.close(); }
  });

  await check('clamped End/Arrow at max do not erase a wider saved preference; reset remains explicit', () => {
    const f = fixture({ stored: '480', width: 1000 });
    try {
      f.key('End'); f.key('ArrowRight');
      assert.equal(f.state().preferredWidth, 480);
      assert.equal(f.writes.length, 0);
      assert.equal(f.control.resetWidth().preferredWidth, 275);
      assert.equal(f.writes[0].value, '275');
      f.resize(1320);
      assert.equal(f.rootWidth(), '275px');
    } finally { f.close(); }
  });

  await check('failed storage writes remain observable memory-only and a subsequent explicit save recovers', () => {
    const f = fixture({ refuseWrite: true });
    try {
      f.key('ArrowRight');
      assert.equal(f.state().preferredWidth, 287);
      assert.equal(f.rootWidth(), '287px');
      assert.equal(f.state().persistence, 'failed');
      assert.equal(f.state().persistenceCode, 'write-refused');
      assert.equal(f.writes.length, 0);
      f.resize(900); f.resize(1320);
      assert.equal(f.state().preferredWidth, 287);
      assert.equal(f.state().persistence, 'failed');
      f.setRefuseWrite(false);
      const state = f.control.resetWidth();
      assert.equal(state.persistence, 'stored');
      assert.equal(state.persistenceCode, null);
      assert.equal(f.writes.length, 1);
    } finally { f.close(); }
  });

  await check('persistence callback receives only a structured code and callback failure cannot interrupt drag cleanup', () => {
    const notices = [];
    const f = fixture({ refuseWrite: true, onPersistenceError(detail) {
      notices.push(detail); throw new Error('fixture presentation refused');
    } });
    try {
      f.pointer('pointerdown'); f.pointer('pointerup', 350);
      cleanDrag(f);
      assert.equal(f.rootWidth(), '350px');
      assert.equal(f.state().persistence, 'failed');
      assert.equal(notices.length, 1);
      assert.deepEqual(Object.keys(notices[0]), ['code']);
      assert.equal(notices[0].code, 'write-refused');
      f.setRefuseWrite(false);
      f.control.resetWidth();
      assert.equal(notices.length, 1);
      assert.equal(f.state().persistence, 'stored');
    } finally { f.close(); }
  });

  await check('drag-session Escape captures the original input target and removes itself before normal shortcuts resume', () => {
    const f = fixture({ stored: '310' });
    try {
      const input = f.d.createElement('input');
      f.d.getElementById('workspace').appendChild(input);
      let shortcutCalls = 0;
      let otherKeyCalls = 0;
      input.addEventListener('keydown', event => {
        if (event.key === 'Escape') shortcutCalls++;
        else otherKeyCalls++;
      });
      const dispatch = key => {
        const event = new f.w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        f.d.activeElement.dispatchEvent(event);
        return event;
      };
      input.focus();
      assert.equal(f.d.activeElement, input);
      assert.equal(f.pointer('pointerdown', 310).defaultPrevented, true);
      assert.equal(f.d.activeElement, input);
      assert.equal(f.dragListeners().length, 4);
      assert.equal(dispatch('x').defaultPrevented, false);
      assert.equal(otherKeyCalls, 1);
      assert.equal(f.state().dragging, true);
      f.pointer('pointermove', 360); f.flush();
      assert.equal(f.localWidth(), '360px');
      f.pointer('pointermove', 380); // Also abandon a pending animation frame.
      assert.equal(f.frames.size, 1);
      assert.equal(dispatch('Escape').defaultPrevented, true);
      cleanDrag(f);
      assert.equal(shortcutCalls, 0, 'original Composer shortcut must not see drag cancellation');
      assert.equal(f.d.activeElement, input);
      assert.equal(f.rootWidth(), '310px');
      assert.equal(f.state().preferredWidth, 310);
      assert.equal(f.writes.length, 0);
      assert.equal(f.releases(), 1);
      assert.equal(f.handle.hasPointerCapture(7), false);
      assert.equal(f.handle.hasAttribute('data-hint-dismissed'), true);
      f.pointer('pointerup', 380);
      assert.equal(f.writes.length, 0, 'late pointerup cannot commit the cancelled session');
      assert.equal(dispatch('Escape').defaultPrevented, false);
      assert.equal(shortcutCalls, 1, 'normal input shortcut resumes immediately after cleanup');
      f.pointer('pointerdown', 310); f.pointer('pointerup', 330);
      cleanDrag(f);
      assert.equal(f.writes.length, 1);
      assert.equal(dispatch('Escape').defaultPrevented, false);
      assert.equal(shortcutCalls, 2, 'committed sessions remove the capture listener too');
    } finally { f.close(); }
  });

  await check('drag leaves IME Escape to the focused Composer and still handles the next ordinary Escape', () => {
    const f = fixture();
    try {
      const input = f.d.createElement('textarea'); f.d.getElementById('workspace').append(input); input.focus();
      let reached = 0; input.addEventListener('keydown', () => reached++);
      f.pointer('pointerdown');
      for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
        const e = new f.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...composition });
        input.dispatchEvent(e);
        assert.equal(e.defaultPrevented, false); assert.equal(f.state().dragging, true);
      }
      assert.equal(reached, 2);
      const escape = new f.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      input.dispatchEvent(escape);
      assert.equal(escape.defaultPrevented, true); assert.equal(reached, 2); cleanDrag(f);
    } finally { f.close(); }
  });

  await check('maximized workspace leaves the visible sidebar hit target uncovered without persisting the temporary pane width', async () => {
    const f = fixture();
    try {
      const app = f.d.querySelector('.app'), panel = f.d.getElementById('rightPane');
      Object.defineProperty(app, 'clientWidth', { value: 1320 });
      f.handle.getBoundingClientRect = () => ({ width: f.handle.hidden ? 0 : 8 });
      f.sidebar.getBoundingClientRect = () => ({ width: f.state().effectiveWidth });
      f.w.eval(paneCode); const pane = f.w.initRightPane(); pane.open('files'); pane.setMaximized(true);
      assert.equal(panel.style.width, '1037px'); assert.equal(pane.width(), 392);
      f.sidebar.hidden = true; f.control.reconcile();
      for (const observer of f.observers) if (observer.nodes.has(f.sidebar)) observer.fn();
      assert.equal(panel.style.width, '1037px', 'no synchronous resize of an observed element');
      f.flush();
      assert.equal(panel.style.width, '1320px'); pane.setMaximized(false); assert.equal(panel.style.width, '392px');
    } finally { f.close(); }
  });

  await check('hover/focus hint can be dismissed with Escape without changing width or collapsed state', () => {
    const f = fixture();
    try {
      assert.equal(f.key('Escape').defaultPrevented, true);
      assert.equal(f.handle.hasAttribute('data-hint-dismissed'), true);
      assert.equal(f.sidebar.hidden, false);
      assert.equal(f.state().preferredWidth, 275);
      assert.equal(f.writes.length, 0);
      f.handle.dispatchEvent(new f.w.Event('pointerleave'));
      assert.equal(f.handle.hasAttribute('data-hint-dismissed'), false);
      f.key('Escape');
      f.handle.dispatchEvent(new f.w.Event('blur'));
      assert.equal(f.handle.hasAttribute('data-hint-dismissed'), false);
    } finally { f.close(); }
  });

  await check('injected collapsed source remains authoritative; reconcile only projects handle availability', () => {
    let collapsed = true;
    const f = fixture({ isCollapsed: () => collapsed });
    try {
      assert.equal(f.handle.hidden, true);
      assert.equal(f.sidebar.hidden, false, 'controller overwrote the owner');
      collapsed = false;
      f.control.reconcile();
      assert.equal(f.handle.hidden, false);
      f.pointer('pointerdown');
      f.pointer('pointermove', 330);
      f.flush();
      collapsed = true;
      f.control.reconcile();
      cleanDrag(f);
      assert.equal(f.sidebar.hidden, false);
      assert.equal(f.handle.hidden, true);
      assert.equal(f.d.querySelector('.app').classList.contains('sidebar-collapsed'), false);
      assert.equal(f.writes.length, 0);
    } finally { f.close(); }
  });

  await check('dispose is idempotent, removes every owned listener and restores only its own root variable', () => {
    const f = fixture({ rootWidth: '310px' });
    try {
      f.pointer('pointerdown'); f.pointer('pointerup', 320);
      f.control.dispose(); f.control.dispose();
      cleanDrag(f);
      assert.equal(f.rootWidth(), '310px');
      assert.equal(f.root.style.getPropertyPriority('--ds-sidebar-width'), f.originalPriority);
      assert.equal(f.listeners.length, 0);
      const writes = f.writes.length;
      f.key('ArrowRight'); f.pointer('pointerdown'); f.control.resetWidth();
      assert.equal(f.writes.length, writes);
    } finally { f.close(); }
    const other = fixture();
    try {
      other.root.style.setProperty('--ds-sidebar-width', '444px');
      other.control.dispose();
      assert.equal(other.rootWidth(), '444px');
    } finally { other.close(); }
  });

  await check('existing right-pane owner observes sidebar and occludes native views for sidebar drag until fresh bounds', async () => {
    const f = fixture();
    try {
      const app = f.d.querySelector('.app');
      const paneRoot = f.d.getElementById('rightPane');
      const viewport = paneRoot.querySelector('.rp-viewport');
      const rect = width => ({ left: 0, top: 0, width, height: 600 });
      Object.defineProperty(app, 'clientWidth', { value: 1320 });
      f.sidebar.getBoundingClientRect = () => rect(f.state().effectiveWidth);
      paneRoot.getBoundingClientRect = () => rect(392);
      viewport.getBoundingClientRect = () => ({ ...rect(392), left: f.state().effectiveWidth + 640 });
      f.w.eval(paneCode);
      const pane = f.w.initRightPane();
      pane.open('browser');
      f.flush(); await tick(); f.flush();
      assert.equal(pane.isOccluded(), false);
      assert.ok(f.observers.some(observer => observer.nodes.has(f.sidebar)), 'existing pane observer stopped watching sidebar');
      let lastBoundsWidth = null;
      const unlisten = pane.onViewport(bounds => { lastBoundsWidth = bounds.x; });
      f.pointer('pointerdown');
      await tick();
      assert.equal(pane.isOccluded(), true);
      f.pointer('pointermove', 320);
      f.flush();
      // ResizeObserver schedules width reconciliation; bounds follow that write.
      for (const observer of f.observers) if (observer.nodes.has(f.sidebar)) observer.fn();
      f.flush(); f.flush();
      assert.equal(lastBoundsWidth, 960);
      f.pointer('pointerup', 320);
      await tick();
      assert.equal(pane.isOccluded(), true, 'native view revealed before refreshed bounds');
      f.flush();
      assert.equal(pane.isOccluded(), false);
      for (const name of ['rp-resizing', 'workbench-resizing']) {
        f.d.body.classList.add(name, 'sidebar-resizing');
        await tick();
        assert.equal(pane.isOccluded(), true);
        f.d.body.classList.remove('sidebar-resizing');
        await tick(); f.flush();
        assert.equal(pane.isOccluded(), true, 'one resize owner revealed another active owner');
        f.d.body.classList.remove(name);
        await tick(); f.flush();
        assert.equal(pane.isOccluded(), false);
      }
      unlisten();
    } finally { f.close(); }
  });

  console.log(`Sidebar layout: ${passed}/${passed + failed} cases; assertions=${assertions}; failed=${failed}`);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
