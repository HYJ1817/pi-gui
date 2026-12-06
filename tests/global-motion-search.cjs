/* C7 uses the production module graph. Clock control only flushes the existing
 * search debounce; animation progress is held explicitly rather than slept. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

function world(entry = 'session-search.js') {
  const markup = entry === 'sidebar-search.js' ? fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8')
    : '<!doctype html><aside id="projectSidebar" class="project-sidebar search-open"><button id="trigger">Search</button><div id="slot"></div><div id="results"></div></aside>';
  const dom = new JSDOM(markup, {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://fixture',
  });
  const w = dom.window;
  if (entry === 'sidebar-search.js') {
    w.document.getElementById('projectSidebar').classList.add('search-open');
    w.document.getElementById('projectSidebar').insertAdjacentHTML('beforeend', '<button id="trigger">Search</button><div id="slot"></div><div id="results"></div>');
    w.ResizeObserver = class { observe() {} disconnect() {} };
  }
  const pending = [], timers = new Map(), animations = [];
  let nextTimer = 0;
  w.setTimeout = (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; };
  w.clearTimeout = id => timers.delete(id);
  w.fetch = url => new Promise(resolve => pending.push({ url, resolve }));
  const media = new w.EventTarget();
  media.matches = false;
  w.matchMedia = () => media;
  w.Element.prototype.animate = function (frames, options) {
    const animation = { node: this, frames, options, cancelled: false,
      cancel() { this.cancelled = true; }, finish() { this.onfinish?.(); } };
    animations.push(animation);
    return animation;
  };
  w.eval(bundle(path.join(__dirname, '../public', entry)).code);
  const results = w.document.getElementById('results');
  const input = entry === 'session-search.js' ? (() => {
    w.document.getElementById('slot').append(w.createSearchBar());
    return w.document.querySelector('input');
  })() : null;
  if (input) w.setSearchChangeHandler(() => w.renderSearchResults(results, { onPick() {} }));
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  async function flush() {
    for (const [id, timer] of [...timers]) if (timer.delay === 220) { timers.delete(id); timer.callback(); }
    await settle();
  }
  function type(value, composing = false) {
    input.value = value;
    input.dispatchEvent(new w.InputEvent('input', { bubbles: true, data: value, isComposing: composing }));
  }
  async function respond(items, request = pending.at(-1)) {
    assert.ok(request, 'search request exists');
    request.resolve({ status: 200, json: async () => ({ ok: true, results: items }) });
    await settle();
  }
  return { w, dom, input, results, pending, media, timers, animations, flush, type, respond, settle };
}

const result = (id, title = '中文会话') => ({ id, sessionId: 'native-' + id, title, updatedAt: 10,
  messageCount: 4, matchCount: 1, matches: [{ type: 'user', messageId: 'message-' + id, index: 1, snippet: '中文结果 ' + id }] });

test('composition keeps its focused field and ignores composing Escape including Chromium 229', async t => {
  const { w, dom, input, pending, type, flush } = world();
  t.after(() => dom.window.close());
  input.focus();
  input.dispatchEvent(new w.CompositionEvent('compositionstart', { bubbles: true }));
  type('zhongwen', true);
  const escape = new w.KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true });
  input.dispatchEvent(escape);
  await flush();
  assert.equal(input.value, 'zhongwen');
  assert.equal(w.document.activeElement, input);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(pending.length, 0, 'partial composition never starts a disk search');
});

test('composition commit searches final Chinese exactly once and ordinary Escape retains clear/close semantics', async t => {
  const { w, dom, input, pending, type, flush } = world();
  t.after(() => dom.window.close());
  input.dispatchEvent(new w.CompositionEvent('compositionstart', { bubbles: true }));
  type('中文', true);
  input.dispatchEvent(new w.CompositionEvent('compositionend', { bubbles: true, data: '中文' }));
  type('中文');
  await flush();
  assert.equal(pending.length, 1);
  assert.match(decodeURIComponent(pending[0].url), /q=中文/);
  let escaped = 0;
  w.document.addEventListener('keydown', event => { if (event.key === 'Escape') escaped++; });
  const press = () => input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  press();
  assert.equal(input.value, '');
  assert.equal(escaped, 0);
  press();
  assert.equal(escaped, 1, 'the second Escape reaches the existing sidebar close owner');
});

test('new input invalidates an older response before the debounce fires', async t => {
  const x = world(); t.after(() => x.dom.window.close());
  x.type('旧的'); await x.flush();
  const old = x.pending[0];
  x.type('新的');
  await x.respond([result('old')], old);
  assert.equal(x.results.querySelector('[data-session-id="old"]'), null);
  await x.flush(); await x.respond([result('new')]);
  assert.ok(x.results.querySelector('[data-session-id="new"]'));
});

test('composition that retains the same query restarts a cancelled pending search on commit', async t => {
  const x = world(); t.after(() => x.dom.window.close());
  x.type('中文');
  x.input.dispatchEvent(new x.w.CompositionEvent('compositionstart', { bubbles: true }));
  x.w.refreshSearch(); await x.flush();
  assert.equal(x.pending.length, 0);
  x.input.dispatchEvent(new x.w.CompositionEvent('compositionend', { bubbles: true, data: '中文' }));
  await x.flush();
  assert.equal(x.pending.length, 1);
});

test('result and match buttons retain identity, focus and order across overlapping queries and background refresh', async t => {
  const x = world(); t.after(() => x.dom.window.close());
  x.type('中文'); await x.flush(); await x.respond([result('a'), result('b')]);
  const a = x.results.querySelector('[data-session-id="a"]');
  const b = x.results.querySelector('[data-session-id="b"]');
  const hit = b.querySelector('.pj-sr-hit'); hit.focus();
  x.type('中文结果');
  assert.equal(b.isConnected, true, 'refresh keeps existing results visible while loading');
  await x.flush(); await x.respond([result('b', '新标题'), result('a')]);
  assert.equal(x.results.querySelector('[data-session-id="b"]'), b);
  assert.equal(x.results.querySelector('[data-session-id="a"]'), a);
  assert.equal(b.querySelector('.pj-sr-hit'), hit);
  assert.equal(x.w.document.activeElement, hit);
  x.w.refreshSearch(); await x.settle(); await x.respond([result('b', '再次更新'), result('a')]);
  assert.equal(x.w.document.activeElement, hit);
  assert.equal(x.input, x.w.document.querySelector('input'));
});

test('reset clears input, scope, pending debounce and late results synchronously', async t => {
  const x = world(); t.after(() => x.dom.window.close());
  x.type('中文'); await x.flush(); const request = x.pending[0];
  x.w.document.querySelector('[data-scope="all"]').click();
  x.w.resetSearch();
  assert.equal(x.input.value, '');
  assert.equal(x.w.currentScope(), 'active');
  assert.equal(x.w.document.querySelector('[data-scope="active"]').getAttribute('aria-pressed'), 'true');
  await x.respond([result('late')], request);
  assert.equal(x.results.children.length, 0);
});

test('search text and highlights remain text-only with hostile snippets', async t => {
  const x = world(); t.after(() => x.dom.window.close());
  x.type('中文'); await x.flush();
  const item = result('a', '<img src=x onerror=bad()>');
  item.matches[0].snippet = '<script>bad()</script> 中文';
  await x.respond([item]);
  assert.equal(x.results.querySelector('script,img'), null);
  assert.equal(x.results.querySelector('mark').textContent, '中文');
});

function geometry(node, height = 60) {
  node.getBoundingClientRect = () => ({ x: 20, y: 80, left: 20, top: 80, right: 220, bottom: 80 + height, width: 200, height });
  Object.defineProperty(node, 'offsetHeight', { configurable: true, get: () => height });
  Object.defineProperty(node, 'offsetWidth', { configurable: true, get: () => 200 });
}

test('search expansion changes real height and clip geometry with immediate business state', t => {
  const x = world('ui/search-motion.js'); t.after(() => x.dom.window.close());
  const bar = x.w.document.getElementById('slot'); bar.innerHTML = '<div class="pj-search-row"><input></div>';
  geometry(bar); geometry(bar.firstChild, 26);
  const anchor = x.w.document.getElementById('trigger'); geometry(anchor, 28);
  let updated = false;
  x.w.transitionSearchBar(bar, true, () => { updated = true; }, { anchor });
  assert.equal(updated, true);
  const height = x.animations.find(a => a.node === bar);
  assert.ok(height, 'the in-flow search owner animates its height');
  assert.equal(height.frames[0].height, '0px');
  assert.equal(height.frames.at(-1).height, '60px');
  assert.ok(height.options.duration >= 240 && height.options.duration <= 300);
  assert.ok(x.animations.some(a => a.frames.some(f => 'clipPath' in f)), 'input unfolds from a trigger-aligned clip');
  for (const animation of [...x.animations]) animation.finish();
  assert.equal(bar.getAttribute('style') || '', '');
});

test('search reversal takes over current height and stale completion cannot clear a new animation', t => {
  const x = world('ui/search-motion.js'); t.after(() => x.dom.window.close());
  const bar = x.w.document.getElementById('slot'); bar.innerHTML = '<div class="pj-search-row"><input></div>';
  geometry(bar); geometry(bar.firstChild, 26);
  x.w.transitionSearchBar(bar, true, () => {});
  const stale = x.animations[0].onfinish;
  geometry(bar, 31);
  x.w.transitionSearchBar(bar, false, () => {});
  const last = x.animations.findLast(a => a.node === bar);
  assert.equal(last.frames[0].height, '31px');
  stale?.();
  assert.equal(last.cancelled, false);
  last.finish();
  assert.equal(bar.getAttribute('style') || '', '');
  assert.equal(x.animations.every(a => a.cancelled), true);
});

test('reduced motion creates no WAAPI work or temporary search styles', t => {
  const x = world('ui/search-motion.js'); t.after(() => x.dom.window.close());
  const bar = x.w.document.getElementById('slot');
  x.media.matches = true;
  let updates = 0;
  x.w.transitionSearchBar(bar, true, () => updates++);
  x.w.transitionSearchBar(bar, false, () => updates++);
  assert.equal(updates, 2);
  assert.equal(x.animations.length, 0);
  assert.equal(bar.getAttribute('style'), null);
});

test('resize, media change and detached search owner cancel every local animation', async t => {
  const x = world('ui/search-motion.js'); t.after(() => x.dom.window.close());
  const bar = x.w.document.getElementById('slot'); bar.innerHTML = '<div class="pj-search-row"><input></div>';
  geometry(bar); geometry(bar.firstChild, 26);
  x.w.transitionSearchBar(bar, true, () => {});
  x.w.dispatchEvent(new x.w.Event('resize'));
  assert.equal(x.animations.every(a => a.cancelled), true);
  x.w.transitionSearchBar(bar, true, () => {});
  x.media.matches = true; x.media.dispatchEvent(new x.w.Event('change'));
  assert.equal(x.animations.every(a => a.cancelled), true);
  x.media.matches = false;
  x.w.transitionSearchBar(bar, true, () => {});
  bar.remove(); await x.settle();
  assert.equal(x.animations.every(a => a.cancelled), true);
});

function sidebarWorld() {
  const x = world('sidebar-search.js'), d = x.w.document;
  const sidebar = d.getElementById('projectSidebar'), trigger = d.getElementById('trigger');
  const bar = x.w.createSearchBar(); sidebar.append(bar);
  geometry(bar); geometry(bar.querySelector('.pj-search-row'), 26);
  const group = d.createElement('div'), groupHead = d.createElement('button');
  sidebar.append(group); group.append(groupHead);
  x.w.initSidebarSearch({ sidebar, navSearch: trigger, group, groupHead, ensureSidebarExpanded() {} });
  return { ...x, sidebar, trigger, bar, field: bar.querySelector('input') };
}

test('sidebar toggle closes semantics and restores focus immediately while its inert visual finishes', t => {
  const x = sidebarWorld(); t.after(() => x.dom.window.close());
  x.field.focus();
  x.w.closeSessionSearch();
  assert.equal(x.w.sessionSearchOpen(), false);
  assert.equal(x.trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(x.bar.inert, true);
  assert.equal(x.bar.getAttribute('aria-hidden'), 'true');
  assert.equal(x.w.document.activeElement, x.trigger);
  assert.ok(x.animations.length > 0);
  x.w.openSessionSearch();
  assert.equal(x.bar.inert, false);
  assert.equal(x.trigger.getAttribute('aria-expanded'), 'true');
  assert.equal(x.w.document.activeElement, x.field);
});

test('idempotent open keeps the current search animation and idempotent close cannot reveal a hidden bar', t => {
  const x = sidebarWorld(); t.after(() => x.dom.window.close());
  x.sidebar.classList.remove('search-open');
  x.w.closeSessionSearch();
  assert.equal(x.animations.length, 0);
  x.w.openSessionSearch();
  const count = x.animations.length;
  x.w.openSessionSearch();
  assert.equal(x.animations.length, count);
  assert.equal(x.animations.some(a => a.cancelled), false);
});
