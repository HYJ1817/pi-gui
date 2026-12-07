/* Sessions R2: exercise the production app module graph and retained outer
 * rows. WAAPI time is held by the fixture; no animation-duration sleeps. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

const project = 'C:/fixture/session-motion';
const session = (id, fields = {}) => ({ id, conversationId: `conversation-${id}`, sessionId: `native-${id}`,
  title: `会话 ${id}`, archived: false, messageCount: 2, updatedAt: id === 'new' ? 2 : 1,
  lifecycle: 'ready', activity: 'idle', ...fields });

async function world() {
  const pub = path.join(__dirname, '../public');
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    url: 'http://fixture', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window, animations = [], picks = [];
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.EventSource = class { close() {} };
  const json = data => ({ ok: true, status: 200, json: async () => data });
  w.fetch = async url => {
    const u = new URL(String(url), 'http://fixture');
    if (u.pathname === '/api/status') return json({ ok: true, cwd: project, hasProject: true });
    if (u.pathname === '/api/projects') return json({ ok: true, active: project, items: [] });
    if (u.pathname === '/api/runtime-sessions') return json({ ok: true, backendInstance: 'fixture', items: [], liveCount: 0, totalCount: 0 });
    if (u.pathname === '/api/sessions') return json({ ok: true, hasProject: true, sessions: [] });
    return json({ ok: true });
  };
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const index = this.classList.contains('pj-sess') ? [...this.parentElement.children].indexOf(this) : 0;
    return { left: 20, top: 50 + index * 28, width: 220, height: 28, right: 240, bottom: 78 + index * 28 };
  };
  w.Element.prototype.animate = function (frames, options) {
    const animation = { node: this, frames, options, currentTime: 0, cancelled: false,
      cancel() { this.cancelled = true; }, finish() { this.onfinish?.(); } };
    animations.push(animation); return animation;
  };
  w.eval(bundle(path.join(pub, 'app.js')).code);
  for (let i = 0; i < 16; i++) await Promise.resolve();
  w.S.hasProject = true; w.S.restoring = false; w.S.bridgeState = 'ready';
  const box = w.document.createElement('div'); box.className = 'pj-sessions';
  const area = w.document.createElement('div'); area.className = 'pj-sess-list'; box.append(area); w.document.body.append(box);
  const paint = (sessions, animate = false) => w.renderProjectPreviewRows(area, sessions, project, s => picks.push(s), null, null, { animate });
  return { dom, w, area, paint, animations, picks };
}

test('activity and title refresh retain the in-flight session row, controls, WAAPI handle and time', async t => {
  const x = await world(); t.after(() => x.dom.window.close());
  x.paint([session('old')]);
  x.paint([session('new'), session('old')], true);
  const row = x.area.querySelector('[data-row-key="conversation-new"]');
  const primary = row.querySelector('.pj-sess-primary'), menu = row.querySelector('.pj-sess-menu-trigger');
  const entry = x.animations.find(a => a.node === row && a.frames[0].opacity === 0);
  assert.ok(entry, 'the real renderer started an entrance');
  entry.currentTime = 96; primary.focus(); const count = x.animations.length;
  x.paint([session('new', { activity: 'running', title: '更新后的标题', messageCount: 3 }), session('old')]);
  assert.equal(x.area.querySelector('[data-row-key="conversation-new"]'), row);
  assert.equal(row.querySelector('.pj-sess-primary'), primary);
  assert.equal(row.querySelector('.pj-sess-menu-trigger'), menu);
  assert.equal(x.w.document.activeElement, primary);
  assert.equal(entry.cancelled, false); assert.equal(entry.currentTime, 96);
  assert.equal(x.animations.length, count);
  assert.equal(row.dataset.activity, 'running');
  assert.equal(row.querySelector('.pj-sess-title').textContent, '更新后的标题');
  assert.equal(row.querySelector('.pj-sess-time').textContent, '');
  const orbit = row.querySelector('.session-orbit');
  assert.ok(orbit, 'real activity uses the compact orbit indicator');
  assert.equal(orbit.children.length, 2);
  assert.match(primary.getAttribute('aria-label'), /运行中/);
  x.paint([session('new', { activity: 'running', title: '更新后的标题', messageCount: 4 }), session('old')]);
  assert.equal(row.querySelector('.session-orbit'), orbit, 'activity refresh retains the running animation');
  assert.equal(entry.currentTime, 96);
  assert.equal(entry.cancelled, false);
  primary.click(); assert.equal(x.picks.at(-1).title, '更新后的标题'); assert.equal(x.picks.at(-1).activity, 'running');
  entry.finish(); assert.equal(entry.cancelled, true, 'the original completion cleanup remains valid');
});

test('status changes keep a focused menu trigger and update the row interaction closures', async t => {
  const x = await world(); t.after(() => x.dom.window.close());
  x.paint([session('old')]); const row = x.area.firstElementChild;
  const trigger = row.querySelector('.pj-sess-menu-trigger'); trigger.focus();
  x.paint([session('old', { title: '失败会话', outcome: 'failed', lifecycle: 'error' })]);
  assert.equal(x.area.firstElementChild, row);
  assert.equal(row.querySelector('.pj-sess-menu-trigger'), trigger);
  assert.equal(x.w.document.activeElement, trigger);
  assert.equal(trigger.getAttribute('aria-label'), '会话操作：失败会话');
  assert.equal(row.querySelector('.pj-sess-time').textContent, '失败 · 错误');
  row.querySelector('.pj-sess-primary').click(); assert.equal(x.picks.at(-1).outcome, 'failed');
});

test('ordinary history metadata refresh preserves row identity, current selection and primary focus', async t => {
  const x = await world(); t.after(() => x.dom.window.close());
  const old = session('old'); delete old.conversationId;
  x.paint([old]); const row = x.area.firstElementChild, primary = row.querySelector('.pj-sess-primary'); primary.focus();
  x.paint([{ ...old, title: '后台标题', messageCount: 8 }]);
  assert.equal(x.area.firstElementChild, row);
  assert.equal(row.querySelector('.pj-sess-primary'), primary);
  assert.equal(x.w.document.activeElement, primary);
  assert.match(row.title, /8 条消息/);
  primary.click(); assert.equal(x.picks.at(-1).messageCount, 8);
});

for (const control of ['.pj-sess-primary', '.pj-sess-menu-trigger']) {
  test(`legacy history update reorders its retained row without losing ${control} focus`, async t => {
    const x = await world(); t.after(() => x.dom.window.close());
    const old = session('old', { createdAt: null, updatedAt: 1700000000000 }); delete old.conversationId;
    const recent = session('new', { createdAt: null, updatedAt: 1700000001000 }); delete recent.conversationId;
    x.paint([recent, old]);
    const row = x.area.lastElementChild, button = row.querySelector(control); button.focus();
    x.paint([recent, { ...old, messageCount: 3, updatedAt: 1700000002000 }], true);
    assert.equal(x.area.firstElementChild, row);
    assert.equal(row.querySelector(control), button);
    assert.equal(x.w.document.activeElement, button, 'moving an existing node must retain its actual focused control');
  });
}

test('session content measurement precedes metadata mutation so real size changes retarget an active sibling', async t => {
  const x = await world(); t.after(() => x.dom.window.close());
  x.w.HTMLElement.prototype.getBoundingClientRect = function () {
    const heightOf = row => row.textContent.includes('换行') ? 56 : 28;
    const siblings = [...(this.parentElement?.children || [])];
    const top = siblings.slice(0, siblings.indexOf(this)).reduce((sum, row) => sum + heightOf(row), 0);
    return { left: 20, top, width: 220, height: heightOf(this), right: 240, bottom: top + heightOf(this) };
  };
  x.paint([session('new')]); x.paint([session('new'), session('old')], true);
  const row = x.area.lastElementChild, entry = x.animations.find(a => a.node === row);
  assert.ok(entry); entry.currentTime = 96;
  x.paint([session('new', { title: '换行描述' }), session('old')]);
  const next = x.animations.filter(a => a.node === row).at(-1);
  assert.equal(entry.cancelled, true); assert.notEqual(next, entry);
  assert.equal(next.frames[0].transform, 'translate(0px, -28px)');
  assert.equal(next.options.duration, 320);
});
