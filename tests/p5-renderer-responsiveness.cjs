/* P5: observable row lookup cost and obsolete search transport cancellation.
 * Production module graph; TEMP-free, offline DOM fixtures; no elapsed sleeps. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const pub = path.join(process.env.P5_RENDERER_SOURCE_ROOT || path.resolve(__dirname, '..'), 'public');
const settle = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };

function searchWorld(t) {
  const dom = new JSDOM('<!doctype html><div id="bar"></div><div id="results"></div>', {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://fixture',
  });
  t.after(() => dom.window.close());
  const w = dom.window, pending = [], timers = new Map();
  let next = 0;
  w.setTimeout = (fn, delay) => { const id = ++next; timers.set(id, { fn, delay }); return id; };
  w.clearTimeout = id => timers.delete(id);
  // Deliberately allow a late response even after abort: request fencing must
  // continue to protect the UI when a transport cannot stop in time.
  w.fetch = (url, init) => new Promise(resolve => pending.push({ url, init, resolve }));
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.eval(bundle(path.join(pub, 'session-search.js')).code);
  w.document.getElementById('bar').append(w.createSearchBar());
  const input = w.document.querySelector('input'), results = w.document.getElementById('results');
  w.setSearchChangeHandler(() => w.renderSearchResults(results, { onPick() {} }));
  const type = value => { input.value = value; input.dispatchEvent(new w.InputEvent('input', { bubbles: true })); };
  const flush = async () => {
    for (const [id, timer] of [...timers]) if (timer.delay === 220) { timers.delete(id); timer.fn(); }
    await settle();
  };
  const respond = async (request, id) => {
    request.resolve({ status: 200, json: async () => ({ ok: true, results: [{ id, title: id, messageCount: 1, matches: [] }] }) });
    await settle();
  };
  return { w, input, results, pending, type, flush, respond };
}

test('session repaint enumerates existing children linearly and retains controls, focus and handlers', async t => {
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://fixture',
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.EventSource = class { close() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.fetch = async () => ({ status: 200, json: async () => ({ ok: true }) });
  w.eval(bundle(path.join(pub, 'sessions.js')).code);
  const area = w.document.createElement('div'); area.className = 'pj-sess-list'; w.document.body.append(area);
  const rows = Array.from({ length: 160 }, (_, i) => ({ id: `row-${i}`, conversationId: `conversation-${i}`,
    title: `Session ${i}`, updatedAt: i, messageCount: 2, activity: 'idle', lifecycle: 'ready' }));
  const picks = [], paint = data => w.renderProjectPreviewRows(area, data, 'C:/fixture', row => picks.push(row));
  paint(rows);
  const original = [...area.children], primary = original[0].querySelector('.pj-sess-primary'); primary.focus();
  // Count actual HTMLCollection item iteration, rather than inspecting source.
  // Reconciliation may also visit each child; a quadratic search exceeds this
  // generous bound by an order of magnitude on the original implementation.
  const originalIterator = w.HTMLCollection.prototype[Symbol.iterator];
  let visits = 0;
  w.HTMLCollection.prototype[Symbol.iterator] = function* () {
    for (const node of originalIterator.call(this)) { if (node.parentElement === area) visits++; yield node; }
  };
  try { paint(rows.map(row => ({ ...row, title: `${row.title} refreshed` }))); }
  finally { w.HTMLCollection.prototype[Symbol.iterator] = originalIterator; }
  t.diagnostic(`${rows.length} rows: ${visits} existing-child visits`);
  assert.ok(visits <= rows.length * 6, `existing child visits ${visits} must remain linear for ${rows.length} rows`);
  assert.deepEqual([...area.children], original);
  assert.equal(w.document.activeElement, primary);
  assert.equal(original[0].querySelector('.pj-sess-primary'), primary);
  primary.click(); assert.match(picks.at(-1).title, /refreshed$/);
});

for (const operation of ['query', 'clear', 'reset', 'project', 'scope', 'composition', 'workspace', 'pagehide']) {
  test(`${operation} invalidation aborts the obsolete search and rejects its late response`, async t => {
    const x = searchWorld(t); x.type('first'); await x.flush();
    const first = x.pending[0];
    assert.ok(first.init?.signal, 'semantic API must forward a real AbortSignal to fetch');
    assert.equal(first.init.signal.aborted, false);
    if (operation === 'query') x.type('second');
    if (operation === 'clear') x.type('');
    if (operation === 'reset') x.w.resetSearch();
    if (operation === 'project') x.w.setSearchProject('C:/next');
    if (operation === 'scope') x.w.document.querySelector('[data-scope="all"]').click();
    if (operation === 'composition') x.input.dispatchEvent(new x.w.CompositionEvent('compositionstart', { bubbles: true }));
    if (operation === 'workspace') x.w.beginWorkspaceSwitch('C:/next-workspace');
    if (operation === 'pagehide') x.w.dispatchEvent(new x.w.Event('pagehide'));
    assert.equal(first.init.signal.aborted, true, 'abort happens synchronously on owner invalidation');
    await x.respond(first, 'obsolete');
    assert.equal(x.results.querySelector('[data-session-id="obsolete"]'), null);
    assert.doesNotMatch(x.results.textContent, /搜索失败/);
  });
}

test('same-owner refresh shares the in-flight search; mutation refresh replaces it', async t => {
  const x = searchWorld(t); x.type('first'); await x.flush();
  const first = x.pending[0];
  x.w.refreshSearch(); x.w.refreshSearch(); await settle();
  assert.equal(x.pending.length, 1, 'unchanged owner does not start redundant reads');
  assert.equal(first.init.signal.aborted, false, 'joining the same request must not cancel it');
  x.w.refreshSearch({ invalidatedId: 'mutated' }); await settle();
  assert.equal(first.init.signal.aborted, true);
  assert.equal(x.pending.length, 2, 'mutation needs a fresh authorized read');
  await x.respond(first, 'obsolete'); await x.respond(x.pending[1], 'latest');
  assert.ok(x.results.querySelector('[data-session-id="latest"]'));
  assert.equal(x.results.querySelector('[data-session-id="obsolete"]'), null);
});

test('transport AbortError stays silent in the request-failure observer', async t => {
  const x = searchWorld(t), failures = [];
  x.w.setRequestFailureReporter((...args) => failures.push(args));
  x.w.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new x.w.DOMException('Cancelled', 'AbortError')), { once: true });
  });
  x.type('first'); await x.flush(); x.type('second'); await settle();
  assert.equal(failures.length, 0);
  assert.doesNotMatch(x.results.textContent, /搜索失败/);
});

test('project switch retires a debounce-only query through the production setter/reset sequence', async t => {
  const x = searchWorld(t);
  x.type('old-project-query');
  // Both production call sites reset immediately after assigning the project.
  // The setter alone changes ownership; reset owns query/debounce disposal.
  x.w.setSearchProject('C:/next-project'); x.w.resetSearch();
  await x.flush();
  assert.equal(x.pending.length, 0, 'the retired query must not read either project');
  assert.equal(x.input.value, '');
  x.type('next-project-query'); await x.flush();
  assert.equal(x.pending.length, 1);
  assert.equal(new URL(x.pending[0].url, 'http://fixture').searchParams.get('project'), 'C:/next-project');
});
