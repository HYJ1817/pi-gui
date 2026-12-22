/* R3: retained search results keep their visual identity, but only the owner
 * query/scope/project/workspace may activate them. Timers flush only the real
 * debounce; animation handles are inspected without elapsed-time sleeps. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const item = (id, archived = false) => ({ id, sessionId: `native-${id}`, title: `中文会话 ${id}`,
  archived, updatedAt: 10, messageCount: 4, matchCount: 1,
  matches: [{ type: 'user', messageId: `message-${id}`, index: 1, snippet: `中文结果 ${id}` }] });

function world() {
  const dom = new JSDOM('<!doctype html><div id="bar"><div id="results" class="pj-sess-list"></div></div>', {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://fixture',
  });
  const w = dom.window, pending = [], timers = new Map(), animations = [], picks = [];
  let nextTimer = 0;
  w.setTimeout = (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; };
  w.clearTimeout = id => timers.delete(id);
  w.fetch = url => new Promise(resolve => pending.push({ url, resolve }));
  const media = new w.EventTarget(); media.matches = false; w.matchMedia = () => media;
  w.Element.prototype.getBoundingClientRect = function () {
    const index = this.classList.contains('pj-sr') ? [...this.parentElement.children].indexOf(this) : 0;
    return { left: 10, top: 50 + index * 60, width: 280, height: 50, right: 290, bottom: 100 + index * 60 };
  };
  w.Element.prototype.animate = function (frames, options) {
    const animation = { node: this, frames, options, cancelled: false,
      cancel() { this.cancelled = true; }, finish() { this.onfinish?.(); } };
    animations.push(animation); return animation;
  };
  w.eval(bundle(path.join(__dirname, '../public/session-search.js')).code);
  const results = w.document.getElementById('results');
  w.document.getElementById('bar').prepend(w.createSearchBar());
  const input = w.document.querySelector('input');
  w.setSearchChangeHandler(() => w.renderSearchResults(results, { onPick: (res, match) => picks.push({ res, match }) }));
  const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  async function flush() {
    for (const [id, timer] of [...timers]) if (timer.delay === 220) { timers.delete(id); timer.callback(); }
    await settle();
  }
  function type(value, isComposing = false) {
    input.value = value;
    input.dispatchEvent(new w.InputEvent('input', { bubbles: true, data: value, isComposing }));
  }
  async function respond(items, request = pending.at(-1), ok = true) {
    assert.ok(request, 'the intended search request exists');
    request.resolve({ status: 200, json: async () => ok ? { ok: true, results: items } : { ok: false, error: 'fixture failure' } });
    await settle();
  }
  async function ready(items = [item('a'), item('b')]) { type('中文'); await flush(); await respond(items); }
  const row = id => results.querySelector(`[data-session-id="${id}"]`);
  function keyActivate(button, key) {
    const event = new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    // jsdom has no native button keyboard activation. Only synthesize the click
    // that a browser would produce when the key's default action is allowed.
    if (!event.defaultPrevented) button.click();
    return event;
  }
  return { w, dom, results, input, pending, animations, picks, settle, flush, type, respond, ready, row, keyActivate };
}

for (const query of ['不存在的词', '[.*+?(']) {
  test(`partial history reports a scoped empty result for literal ${query}`, async t => {
    const x = world(); t.after(() => x.dom.window.close());
    x.type(query); await x.flush();
    const request = x.pending.at(-1);
    assert.equal(new URL(request.url, 'http://fixture').searchParams.get('q'), query);
    request.resolve({ status: 200, json: async () => ({
      ok: true, results: [], nativeHistoryIssue: 'secure_files_unsupported',
    }) });
    await x.settle();
    assert.match(x.results.textContent, /可搜索的会话中未找到匹配/);
    assert.match(x.results.textContent, /当前平台.*原生历史/);
    assert.doesNotMatch(x.results.textContent, /没有找到相关会话/);
    x.type(query + 'a');
    assert.match(x.results.textContent, /正在搜索/);
    assert.doesNotMatch(x.results.textContent, /未找到|原生历史/);
    await x.flush(); await x.respond([], undefined, false);
    assert.match(x.results.textContent, /搜索失败/);
    assert.doesNotMatch(x.results.textContent, /未找到|原生历史/);
    await x.ready([]);
    assert.equal(x.results.textContent, '没有找到相关会话');
  });
}

test('partial scans keep hits and distinguish incomplete or invalid responses from confirmed zero', async t => {
  const x = world(); t.after(() => x.dom.window.close());
  async function search(query, body) {
    x.type(query); await x.flush();
    x.pending.at(-1).resolve({ status: 200, json: async () => ({ ok: true, ...body }) });
    await x.settle();
  }
  await search('中文', { results: [item('a')], nativeHistoryIssue: 'secure_files_unsupported' });
  assert.ok(x.row('a'));
  assert.match(x.results.textContent, /原生历史/);
  assert.doesNotMatch(x.results.textContent, /未找到/);
  await search('前缀', { results: [], scanned: { skipped: 1, truncated: true } });
  assert.match(x.results.textContent, /可搜索的会话中未找到匹配/);
  assert.match(x.results.textContent, /部分.*未.*搜索/);
  await search('无响应数据', {});
  assert.match(x.results.textContent, /搜索失败/);
  assert.doesNotMatch(x.results.textContent, /未找到|没有找到/);
});

test('a locator targets history without declaring the conversation read-only or stopped', async t => {
  const x = world(); t.after(() => x.dom.window.close());
  const locator = { projectId: 'p', workspaceId: 'w', workspaceEpoch: 'one', conversationId: 'a', nativeSessionId: 'native-a' };
  await x.ready([{ ...item('a'), locator }, item('b')]);
  const row = x.row('a');
  assert.equal(row.querySelector('.pj-sr-badge').textContent, '查看历史');
  assert.match(row.querySelector('.pj-sr-head').getAttribute('aria-label'), /查看历史/);
  assert.equal(x.row('b').querySelector('.pj-sr-badge'), null);
  x.w.applySearchTitle('native-a', '新标题');
  assert.equal(row.querySelector('.pj-sr-head').getAttribute('aria-label'), '查看历史：新标题');
  row.querySelector('.pj-sr-hit').click();
  assert.equal(x.picks[0].res.locator, locator);
  assert.equal(x.picks[0].match.messageId, 'message-a');
});

test('changed query keeps old nodes but synchronously blocks pointer activation before debounce', async t => {
  const x = world(); t.after(() => x.dom.window.close()); await x.ready();
  const row = x.row('a'), head = row.querySelector('.pj-sr-head');
  x.input.focus(); x.type('新的中文');
  assert.equal(x.row('a'), row);
  assert.equal(x.results.getAttribute('aria-busy'), 'true');
  assert.equal(head.getAttribute('aria-disabled'), 'true');
  assert.equal(head.tabIndex, -1);
  head.click(); row.querySelector('.pj-sr-hit').click();
  assert.equal(x.picks.length, 0);
  assert.equal(x.w.document.activeElement, x.input);
});

for (const [from, to] of [['active', 'archived'], ['archived', 'all']]) {
  test(`scope ${from} to ${to} blocks retained rows until the new response`, async t => {
    const x = world(); t.after(() => x.dom.window.close()); await x.ready();
    if (from !== 'active') {
      x.w.document.querySelector(`[data-scope="${from}"]`).click(); await x.settle();
      await x.respond([item('a', true)]);
    }
    const row = x.row('a'), head = row.querySelector('.pj-sr-head');
    x.w.document.querySelector(`[data-scope="${to}"]`).click(); await x.settle();
    head.click();
    assert.equal(x.picks.length, 0);
    assert.equal(x.row('a'), row);
    assert.equal(head.getAttribute('aria-disabled'), 'true');
    await x.respond([item('a', true)]);
    assert.equal(x.row('a'), row);
    assert.equal(head.hasAttribute('aria-disabled'), false);
    head.click(); assert.equal(x.picks.length, 1);
  });
}

test('Enter and Space cannot activate stale result titles or individual matches', async t => {
  const x = world(); t.after(() => x.dom.window.close()); await x.ready();
  const buttons = [...x.row('a').querySelectorAll('button')];
  x.type('新的中文');
  for (const button of buttons) for (const key of ['Enter', ' ']) {
    assert.equal(x.keyActivate(button, key).defaultPrevented, true);
    // A queued native click is guarded independently of keydown cancellation.
    button.dispatchEvent(new x.w.MouseEvent('click', { bubbles: true }));
  }
  assert.equal(x.picks.length, 0);
});

test('out-of-order query and scope responses never re-enable an obsolete owner', async t => {
  const x = world(); t.after(() => x.dom.window.close()); await x.ready();
  const old = x.row('a').querySelector('.pj-sr-head');
  x.type('第二次'); await x.flush(); const second = x.pending.at(-1);
  x.type('第三次'); await x.flush(); const third = x.pending.at(-1);
  x.w.document.querySelector('[data-scope="all"]').click(); await x.settle(); const all = x.pending.at(-1);
  await x.respond([item('second')], second); old.click();
  await x.respond([item('third')], third); old.click();
  assert.equal(x.picks.length, 0);
  assert.equal(old.getAttribute('aria-disabled'), 'true');
  await x.respond([item('a')], all);
  assert.equal(x.row('a').querySelector('.pj-sr-head'), old);
  old.click(); assert.equal(x.picks.length, 1);
});

test('same-owner background refresh keeps existing results interactive and does not replay entrance', async t => {
  const x = world(); t.after(() => x.dom.window.close()); await x.ready();
  const row = x.row('a'), head = row.querySelector('.pj-sr-head');
  x.input.focus(); x.w.refreshSearch(); await x.settle();
  assert.equal(head.hasAttribute('aria-disabled'), false);
  assert.equal(head.tabIndex, 0);
  head.click(); assert.equal(x.picks.length, 1);
  const count = x.animations.length;
  await x.respond([item('a'), item('b')]);
  assert.equal(x.row('a'), row);
  assert.equal(x.animations.length, count, 'unchanged order has no new entrance');
});

test('failed new-owner request retires old interaction and a retry restores valid rows', async t => {
  const x = world(); t.after(() => x.dom.window.close()); await x.ready();
  const oldHead = x.row('a').querySelector('.pj-sr-head');
  x.type('新的中文'); await x.flush(); await x.respond([], undefined, false);
  oldHead.click(); assert.equal(x.picks.length, 0);
  assert.equal(x.results.getAttribute('aria-busy'), 'false');
  assert.equal(x.results.querySelector('.pj-sr'), null);
  x.w.refreshSearch(); await x.settle(); await x.respond([item('a')]);
  x.row('a').querySelector('.pj-sr-head').click(); assert.equal(x.picks.length, 1);
});

for (const mutation of ['delete', 'archive']) {
  test(`${mutation} invalidates only the affected same-query result while re-searching`, async t => {
    const x = world(); t.after(() => x.dom.window.close()); await x.ready();
    const removed = x.row('a'), survivor = x.row('b');
    x.w.refreshSearch({ invalidatedId: 'a' }); await x.settle();
    removed.querySelector('.pj-sr-head').click();
    survivor.querySelector('.pj-sr-head').click();
    assert.deepEqual(x.picks.map(pick => pick.res.id), ['b']);
    assert.equal(removed.isConnected, true, 'invalid result remains visible pending replacement');
    await x.respond([item('b')]);
    assert.equal(x.row('a'), null);
    assert.equal(x.row('b'), survivor);
    removed.querySelector('.pj-sr-hit').click(); assert.equal(x.picks.length, 1);
  });
}

test('project changes reject late responses and immediately invalidate retained event handlers', async t => {
  const x = world(); t.after(() => x.dom.window.close()); x.w.setSearchProject('C:/空 格/项目 & #'); await x.ready();
  const head = x.row('a').querySelector('.pj-sr-head');
  x.w.refreshSearch(); await x.settle(); const previous = x.pending.at(-1);
  x.w.setSearchProject('C:/另一个项目');
  head.click(); assert.equal(x.picks.length, 0);
  await x.respond([item('wrong-project')], previous);
  assert.equal(x.row('wrong-project'), null);
  x.w.refreshSearch(); await x.settle(); await x.respond([item('next-project')]);
  x.row('next-project').querySelector('.pj-sr-head').click(); assert.equal(x.picks.length, 1);
});

test('workspace generation rejects a late explicit-project response and blocks prior callbacks', async t => {
  const x = world(); t.after(() => x.dom.window.close()); x.w.setSearchProject('C:/same-project'); await x.ready();
  const head = x.row('a').querySelector('.pj-sr-head');
  x.w.refreshSearch(); await x.settle(); const previous = x.pending.at(-1);
  x.w.S.workspaceGeneration++;
  head.click(); assert.equal(x.picks.length, 0);
  await x.respond([item('old-workspace')], previous);
  assert.equal(x.row('old-workspace'), null);
});

test('IME composing text preserves field identity, focus, selection and blocks mismatched results without requests', async t => {
  const x = world(); t.after(() => x.dom.window.close()); await x.ready();
  const row = x.row('a'), head = row.querySelector('.pj-sr-head'); x.input.focus();
  x.input.dispatchEvent(new x.w.CompositionEvent('compositionstart', { bubbles: true }));
  x.type('中文组词', true); x.input.setSelectionRange(2, 4);
  head.click(); assert.equal(x.picks.length, 0);
  assert.equal(head.getAttribute('aria-disabled'), 'true');
  await x.flush(); assert.equal(x.pending.length, 1);
  assert.equal(x.w.document.querySelector('input'), x.input);
  assert.equal(x.w.document.activeElement, x.input);
  assert.equal(x.input.selectionStart, 2); assert.equal(x.input.selectionEnd, 4);
  assert.equal(x.row('a'), row);
  x.input.dispatchEvent(new x.w.CompositionEvent('compositionend', { bubbles: true, data: '中文组词' }));
  x.type('中文组词'); await x.flush(); assert.equal(x.pending.length, 2);
  await x.respond([item('a')]); head.click(); assert.equal(x.picks.length, 1);
});

test('new valid results restore pointer and native keyboard activation without replacing input or matches', async t => {
  const x = world(); t.after(() => x.dom.window.close()); await x.ready();
  const row = x.row('b'), hit = row.querySelector('.pj-sr-hit'); x.input.focus();
  x.type('中文结果'); await x.flush(); await x.respond([item('b'), item('a')]);
  assert.equal(x.row('b'), row); assert.equal(row.querySelector('.pj-sr-hit'), hit);
  assert.equal(hit.hasAttribute('aria-disabled'), false); assert.equal(hit.tabIndex, 0);
  assert.equal(x.keyActivate(hit, 'Enter').defaultPrevented, false);
  assert.equal(x.keyActivate(hit, ' ').defaultPrevented, false);
  row.querySelector('.pj-sr-head').click(); assert.equal(x.picks.length, 3);
  assert.equal(x.w.document.querySelector('input'), x.input);
  assert.equal(x.w.document.activeElement, x.input);
  const movement = x.animations.find(a => a.node === row && a.frames[0].transform !== a.frames.at(-1).transform);
  assert.ok(movement, 'same result node participates in FLIP rather than replacement');
  assert.equal(movement.cancelled, false);
  assert.ok(movement.options.duration >= 240, 'existing movement duration is retained');
});

test('clear and close/reset retire all old handlers and late requests with no temporary interaction state', async t => {
  const x = world(); t.after(() => x.dom.window.close()); await x.ready();
  const old = x.row('a').querySelector('.pj-sr-head');
  x.w.refreshSearch(); await x.settle(); const previous = x.pending.at(-1);
  x.type(''); old.click(); assert.equal(x.picks.length, 0);
  assert.equal(x.results.getAttribute('aria-busy'), 'false');
  x.w.resetSearch(); await x.respond([item('late')], previous);
  assert.equal(x.results.children.length, 0); old.click(); assert.equal(x.picks.length, 0);
  assert.equal(x.input.value, ''); assert.equal(x.w.currentScope(), 'active');
});

test('search arrows traverse matches once and Enter opens the chosen match', async t => {
  const x = world(); t.after(() => x.dom.window.close());
  const a = item('a'); a.matches.push({ type: 'user', messageId: 'a2', index: 2, snippet: '中文第二条' });
  await x.ready([a, item('b')]);
  const [first, second, last] = x.results.querySelectorAll('.pj-sr-hit');
  const press = (key, target) => {
    const event = new x.w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    x.w.document.activeElement.dispatchEvent(event);
    assert.ok(event.defaultPrevented, key);
    assert.equal(x.w.document.activeElement, target);
  };
  x.input.focus();
  press('ArrowDown', first); press('ArrowDown', second); press('ArrowDown', last);
  press('ArrowUp', second); x.keyActivate(second, 'Enter');
  assert.deepEqual(x.picks.map(p => p.match.messageId), ['a2']);
  press('ArrowUp', first); press('ArrowUp', x.input);
  press('ArrowUp', last); press('ArrowDown', x.input);
  press('Enter', x.input);
  assert.deepEqual(x.picks.map(p => p.match.messageId), ['a2', 'message-a']);
});

test('search shortcuts ignore IME, modified keys and stale rows, skipping only invalidated hits', async t => {
  const x = world(); t.after(() => x.dom.window.close()); await x.ready();
  const key = (key, init = {}) => x.input.dispatchEvent(new x.w.KeyboardEvent('keydown',
    { key, bubbles: true, cancelable: true, ...init }));
  x.input.focus();
  assert.ok(key('ArrowDown', { shiftKey: true })); assert.ok(key('Enter', { isComposing: true }));
  assert.ok(key('Enter', { keyCode: 229 })); assert.ok(key('Enter', { repeat: true }));
  x.input.dispatchEvent(new x.w.CompositionEvent('compositionstart'));
  assert.ok(key('ArrowDown')); assert.ok(key('Enter'));
  x.input.dispatchEvent(new x.w.CompositionEvent('compositionend'));
  x.results.hidden = true;
  assert.ok(key('ArrowDown')); assert.ok(key('Enter'));
  x.results.hidden = false;
  assert.equal(x.w.document.activeElement, x.input); assert.equal(x.picks.length, 0);
  x.w.refreshSearch({ invalidatedId: 'a' }); await x.settle();
  key('Enter'); assert.deepEqual(x.picks.map(p => p.res.id), ['b']);
  x.type('新关键词'); assert.ok(key('ArrowDown')); assert.ok(key('Enter'));
  assert.equal(x.w.document.activeElement, x.input); assert.equal(x.picks.length, 1);
  await x.flush(); await x.respond([item('c')]); x.w.S.workspaceGeneration++;
  assert.ok(key('ArrowDown')); assert.ok(key('Enter')); assert.equal(x.picks.length, 1);
});
