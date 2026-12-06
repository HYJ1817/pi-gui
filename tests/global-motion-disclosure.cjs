const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const helper = path.join(__dirname, '../public/ui/disclosure-motion.js');

function world(entry = 'ui/disclosure-motion.js') {
  const dom = new JSDOM('<div id="runtimeView" data-conversation-id="A"><div class="rtc-output"><section data-collapsible><button id="head" aria-expanded="false">Details</button><div id="body" hidden><a href="#fixture">Source</a></div></section></div></div>', {
    pretendToBeVisual: true, runScripts: 'outside-only',
  });
  const w = dom.window, d = w.document;
  const head = d.querySelector('#head'), body = d.querySelector('#body'), scroller = d.querySelector('.rtc-output');
  const animations = [], frames = new Map();
  let next = 0, painted = null, full = 180, offset = 100, extent = 1000;
  const rect = (top, height) => ({ top, bottom: top + height, left: 0, right: 400, width: 400, height });
  scroller.getBoundingClientRect = () => rect(0, 400);
  head.getBoundingClientRect = () => rect(offset, 24);
  body.getBoundingClientRect = () => rect(offset + 24, painted ?? (body.hidden ? 0 : full));
  head.parentElement.getBoundingClientRect = () => rect(offset, 24 + (painted ?? (body.hidden ? 0 : full)));
  Object.defineProperties(scroller, { clientHeight: { get: () => 400 }, scrollHeight: { get: () => extent } });
  scroller.scrollTop = 100;
  const media = new w.EventTarget(); media.matches = false;
  w.matchMedia = () => media;
  w.requestAnimationFrame = fn => { frames.set(++next, fn); return next; };
  w.cancelAnimationFrame = id => frames.delete(id);
  w.Element.prototype.animate = function (keyframes, options) {
    const animation = { node: this, keyframes, options, cancelled: false,
      cancel() { this.cancelled = true; }, finish() { this.onfinish?.(); } };
    animations.push(animation); return animation;
  };
  w.eval(bundle(path.join(__dirname, '../public', entry)).code);
  return { dom, w, d, head, body, scroller, animations, media, frames,
    flush() { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn()); },
    paint(value) { painted = value; }, full(value) { full = value; }, offset(value) { offset = value; }, extent(value) { extent = value; },
    change(open) { body.hidden = !open; head.setAttribute('aria-expanded', String(open)); },
  };
}

test('a scoped layout disclosure helper exists', () => assert.ok(fs.existsSync(helper), 'C4 needs a scoped height controller'));

test('mixed work logs containing frozen Thinking keep their original instant fold and child styles', () => {
  for (const kind of ['think', 'ui2-runtime-thinking', 'thinking-dots']) {
    const s = world();
    const frozen = s.d.createElement('div'); frozen.className = kind;
    frozen.setAttribute('style', '--frozen-fixture: 1');
    s.body.append(frozen);
    const original = frozen.outerHTML;
    const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
    motion.run(() => s.change(true));
    assert.equal(s.animations.length, 0, kind + ': ancestor height cannot alter Thinking folding');
    assert.equal(s.body.hidden, false);
    assert.equal(s.body.style.length, 0);
    assert.equal(s.frames.size, 0);
    assert.equal(frozen.outerHTML, original);
    motion.run(() => s.change(false));
    assert.equal(s.body.hidden, true);
    assert.equal(s.animations.length, 0);
    s.dom.window.close();
  }
});

test('a frozen Thinking node adopted during a disclosure cancels its ancestor motion before paint', async () => {
  const s = world();
  s.w.CSS = { supports: (name, value) => name === 'height' && value === 'calc-size(auto, size)' };
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  motion.run(() => s.change(true));
  const animation = s.animations[0];
  const frozen = s.d.createElement('details'); frozen.className = 'ui2-runtime-thinking';
  s.body.append(frozen);
  await Promise.resolve();
  assert.equal(animation.cancelled, true);
  assert.equal(s.body.hidden, false);
  assert.equal(s.body.style.length, 0);
  assert.equal(s.frames.size, 0);
  assert.equal(s.body.lastElementChild, frozen);
  s.dom.window.close();
});

test('height motion commits hidden/ARIA/inert immediately and cleans its temporary styles', () => {
  const s = world();
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  motion.run(() => s.change(true));
  assert.equal(s.body.hidden, false);
  assert.equal(s.head.getAttribute('aria-expanded'), 'true');
  assert.equal(s.animations.length, 1);
  assert.equal(s.animations[0].keyframes[0].height, '0px');
  assert.equal(s.animations[0].keyframes[1].height, '180px');
  assert.ok(s.animations[0].options.duration >= 240 && s.animations[0].options.duration <= 300);
  s.animations[0].finish();
  assert.equal(s.body.style.length, 0);
  s.body.querySelector('a').focus();
  motion.run(() => s.change(false));
  assert.equal(s.body.hidden, true);
  assert.equal(s.body.hasAttribute('inert'), true);
  assert.equal(s.body.getAttribute('aria-hidden'), 'true');
  assert.equal(s.d.activeElement, s.head);
  assert.equal(s.body.style.getPropertyPriority('display'), 'important', 'a hidden original may paint only as an inert visual during closing');
  s.animations.at(-1).finish();
  assert.equal(s.body.style.length, 0);
  assert.equal(s.frames.size, 0);
  s.dom.window.close();
});

test('rapid reverse starts at the current painted height and stale completion cannot finish the new run', () => {
  const s = world();
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  motion.run(() => s.change(true));
  const first = s.animations[0], stale = first.onfinish;
  s.paint(74);
  motion.run(() => s.change(false));
  assert.equal(first.cancelled, true);
  assert.equal(s.animations[1].keyframes[0].height, '74px');
  assert.equal(s.animations[1].keyframes[1].height, '0px');
  stale?.();
  assert.equal(s.animations[1].cancelled, false);
  s.animations[1].finish();
  assert.equal(s.body.hidden, true);
  s.dom.window.close();
});

test('long content uses bounded long timing; updates cancel without replay or changing node identity', async () => {
  const s = world(); s.full(900);
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  const link = s.body.firstElementChild;
  motion.run(() => s.change(true));
  assert.ok(s.animations[0].options.duration >= 300 && s.animations[0].options.duration <= 360);
  link.textContent = 'stream update';
  await Promise.resolve();
  assert.equal(s.animations.length, 1);
  assert.equal(s.animations[0].cancelled, true);
  assert.equal(s.body.firstElementChild, link);
  assert.equal(s.body.hidden, false);
  assert.equal(s.frames.size, 0);
  s.dom.window.close();
});

test('continuous reading compensation follows a pinned output but stops on user scrolling', () => {
  const s = world(); s.scroller.scrollTop = 600;
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  motion.run(() => s.change(true));
  s.extent(1100); s.flush(); assert.equal(s.scroller.scrollTop, 700);
  s.scroller.dispatchEvent(new s.w.WheelEvent('wheel', { deltaY: -100 }));
  s.scroller.scrollTop = 500; s.extent(1200); s.flush();
  assert.equal(s.scroller.scrollTop, 500);
  motion.cancel(); assert.equal(s.frames.size, 0);
  s.dom.window.close();
});

test('browser anchoring and Runtime scroll writes during growing content do not impersonate user intent', () => {
  const s = world(); s.full(900); s.scroller.scrollTop = 600;
  s.w.CSS = { supports: (name, value) => name === 'height' && value === 'calc-size(auto, size)' };
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  motion.run(() => s.change(true));
  assert.equal(s.animations.length, 1);
  assert.equal(s.animations[0].options.duration, 330);
  // Both Chromium scroll anchoring and the existing Runtime renderer can
  // adjust this offset before the disclosure's next rAF. A scroll event alone
  // carries no evidence of a user's wheel/key/touch/scrollbar gesture.
  s.extent(1100); s.scroller.scrollTop = 650;
  s.scroller.dispatchEvent(new s.w.Event('scroll'));
  s.flush(); assert.equal(s.scroller.scrollTop, 700);
  s.extent(1200); s.scroller.scrollTop = 715;
  s.scroller.dispatchEvent(new s.w.Event('scroll'));
  s.flush(); assert.equal(s.scroller.scrollTop, 800);
  assert.equal(s.animations.length, 1, 'stream growth must keep the original height animation');
  s.scroller.dispatchEvent(new s.w.WheelEvent('wheel', { deltaY: -120 }));
  s.scroller.scrollTop = 680; s.extent(1300); s.flush();
  assert.equal(s.scroller.scrollTop, 680, 'real user input still takes ownership immediately');
  motion.cancel(); assert.equal(s.frames.size, 0);
  s.dom.window.close();
});

test('history remains at its header offset and does not follow streaming growth at the bottom', () => {
  const s = world();
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  motion.run(() => s.change(true));
  s.extent(1800); s.flush(); assert.equal(s.scroller.scrollTop, 100);
  s.offset(130); s.flush(); assert.equal(s.scroller.scrollTop, 130);
  s.scroller.dispatchEvent(new s.w.KeyboardEvent('keydown', { key: 'PageUp' }));
  s.offset(160); s.flush(); assert.equal(s.scroller.scrollTop, 130);
  motion.cancel(); s.dom.window.close();
});

test('reduced motion, hidden owner, session switch A-B-A, detachment and workspace leave cancel cleanly', async () => {
  const s = world();
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  s.media.matches = true; motion.run(() => s.change(true)); assert.equal(s.animations.length, 0);
  s.media.matches = false; s.d.querySelector('#runtimeView').hidden = true;
  motion.run(() => s.change(false)); assert.equal(s.animations.length, 0);
  s.d.querySelector('#runtimeView').hidden = false;
  motion.run(() => s.change(true));
  const owner = s.d.querySelector('#runtimeView');
  owner.dataset.conversationId = 'B'; owner.dataset.conversationId = 'A';
  await Promise.resolve(); assert.equal(s.animations.at(-1).cancelled, true);
  assert.equal(s.frames.size, 0);
  motion.run(() => s.change(false));
  s.head.parentElement.remove(); await Promise.resolve();
  assert.equal(s.animations.at(-1).cancelled, true);
  assert.equal(s.body.style.length, 0);
  owner.append(s.head.parentElement); motion.run(() => s.change(true));
  s.d.dispatchEvent(new s.w.Event('pi-gui:workspace-view'));
  assert.equal(s.animations.at(-1).cancelled, true);
  s.dom.window.close();
});

test('native details exposes open state immediately and keeps only its explicit non-Thinking body in motion', () => {
  const s = world();
  const details = s.d.createElement('details'); details.className = 'msg-retry-details';
  details.innerHTML = '<summary>Error details</summary><div class="msg-retry-body"><button>Copy</button></div>';
  s.scroller.append(details);
  const body = details.lastElementChild, summary = details.firstElementChild;
  body.getBoundingClientRect = () => ({ top: 30, bottom: 150, width: 300, height: body.hidden ? 0 : 120 });
  const control = s.w.bindDetailsMotion(details, body);
  summary.click(); assert.equal(details.open, true); assert.equal(body.hidden, false);
  summary.click(); assert.equal(details.open, false); assert.equal(body.hidden, true);
  assert.equal(summary.getAttribute('aria-expanded'), 'false');
  control.cancel(); assert.equal(body.style.length, 0);
  const thinking = s.d.createElement('details'); thinking.className = 'ui2-runtime-thinking';
  thinking.innerHTML = '<summary>Thinking</summary><div>Protected</div>';
  assert.equal(s.w.bindDetailsMotion(thinking, thinking.lastElementChild), null);
  s.dom.window.close();
});

test('production native tool and plan clicks animate real detail nodes while stream updates preserve identity', () => {
  for (const entry of ['tool-view.js', 'plan-view.js']) {
    const s = world(entry);
    let node, head, body;
    if (entry === 'tool-view.js') {
      node = s.w.renderEntry({ id: 'fixture', name: 'read', label: 'Read', status: 'success', args: { path: 'fixture.txt' }, output: 'text' });
      head = node.querySelector('.tl-toggle'); body = node.querySelector('.tl-more');
    } else {
      node = s.w.renderPlan({ tasks: [{ id: 'a', title: 'Task', status: 'pending' }], completed: 0, total: 1 });
      head = node.querySelector('.plan-head'); body = node.querySelector('.plan-list');
    }
    s.scroller.append(node);
    body.getBoundingClientRect = () => ({ top: 0, bottom: 180, height: body.hidden ? 0 : 180, width: 400 });
    head.click();
    assert.ok(s.animations.some(animation => animation.node === body), `${entry} must animate its actual body`);
    const identity = body;
    if (entry === 'tool-view.js') s.w.updateEntry(node, { id: 'fixture', name: 'read', label: 'Read', status: 'running', output: 'updated' });
    else s.w.updatePlan(node, { tasks: [{ id: 'a', title: 'Updated', status: 'pending' }], completed: 0, total: 1 });
    assert.equal(body, identity);
    assert.equal(s.animations.filter(animation => animation.node === body).length, 1);
    s.dom.window.close();
  }
});

test('production work-log and P5 disclosure clicks animate their stable layout body', () => {
  for (const entry of ['conversation-work-log.js', 'execution-timeline-view.js']) {
    const s = world(entry);
    let head, body;
    if (entry === 'conversation-work-log.js') {
      const user = s.d.createElement('article'); user.className = 'msg user'; user.dataset.turnStartAt = '1000'; user.dataset.turnEndedAt = '2000'; user.dataset.turnStatus = 'completed';
      const progress = s.d.createElement('div'); progress.dataset.conversationWorkKind = 'progress'; progress.textContent = 'work';
      s.scroller.append(user, progress);
      s.w.createConversationFlow().render(s.scroller, [user, progress]);
      head = s.scroller.querySelector('.conversation-work-head'); body = s.scroller.querySelector('.conversation-work-list');
    } else {
      const view = s.w.createExecutionTurnView(); s.scroller.append(view.node);
      view.update({ turn: { id: 'turn', status: 'completed' }, group: { id: 'g', turnId: 'turn' }, items: [{ id: 'row', turnId: 'turn', parentId: 'g', title: 'Read', kind: 'tool', status: 'completed', position: { sequence: 1, part: 0 }, summary: {} }] });
      head = view.node.querySelector('.execution-head'); body = view.node.querySelector('.execution-body');
    }
    body.getBoundingClientRect = () => ({ top: 0, bottom: 160, height: body.hidden ? 0 : 160, width: 400 });
    head.click();
    assert.ok(s.animations.some(animation => animation.node === body), entry + ' should animate');
    assert.equal(body.hidden, false);
    s.dom.window.close();
  }
});

test('task full-text expansion and plan remainder use the same local resize controller', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/execution-timeline-view.js'), 'utf8');
  assert.match(source, /const taskMotion = createDisclosureMotion\(host/);
  assert.match(source, /toggle\.addEventListener\('click', \(\) => taskMotion\.run/);
  assert.match(source, /more\.addEventListener\('click', \(\) => planMotion\.run/);
});

test('automatic P5 plan folding commits immediately without playing a user entrance', () => {
  const s = world('execution-timeline-view.js');
  s.w.eval(bundle(path.join(__dirname, '../public/plan-view.js')).code);
  const plan = s.w.renderPlan({ tasks: [{ id: 'a', title: 'Done', status: 'completed' }], completed: 1, total: 1 });
  const list = plan.querySelector('.plan-list');
  list.getBoundingClientRect = () => ({ top: 0, bottom: 200, height: list.hidden ? 0 : 200, width: 400 });
  const view = s.w.createExecutionTurnView(); s.scroller.append(view.node);
  view.update({ turn: { id: 'turn', status: 'completed' }, plan });
  assert.equal(list.hidden, true);
  assert.equal(s.animations.length, 0, 'initial/default decisions are not explicit user disclosures');
  view.release(); s.dom.window.close();
});

test('reverse carries the painted insets as well as the current height', () => {
  const s = world();
  const native = s.w.getComputedStyle.bind(s.w);
  s.w.getComputedStyle = (element, pseudo) => {
    const style = native(element, pseudo);
    if (element !== s.body) return style;
    return new Proxy(style, { get(target, name) {
      if (name === 'paddingTop') return s.animations.some(item => !item.cancelled) ? '6px' : '24px';
      const value = target[name]; return typeof value === 'function' ? value.bind(target) : value;
    } });
  };
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  motion.run(() => s.change(true)); s.paint(60);
  motion.run(() => s.change(false));
  assert.equal(s.animations[1].keyframes[0].paddingTop, '6px');
  motion.cancel(); s.dom.window.close();
});

test('registered tool contents cannot replay the legacy CSS fade when height cleanup finishes', () => {
  const s = world('tool-view.js');
  const node = s.w.renderEntry({ id: 'tool', name: 'read', label: 'Read', status: 'success', output: 'body' });
  assert.equal(node.querySelector('.tl-more').hasAttribute('data-disclosure-content'), true);
  const css = fs.readFileSync(path.join(__dirname, '../public/agent-execution.css'), 'utf8');
  assert.match(css, /\.tl-more\[data-disclosure-content\]\s*\{\s*animation:\s*none/);
  assert.match(css, /\.execution-task-content\[data-disclosure-painting\][\s\S]{0,100}\.execution-task-clip/);
  s.dom.window.close();
});

test('streaming content cannot finish a closing disclosure before its height reaches zero', async () => {
  const s = world();
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  motion.run(() => s.change(true)); s.animations.at(-1).finish();
  motion.run(() => s.change(false));
  const closing = s.animations.at(-1);
  s.body.firstChild.textContent = 'stream update while closing';
  await Promise.resolve();
  assert.equal(closing.cancelled, false, 'stream mutation must not snap a half-closed body to zero');
  closing.finish(); assert.equal(s.frames.size, 0);
  s.dom.window.close();
});

test('visual settlement releases borrowed drawing once on finish, interruption and instant paths', () => {
  const s = world();
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  let releases = 0;
  motion.run(() => s.change(true), { onSettled: () => releases++ });
  assert.equal(releases, 0);
  s.animations.at(-1).finish();
  assert.equal(releases, 1);
  motion.run(() => s.change(false), { onSettled: () => releases++ });
  motion.cancel();
  motion.cancel();
  assert.equal(releases, 2, 'cleanup is bounded to the original visual lease');
  motion.run(() => s.change(true), { animate: false, onSettled: () => releases++ });
  assert.equal(releases, 3, 'no animation means synchronous cleanup');
  s.dom.window.close();
});

test('supported intrinsic-size interpolation follows streaming layout without restarting an entrance', async () => {
  const s = world();
  s.w.CSS = { supports: (name, value) => name === 'height' && value === 'calc-size(auto, size)' };
  const motion = s.w.createDisclosureMotion(s.body, { anchor: s.head });
  motion.run(() => s.change(true));
  const opening = s.animations[0];
  assert.equal(opening.keyframes[1].height, 'calc-size(auto, size)');
  s.body.firstChild.textContent = 'longer streaming text changes the intrinsic destination';
  await Promise.resolve();
  assert.equal(s.animations.length, 1);
  assert.equal(opening.cancelled, false);
  opening.finish(); assert.equal(s.body.style.length, 0);
  s.dom.window.close();
});
