'use strict';
// Native DOM presentation and real renderer regressions. No Pi, model, session
// writes or browser downloads. Pixel/scroll evidence is a separate real UI run.
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
after(() => { delete global.document; delete global.window; });
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const { bundle } = require('./esm-bundle.cjs');
const PUB = path.resolve(__dirname, '../public');
const text = value => ({ type: 'text', text: value });
const call = id => ({ type: 'toolCall', id, name: 'read', arguments: { path: 'fixture.txt' } });
const result = id => ({ role: 'toolResult', toolCallId: id, toolName: 'read', content: [text('fixture output')], isError: false });

async function surface(t) {
  const dom = new JSDOM('<div id="stream"><div class="thread"></div></div><div id="host"></div>', {
    url: 'http://fixture.invalid/', pretendToBeVisual: true,
  });
  global.document = dom.window.document;
  global.window = dom.window;
  t.after(() => dom.window.close());
  const flow = await import('../public/conversation-work-log.js');
  const tool = await import('../public/tool-view.js');
  const parent = document.querySelector('.thread');
  const node = (id, work = false) => {
    const value = document.createElement('article');
    value.dataset.anchorId = id;
    value.textContent = id;
    if (work) value.dataset.conversationWorkKind = 'progress';
    return value;
  };
  const group = (id, statuses = ['success', 'success']) => {
    const value = tool.createGroup();
    value.dataset.anchorId = id;
    for (const [index, status] of statuses.entries()) tool.addToGroup(value, tool.renderEntry({
      id: id + ':' + index, name: 'read', label: '读取文件', known: true, status,
      args: { path: 'fixture.txt' }, output: 'fixture output', summary: 'fixture.txt', durationMs: 20,
    }));
    return value;
  };
  return { dom, document, parent, node, group, ...flow, ...tool };
}

test('native work groups only consecutive display nodes and preserves all original boundaries', async t => {
  const s = await surface(t);
  const original = [s.node('user'), s.node('progress', true), s.group('tools-a'),
    s.node('plan'), s.node('thinking', true), s.group('tools-b'), s.node('answer'),
    s.node('error'), s.group('tools-c', ['error']), s.node('next-user')];
  s.parent.append(...original);
  const flow = s.createConversationFlow();
  flow.render(s.parent);
  assert.equal(s.parent.querySelectorAll('[data-conversation-work]').length, 2);
  assert.deepEqual(s.nativeConversationChildren(s.parent), original);
  assert.equal(original[3].parentElement, s.parent, 'Plan is not hidden in work');
  assert.equal(original[6].parentElement, s.parent, 'final answer is always visible');
  assert.equal(original[7].parentElement, s.parent, 'errors remain an independent boundary');
  assert.equal(s.parent.querySelector('[data-execution-turn]'), null, 'display grouping is not P5 evidence');
  const heads = [...s.parent.querySelectorAll('.conversation-work-head')];
  assert.match(heads[0].textContent, /工作记录.*2 次工具/);
  assert.equal(heads[0].getAttribute('aria-expanded'), 'false');
  const firstLog = heads[0].parentElement;
  flow.render(s.parent);
  assert.equal(s.parent.querySelector('.conversation-work-log'), firstLog);
  heads[0].click();
  flow.render(s.parent);
  assert.equal(heads[0].getAttribute('aria-expanded'), 'true');
  flow.restore();
  assert.deepEqual([...s.parent.children], original);
});

test('native group adoption restores explicit collapse, ARIA and independent entry choices', async t => {
  const s = await surface(t), g = s.group('native', ['running', 'running']);
  const first = g._tlGroup.list.firstElementChild;
  s.parent.append(g);
  s.setGroupExpanded(g, false);
  const flow = s.createConversationFlow();
  flow.render(s.parent);
  assert.equal(g._tlGroup.head.hidden, true);
  assert.equal(g._tlGroup.list.hidden, false, 'outer log owns display visibility');
  assert.equal(g._tlGroup.head.getAttribute('aria-expanded'), 'true');
  s.setEntryExpanded(first, true);
  s.setGroupExpanded(g, false);
  flow.restore();
  assert.equal(g._tlGroup.list.hidden, true, 'explicit native close survives adoption');
  assert.equal(g._tlGroup.head.getAttribute('aria-expanded'), 'false');
  assert.equal(g._tlGroup.head.hidden, false);
  assert.equal(s.isEntryExpanded(first), true, 'adoption does not discard native detail choice');
  s.setGroupExpanded(g, true);
  flow.render(s.parent); flow.restore();
  assert.equal(g._tlGroup.list.hidden, false);
  assert.equal(g._tlGroup.head.getAttribute('aria-expanded'), 'true');
});

test('removing a focused work disclosure transfers focus to a visible surviving native control', async t => {
  const s = await surface(t), g = s.group('focus-release');
  s.parent.append(g);
  const flow = s.createConversationFlow(); flow.render(s.parent);
  s.parent.querySelector('.conversation-work-head').focus();
  flow.restore();
  assert.equal(document.activeElement, g._tlGroup.head);
  assert.equal(document.activeElement.closest('[hidden]'), null);
  flow.render(s.parent);
  s.parent.querySelector('.conversation-work-head').focus();
  s.removeFromGroup(g, g._tlGroup.list.firstElementChild);
  flow.render(s.parent);
  assert.equal(s.parent.querySelector('.conversation-work-head'), null);
  assert.equal(document.activeElement, g._tlGroup.list.querySelector('.tl-toggle'));
  assert.equal(document.activeElement.closest('[hidden]'), null);
});

test('moving a native batch between work logs does not release its new adoption', async t => {
  const s = await surface(t), a = s.node('a', true), b = s.node('b', true);
  const tools = s.group('moving'), split = s.node('plan');
  s.parent.append(a, tools, split, b);
  const flow = s.createConversationFlow();
  flow.render(s.parent);
  s.parent.querySelector('.conversation-work-head').focus();
  flow.render(s.parent, [a, split, b, tools]);
  assert.equal(document.activeElement, s.parent.querySelector('.conversation-work-head'), 'removed work header yields to the surviving work disclosure');
  assert.equal(document.activeElement.closest('[hidden]'), null);
  assert.equal(tools._tlGroup.embedded, true);
  assert.equal(tools._tlGroup.head.hidden, true);
  assert.deepEqual(s.nativeConversationChildren(s.parent), [a, split, b, tools]);
  flow.restore();
  assert.equal(tools._tlGroup.embedded, false);
});

test('native work status summaries retain waiting, failed and interrupted without declaring task success', async t => {
  const s = await surface(t), g = s.group('state', ['running', 'error', 'interrupted']);
  const first = g._tlGroup.list.firstElementChild;
  s.updateEntry(first, { ...first._tlEntry, waiting: true });
  s.parent.append(g);
  const flow = s.createConversationFlow(); flow.render(s.parent);
  const head = s.parent.querySelector('.conversation-work-head');
  assert.match(head.textContent, /等待 1.*失败 1.*已中断 1/);
  assert.equal(head.getAttribute('aria-expanded'), 'true');
  assert.doesNotMatch(head.textContent, /任务成功|已完成/);
  head.click();
  s.updateEntry(first, { ...first._tlEntry, status: 'success', waiting: false });
  flow.render(s.parent);
  assert.equal(head.getAttribute('aria-expanded'), 'false', 'explicit work choice survives status changes');
});

test('state-preserving native ordering keeps focused buttons in the insertBefore fallback', async t => {
  const s = await surface(t);
  const a = document.createElement('button'), b = document.createElement('button');
  s.parent.append(a, b); b.focus();
  s.orderConversationNodes(s.parent, [b, a]);
  assert.equal(document.activeElement, b);
  assert.deepEqual([...s.parent.children], [b, a]);
  const paragraph = document.createElement('p'); paragraph.textContent = 'prefix selected suffix';
  const first = s.node('first'), second = s.node('second'); second.replaceChildren(paragraph);
  s.parent.replaceChildren(first, second);
  const selection = s.dom.window.getSelection();
  selection.setBaseAndExtent(paragraph.firstChild, 7, paragraph.firstChild, 15);
  s.orderConversationNodes(s.parent, [second, first]);
  assert.equal(selection.toString(), 'selected', 'insertBefore fallback also retains selected text endpoints');
});

test('restricted tool entries never expose raw args/output and updates retain classes and detail nodes', async t => {
  const s = await surface(t);
  const entry = { id: 'restricted', name: 'bash', label: '运行命令', known: true, status: 'running',
    detailState: 'restricted', args: { command: 'RAW_ARGS_SENTINEL' },
    details: { payload: 'RAW_DETAILS_SENTINEL' }, output: 'RAW_OUTPUT_SENTINEL', resultLine: 'RAW_RESULT_SENTINEL' };
  const node = s.renderEntry(entry); s.parent.append(node);
  node.classList.add('ui2-runtime-tool');
  const toggle = node.querySelector('.tl-toggle');
  toggle.click(); toggle.focus();
  s.updateEntry(node, { ...entry, status: 'error', durationMs: 1500 });
  assert.equal(node.querySelector('.tl-toggle'), toggle);
  assert.equal(document.activeElement, toggle);
  assert.equal(node.classList.contains('ui2-runtime-tool'), true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.match(node.textContent, /失败.*当前视图无权读取原始参数与输出/);
  assert.doesNotMatch(node.outerHTML, /RAW_(ARGS|DETAILS|OUTPUT|RESULT)_SENTINEL/);
  const { setUiLanguage } = await import('../public/ui-language.js');
  const originalEvent = global.CustomEvent;
  global.CustomEvent = window.CustomEvent;
  t.after(() => { global.CustomEvent = originalEvent; });
  try {
    setUiLanguage('en'); s.refreshToolLanguage(s.parent);
    assert.match(node.querySelector('.tl-detail-note').textContent, /Raw arguments and output/);
    assert.doesNotMatch(node.outerHTML, /RAW_(ARGS|DETAILS|OUTPUT|RESULT)_SENTINEL/);
    assert.equal(document.activeElement, toggle);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  } finally { setUiLanguage('zh-CN'); s.refreshToolLanguage(s.parent); }
  assert.match(node.textContent, /当前视图无权读取原始参数与输出/);
  const native = s.renderEntry({ ...entry, id: 'native', detailState: undefined, args: {}, output: 'same A' });
  s.updateEntry(native, { ...entry, detailState: undefined, args: {}, output: 'same B', resultLine: 'result fact' });
  assert.equal(native.querySelector('.tl-out').textContent, 'same B', 'same-length authority replaces the previous text');
  assert.ok(native.querySelector('.tl-result').closest('.tl-more'), 'result fact remains inspectable without another base row');
});

test('text selection preserves backward direction through Markdown delimiter removal without storing content', async t => {
  const s = await surface(t);
  const { preserveTextSelection } = await import('../public/ui/text-selection.js');
  const body = document.createElement('div'); body.textContent = '**chosen 中文'; s.parent.append(body);
  const selection = s.dom.window.getSelection();
  selection.setBaseAndExtent(body.firstChild, 8, body.firstChild, 2);
  const result = preserveTextSelection(body, () => {
    const strong = document.createElement('strong'); strong.textContent = 'chosen 中文'; body.replaceChildren(strong);
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(selection.toString(), 'chosen');
  assert.equal(selection.anchorOffset, 6); assert.equal(selection.focusOffset, 0);
  assert.deepEqual([...body.attributes].map(attribute => attribute.name), [], 'selection content is not serialized as DOM data');
});

test('native tool output inspection retains selected text across authorized output append', async t => {
  const s = await surface(t);
  const entry = { id: 'selected-output', name: 'bash', label: '运行命令', known: true,
    status: 'running', args: {}, summary: 'fixture', output: 'prefix selected suffix' };
  const tool = s.renderEntry(entry); s.parent.append(tool); tool.querySelector('.tl-toggle').click();
  const body = tool.querySelector('.tl-out'), selection = s.dom.window.getSelection();
  selection.setBaseAndExtent(body.firstChild, 7, body.firstChild, 15);
  s.updateEntry(tool, { ...entry, output: entry.output + '\nappended output' });
  assert.equal(selection.toString(), 'selected');
  assert.equal(tool.querySelector('.tl-more').hidden, false);
});

test('verified work interleaves actual entries, keeps final/Plan visible and fails safely on malformed display hints', async t => {
  const s = await surface(t);
  const { createExecutionTurnView } = await import('../public/execution-timeline-view.js');
  const view = createExecutionTurnView({ document: s.document });
  t.after(() => view.release()); s.parent.append(view.node);
  const turn = { id: 'fixture-turn', status: 'completed', usage: [] };
  const group = { id: 'fixture-group', turnId: turn.id, status: 'completed' };
  const activity = (id, sequence) => ({ id, turnId: turn.id, parentId: group.id, title: id,
    kind: 'tool', status: 'completed', position: { sequence, part: 0 } });
  const p1 = s.node('before-first'), p2 = s.node('between-tools'), answer = s.node('final'), plan = s.node('plan');
  const items = [activity('tool-a', 2), activity('tool-b', 4)];
  const input = s.node('user');
  const packet = { turn, group, items, input, plan, progress: [p1, p2], answer: [answer],
    workOrder: [{ node: p1 }, { activityId: 'tool-a' }, { node: p2 }, { activityId: 'tool-b' }] };
  view.update(packet);
  const head = view.node.querySelector('.execution-activity-group > button'); head.click();
  const list = view.node.querySelector('.execution-work-list');
  assert.deepEqual([...list.children].map(node => node.dataset.anchorId), ['before-first', 'activity-tool-a', 'between-tools', 'activity-tool-b']);
  assert.equal(view.node.querySelector('.execution-progress > button'), null, 'one work disclosure, not separate category cards');
  assert.ok(!answer.closest('[hidden]')); assert.ok(!plan.closest('[hidden]'));
  const first = list.querySelector('.execution-activity-item'); first.querySelector('button').focus();
  view.update(packet);
  assert.equal(first.querySelector('button'), document.activeElement);
  view.update({ ...packet, workOrder: [{ node: p1 }, { node: p1 }, { activityId: 'foreign' }] });
  assert.equal(list.querySelectorAll('.execution-activity-item').length, 2);
  assert.equal([...list.children].filter(node => node === p1 || node === p2).length, 2, 'bad hint cannot hide native progress');
  head.click(); view.reveal(p2);
  assert.ok(!p2.closest('[hidden]'), 'search reveals folded work before measuring');
});

test('native batch counts survive temporary P5 detail adoption and later tool arrivals', async t => {
  const s = await surface(t);
  const { createExecutionTurnView } = await import('../public/execution-timeline-view.js');
  const native = s.group('adopted', ['running', 'success']);
  s.parent.append(native);
  const first = native._tlGroup.list.firstElementChild;
  const view = createExecutionTurnView({ document: s.document });
  t.after(() => view.release()); s.parent.append(view.node);
  const turn = { id: 'count-turn', status: 'running', usage: [] };
  const group = { id: 'count-group', turnId: turn.id, status: 'running' };
  const items = [...native._tlGroup.list.children].map((node, sequence) => ({
    id: node.dataset.id, kind: 'tool', title: node.dataset.id, turnId: turn.id,
    parentId: group.id, status: node.dataset.status === 'running' ? 'running' : 'completed',
    position: { sequence, part: 0 },
  }));
  view.update({ turn, group, items, input: s.node('input'), details: new Map([[items[0].id, first]]) });
  // 运行中的工作组默认展开（与 T3 的活动组一致）；只有用户之前明确折叠过才点开。
  const groupHead = view.node.querySelector('.execution-activity-group > button');
  if (groupHead.getAttribute('aria-expanded') === 'false') groupHead.click();
  view.node.querySelector('.execution-activity-item button').click();
  assert.equal(native.contains(first), false, 'authorized native detail is temporarily adopted by P5');
  const later = s.renderEntry({ id: 'later', name: 'grep', label: '搜索', status: 'success', summary: 'fixture', durationMs: 0 });
  s.addToGroup(native, later);
  assert.equal(s.groupCount(native), 3, 'temporary adoption is not native batch removal');
  assert.match(native._tlGroup.state.textContent, /运行中 1.*成功 2/);
  view.release();
  assert.equal(native._tlGroup.list.children.length, 3);
  assert.equal(native._tlGroup.list.firstElementChild, first, 'release restores the original native slot');
  assert.match(native._tlGroup.head.textContent, /3 次/);
});

test('reading bookmarks follow stable native and Runtime block IDs after content above grows', async t => {
  const s = await surface(t);
  const { captureReadingPosition, restoreReadingPosition } = await import('../public/reading-position.js');
  const scroller = document.querySelector('#stream');
  Object.defineProperties(scroller, { clientHeight: { value: 300 }, scrollHeight: { value: 2200, configurable: true } });
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 300, height: 300 });
  let shift = 0;
  const a = document.createElement('article'), b = document.createElement('article');
  a.dataset.blockId = 'runtime-a'; b.dataset.blockId = 'runtime-b'; s.parent.append(a, b);
  for (const [node, top] of [[a, 400], [b, 800]]) node.getBoundingClientRect = () => ({ top: top + shift - scroller.scrollTop,
    bottom: top + shift - scroller.scrollTop + 300, height: 300, width: 600 });
  scroller.scrollTop = 830;
  const saved = captureReadingPosition(scroller, s.parent);
  assert.equal(saved.anchorId, 'runtime-b'); assert.equal(saved.offset, -30);
  shift = 120; restoreReadingPosition(scroller, s.parent, saved);
  assert.equal(scroller.scrollTop, 950);
  b.remove(); restoreReadingPosition(scroller, s.parent, saved);
  assert.equal(scroller.scrollTop, 830, 'missing anchor falls back to raw offset');
  a.dataset.anchorId = 'classic-a'; a.dataset.conversationWorkKind = 'progress';
  const g = s.group('native-bookmark'); s.parent.append(g);
  const flow = s.createConversationFlow(); flow.render(s.parent);
  assert.deepEqual(s.nativeConversationChildren(s.parent), [a, g]);
  flow.restore();
});

test('Classic production renderer folds consecutive native tool messages, not the final answer or edit order', t => {
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.fetch = async () => ({ ok: true, json: async () => ({ ok: true, files: [], isRepo: false }) });
  w.eval(bundle(path.join(PUB, 'tools.js')).code);
  t.after(() => w.resetTimeline());
  const messages = [{ role: 'user', content: [text('fixture task')] },
    { role: 'assistant', content: [text('first progress'), call('a')] }, result('a'),
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'native thinking' }, text('second progress'), call('b')] }, result('b'),
    { role: 'assistant', content: [text('final answer')], usage: { output: 0, reasoning: 0 }, stopReason: 'stop' }];
  w.rebuildFromMessages(messages, 'fixture-session');
  const thread = w.S.thread, original = Array.from(w.classicNativeThreadChildren(thread));
  assert.equal(thread.querySelectorAll('.conversation-work-log').length, 1);
  assert.equal(thread.querySelectorAll('.tl-group').length, 2, 'native assistant batches remain distinct');
  const answer = [...thread.querySelectorAll('.msg.assistant')].at(-1);
  assert.equal(answer.parentElement, thread);
  assert.equal(answer.getAttribute('aria-label'), '助手');
  const usageButton = answer.querySelector('.message-usage');
  assert.ok(usageButton, 'real zero usage keeps the stats action');
  usageButton.click();
  const pop = w.document.querySelector('#messageUsagePopover');
  assert.equal(pop.hidden, false);
  assert.equal(pop.querySelector('.usage-pop-value[data-kind="output"]')?.textContent, '0');
  assert.equal(pop.querySelector('.usage-pop-extras .usage-pop-term')?.textContent, '其中推理');
  assert.equal(pop.querySelector('.usage-pop-value[data-kind="reasoning"]')?.textContent, '0');
  assert.equal(answer.querySelector('.ui2-msg-meta'), null, 'no old token footer');
  const log = thread.querySelector('.conversation-work-log'); log.querySelector('button').click();
  const think = thread.querySelector('.think'); think.querySelector('.think-head').click();
  w.refreshClassicConversationFlow();
  assert.equal(thread.querySelector('.think'), think);
  assert.equal(think.querySelector('.think-head').getAttribute('aria-expanded'), 'true');
  assert.deepEqual(Array.from(w.classicNativeThreadChildren(thread)), original, 'editing sees original native order through display wrappers');
  w.releaseClassicExecutionTail(original[0], new Set(original.slice(1)));
  assert.equal(thread.querySelector('.conversation-work-log'), null);
  assert.deepEqual([...thread.children], original);
});

test('Classic queued follow is coalesced and later wheel, keyboard, search and thread changes supersede it', t => {
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) });
  w.eval(bundle(path.join(PUB, 'messages.js')).code);
  const tasks = new Map(); let sequence = 0;
  w.requestAnimationFrame = fn => { tasks.set(++sequence, fn); return sequence; };
  w.cancelAnimationFrame = id => tasks.delete(id);
  const flush = () => { const pending = [...tasks.values()]; tasks.clear(); pending.forEach(fn => fn()); };
  w.ensureThread(); const stream = w.el.stream;
  Object.defineProperties(stream, { scrollHeight: { value: 2000 }, clientHeight: { value: 500 } });
  stream.scrollTop = 1500;
  for (let i = 0; i < 20; i++) w.scrollBottom();
  assert.equal(tasks.size, 1); flush(); assert.equal(stream.scrollTop, 2000);
  stream.scrollTop = 1500; w.scrollBottom();
  stream.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -100 })); stream.scrollTop = 250;
  flush(); assert.equal(stream.scrollTop, 250);
  w.scrollBottom(); flush(); assert.equal(stream.scrollTop, 250);
  w.scrollBottom(true); stream.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
  flush(); assert.equal(stream.scrollTop, 250, 'even an old forced request loses to newer navigation');
  w.scrollBottom(true); stream.scrollTop = 123; flush(); assert.equal(stream.scrollTop, 123, 'search/scrollbar writes win without needing a wheel');
  const inner = w.document.createElement('pre'); inner.style.overflowY = 'auto'; stream.append(inner);
  Object.defineProperties(inner, { scrollHeight: { value: 1000 }, clientHeight: { value: 100 } });
  inner.scrollTop = 50; stream.scrollTop = 1500; w.scrollBottom(true);
  inner.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -30, bubbles: true }));
  flush(); assert.equal(stream.scrollTop, 2000, 'inner output consumption does not release outer following');
  inner.scrollTop = 0; stream.scrollTop = 1500; w.scrollBottom(true);
  inner.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -30, bubbles: true }));
  flush(); assert.equal(stream.scrollTop, 1500, 'a wheel that can reach the outer stream cancels queued following');
  w.scrollBottom(true); w.clearThread(); stream.scrollTop = 321; flush(); assert.equal(stream.scrollTop, 321);
  stream.scrollTop = 1500; stream.dispatchEvent(new w.Event('scroll')); w.scrollBottom(); flush();
  assert.equal(stream.scrollTop, 2000, 'normal bottom following can resume');
});

test('Classic production streaming retains selected Markdown text across append and completion', async t => {
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) });
  w.eval(bundle(path.join(PUB, 'messages.js')).code);
  const painted = () => new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve)));
  w.onMessageStart({ message: { role: 'user', content: [text('selection fixture')] } });
  w.onMessageStart({ message: { role: 'assistant', content: [] } });
  const delta = value => w.onMessageUpdate({ assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: value } });
  delta('prefix selected suffix'); await painted();
  const body = w.document.querySelector('.assistant-text'), selection = w.getSelection();
  selection.setBaseAndExtent(body.querySelector('p').firstChild, 7, body.querySelector('p').firstChild, 15);
  delta(' **bold**'); await painted();
  assert.equal(selection.toString(), 'selected');
  w.onMessageEnd({ message: { role: 'assistant', content: [text('prefix selected suffix **bold**')], stopReason: 'stop' } });
  await painted(); assert.equal(selection.toString(), 'selected');
});

test('Classic live steers close each work fold at its own observed end', async t => {
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.fetch = async () => ({ ok: true, json: async () => ({ ok: true }) });
  const tasks = new Map(); let sequence = 0;
  w.requestAnimationFrame = fn => { tasks.set(++sequence, fn); return sequence; };
  w.cancelAnimationFrame = id => tasks.delete(id);
  const flush = () => { const pending = [...tasks.values()]; tasks.clear(); pending.forEach(fn => fn()); };
  let clock = 1000;
  w.Date.now = () => clock;
  w.eval(bundle(path.join(PUB, 'tools.js')).code);
  const say = value => w.onMessageStart({ message: { role: 'user', content: [text(value)], timestamp: clock } });
  const tool = id => {
    w.onToolStart({ toolCallId: id, toolName: 'read', args: { path: id + '.js' } });
    clock += 1000;
    w.onToolEnd({ toolCallId: id, result: { content: [text('ok')] }, isError: false });
  };

  w.beginTurn();
  say('任务');
  clock = 2000;
  w.onMessageStart({ message: { role: 'assistant', content: [] } });
  w.onMessageEnd({ message: { role: 'assistant', content: [text('中间')], timestamp: clock, stopReason: 'toolUse' } });
  clock = 3000; tool('a');
  clock = 5000; say('补充一');
  /* No tool in this segment: its end can only come from the assistant's native
   * message timestamp, even after the work log adopts that node. */
  clock = 6000;
  w.onMessageStart({ message: { role: 'assistant', content: [] } });
  w.onMessageEnd({ message: { role: 'assistant', content: [{ type: 'thinking', thinking: '检查中' }], timestamp: 7000, stopReason: 'toolUse' } });
  clock = 8000; say('补充二');
  clock = 9000; tool('c');
  flush(); flush(); w.refreshClassicConversationFlow();
  const runningTitles = [...w.document.querySelectorAll('.conversation-work-title')].map(node => node.textContent);
  assert.match(runningTitles[0], /^执行了/);
  assert.match(runningTitles[1], /^继续执行了/);
  assert.match(runningTitles[2], /^继续执行中/);
  clock = 11000;
  w.onMessageStart({ message: { role: 'assistant', content: [] } });
  w.onMessageEnd({ message: { role: 'assistant', content: [text('最终回答')], timestamp: clock, stopReason: 'stop' } });
  clock = 12000;
  w.onSettled();
  flush(); flush();
  w.refreshClassicConversationFlow();
  flush();

  const rows = [...w.document.querySelectorAll('.msg.user')].map(node => ({
    continued: node.hasAttribute('data-turn-continued'),
    start: node.dataset.turnStartAt, end: node.dataset.turnEndedAt, status: node.dataset.turnStatus,
  }));
  assert.deepEqual(rows, [
    { continued: false, start: '1000', end: '12000', status: 'completed' },
    /* The earlier steer stops at its own last tool; only the final steer keeps
     * the settled turn end. */
    { continued: true, start: '5000', end: '7000', status: 'completed' },
    { continued: true, start: '8000', end: '12000', status: 'completed' },
  ]);
  assert.deepEqual([...w.document.querySelectorAll('.conversation-work-title')].map(node => node.textContent),
    ['执行了 11 秒', '继续执行了 2 秒', '继续执行了 4 秒']);
  const steers = [...w.document.querySelectorAll('.msg.user[data-turn-continued]')];
  assert.ok(steers.every(node => node.parentElement && !node.closest('[hidden]')), 'supplemental inputs stay visible');
});

async function runtimeSurface(t, { extraItems = [], fetchHistory = null, projectActivity = false, onRestart = null, batchToolUpdates = false, hasHistory, conversationId = 'focus', fetch, fallback, makeFallback, ResizeObserver,
  workspace = { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 'epoch' } } = {}) {
  // Use the real document and an isolated renderer module graph. state.js caches
  // modal references at import time; reusing another test's document is not valid.
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', pretendToBeVisual: true, runScripts: 'outside-only',
  });
  let view;
  t.after(() => { view?.dispose(); dom.window.close(); });
  const w = dom.window, d = w.document;
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  if (ResizeObserver) w.ResizeObserver = ResizeObserver;
  w.fetch = fetch || (async () => ({ json: async () => fetchHistory || ({ ok: true, items: [], files: [], isRepo: false }) }));
  w.eval(bundle(path.join(PUB, 'runtime-conversation.js')).code);
  const { projectRuntimeEvent } = await import('../server/session-runtime.js');
  const { createExecutionToolProjection } = await import('../server/execution-timeline.js');
  const projection = projectActivity ? createExecutionToolProjection() : null;
  const owner = { backendInstance: 'fixture', ...workspace, repoId: 'repo',
    conversationId, runtimeId: 'fixture-runtime', runtimeGeneration: 1, sessionId: 'fixture-session' };
  w.runtimeStore.seed({ backendInstance: 'fixture', items: [{ conversationId: owner.conversationId, owner, hasHistory, nativeSessionId: owner.sessionId,
    workspace, lifecycle: 'ready', activity: 'idle' },
  ...extraItems] });
  const host = d.createElement('div'); d.body.append(host);
  if (makeFallback) fallback = makeFallback(w, () => view?.draw());
  view = w.createRuntimeConversation({ host, batchToolUpdates, fallback, onRestart });
  view.show(owner.conversationId);
  let sequence = 0;
  const emit = (event, targetOwner = owner) => w.observeRuntimeFrame({ type: 'runtime_event', owner: targetOwner,
    eventSequence: ++sequence, event: projectRuntimeEvent(event, projection?.observe(event)) });
  return { w, d, view, host, owner, emit, output: host.querySelector('.rtc-output') };
}

const usage = { input: 11, output: 7, cacheRead: 3, cacheWrite: 2, cacheWrite1h: 1, reasoning: 4, totalTokens: 21 };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('Runtime live tool detail uses only projected facts', async t => {
  const { output, emit } = await runtimeSurface(t, { projectActivity: true });
  emit({ type: 'agent_start' });
  emit({ type: 'tool_execution_start', toolCallId: 'shell', toolName: 'bash', args: { command: 'git status RAW_SENTINEL' } });
  emit({ type: 'tool_execution_end', toolCallId: 'shell', toolName: 'bash', durationMs: 1200, result: { content: [text('RAW_OUTPUT')] } });
  const row = output.querySelector('.tl-item[data-id="shell"]');
  row.querySelector('.tl-toggle').click();
  assert.match(row.querySelector('.tl-more').textContent, /git/);
  assert.doesNotMatch(row.outerHTML, /RAW_|当前视图无权/);
});

test('a clipped live timeline opens retained messages across model switches and returns to live', async t => {
  const workspace = { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 'epoch' };
  const history = { ok: true, locator: { ...workspace, conversationId: 'focus', nativeSessionId: 'fixture-session' },
    messages: [{ role: 'user', text: 'earlier question', userIndex: 0 }, { role: 'assistant', text: 'previous model reply' }],
    execution: { truncated: true, timeline: [] } };
  const { w, view, output, emit } = await runtimeSurface(t, { workspace, fetchHistory: history });
  const record = w.runtimeStore.get('focus');
  record.timelineTruncated = true;
  emit({ type: 'response', command: 'set_model', success: true, id: 'switch' });
  view.draw();
  const earlier = output.querySelector('[data-history-page="earlier"]');
  assert.ok(earlier);
  earlier.click(); await wait(30);
  assert.match(output.textContent, /previous model reply/);
  assert.equal(output.querySelector('[data-history-user-index="0"]').dataset.role, 'user');
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
  emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'new live reply' } });
  view.draw();
  assert.match(output.textContent, /previous model reply/);
  output.querySelector('[data-history-page="recent"]').click();
  assert.doesNotMatch(output.textContent, /previous model reply/);
  assert.match(output.textContent, /new live reply/);
  assert.ok(output.querySelector('[data-history-page="earlier"]'));
});

test('guard denial offers an explicit restart for the idle owner and never resends a draft', async t => {
  const restarts = [], commands = [];
  const { w, host, owner } = await runtimeSurface(t, {
    workspace: { projectId: 'project', workspaceId: 'project-test', workspaceEpoch: 'epoch' },
    onRestart: async target => { restarts.push(target); return { ok: true }; },
    fetch: async (url, opts) => ({ ok: true, json: async () => {
      const body = JSON.parse(opts?.body || '{}');
      if (body.command?.type === 'prompt') {
        commands.push(body); return { ok: false, code: 'tool_guard_unavailable' };
      }
      return { ok: true, items: [] };
    } }),
  });
  const input = host.querySelector('textarea');
  input.value = 'retry later'; input.dispatchEvent(new w.Event('input'));
  host.querySelector('.rtc-send').click(); await wait(30);
  assert.equal(commands.length, 1);
  assert.equal(input.value, 'retry later');
  const restart = host.querySelector('.rtc-restart-guard');
  assert.ok(restart && !restart.hidden);
  restart.click(); await wait(20);
  assert.deepEqual(JSON.parse(JSON.stringify(restarts)), [{ id: owner.conversationId, owner }]);
  assert.equal(commands.length, 1);
  assert.equal(input.value, 'retry later');
});

test('Runtime production tool rows and visible work controls keep focus across actual accepted status frames', async t => {
  const { d, host, emit } = await runtimeSurface(t);
  emit({ type: 'agent_start' });
  const message = { role: 'user', content: [text('focus fixture')] };
  emit({ type: 'message_start', message }); emit({ type: 'message_end', message });
  emit({ type: 'tool_execution_start', toolCallId: 'a', toolName: 'read', args: { path: 'RAW_ARGS_SENTINEL' } });
  emit({ type: 'tool_execution_start', toolCallId: 'b', toolName: 'grep' });
  const output = host.querySelector('.rtc-output');
  const head = output.querySelector('.conversation-work-head');
  assert.ok(head); head.focus();
  const group = output.querySelector('.tl-group');
  const first = output.querySelector('.tl-item[data-id="a"]');
  emit({ type: 'tool_execution_end', toolCallId: 'a', isError: false, result: { content: [text('RAW_OUTPUT_SENTINEL')] } });
  assert.equal(output.querySelector('.conversation-work-head'), head);
  assert.equal(d.activeElement, head);
  assert.equal(output.querySelector('.tl-group'), group);
  assert.equal(output.querySelector('.tl-item[data-id="a"]'), first);
  first.querySelector('.tl-toggle').click(); first.querySelector('.tl-toggle').focus();
  emit({ type: 'tool_execution_end', toolCallId: 'b', isError: true });
  assert.equal(d.activeElement, first.querySelector('.tl-toggle'));
  assert.equal(first.classList.contains('ui2-runtime-tool'), true);
  assert.match(head.textContent, /失败 1/);
  assert.doesNotMatch(output.outerHTML, /RAW_ARGS_SENTINEL|RAW_OUTPUT_SENTINEL/);
});

test('Runtime text selection survives streamed Markdown growth and unchanged terminal updates', async t => {
  const { w, emit, output } = await runtimeSurface(t);
  emit({ type: 'agent_start' });
  const input = { role: 'user', content: [text('selection fixture')] };
  emit({ type: 'message_start', message: input }); emit({ type: 'message_end', message: input });
  emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
  const delta = value => emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: value } });
  delta('prefix selected suffix');
  const body = output.querySelector('.rtc-assistant-text');
  const range = w.document.createRange();
  const node = body.querySelector('p').firstChild;
  range.setStart(node, 7); range.setEnd(node, 15);
  const selection = w.getSelection(); selection.addRange(range);
  assert.equal(selection.toString(), 'selected');
  delta(' **bold**');
  assert.equal(selection.toString(), 'selected', 'streaming append retains the exact selected text');
  const stableBody = body.firstElementChild;
  emit({ type: 'message_end', message: { role: 'assistant', content: [text('prefix selected suffix **bold**')], stopReason: 'stop' } });
  assert.equal(selection.toString(), 'selected');
  assert.equal(body.firstElementChild, stableBody, 'state-only completion does not rebuild unchanged Markdown');
});

test('Runtime first mount resolves the fold owner from ordered detached nodes and refreshes it on settle', async t => {
  const { w, emit, output } = await runtimeSurface(t);
  emit({ type: 'agent_start' });
  const input = { role: 'user', content: [text('timing fixture')] };
  emit({ type: 'message_start', message: input }); emit({ type: 'message_end', message: input });
  const answer = { role: 'assistant', content: [text('first answer')], stopReason: 'stop' };
  emit({ type: 'message_start', message: answer });
  emit({ type: 'tool_execution_start', toolCallId: 'a', toolName: 'read', args: { path: 'a' } });
  emit({ type: 'tool_execution_start', toolCallId: 'b', toolName: 'read', args: { path: 'b' } });
  emit({ type: 'message_end', message: answer });
  emit({ type: 'tool_execution_end', toolCallId: 'a', isError: false });
  emit({ type: 'tool_execution_end', toolCallId: 'b', isError: false });
  await wait(8);
  const log = output.querySelector('.conversation-work-log');
  assert.ok(log, 'two tools fold under the owning user turn');
  const head = log.querySelector('.conversation-work-head');
  assert.match(log.querySelector('.conversation-work-title').textContent, /执行中|已运行/,
    'first mount must not lose ownership just because nodes were built detached');
  emit({ type: 'agent_settled' });
  assert.strictEqual(output.querySelector('.conversation-work-log'), log, 'settle updates the same fold');
  assert.match(log.querySelector('.conversation-work-title').textContent, /执行了/);
  assert.equal(log.querySelector('.conversation-work-head'), head);
  assert.ok(w.setUiLanguage('en'));
  assert.match(output.querySelector('.conversation-work-title').textContent, /^Worked for /);
  assert.match(output.querySelector('.conversation-work-summary').textContent, /^2 reads$|^Read 2 files$/);
  assert.match(output.querySelector('.tl-label').textContent, /^Read file$/);
  assert.ok(w.setUiLanguage('zh-CN'));
  assert.match(output.querySelector('.conversation-work-summary').textContent, /读取 2/);
});

test('Runtime session switches never borrow timing from the conversation left behind', async t => {
  const otherOwner = { backendInstance: 'fixture', projectId: 'project', repoId: 'repo', workspaceId: 'workspace-b',
    workspaceEpoch: 1, conversationId: 'other', runtimeId: 'fixture-runtime-b', runtimeGeneration: 1, sessionId: 'fixture-session-b' };
  const { view, emit, output } = await runtimeSurface(t, { extraItems: [{
    conversationId: otherOwner.conversationId, owner: otherOwner,
    workspace: { projectId: 'project', workspaceId: 'workspace-b', workspaceEpoch: 1 },
    lifecycle: 'ready', activity: 'idle',
  }] });
  emit({ type: 'agent_start' });
  const input = { role: 'user', content: [text('A question')] };
  emit({ type: 'message_start', message: input }); emit({ type: 'message_end', message: input });
  emit({ type: 'message_start', message: { role: 'assistant', content: [text('A answer')], stopReason: 'stop' } });
  emit({ type: 'tool_execution_start', toolCallId: 'a1', toolName: 'read', args: { path: 'a' } });
  emit({ type: 'tool_execution_start', toolCallId: 'a2', toolName: 'read', args: { path: 'b' } });
  emit({ type: 'message_end', message: { role: 'assistant', content: [text('A answer')], stopReason: 'stop' } });
  emit({ type: 'tool_execution_end', toolCallId: 'a1', isError: false });
  emit({ type: 'tool_execution_end', toolCallId: 'a2', isError: false });
  await wait(8);
  emit({ type: 'agent_settled' });
  assert.match(output.querySelector('.conversation-work-title').textContent, /执行了/);

  view.show('other');
  emit({ type: 'message_start', message: { role: 'assistant', content: [text('orphan answer')], stopReason: 'stop' } }, otherOwner);
  emit({ type: 'tool_execution_start', toolCallId: 'b1', toolName: 'read', args: { path: 'a' } }, otherOwner);
  emit({ type: 'tool_execution_start', toolCallId: 'b2', toolName: 'read', args: { path: 'b' } }, otherOwner);
  emit({ type: 'message_end', message: { role: 'assistant', content: [text('orphan answer')], stopReason: 'stop' } }, otherOwner);
  emit({ type: 'tool_execution_end', toolCallId: 'b1', isError: false }, otherOwner);
  emit({ type: 'tool_execution_end', toolCallId: 'b2', isError: false }, otherOwner);
  const otherOutput = output;
  const otherLog = otherOutput.querySelector('.conversation-work-log');
  assert.ok(otherLog);
  assert.equal(otherLog.querySelector('.conversation-work-title').textContent, '工作记录',
    'a conversation without its own user turn must not inherit the previous clock');

  view.show('focus');
  assert.match(output.querySelector('.conversation-work-title').textContent, /执行了/);
});

test('Runtime read-only native history restores duration from its own trusted timestamps', async t => {
  const historyOwner = { backendInstance: 'fixture', projectId: 'project', repoId: 'repo', workspaceId: 'workspace-h',
    workspaceEpoch: 'epoch-h', conversationId: 'history-only', runtimeId: '', runtimeGeneration: 1, sessionId: 'history-session' };
  const history = {
    ok: true, conversationId: 'history-only', sessionId: 'history-session', truncated: false,
    locator: { conversationId: 'history-only', nativeSessionId: 'history-session', projectId: 'project', workspaceId: 'workspace-h', workspaceEpoch: 'epoch-h' },
    messages: [{ role: 'user', text: 'old question' }, { role: 'assistant', text: 'old answer' }],
    execution: { truncated: false, planBoundary: null, timeline: [
      { id: 'h-user', kind: 'user', text: 'old question', userIndex: 0, at: 1000 },
      { id: 'h-tools', kind: 'tools', at: 3000, tools: [
        { id: 'h-t1', name: 'read', state: 'success', waiting: false, durationMs: 200 },
        { id: 'h-t2', name: 'read', state: 'success', waiting: false, durationMs: 200 },
      ] },
      { id: 'h-answer', kind: 'assistant', text: 'old answer', state: 'complete', at: 5000 },
    ] },
  };
  const { view, output } = await runtimeSurface(t, { fetchHistory: history, extraItems: [{
    conversationId: historyOwner.conversationId, owner: null, nativeSessionId: 'history-session',
    workspace: { projectId: 'project', workspaceId: 'workspace-h', workspaceEpoch: 'epoch-h' },
    lifecycle: 'dormant', activity: 'idle',
  }] });
  view.show(historyOwner.conversationId);
  await wait(30);
  const log = output.querySelector('.conversation-work-log');
  assert.ok(log, 'history still uses its native work fold');
  assert.equal(log.querySelector('.conversation-work-title').textContent, '执行了 4 秒',
    'history timing comes from the user message and its own last observed work');
  const input = output.querySelector('[data-role="user"]');
  assert.equal(input.dataset.turnStartAt, '1000');
  assert.equal(input.dataset.turnEndedAt, '5000');
  const answer = output.querySelector('.rtc-timeline-message[data-role="assistant"]');
  assert.ok(answer.querySelector('.message-copy'), 'history terminal answer has a shared action bar');
  assert.equal(answer.querySelector('.message-usage'), null, 'missing usage creates no entry');
});

test('Runtime usage lives in the assistant action bar and the popover closes without a layout entry', async t => {
  const { w, d, emit, output } = await runtimeSurface(t);
  emit({ type: 'agent_start' });
  const input = { role: 'user', content: [text('usage fixture')] };
  emit({ type: 'message_start', message: input }); emit({ type: 'message_end', message: input });
  const answer = { role: 'assistant', content: [text('usage answer')], stopReason: 'stop', usage };
  emit({ type: 'message_start', message: answer }); emit({ type: 'message_end', message: answer });
  emit({ type: 'agent_settled' });
  await wait(8);
  const row = output.querySelector('.rtc-timeline-message[data-role="assistant"]');
  const bar = row.querySelector('.message-actions');
  assert.ok(bar, 'terminal answer owns the assistant action bar');
  assert.ok(row.querySelector('.message-copy'));
  assert.ok(row.querySelector('.message-regenerate'));
  const usageButton = row.querySelector('.message-usage');
  assert.ok(usageButton, 'real usage creates exactly one stats action');
  assert.equal(usageButton.getAttribute('aria-label'), '查看用量');
  assert.equal(usageButton.title, '', 'no native title tooltip layer');
  assert.equal(output.querySelector('.ui2-msg-meta, .ui2-runtime-usage, .execution-usage'), null,
    'the old footer/strip equivalents are gone');
  usageButton.focus();
  usageButton.click();
  const pop = d.querySelector('#messageUsagePopover');
  assert.equal(pop.hidden, false);
  assert.equal(usageButton.getAttribute('aria-expanded'), 'true');
  assert.equal(pop.querySelector('.usage-pop-value[data-kind="input"]')?.textContent, '11');
  assert.equal(pop.querySelector('.usage-pop-value[data-kind="output"]')?.textContent, '7');
  assert.equal(pop.querySelector('.usage-pop-value[data-kind="reasoning"]')?.textContent, '4');
  assert.equal(pop.querySelector('.usage-pop-extras .usage-pop-term')?.textContent, '其中推理');
  assert.equal(pop.querySelector('.usage-pop-total')?.textContent, '21');
  assert.notEqual(pop.querySelector('.usage-pop-total')?.textContent, '23,140');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(pop.hidden, true);
  assert.equal(usageButton.getAttribute('aria-expanded'), 'false');
});

test('Runtime message actions retain focus and copy the current authoritative streamed text', async t => {
  const { w, d, emit, output } = await runtimeSurface(t);
  const copied = [];
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async value => { copied.push(value); } } });
  emit({ type: 'agent_start' });
  const input = { role: 'user', content: [text('action fixture')] };
  emit({ type: 'message_start', message: input }); emit({ type: 'message_end', message: input });
  emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
  const delta = value => emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: value } });
  delta('first text');
  const row = output.querySelector('[data-role="assistant"]');
  assert.equal(row.querySelector('.message-actions'), null, 'streaming assistant has no action bar');
  delta(' appended');
  emit({ type: 'message_end', message: { role: 'assistant', content: [text('first text appended')], stopReason: 'stop' } });
  assert.equal(row.querySelector('.message-actions'), null, 'message end alone does not expose task actions');
  const steer = { role: 'user', content: [text('continue within the same run')] };
  emit({ type: 'message_start', message: steer });
  assert.equal(row.querySelector('.message-actions'), null, 'a native steer does not settle a prior assistant segment');
  emit({ type: 'agent_settled' });
  const copy = row.querySelector('.message-copy');
  const regenerate = row.querySelector('.message-regenerate');
  assert.ok(copy && regenerate);
  copy.focus(); emit({ type: 'agent_start' });
  const newer = { role: 'user', content: [text('next task')] };
  emit({ type: 'message_start', message: newer });
  assert.equal(d.activeElement, copy, 'next task must not detach the preceding settled action');
  assert.equal(row.querySelector('.message-regenerate'), regenerate);
  copy.click(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(copied, ['first text appended'], 'stable action callback uses the current text, not its creation snapshot');
});

test('a late Classic edit HTTP acknowledgement preserves the native echo and live timing', async t => {
  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'index.html'), 'utf8'), {
    url: 'http://fixture.invalid/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  let resolveResend;
  const preflight = { ok:true,canEdit:true,sessionId:'native-1',userIndex:0,entryId:'u1',
    parentId:null,leafId:'a1',text:'old message',hasImages:false,hasToolsAfter:false };
  const response = value => ({ok:true,json:async()=>value});
  w.fetch = async (url, options) => {
    if (url !== '/api/message-edit') return response({ok:true});
    const body = JSON.parse(options.body);
    if (body.action === 'preflight') return response(preflight);
    if (body.action === 'resend') return new Promise(resolve => { resolveResend = resolve; });
    return response({ok:true});
  };
  const wait = () => new Promise(resolve => w.setTimeout(resolve, 10));
  w.eval(bundle(path.join(PUB, 'messages.js')).code);
  w.onMessageStart({message:{role:'user',content:[text('old message')]}});
  const input = w.document.querySelector('.msg.user');
  input.querySelector('button.message-edit').click();
  await wait();
  const textarea = input.querySelector('.message-edit-input');
  assert.ok(textarea);
  textarea.value = 'edited message';
  textarea.dispatchEvent(new w.Event('input', { bubbles:true }));
  input.querySelector('.message-edit-submit').click();
  for (let i=0; i<20 && !resolveResend; i++) await wait();
  assert.equal(typeof resolveResend,'function');
  w.beginTurn();
  w.onMessageStart({message:{role:'user',content:[text('edited message')]}});
  const start = input.dataset.turnStartAt;
  assert.ok(start);
  assert.equal(input.dataset.turnStatus,'running');
  resolveResend(response({ok:true,userIndex:0,kind:'edit',text:'edited message',newEntryId:'u2'}));
  await wait(); await wait();
  assert.equal(input.dataset.turnStartAt,start);
  assert.equal(input.dataset.turnStatus,'running');
  assert.equal(w.document.querySelectorAll('.msg.user').length,1);
  w.interruptActive();
  assert.notEqual(input.dataset.turnStatus,'running');
});

test('Runtime streams into the current block without touching history or a hidden surface', async t => {
  const { w, view, emit, output } = await runtimeSurface(t);
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'first' } });
  emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
  const delta = value => emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: value } });
  delta('**fixed**\n\nparagraph');
  const previous = output.firstElementChild;
  const prefix = output.querySelector('.rtc-markdown strong');
  const observer = new w.MutationObserver(() => {});
  observer.observe(previous, { attributes: true, childList: true, subtree: true, characterData: true });
  delta(' more');
  assert.equal(observer.takeRecords().length, 0);
  assert.equal(output.querySelector('.rtc-markdown strong'), prefix);
  const host = view.element.parentElement;
  host.hidden = true; // Settings and Planner cover the conversation without leaving it.
  assert.equal(view.conversationId, 'focus', 'the workspace still owns the session');
  assert.equal(view.activeConversationId, null, 'a covered view cannot present inline feedback');
  delta(' covered');
  assert.doesNotMatch(output.textContent, /covered/);
  host.hidden = false;
  view.show('focus');
  assert.equal(view.activeConversationId, 'focus');
  assert.match(output.textContent, /paragraph more covered/);
  view.leave();
  assert.equal(view.activeConversationId, null, 'a hidden conversation cannot replace a background notice');
  delta(' background');
  assert.doesNotMatch(output.textContent, /background/);
  view.show('focus');
  assert.equal(view.activeConversationId, 'focus');
  assert.match(output.textContent, /paragraph more covered background/);
  observer.disconnect();

  host.hidden = true;
  observer.observe(output, { attributes: true, childList: true, subtree: true, characterData: true });
  emit({ type: 'message_end', message: { role: 'assistant', content: [text('covered final')], stopReason: 'stop' } });
  emit({ type: 'message_start', message: { role: 'user', content: 'next input' } });
  assert.ok(w.runtimeStore.get('focus').timeline.some(block => block.text === 'covered final'));
  assert.equal(observer.takeRecords().length, 0, 'structural messages also wait for a visible surface');
  assert.doesNotMatch(output.textContent, /covered final|next input/);
  observer.disconnect();
  host.hidden = false;
  view.show('focus');
  assert.match(output.textContent, /covered final/);
  assert.match(output.textContent, /next input/);
});

test('desktop commits every delta but paints once per frame and flushes on a boundary', async t => {
  const { w, emit, output, view } = await runtimeSurface(t, { batchToolUpdates: true, extraItems: [
    { conversationId: 'other', lifecycle: 'dormant' },
  ] });
  const record = w.runtimeStore.get('focus');
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'one' } });
  emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
  const delta = (type, value, contentIndex = 0) => emit({ type: 'message_update',
    assistantMessageEvent: { type: type + '_delta', contentIndex, delta: value } });
  delta('thinking', 'first');
  const visible = output.textContent;
  delta('thinking', ' thought');
  assert.equal(record.assistant.tail.text, 'first thought');
  assert.equal(output.textContent, visible);
  delta('text', '**answer**\n\ndetails', 1);
  const strong = output.querySelector('.rtc-markdown strong');
  assert.equal(strong.textContent, 'answer', 'no first-token delay at a segment change');
  for (let i = 0; i < 32; i++) delta('text', ' ' + i, 1);
  assert.match(record.assistant.tail.text, / 30 31$/);
  assert.doesNotMatch(output.textContent, / 30 31/);
  await new Promise(resolve => w.requestAnimationFrame(resolve));
  assert.equal(output.querySelector('.rtc-markdown strong'), strong);
  assert.match(output.textContent, / 30 31/);
  delta('text', ' final', 1);
  emit({ type: 'agent_settled' });
  assert.match(output.textContent, /31 final/);
  view.show('other');
  await new Promise(resolve => w.requestAnimationFrame(resolve));
  assert.doesNotMatch(output.textContent, /answer|final/);
});

test('Runtime viewport changes follow the selected live bookmark without stealing a reader’s position', async t => {
  const listeners = new Set();
  class ResizeObserver {
    constructor(notify) { this.notify = notify; this.targets = new Set(); listeners.add(this); }
    observe(target) { this.targets.add(target); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); }
  }
  const { w, view, output } = await runtimeSurface(t, { ResizeObserver, extraItems: [{ conversationId: 'other', lifecycle: 'dormant' }] });
  let height = 500, top = 1000;
  Object.defineProperties(output, {
    clientHeight: { get: () => height }, scrollHeight: { value: 1500 },
    scrollTop: { get: () => top, set: n => { top = Math.min(1500 - height, n); } },
  });
  const resize = next => {
    height = next;
    for (const observer of listeners) if (observer.targets.has(output)) {
      observer.notify([{ target: output, contentRect: { width: 700, height } }]);
    }
  };
  output.dispatchEvent(new w.Event('scroll'));
  resize(260);
  assert.equal(top, 1240, 'a shorter viewport keeps the last output in view');
  output.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -56 }));
  resize(240);
  assert.equal(top, 1240, 'a resize cannot undo an upward gesture before its scroll event');
  output.scrollTop -= 56; output.dispatchEvent(new w.Event('scroll'));
  resize(210);
  assert.equal(top, 1184, 'no jump during approval or input growth');
  view.show('other'); resize(150);
  assert.equal(top, 1350, 'the other session has its own follow state');
  view.show('focus'); resize(200);
  assert.equal(top, 1184, 'switching back and resizing retain the reader bookmark');
  view.leave(); resize(110);
  assert.equal(top, 1184, 'a hidden view does not scroll');
});

test('a short upward scroll keeps its own bookmark and cancels a jump across sessions', async t => {
  const { w, output, view, host } = await runtimeSurface(t, { extraItems: [{ conversationId: 'other', lifecycle: 'dormant' }] });
  Object.defineProperties(output, { clientHeight: { value: 500 }, scrollHeight: { value: 1500 } });
  output.scrollTop = 1000;
  const wheel = node => node.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -50, bubbles: true }));
  const inside = w.document.createElement('div');
  inside.style.overflowY = 'auto'; inside.scrollTop = 70;
  Object.defineProperties(inside, { clientHeight: { value: 20 }, scrollHeight: { value: 200 } });
  const press = (node, key, shiftKey = false) => node.dispatchEvent(new w.KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));
  const touch = (node, name, y) => {
    const event = new w.Event(name, { bubbles: true });
    Object.defineProperty(event, 'touches', { value: [{ clientY: y }] });
    node.dispatchEvent(event);
  };
  output.append(inside); wheel(inside);
  press(inside, 'ArrowUp');
  touch(inside, 'touchstart', 10); touch(inside, 'touchmove', 40);
  touch(output, 'touchstart', 40); touch(output, 'touchmove', 10);
  for (const key of ['ArrowDown', 'End', 'PageDown', ' ']) press(output, key);
  const pinned = () => w.captureReadingPosition(output, output).isPinned;
  const scroll = top => { output.scrollTop = top; output.dispatchEvent(new w.Event('scroll')); };
  output.dispatchEvent(new w.MouseEvent('pointerdown', { clientX: 1 }));
  assert.ok(pinned(), 'pressing the scrollbar or navigating down at bottom keeps following');
  output.dispatchEvent(new w.Event('scrollend')); // Released outside the scroller, no local pointerup.
  scroll(977); assert.ok(pinned(), 'a later layout shift must not count as an active drag');
  scroll(1000);
  output.dispatchEvent(new w.MouseEvent('pointerdown', { clientX: 1 }));
  scroll(977); assert.equal(pinned(), false, 'dragging the scrollbar up releases');
  output.dispatchEvent(new w.Event('pointerup'));
  scroll(992); assert.ok(pinned(), 'within 8px resumes following');
  const middle = target => {
    const down = new w.MouseEvent('pointerdown', { bubbles: true, button: 1 });
    Object.defineProperty(down, 'pointerType', { value: 'mouse' });
    target.dispatchEvent(down);
    target.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true, button: 1 }));
  };
  const text = w.document.createElement('p'), link = w.document.createElement('a');
  link.href = '#link'; text.append(link); output.append(text);
  middle(link); scroll(964); assert.ok(pinned(), 'opening a link in a tab cannot start autoscroll');
  scroll(1000); middle(text); w.dispatchEvent(new w.Event('blur'));
  scroll(972); assert.ok(pinned(), 'a blurred window forgets the press');
  scroll(1000); middle(text); w.document.body.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true }));
  scroll(972); assert.ok(pinned(), 'a click outside the transcript ends autoscroll');
  scroll(1000); middle(text); press(text, 'Escape');
  scroll(972); assert.ok(pinned(), 'Escape ends autoscroll');
  scroll(1000); middle(text); output.dispatchEvent(new w.Event('scrollend'));
  assert.ok(pinned(), 'a middle click alone does not unpin the transcript');
  scroll(997); scroll(1000); scroll(915);
  assert.equal(pinned(), false, 'native middle autoscroll can start after release and a newer paint');
  scroll(1000); assert.ok(pinned(), 'returning to the bottom restores follow');
  middle(text); view.show('other'); view.show('focus'); scroll(972);
  assert.ok(pinned(), 'a middle click cannot leak across conversations');
  scroll(1000);
  press(output, ' ', true); assert.equal(pinned(), false);
  scroll(700); scroll(1000);
  touch(output, 'touchstart', 10); touch(output, 'touchmove', 40);
  assert.equal(pinned(), false, 'dragging down reads previous content');
  scroll(970); scroll(1000);
  assert.equal(w.captureReadingPosition(output, output).isPinned, true);
  wheel(output);
  scroll(1000); // The previous paint's scroll event can arrive before Chromium applies the wheel.
  scroll(944);
  assert.equal(pinned(), false, 'a late bottom scroll cannot reclaim the first upward wheel step');
  assert.equal(w.captureReadingPosition(output, output).isPinned, false);
  view.show('other'); output.scrollTop = 400;
  view.show('focus'); assert.equal(output.scrollTop, 944);
  let timer;
  const defer = w.setTimeout;
  w.setTimeout = (callback, ms, ...args) => {
    if (ms === 900) timer = callback;
    return defer(callback, ms, ...args);
  };
  output.scrollTo = () => {};
  host.querySelector('.scroll-bottom').click();
  assert.ok(timer);
  view.show('other');
  assert.equal(output.scrollTop, 400);
  await wait(950);
  assert.equal(output.scrollTop, 400, 'the cancelled 900ms follow cannot write into the next conversation');
});

test('Runtime confirmed Stop belongs only to the matching attempt and never a disconnected run', async t => {
  const { w, emit, host, owner, output } = await runtimeSurface(t);
  const record = w.runtimeStore.get('focus');
  const state = activity => w.observeRuntimeFrame({ type: 'runtime_state', owner,
    item: { ...record.item, activity, revision: (record.item.revision || 0) + 1, eventSequence: record.cursor } });
  const start = id => {
    state('running');
    emit({ type: 'agent_start', generationRequestId: id });
    emit({ type: 'message_start', generationRequestId: id, message: { role: 'user', content: id } });
    emit({ type: 'message_start', message: { role: 'assistant', content: [] } });
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'partial' } });
  };
  start('first');
  state('stopping');
  assert.equal(host.querySelector('.rtc-stop').disabled, true);
  assert.equal(host.querySelector('.rtc-send').disabled, true);
  assert.equal(viewPhase(), 'stopping');
  function viewPhase() { return host.querySelector('.runtime-conversation').dataset.phase; }
  emit({ type: 'agent_settled', generationRequestId: 'first', aborted: true });
  state('idle');
  start('second');
  emit({ type: 'bridge_status', state: 'exited' });
  assert.deepEqual(Array.from(output.querySelectorAll('.turn-outcome-label'), node => node.textContent), ['已停止', '已中断']);
});

test('Runtime retry and preflight compaction have visible lifetimes without an assistant body', async t => {
  const { host, emit } = await runtimeSurface(t);
  const status = () => host.querySelector('.rtc-state').textContent;
  emit({ type: 'compaction_start', reason: 'threshold' });
  assert.match(status(), /压缩上下文/);
  emit({ type: 'compaction_end' });
  assert.doesNotMatch(status(), /压缩/);
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'retry' } });
  emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 3000 });
  assert.match(status(), /等待重试.*1\/3/);
  emit({ type: 'agent_start' });
  assert.match(status(), /正在重试.*1\/3/);
  emit({ type: 'auto_retry_end', success: true, attempt: 1 });
  assert.doesNotMatch(status(), /重试/);
});

test('Runtime manual compaction shows its own result without exposing native output', async t => {
  const { host, emit, view } = await runtimeSurface(t, { extraItems: [{ conversationId: 'other', lifecycle: 'dormant' }] });
  const status = () => host.querySelector('.rtc-state').textContent;
  for (const [fields, expected] of [
    [{ errorMessage: 'Compaction failed: Nothing to compact (session too small)' }, /上下文较短.*无需压缩/],
    [{ errorMessage: 'Compaction failed: Already compacted' }, /已压缩.*无需重复/],
    [{ errorMessage: 'Compaction failed: Summarization failed: 503 SENSITIVE_RAW_ERROR' }, /压缩失败.*模型服务暂时不可用.*HTTP 503/],
    [{ errorMessage: 'Compaction failed: Turn prefix summarization failed: 429 SENSITIVE_RAW_ERROR' }, /压缩失败.*HTTP 429/],
    [{ errorMessage: 'Compaction failed: SENSITIVE_RAW_ERROR' }, /压缩失败/],
    [{ errorMessage: 'Compaction failed: user content 503 SENSITIVE' }, /压缩失败.*检查模型/],
    [{ aborted: true }, /压缩已取消/],
    [{ result: { summary: 'SENSITIVE_SUMMARY', tokensBefore: 123 } }, /上下文压缩完成/],
  ]) {
    emit({ type: 'compaction_start', reason: 'manual' });
    assert.match(status(), /正在压缩上下文/);
    emit({ type: 'compaction_end', reason: 'manual', ...fields });
    assert.match(status(), expected);
    const phase = host.querySelector('.runtime-conversation').dataset.phase;
    if (fields.aborted) assert.equal(phase, 'compaction-cancelled');
    if (fields.result) assert.equal(phase, 'compacted');
    if (fields.errorMessage?.includes('SENSITIVE')) assert.equal(phase, 'compaction-failed');
    assert.doesNotMatch(host.textContent, /SENSITIVE/);
    view.show('other'); assert.doesNotMatch(status(), /压缩/);
    view.show('focus'); assert.match(status(), expected);
  }
  emit({ type: 'agent_start' });
  assert.doesNotMatch(status(), /压缩/);

  const output = host.querySelector('.rtc-output');
  emit({ type: 'message_start', message: { role: 'user', content: 'after compact' } });
  assert.equal(output.querySelectorAll('.rtc-compaction-boundary').length, 1);
  emit({ type: 'agent_settled' });
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'next turn' } });
  assert.equal(output.querySelectorAll('.rtc-compaction-boundary').length, 1);
  assert.doesNotMatch(output.textContent, /SENSITIVE/);
});

test('Runtime compaction keeps the draft and scopes Stop to the active request across A→B→A', async t => {
  const { w, host, owner, view } = await runtimeSurface(t);
  const peer = { ...owner, conversationId: 'peer', runtimeId: 'other', sessionId: 'other-session' };
  const item = w.runtimeStore.get('focus').item;
  w.seedRuntimeSnapshot({ backendInstance: owner.backendInstance, items: [{ ...item, conversationId: 'peer', owner: peer }] });
  const sent = [], replies = [];
  w.fetch = async (_url, options) => {
    if (!options?.body) return { json: async () => ({ ok: false }) };
    const body = JSON.parse(options.body);
    sent.push(body);
    return { json: () => body.command.type === 'abort' ? new Promise(resolve => replies.push(resolve)) : { ok: true } };
  };
  const stop = host.querySelector('.rtc-stop'), send = host.querySelector('.rtc-send');
  const input = host.querySelector('textarea'), status = () => host.querySelector('.rtc-state').textContent;
  const state = (revision, props = {}, current = owner) => w.observeRuntimeFrame({ type: 'runtime_state', owner: current,
    item: { ...item, owner: current, revision, compacting: false, ...props } });
  const key = key => input.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const a = '2647d853-8eec-4af7-a180-0244d04e3272', b = 'f43436f4-dd64-4317-96be-78448cd7e387';
  input.value = 'preserved while compacting'; input.dispatchEvent(new w.Event('input'));
  state(1, { eventSequence: 0, compacting: true, compactionId: a });
  assert.equal(stop.hidden, false); assert.equal(stop.disabled, false); assert.equal(send.disabled, true);
  for (const transport of [{ online: false }, { online: true, recovering: true }]) {
    w.setRuntimeTransport(transport);
    assert.equal(stop.disabled, true);
    assert.doesNotMatch(host.textContent, /执行状态未知/);
    key('Escape');
    const attempt = w.stopRuntimeCompaction(w.runtimeStore.get('focus'));
    assert.equal(sent.length, 0, 'a disconnected or recovering transport must not dispatch abort');
    await attempt;
  }
  w.setRuntimeTransport({ online: true });
  assert.equal(stop.disabled, false);
  key('Enter'); key('Enter');
  assert.match(host.querySelector('.rtc-notice').textContent, /未发送.*草稿已保留/);
  key('Escape'); stop.click(); await wait(0);
  assert.deepEqual(sent.map(r => [r.owner.conversationId, r.command]), [['focus', { type: 'abort', compactionId: a }]]);
  view.show('peer'); assert.equal(send.disabled, false); assert.equal(stop.hidden, true);
  state(2, { eventSequence: 2, compacting: true, compactionId: a, compactionUnconfirmed: true });
  replies[0]({ ok: false, code: 'stop_timeout', error: 'RAW_STOP_FAILURE' }); await wait(0);
  assert.doesNotMatch(host.textContent, /压缩|RAW_STOP_FAILURE/);
  view.show('focus'); assert.match(status(), /未确认.*停止.*重启/);
  assert.equal(input.value, 'preserved while compacting'); assert.equal(send.disabled, true);
  state(3, { eventSequence: 2, compacting: true, compactionId: a, compactionUnconfirmed: true,
    activity: 'stopping', stop: { pending: true } });
  assert.equal(stop.disabled, true); assert.match(status(), /重启/);
  state(4, { eventSequence: 3, compacting: true, compactionId: a, compactionUnconfirmed: true });
  stop.click(); await wait(0);
  assert.equal(sent[1].command.compactionId, a);
  // A lost HTTP reply must not hold the next operation or cancel the replacement.
  state(5, { eventSequence: 4 });
  assert.equal(send.disabled, false); assert.equal(stop.hidden, true);
  state(6, { eventSequence: 4, compacting: true, compactionId: b });
  stop.click(); await wait(0);
  assert.equal(sent[2].command.compactionId, b);
  replies[1]({ ok: false, error: 'OLD_STOP' }); await wait(0);
  assert.equal(stop.disabled, true); assert.doesNotMatch(host.textContent, /OLD_STOP|RAW_STOP_FAILURE/);
  const replacement = { ...owner, runtimeGeneration: 2 };
  state(7, { eventSequence: 0 }, replacement);
  replies[2]({ ok: false, error: 'OLD_OWNER' }); await wait(0);
  assert.equal(send.disabled, false); assert.equal(input.value, 'preserved while compacting');
  assert.doesNotMatch(host.textContent, /OLD_OWNER|正在压缩|停止.*未确认/);
  assert.equal(sent.length, 3, 'never replay the draft on recovery');
  key('Enter'); key('Enter'); await wait(0);
  assert.equal(sent.length, 4); assert.equal(sent.at(-1).command.type, 'prompt');
  assert.equal(sent.at(-1).owner.runtimeGeneration, 2);
});

test('Runtime compaction events guard send before the snapshot and cannot supersede newer evidence', async t => {
  const { w, host, owner } = await runtimeSurface(t);
  const sent = [];
  w.fetch = async (_url, options) => {
    if (options?.body) sent.push(JSON.parse(options.body).command);
    return { json: async () => ({ ok: true }) };
  };
  const send = host.querySelector('.rtc-send'), stop = host.querySelector('.rtc-stop');
  const item = w.runtimeStore.get('focus').item;
  const state = (revision, eventSequence, props = {}) => w.observeRuntimeFrame({ type: 'runtime_state', owner,
    item: { ...item, revision, eventSequence, compacting: false, ...props } });
  const event = (eventSequence, event) => w.observeRuntimeFrame({ type: 'runtime_event', owner, eventSequence, event });
  const a = '2647d853-8eec-4af7-a180-0244d04e3272', b = 'f43436f4-dd64-4317-96be-78448cd7e387';
  state(1, 0);
  event(1, { type: 'compaction_start', reason: 'threshold', compactionId: a });
  state(2, 0);
  assert.equal(send.disabled, true); assert.equal(stop.hidden, false);
  stop.click(); await wait(0); assert.deepEqual(sent, [{ type: 'abort', compactionId: a }]);
  state(3, 2); // Only the readback survived. Do not require an end event to re-enable the Composer.
  assert.equal(send.disabled, false); assert.equal(stop.hidden, true);
  event(2, { type: 'compaction_start', reason: 'threshold', compactionId: a });
  assert.equal(send.disabled, false);
  state(4, 2, { compacting: true, compactionId: b });
  event(3, { type: 'compaction_start', reason: 'manual', compactionId: b });
  event(4, { type: 'response', command: 'compact', id: a, success: false });
  event(5, { type: 'compaction_end', reason: 'manual', compactionId: a, aborted: true });
  assert.equal(send.disabled, true); assert.equal(w.runtimeStore.get('focus').compactionResult, null);
  event(6, { type: 'compaction_end', reason: 'manual', compactionId: b, success: true });
  event(7, { type: 'compaction_end', reason: 'manual', compactionId: b });
  assert.equal(send.disabled, true);
  state(5, 7);
  assert.equal(send.disabled, false); assert.match(host.querySelector('.rtc-state').textContent, /压缩完成/);
  state(4, 2, { compacting: true, compactionId: b });
  assert.equal(send.disabled, false);
  event(8, { type: 'compaction_start', reason: 'manual', compactionId: a });
  event(9, { type: 'compaction_end', reason: 'manual', compactionId: a, aborted: true });
  assert.equal(send.disabled, true, 'an end without a covering snapshot cannot prove the reservation is released');
  state(6, 9);
  assert.equal(send.disabled, false); assert.match(host.querySelector('.rtc-state').textContent, /已取消/);
  event(10, { type: 'compaction_start', reason: 'threshold', compactionId: b });
  event(12, { type: 'stop_state', pending: false });
  assert.equal(send.disabled, true, 'a missing event and a stopped turn cannot release another reservation');
  assert.equal(w.runtimeStore.history('focus', [], owner, 12), true);
  state(7, 9, { error: 'generation_failed' });
  assert.equal(send.disabled, true, 'history and an old error snapshot are not evidence of compaction completion');
  stop.click(); await wait(0);
  assert.deepEqual(sent.at(-1), { type: 'abort', compactionId: b });
  state(8, 12);
  assert.equal(send.disabled, false);
});

test('Runtime compaction suspends steering during overflow and restores only the original running turn', async t => {
  const { w, host, owner, emit } = await runtimeSurface(t);
  const record = w.runtimeStore.get('focus');
  record.item.activity = 'running';
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'work' } });
  const input = host.querySelector('textarea'), send = host.querySelector('.rtc-send');
  const commands = [];
  w.fetch = async (_url, options) => {
    if (options?.body) commands.push(JSON.parse(options.body).command);
    return { json: async () => ({ ok: true }) };
  };
  assert.equal(send.disabled, false);
  const compactionId = '2647d853-8eec-4af7-a180-0244d04e3272';
  w.observeRuntimeFrame({ type: 'runtime_event', owner, eventSequence: 3, event: { type: 'compaction_start', reason: 'overflow', compactionId } });
  input.value = 'follow up'; input.dispatchEvent(new w.Event('input'));
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(send.disabled, true); assert.equal(input.value, 'follow up'); assert.equal(commands.length, 0);
  w.observeRuntimeFrame({ type: 'runtime_event', owner, eventSequence: 4, event: { type: 'compaction_end', reason: 'overflow', compactionId } });
  w.observeRuntimeFrame({ type: 'runtime_state', owner, item: { ...record.item, revision: 1, eventSequence: 4, compacting: false } });
  assert.equal(send.disabled, false); assert.equal(commands.length, 0);
  send.click(); await wait(0);
  assert.deepEqual(commands, [{ type: 'steer', message: 'follow up' }]);
});

test('Runtime compaction during send preflight invalidates the old submission even after recovery', async t => {
  let release;
  const fallback = { snapshot: () => null, arm: () => new Promise(resolve => { release = resolve; }) };
  const { w, host, owner } = await runtimeSurface(t, { fallback });
  const commands = [];
  w.fetch = async (_url, options) => {
    if (options?.body) commands.push(JSON.parse(options.body).command);
    return { json: async () => ({ ok: true }) };
  };
  const input = host.querySelector('textarea');
  input.value = 'preflight'; input.dispatchEvent(new w.Event('input'));
  host.querySelector('.rtc-send').click();
  assert.equal(typeof release, 'function');
  const item = w.runtimeStore.get('focus').item;
  const compactionId = '2647d853-8eec-4af7-a180-0244d04e3272';
  w.observeRuntimeFrame({ type: 'runtime_state', owner, item: { ...item, revision: 1, eventSequence: 0, compacting: true, compactionId } });
  host.querySelector('.rtc-stop').click();
  w.observeRuntimeFrame({ type: 'runtime_state', owner, item: { ...item, revision: 2, eventSequence: 1, compacting: false } });
  release(null); await wait(0);
  assert.deepEqual(commands, [{ type: 'abort', compactionId }]);
  assert.equal(input.value, 'preflight');
  assert.match(host.querySelector('.rtc-notice').textContent, /草稿已保留/);
  assert.equal(host.querySelector('.rtc-send').disabled, false);
});

test('Runtime compaction holds Stop through readback and admits recovery only for the same owner', async t => {
  const { w, host, owner } = await runtimeSurface(t);
  const item = w.runtimeStore.get('focus').item, compactionId = '2647d853-8eec-4af7-a180-0244d04e3272';
  const stop = host.querySelector('.rtc-stop'), send = host.querySelector('.rtc-send');
  const commands = [], readbacks = [];
  w.fetch = async (_url, options) => {
    if (!options.body) return { json: () => new Promise(resolve => readbacks.push(resolve)) };
    commands.push(JSON.parse(options.body).command);
    return { json: async () => ({ ok: true }) };
  };
  w.observeRuntimeFrame({ type: 'runtime_state', owner, item: { ...item, revision: 1, eventSequence: 1, compacting: true, compactionId } });
  stop.click(); await wait(0); stop.click();
  assert.equal(readbacks.length, 1); assert.equal(commands.length, 1);
  assert.equal(send.disabled, true); assert.equal(stop.disabled, true);
  const recovered = { ...item, revision: 2, eventSequence: 2, compacting: false };
  readbacks[0]({ ok: true, backendInstance: 'different', items: [recovered] }); await wait(0);
  assert.equal(send.disabled, true); assert.equal(stop.disabled, false);
  assert.match(host.querySelector('.rtc-state').textContent, /重试停止/);
  stop.click(); await wait(0);
  readbacks[1]({ ok: true, backendInstance: owner.backendInstance, items: [recovered] }); await wait(0);
  assert.equal(send.disabled, false); assert.equal(stop.hidden, true);
  assert.deepEqual(commands.map(cmd => cmd.compactionId), [compactionId, compactionId]);

  const nextId = 'f43436f4-dd64-4317-96be-78448cd7e387';
  w.observeRuntimeFrame({ type: 'runtime_state', owner, item: { ...item, revision: 3, eventSequence: 3, compacting: true, compactionId: nextId } });
  for (const items of [
    [{ ...recovered, revision: 3, owner: { ...owner, runtimeGeneration: 0 } }],
    [{ ...item, revision: 4 }],
    { invalid: true },
  ]) {
    stop.click(); await wait(0);
    readbacks.at(-1)({ ok: true, backendInstance: owner.backendInstance, items }); await wait(0);
    assert.equal(send.disabled, true, 'invalid readback must not release a different request');
    assert.equal(stop.disabled, false, 'failed readback permits another stop attempt');
    assert.equal(commands.at(-1).compactionId, nextId);
  }
  stop.click(); await wait(0);
  const replacement = { ...owner, runtimeGeneration: 2 };
  readbacks.at(-1)({ ok: true, backendInstance: owner.backendInstance, items: [{ ...recovered, owner: replacement, revision: 5 }] });
  await wait(0);
  assert.equal(w.runtimeStore.get('focus').owner.runtimeGeneration, 2);
  assert.equal(send.disabled, false);
});

test('Runtime blocked Enter keeps unsent text and Escape honors overlays, IME and the active owner', async t => {
  const { w, d, host, owner, view } = await runtimeSurface(t);
  const commands = [];
  w.fetch = async (_url, options) => {
    if (options?.body) commands.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const record = w.runtimeStore.get(owner.conversationId);
  record.item.activity = 'running'; view.draw();
  const input = host.querySelector('textarea');
  input.value = 'second message'; input.dispatchEvent(new w.Event('input'));
  const key = (key, extra) => input.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
  key('Enter', { shiftKey: true }); key('Enter', { isComposing: true });
  assert.doesNotMatch(host.textContent, /未发送/);
  key('Enter');
  assert.match(host.querySelector('.rtc-notice').textContent, /未发送.*草稿已保留/);
  assert.equal(input.value, 'second message'); assert.equal(record.draft, input.value);
  key('Escape', { isComposing: true }); key('Escape', { repeat: true });
  d.getElementById('modal').hidden = false; key('Escape'); d.getElementById('modal').hidden = true;
  assert.equal(commands.length, 0);
  key('Escape'); key('Escape');
  await wait(5);
  assert.deepEqual(commands.map(c => [c.command.type, c.owner.conversationId]), [['abort', owner.conversationId]]);
  assert.equal(input.value, 'second message');
});

test('Runtime preflight, first activity and stale receipts are scoped to the current send', async t => {
  const { w, view, owner, host, emit, output } = await runtimeSurface(t, {
    extraItems: [{ conversationId: 'other', lifecycle: 'dormant' }],
  });
  const input = host.querySelector('textarea');
  const status = () => host.querySelector('.rtc-composer .rtc-state')?.textContent;
  const working = () => output.querySelector('.rtc-working');
  let finish, promptId;
  w.fetch = async (_url, options) => {
    if (options?.body && JSON.parse(options.body).command?.type === 'prompt') {
      promptId = JSON.parse(options.body).command.id;
      return new Promise(resolve => { finish = resolve; });
    }
    return { json: async () => ({ ok: true, items: [] }) };
  };
  const send = () => {
    input.value = 'first'; input.dispatchEvent(new w.Event('input'));
    input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  };
  send();
  assert.match(status(), /正在启动/);
  assert.ok(finish);
  view.show('other'); assert.doesNotMatch(host.textContent, /正在启动|正在处理/);
  view.show('focus'); assert.match(status(), /正在启动/);
  emit({ type: 'agent_start', generationRequestId: promptId });
  emit({ type: 'message_start', generationRequestId: promptId, message: { role: 'user', content: 'first' } });
  assert.match(working().textContent, /正在处理/);
  assert.equal(status(), '');
  view.leave(); assert.equal(working(), null);
  view.show('focus'); assert.match(working().textContent, /正在处理/);
  w.setRuntimeTransport({ online: false }); assert.equal(working(), null);
  assert.doesNotMatch(host.querySelector('.rtc-composer .rtc-notice').textContent, /执行状态未知/);
  w.setRuntimeTransport({ online: true });
  emit({ type: 'message_start', message: { role: 'assistant' } });
  emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } });
  assert.equal(working(), null, 'the placeholder yields to genuine thinking');
  emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_end', content: 'brief note' } });
  emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'answer' } });
  assert.equal(working(), null);
  emit({ type: 'message_end', message: { role: 'assistant', content: [text('answer')], stopReason: 'stop' } });
  emit({ type: 'agent_settled', generationResult: { requestId: promptId, outcome: 'success' } });
  assert.equal(status(), '', 'SSE settlement precedes HTTP receipt');
  finish({ json: async () => ({ ok: true }) }); await wait(0);
  assert.equal(status(), '');
  send(); assert.match(status(), /正在启动/);
  finish({ json: async () => ({ ok: false, error: 'SECRET_KEY_AND_PATH' }) }); await wait(0);
  assert.equal(status(), '');
  assert.equal(input.value, 'first');
  assert.match(host.querySelector('.rtc-composer .rtc-notice').textContent, /草稿已保留/);
  assert.doesNotMatch(host.textContent, /SECRET_KEY_AND_PATH/);
  const item = w.runtimeStore.get(owner.conversationId).item;
  w.observeRuntimeFrame({ type: 'runtime_state', owner, item: { ...item, activity: 'idle', error: 'generation_failed' } });
  assert.equal(output.querySelector('.turn-outcome').dataset.state, 'completed', 'an unbound error cannot turn the last success red');
});

test('only the dispatched lease can retire startup; HTTP and structured preflight failures coalesce in both orders', async t => {
  for (const httpFirst of [false, true]) {
    let arm, dispatch, receipt;
    const sent = new Promise(resolve => { dispatch = resolve; });
    const fallback = { snapshot: () => null, arm: () => new Promise(resolve => { arm = resolve; }) };
    const { w, host, emit, owner } = await runtimeSurface(t, {
      fallback, workspace: { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 'epoch' },
    });
    const record = w.runtimeStore.get(owner.conversationId);
    record.item.kind = 'project';
    assert.equal(w.markPendingRun({ item: record.item, owner: { ...owner, backendInstance: 'previous' } },
      'previous input', 'previous-request'), true);
    w.fetch = async (_url, options) => {
      const command = JSON.parse(options.body).command;
      return new Promise(resolve => { receipt = resolve; dispatch(command); });
    };
    const input = host.querySelector('textarea');
    const field = () => host.querySelector('.rtc-composer .rtc-feedback').textContent;
    const reject = (id, statusCode) => emit({ type: 'response', command: 'prompt', id, success: false,
      generationResult: { requestId: id, outcome: 'failed', hasVisibleOutput: false,
        failure: { source: 'pi-prompt-preflight', class: 'auth_error', statusCode, reason: 'UNSAFE_RAW' } } });
    const stale = () => {
      emit({ type: 'agent_settled', generationResult: { requestId: 'old', outcome: 'success' } });
      assert.match(field(), /正在启动/);
      emit({ type: 'stop_state', pending: false });
      assert.match(field(), /正在启动/);
      reject('other-window', 403);
      assert.match(field(), /正在启动/);
    };
    input.value = 'kept'; input.dispatchEvent(new w.Event('input'));
    host.querySelector('.rtc-send').click();
    assert.equal(typeof arm, 'function');
    stale(); // The model/fallback preflight has not sent a single byte.
    arm(httpFirst ? null : { type: 'prompt', id: 'armed-prompt', message: 'kept' });
    const command = await sent;
    assert.ok(command.id && command.id !== 'other-window');
    if (!httpFirst) assert.equal(command.id, 'armed-prompt');
    stale(); // An unrelated prompt cannot retire the now dispatched lease either.
    emit({ type: 'agent_settled', generationRequestId: 'old',
      generationResult: { requestId: command.id, outcome: 'success' } });
    assert.match(field(), /正在启动/, 'a conflicting terminal has no proven request');
    // Production HTTP only confirms dispatch. Rejection is a Pi RPC event.
    const finish = async () => { receipt({ json: async () => ({ ok: true }) }); await wait(0); };
    if (httpFirst) await finish();
    reject(command.id, 401);
    if (!httpFirst) await finish();
    await wait(0);
    assert.equal(host.querySelector('.rtc-composer-announcer').textContent.match(/401/g)?.length, 1);
    assert.match(field(), /认证失败.*401/);
    assert.equal(field().match(/401/g)?.length, 1);
    assert.equal(host.querySelector('.rtc-state').getAttribute('aria-live'), 'off');
    assert.doesNotMatch(field(), /403|正在启动|发送未获确认|UNSAFE_RAW/);
    assert.equal(input.value, 'kept');
    assert.doesNotMatch(field(), /后端已重启/);
    assert.equal(host.querySelector('.rtc-run-review'), null);
    assert.deepEqual(Array.from(w.interruptedRuns(record, owner.backendInstance).texts), ['previous input']);
    assert.doesNotMatch(field(), /previous input/);
    assert.equal(input.value, 'kept');
    assert.equal(host.querySelector('.rtc-retry-generation'), null);
  }
});

test('Runtime clears the composer announcement after a steer removes generation attribution', async t => {
  const { w, host, emit, output } = await runtimeSurface(t);
  const live = host.querySelector('.rtc-composer-announcer'), input = host.querySelector('.rtc-composer textarea');
  let id;
  w.fetch = async (_url, options) => {
    const command = options?.body && JSON.parse(options.body).command;
    if (command?.type === 'prompt') id = command.id;
    return { json: async () => ({ ok: true, items: [] }) };
  };
  input.value = 'first'; input.dispatchEvent(new w.Event('input'));
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.ok(id);
  emit({ type: 'execution_submission', command: 'prompt', id });
  emit({ type: 'response', command: 'prompt', id, success: true, data: { disposition: 'started' } });
  await wait(0);
  emit({ type: 'agent_start', generationRequestId: id });
  emit({ type: 'message_start', generationRequestId: id, message: { role: 'user', content: 'first' } });
  assert.match(live.textContent, /正在处理/);
  emit({ type: 'execution_submission', command: 'steer', id: 'extra' });
  emit({ type: 'message_start', message: { role: 'user', content: 'extra' } });
  emit({ type: 'agent_settled' });
  assert.equal(output.querySelector('.rtc-working'), null);
  assert.equal(live.textContent, '', 'anonymous settle clears only the obsolete working cue');
});

test('Runtime announces only the current live submit from one pre-mounted composer status region', async t => {
  const other = { backendInstance: 'fixture', projectId: 'other-project', repoId: 'repo', workspaceId: 'other-workspace',
    workspaceEpoch: 1, conversationId: 'other', runtimeId: 'other-runtime', runtimeGeneration: 1, sessionId: 'other-session' };
  const { w, d, view, host, owner, emit, output } = await runtimeSurface(t, {
    extraItems: [{ conversationId: other.conversationId, owner: other, lifecycle: 'ready', activity: 'idle' }],
  });
  const composer = host.querySelector('.rtc-composer');
  const live = composer.querySelector('.rtc-composer-announcer');
  assert.ok(live?.isConnected && !live.closest('[hidden],[aria-hidden=true]'), 'empty region is mounted before dispatch');
  assert.equal(live.getAttribute('role'), 'status');
  assert.equal(live.getAttribute('aria-live'), 'polite');
  assert.equal(live.getAttribute('aria-atomic'), 'true');
  assert.equal(live.textContent, '');
  assert.equal(live.tabIndex, -1);
  const liveText = live.firstChild;
  const seenWrites = [];
  const observation = new w.MutationObserver(records => seenWrites.push(...records));
  observation.observe(live, { childList: true, subtree: true, characterData: true });
  t.after(() => observation.disconnect());
  const writes = count => assert.equal(seenWrites.splice(0).length + observation.takeRecords().length, count);
  const input = composer.querySelector('textarea'), sends = [];
  const visual = composer.querySelector('.rtc-state');
  w.fetch = async (_url, options) => {
    const command = options?.body && JSON.parse(options.body).command;
    if (command?.type === 'prompt') return new Promise(resolve => { sends.push({ command, resolve }); });
    return { json: async () => ({ ok: true, items: [] }) };
  };
  const receipt = async ({ resolve, command }) => {
    emit({ type: 'response', command: 'prompt', id: command.id, success: true, data: { disposition: 'started' } });
    resolve({ json: async () => ({ ok: true }) }); await wait(0);
  };
  function start(text) {
    input.focus(); input.value = text; input.dispatchEvent(new w.Event('input'));
    input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(composer.querySelector('.rtc-composer-announcer'), live);
    assert.equal(live.firstChild, liveText);
    assert.match(live.textContent, /正在启动/); writes(1);
    assert.equal(visual.getAttribute('aria-live'), 'off');
    assert.equal(d.activeElement, input, 'speech does not move input focus');
    assert.ok(sends.at(-1)?.command.id);
    return sends.at(-1);
  }
  function event(type, id, extras = {}, target = owner) {
    emit({ type, generationRequestId: id, ...extras }, target);
  }
  const auth = { class: 'auth_error', statusCode: 401, source: 'pi-assistant', reason: 'PRIVATE_PROVIDER_TEXT' };
  function fail(id, failure, target = owner) {
    event('agent_settled', id, { generationResult: { requestId: id, outcome: 'failed', hasVisibleOutput: false, failure } }, target);
  }
  const first = start('first'), id = first.command.id;
  await receipt(first); writes(1);
  view.draw(); view.draw(); writes(0);
  event('agent_start', 'other-request', {}, other);
  fail('other-request', auth, other);
  assert.doesNotMatch(live.textContent, /401|正在处理/); writes(0);
  event('agent_start', id);
  assert.match(live.textContent, /正在处理/); writes(1);
  event('message_start', id, { message: { role: 'user', content: 'first' } });
  assert.match(output.querySelector('.rtc-working').textContent, /正在处理/);
  assert.equal(output.querySelector('.rtc-working').getAttribute('aria-live'), 'off');
  writes(0); // Moving the visible cue into the timeline does not speak again.
  fail(id, auth);
  assert.match(live.textContent, /认证失败.*401/); writes(1);
  assert.doesNotMatch(live.textContent, /PRIVATE_PROVIDER_TEXT/);
  const reason = output.querySelector('.turn-outcome[data-state=failed] .turn-outcome-line');
  assert.match(reason.textContent, /认证失败.*401/);
  assert.equal(reason.getAttribute('aria-live'), 'off');
  assert.equal(reason.closest('[aria-hidden=true]'), null, 'the error remains readable in the turn');
  fail(id, auth); view.draw(); writes(0);
  const second = start('second');
  view.show('other', { automaticHistory: false });
  assert.equal(live.textContent, ''); writes(1);
  fail(second.command.id, { class: 'unknown' });
  await receipt(second);
  view.show('focus', { automaticHistory: false }); view.draw();
  assert.equal(live.textContent, ''); writes(0);
  const third = start('third'), thirdId = third.command.id;
  fail(id, auth);
  assert.match(live.textContent, /正在启动/); writes(0);
  event('agent_start', thirdId); writes(1);
  event('message_start', thirdId, { message: { role: 'user', content: 'third' } });
  fail(thirdId, { class: 'unknown', detail: 'PRIVATE_DETAIL' });
  assert.match(live.textContent, /供应商未返回.*详情/); writes(1);
  assert.doesNotMatch(live.textContent, /PRIVATE_DETAIL|401/);
  await receipt(third); view.draw(); writes(0);
  const record = w.runtimeStore.get(owner.conversationId);
  const replacement = { ...owner, runtimeGeneration: 2 };
  w.seedRuntimeSnapshot({ backendInstance: owner.backendInstance, items: [{ ...record.item, owner: replacement }] });
  assert.equal(live.textContent, ''); writes(1);
  fail(thirdId, auth); view.draw(); writes(0);
  w.observeRuntimeFrame({ type: 'runtime_state', owner: replacement,
    item: { ...record.item, owner: replacement, revision: record.item.revision + 1, activity: 'stopping', error: null } });
  assert.match(visual.textContent, /正在停止/);
  assert.equal(visual.getAttribute('role'), 'status');
  assert.notEqual(visual.getAttribute('aria-live'), 'off', 'Stop retains its existing status semantics');
  view.leave(); view.leave(); assert.equal(live.textContent, ''); writes(0);
});

test('Runtime waits for an authorized fallback chain before announcing that generation failed', async t => {
  const { createRuntimeFallback } = await import('../public/runtime-fallback.js');
  const origin = { provider: 'a', id: 'model-a', input: ['text'] };
  const spare = { provider: 'b', id: 'model-b', input: ['text'] };
  // Empty-output 429 is retriable. Keep raw fields out even when an actual
  // renderer/coordinator switch or retry takes place.
  const originalFailure = { class: 'rate_limited', statusCode: 429, retryable: true, source: 'pi-assistant', reason: 'RAW_RATE' };
  const backupFailure = { class: 'auth_error', statusCode: 401, source: 'pi-assistant', reason: 'RAW_AUTH' };
  for (const result of ['success', 'backup failure', 'exhausted', 'switch failure', 'offscreen', 'not authorized']) {
    let fallback, emitCurrent, model = origin, acceptModel, firstRequest, provesRetry;
    const retryObserved = new Promise(resolve => { provesRetry = resolve; });
    const originalObserved = new Promise(resolve => { firstRequest = resolve; });
    const { w, host, emit, view } = await runtimeSurface(t, {
      workspace: { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 'epoch' },
      extraItems: [{ conversationId: 'other', lifecycle: 'dormant' }],
      makeFallback: (w, draw) => fallback = createRuntimeFallback({
        store: w.runtimeStore, subscribe: w.onRuntimeChange, onStatusChange: draw,
        config: async () => ({ ok: true, config: { fallback: { enabled: result !== 'not authorized',
          chain: result === 'exhausted' ? [{ providerId: 'missing', modelId: 'none' }] : [spare] } } }),
        models: { get: () => ({ model, readStatus: 'success', models: [origin, spare] }), refresh: async () => true },
        action: async ({ command }) => {
          if (command.type === 'set_model') return new Promise(resolve => {
            acceptModel = accepted => {
              if (accepted) model = spare;
              emitCurrent({ type: 'response', command: 'set_model', id: command.id, success: accepted });
              resolve({ ok: accepted });
            };
          });
          assert.equal(command.type, 'prompt');
          emitCurrent({ type: 'execution_submission', id: command.id, command: 'prompt', fallbackOf: command.__fallbackOwner });
          provesRetry(command);
          return { ok: true };
        },
      }),
    });
    t.after(() => fallback.dispose());
    emitCurrent = emit;
    w.fetch = async (_url, options) => {
      const cmd = options?.body && JSON.parse(options.body).command;
      if (cmd?.type === 'prompt') firstRequest(cmd);
      return { json: async () => ({ ok: true, items: [] }) };
    };
    const input = host.querySelector('textarea');
    input.value = 'run with a fallback when authorized'; input.dispatchEvent(new w.Event('input'));
    host.querySelector('.rtc-send').click();
    const first = await originalObserved;
    emit({ type: 'response', command: 'prompt', id: first.id, success: true, data: { disposition: 'started' } });
    await wait(0);
    const region = host.querySelector('.rtc-composer-announcer');
    const live = () => region?.textContent ?? '';
    const generation = (requestId, outcome, failure) => emit({ type: 'agent_settled', generationRequestId: requestId,
      generationResult: { requestId, outcome, hasVisibleOutput: false, failure } });
    const start = requestId => emit({ type: 'agent_start', generationRequestId: requestId });
    start(first.id);
    assert.equal(host.querySelector('.rtc-fallback').hidden, true, 'enabling fallback alone stays silent');
    generation(first.id, 'failed', originalFailure);
    if (result === 'not authorized') {
      assert.match(live(), /限流.*429/, 'an ordinary failure remains immediate when no fallback was authorized');
      continue;
    }
    assert.doesNotMatch(live(), /429|失败/, 'an eligible first failure is still provisional while the fallback decides');
    generation(first.id, 'success'); // A duplicate/conflicting terminal cannot steal the deferred outcome.
    await wait(0);
    if (result === 'exhausted') {
      assert.equal(fallback.snapshot('focus').phase, 'exhausted');
      assert.match(live(), /限流.*429/, 'exhaustion still reads the established failure');
      continue;
    }
    assert.equal(typeof acceptModel, 'function');
    const detail = host.querySelector('.rtc-fallback');
    const summary = detail.querySelector('summary');
    assert.ok(summary && !detail.hidden);
    detail.open = true; summary.focus(); view.draw();
    assert.equal(detail.querySelector('summary'), summary);
    assert.equal(w.document.activeElement, summary);
    assert.equal(detail.open, true);
    if (result === 'switch failure') {
      acceptModel(false); await wait(0);
      assert.equal(fallback.snapshot('focus').phase, 'stopped');
      assert.match(live(), /限流.*429/, 'a denied model switch leaves the original failure as the last proven result');
      continue;
    }
    if (result === 'offscreen') {
      view.show('other', { automaticHistory: false });
      assert.equal(live(), '');
      assert.ok(!detail.open && detail.hidden && !detail.textContent);
    }
    acceptModel(true);
    const next = await retryObserved;
    assert.equal(next.__fallbackOwner, first.id);
    start(next.id);
    generation(first.id, 'failed', originalFailure);
    assert.doesNotMatch(live(), /429|失败/, 'a late terminal from the previous attempt never retakes the replacement');
    generation(next.id, result === 'success' ? 'success' : 'failed', backupFailure);
    await wait(0);
    if (result === 'success') {
      assert.equal(live(), '');
      assert.equal(fallback.snapshot('focus').phase, 'completed');
    } else if (result === 'offscreen') {
      view.show('focus', { automaticHistory: false });
      assert.equal(live(), '');
    } else {
      assert.match(live(), /认证失败.*401/);
      assert.doesNotMatch(live(), /429|RAW_AUTH/);
      const observer = new w.MutationObserver(() => {});
      observer.observe(region, { childList: true, subtree: true, characterData: true });
      generation(next.id, 'failed', backupFailure); view.draw();
      assert.equal(observer.takeRecords().length, 0);
      observer.disconnect();
    }
  }
});

test('Runtime failures keep closed evidence for the exact turn, not another attempt, owner or a payload', async t => {
  const { w, view, owner, host, emit, output } = await runtimeSurface(t);
  const issue = { class: 'provider_unavailable', source: 'pi-assistant', detail: 'request_timeout',
    reason: 'RAW_ERROR_TOKEN', stack: 'RAW_STACK', diagnosticId: 'RAW_ID' };
  const start = id => {
    emit({ type: 'agent_start', generationRequestId: id });
    emit({ type: 'message_start', generationRequestId: id, message: { role: 'user', content: 'question' } });
  };
  const end = (id, failure) => emit({ type: 'agent_settled',
    generationResult: { requestId: id, outcome: 'failed', hasVisibleOutput: false, failure } });
  start('one'); end('one', issue);
  assert.match(output.textContent, /超时/);
  assert.doesNotMatch(host.innerHTML, /RAW_/);
  start('two'); end('two', { class: 'unknown', source: 'pi-assistant', detail: 'RAW_DETAIL', statusCode: 'RAW_CODE' });
  assert.match(output.textContent, /供应商未返回.*详情/);
  assert.equal(output.querySelectorAll('.turn-outcome[data-state=failed]').length, 2);
  assert.doesNotMatch(host.innerHTML, /RAW_|HTTP|重试发送/);
  start('three'); end('old', { ...issue, statusCode: 503 });
  assert.doesNotMatch(host.textContent, /503/);
  assert.equal(output.querySelectorAll('.turn-outcome[data-state=failed]').length, 2);
  const record = w.runtimeStore.get(owner.conversationId);
  const replacement = { ...owner, runtimeGeneration: 2 };
  w.seedRuntimeSnapshot({ backendInstance: owner.backendInstance, items: [{ ...record.item, owner: replacement }] });
  view.show('focus'); end('three', issue);
  assert.doesNotMatch(host.textContent, /超时|503|供应商未返回|正在启动/);
});

test('Runtime failed generation offers one owner-bound retry for empty-output text and keeps a new draft', async t => {
  const { w, view, owner, host, emit } = await runtimeSurface(t, { extraItems: [{ conversationId: 'other', lifecycle: 'dormant' }] });
  const commands = [];
  w.fetch = async (_url, options) => {
    if (options?.body) commands.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const record = w.runtimeStore.get(owner.conversationId);
  const input = host.querySelector('textarea');
  const retry = () => host.querySelector('.rtc-retry-generation');
  const output = host.querySelector('.rtc-output');
  const failed = () => [...output.querySelectorAll('.turn-outcome[data-state="failed"] .turn-outcome-label')].at(-1)?.textContent;
  const feedback = () => host.querySelector('.rtc-composer .rtc-state')?.textContent;
  const failure = { class: 'rate_limited', source: 'pi-assistant', retryable: true, statusCode: 429, reason: 'RAW_FAILURE' };
  function fail(message, fields = {}) {
    emit({ type: 'agent_start', generationRequestId: 'r1' });
    emit({ type: 'message_start', generationRequestId: 'r1', message: { role: 'user', content: message } });
    emit({ type: 'agent_settled', generationResult: { requestId: 'r1', outcome: 'failed', hasVisibleOutput: false, failure, ...fields } });
    w.observeRuntimeFrame({ type: 'runtime_state', owner, item: { ...record.item, activity: 'idle', error: 'generation_failed' } });
  }
  fail('socket fixture', { failure: { class: 'transport_interrupted', source: 'pi-assistant', retryable: true, reason: 'RAW_FAILURE' } });
  assert.equal(record.settled, true); assert.equal(retry(), null);
  assert.match(failed(), /连接中断/);
  assert.equal(feedback(), '', 'one failure, not a second banner');
  assert.equal(host.querySelector('.runtime-conversation > :is(.rtc-state,.rtc-notice,.rtc-retry-generation)'), null);
  assert.doesNotMatch(host.textContent, /就绪|空闲/);
  assert.doesNotMatch(host.textContent, /RAW_FAILURE/);
  w.setUiLanguage('en');
  assert.match(failed(), /connection was interrupted/i);
  w.setUiLanguage('zh-CN');
  fail('retry fixture');
  assert.match(failed(), /限流.*429/);
  assert.match(output.querySelector('.turn-outcome-label').textContent, /连接中断/, 'the prior failure stays with its own turn');
  assert.equal(host.textContent.match(/429/g)?.length, 1);
  emit({ type: 'agent_settled', generationResult: { requestId: 'old', outcome: 'failed',
    failure: { class: 'auth_error', statusCode: 403 } } });
  assert.doesNotMatch(host.textContent, /403/);
  assert.ok(retry()?.closest('.turn-outcome[data-state="failed"]'));
  assert.doesNotMatch(host.textContent, /RAW_FAILURE/);
  w.setUiLanguage('en');
  assert.match(failed(), /rate limit.*HTTP 429/i);
  assert.doesNotMatch(failed(), /[一-龥]/);
  assert.equal(retry().textContent, 'Retry sending');
  w.setUiLanguage('zh-CN');
  assert.equal(retry().textContent, '重试发送');
  const stale = retry(); assert.ok(stale);
  view.show('other'); stale.click(); assert.equal(commands.length, 0);
  view.show('focus');
  input.value = 'new draft'; input.dispatchEvent(new w.Event('input'));
  retry()?.click(); assert.equal(input.value, 'new draft'); assert.equal(commands.length, 0);
  input.value = ''; input.dispatchEvent(new w.Event('input'));
  const button = retry(); button.focus(); button.click(); button.click(); await wait(5);
  emit({ type: 'response', command: 'prompt', id: commands[0].command.id, success: true, data: { disposition: 'started' } });
  await wait(0);
  assert.equal(w.document.activeElement, input, 'focus returns to the composer when retry disappears');
  assert.deepEqual(commands.map(c => [c.owner.conversationId, c.command.type, c.command.message]), [['focus', 'prompt', 'retry fixture']]);
  assert.equal(retry(), null, 'the HTTP receipt does not re-enable retry before agent_start');
  view.show('other'); view.show('focus');
  assert.equal(retry(), null, 'returning to this session cannot replay the accepted request');
  for (const [message, fields] of [
    ['partial', { hasVisibleOutput: true }], ['mismatched', { requestId: 'r2' }],
    ['untrusted', { failure: { class: 'unknown', reason: 'RAW_FAILURE', retryable: true } }],
    ['<pi-file name="test" meta="file">content</pi-file>'], ['x'.repeat(17000)], ['/command'],
  ]) {
    fail(message, fields); assert.equal(retry(), null);
  }
  emit({ type: 'response', command: 'prompt', id: 'preflight', success: false, generationResult: {
    requestId: 'preflight', outcome: 'failed', hasVisibleOutput: false, failure: { class: 'auth_error', statusCode: 401 },
  } });
  assert.match(feedback(), /认证失败.*401/);
  assert.doesNotMatch(output.textContent, /401/, 'a preflight failure without an echo cannot relabel the previous turn');
  assert.equal(retry(), null);
});

test('a second draft entered before the prompt response keeps its own unsent notice', async t => {
  for (const accepted of [true, false]) {
    const { w, host, emit } = await runtimeSurface(t);
    let release;
    const sent = [];
    w.fetch = async (_url, options) => {
      const command = JSON.parse(options.body).command;
      sent.push(command.message);
      if (accepted) emit({ type: 'response', command: 'prompt', id: command.id, success: true, data: { disposition: 'started' } });
      return new Promise(resolve => { release = resolve; });
    };
    const input = host.querySelector('textarea');
    const enter = text => {
      input.value = text;
      input.dispatchEvent(new w.Event('input'));
      input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    };
    enter('first'); await wait(5);
    enter('second');
    assert.match(host.querySelector('.rtc-notice').textContent, /正在确认上次发送/);
    release({ ok: accepted, json: async () => accepted ? { ok: true } : { ok: false, code: 'runtime_busy' } });
    await wait(5);
    assert.deepEqual(sent, ['first']);
    assert.equal(input.value, 'second');
    assert.doesNotMatch(host.querySelector('.rtc-notice').textContent, /正在确认上次发送/);
    assert.match(host.querySelector('.rtc-notice').textContent, accepted ? /新消息未发送/ : /已有任务正在执行/);
  }
});

for (const order of [['focus', 'other'], ['other', 'focus']]) {
  test(`Runtime A→B→A keeps drafts and rejection notices local when ${order[0]} replies first`, async t => {
    for (const rejected of ['focus', 'other']) {
      const workspace = { projectId: 'project', workspaceId: 'workspace', workspaceEpoch: 'epoch-1' };
      const otherOwner = { ...workspace, backendInstance: 'fixture', conversationId: 'other', runtimeId: 'runtime-b',
        runtimeGeneration: 1, sessionId: 'session-b' };
      const { w, host, view, owner } = await runtimeSurface(t, { workspace, hasHistory: false, extraItems: [{
        conversationId: 'other', owner: otherOwner, workspace, lifecycle: 'ready', activity: 'idle', hasHistory: false,
      }] });
      const sent = [], replies = new Map();
      w.fetch = async (_url, options) => {
        const body = options?.body && JSON.parse(options.body);
        if (body?.action !== 'command') return { ok: true, json: async () => ({ ok: true, items: [] }) };
        sent.push([body.owner, body.command.type, body.command.message]);
        return new Promise(resolve => replies.set(body.owner.conversationId, result => {
          if (result.ok) w.observeRuntimeFrame({ type: 'runtime_event', owner: body.owner, eventSequence: 1,
            event: { type: 'response', command: 'prompt', id: body.command.id, success: true, data: { disposition: 'started' } } });
          resolve(result);
        }));
      };
      const input = host.querySelector('textarea');
      const notice = () => host.querySelector('.rtc-notice').textContent;
      function enter(value) {
        input.value = value;
        input.dispatchEvent(new w.Event('input'));
        input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      }
      enter('A prompt'); enter('A draft');
      view.show('other');
      assert.equal(input.value, '');
      assert.equal(notice(), '');
      enter('B prompt'); enter('B draft');
      view.show('focus');
      assert.equal(input.value, 'A draft');
      assert.match(notice(), /正在确认上次发送/);
      assert.deepEqual(sent, [[owner, 'prompt', 'A prompt'], [otherOwner, 'prompt', 'B prompt']]);

      for (const target of order) {
        const ok = target !== rejected;
        replies.get(target)({ ok, status: ok ? 200 : 409, json: async () => ok ? { ok } : { ok, code: 'runtime_busy' } });
        replies.delete(target);
        await new Promise(resolve => setImmediate(resolve));
        for (const [id, draft] of [['focus', 'A draft'], ['other', 'B draft']]) {
          if (view.conversationId !== id) view.show(id);
          const record = w.runtimeStore.get(id);
          assert.equal(input.value, draft);
          assert.equal(record.draft, draft);
          const key = w.runtimeDraftKey(w.extractStableLocator(record.item, record.owner));
          assert.equal(w.restoreRuntimeDraft(key), draft);
          assert.equal(host.querySelector('.rtc-send').disabled, replies.has(id));
          assert.match(notice(), replies.has(id) ? /正在确认上次发送/ : id === rejected ? /已有任务正在执行/ : /新消息未发送/);
          assert.equal(notice().includes('已有任务正在执行'), id === rejected && !replies.has(id));
        }
        view.show('focus');
      }
      assert.equal(sent.length, 2);
    }
  });
}

test('Runtime sends repeated Enter as steer only within an observed active turn', async t => {
  const { w, host, emit, owner, view } = await runtimeSurface(t);
  const record = w.runtimeStore.get(owner.conversationId);
  record.item.activity = 'running';
  view.draw();
  const send = host.querySelector('.rtc-send');
  assert.equal(send.disabled, true);
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'work' } });
  const commands = [];
  w.fetch = async (url, options) => {
    const payload = options?.body && JSON.parse(options.body);
    if (payload?.command) commands.push(payload);
    return { ok: true, json: async () => ({ ok: true, version: 1, tasks: [], disposition: 'queued' }) };
  };
  const input = host.querySelector('textarea');
  for (const message of ['one', 'two']) {
    assert.equal(send.disabled, false);
    input.value = message;
    input.dispatchEvent(new w.Event('input'));
    input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(5);
    assert.equal(input.value, '');
  }
  assert.deepEqual(commands.map(p => [p.owner.conversationId, p.command.type, p.command.message]),
    [['focus', 'steer', 'one'], ['focus', 'steer', 'two']]);
  emit({ type: 'agent_settled' });
  assert.equal(send.disabled, true, 'settled before idle cannot enqueue a steer');
});

test('Runtime sends follow-up only on the selected turn and requires explicit acknowledgement', async t => {
  const { w, host, emit, owner } = await runtimeSurface(t);
  const record = w.runtimeStore.get(owner.conversationId);
  record.item.activity = 'running';
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'work' } });
  const input = host.querySelector('textarea'), picker = host.querySelector('.composer-delivery');
  const requests = [];
  let disposition;
  w.fetch = async (_, options) => {
    const body = JSON.parse(options.body);
    if (body.command) requests.push(body);
    return { ok: true, json: async () => ({ ok: true, disposition }) };
  };
  picker.click();
  const options = w.document.querySelectorAll('#composerPopover .pop-item');
  assert.equal(options[0].getAttribute('aria-current'), 'true');
  options[1].click();
  assert.match(picker.textContent, /本轮结束后/);
  input.value = 'after'; input.dispatchEvent(new w.Event('input'));
  host.querySelector('.rtc-send').click(); await wait(5);
  assert.equal(requests[0].command.type, 'follow_up');
  assert.equal(requests[0].cursor, record.cursor);
  assert.equal(requests[0].owner.sessionId, owner.sessionId);
  assert.equal(input.value, 'after', 'transport alone cannot clear text');
  assert.match(host.textContent, /未获确认/);
  assert.equal(host.querySelector('.rtc-queue-item'), null);
  disposition = 'handled';
  host.querySelector('.rtc-send').click(); await wait(5);
  assert.equal(input.value, '');
  assert.equal(host.querySelector('.rtc-queue-item'), null, 'handled input was never queued');
  assert.match(host.textContent, /扩展已处理/);
  picker.click();
  const stale = w.document.querySelectorAll('#composerPopover .pop-item')[1];
  emit({ type: 'agent_settled' });
  assert.ok(picker.hidden);
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'new turn' } });
  stale.click();
  assert.match(picker.textContent, /尽快补充/);
  assert.equal(requests.length, 2);
});

test('pending steer preserves the draft on rejection and keeps Stop available', async t => {
  const { w, host, emit, owner } = await runtimeSurface(t);
  w.runtimeStore.get(owner.conversationId).item.activity = 'running';
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'work' } });
  let reply;
  w.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    if (payload.command?.type === 'steer') return new Promise(resolve => { reply = resolve; });
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const input = host.querySelector('textarea');
  input.value = 'keep this draft'; input.dispatchEvent(new w.Event('input'));
  host.querySelector('.rtc-send').click(); await wait(5);
  assert.equal(host.querySelector('.rtc-stop').disabled, false);
  assert.equal(input.readOnly, true);
  assert.match(host.textContent, /正在确认追加指令/);
  reply({ ok: false, json: async () => ({ ok: false, code: 'prompt_rejected' }) }); await wait(5);
  assert.equal(input.value, 'keep this draft');
  assert.equal(input.readOnly, false);
  assert.match(host.textContent, /拒绝了追加指令/);
});

test('desktop coalesces tool paints while applying every event and flushing at settlement', async t => {
  const { w, emit, output, owner } = await runtimeSurface(t, { batchToolUpdates: true });
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'burst' } });
  const start = id => emit({ type: 'tool_execution_start', toolCallId: id, toolName: 'read' });
  start('a'); start('b');
  assert.equal(w.runtimeStore.get(owner.conversationId).timeline.at(-1).tools.length, 2);
  assert.equal(output.querySelectorAll('.tl-item').length, 0);
  await new Promise(resolve => w.requestAnimationFrame(resolve));
  assert.equal(output.querySelectorAll('.tl-item').length, 2);
  start('c'); emit({ type: 'agent_settled' });
  assert.equal(output.querySelectorAll('.tl-item').length, 3);
});

test('a settled new session waits for native history proof before querying subagents', async t => {
  const queries = [];
  const fetch = async (url, options) => {
    if (url === '/api/subagents/query') queries.push(JSON.parse(options.body).parent.conversationId);
    return { ok: true, json: async () => ({ ok: true, version: 1, tasks: [] }) };
  };
  const { w, emit, view, owner } = await runtimeSurface(t, { hasHistory: false, fetch,
    conversationId: 'fc29a226-302b-4008-a24e-5ee93488b2ba' });
  emit({ type: 'agent_start' });
  emit({ type: 'message_start', message: { role: 'user', content: 'new session' } });
  emit({ type: 'agent_settled' });
  await view.refreshSubagents();
  assert.equal(queries.length, 0);
  const record = w.runtimeStore.get(owner.conversationId);
  assert.ok(w.observeRuntimeFrame({ type: 'runtime_state', owner, item: { ...record.item, revision: 3, hasHistory: true } }));
  assert.deepEqual(queries, [owner.conversationId]);
});

test('opted-in Runtime composer requests one suggestion after a witnessed successful turn and never sends it', async t => {
  const calls = [];
  const { w, view, host, owner } = await runtimeSurface(t, {
    fetch: async (_url, options) => {
      const body = options?.body && JSON.parse(options.body);
      if (body?.action === 'prompt-suggestion') {
        calls.push(body);
        return { json: async () => ({ok:true,suggestion:'Give me a second example.'}) };
      }
      if (body?.command?.type === 'prompt') calls.push(body);
      return { json: async () => ({ok:true,items:[]}) };
    },
  });
  const input = host.querySelector('.rtc-composer textarea'), hint = host.querySelector('.rtc-prompt-suggestion');
  assert.ok(hint?.isConnected && hint.hidden);
  let cursor = 0;
  const emit = event => w.observeRuntimeFrame({ type:'runtime_event', owner, eventSequence:++cursor, event,
    execution:{startSequence:0,branchEpoch:0,observedAt:Date.now()} });
  const complete = id => emit({type:'agent_settled',generationRequestId:id,
    generationResult:{outcome:'success',requestId:id,hasVisibleOutput:true}});
  complete('disabled');
  await wait(400);
  assert.equal(calls.length,0);
  w.applyPromptSuggestionSettings({ok:true,instance:'2d9a9341-873e-402d-b811-abf9d0176ebf',revision:1,enabled:true});
  input.focus();
  emit({type:'agent_start',generationRequestId:'current'});
  complete('current');
  for (let i=0;i<45&&hint.hidden;i++) await wait(20);
  assert.equal(hint.hidden,false);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0],{action:'prompt-suggestion',owner,cursor});
  assert.equal(input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true})),false);
  assert.equal(input.value,'Give me a second example.');
  assert.equal(calls.length,1);
  assert.equal(hint.hidden,true);
  view.leave();
});

test('prediction holds only the exact submitted draft while successful SSE beats the command receipt', async t => {
  for (const outcome of ['accepted', 'edited', 'not-confirmed', 'left']) {
    await t.test(outcome, async t => {
      const { w, view, host, owner } = await runtimeSurface(t);
      w.applyPromptSuggestionSettings({ok:true,instance:'2d9a9341-873e-402d-b811-abf9d0176ebf',revision:1,enabled:true});
      let dispatch, confirm;
      const offers = [];
      w.fetch = async (_url, options) => {
        const body = options?.body && JSON.parse(options.body);
        if (body?.command?.type === 'prompt') return new Promise(resolve => { dispatch=body.command; confirm=resolve; });
        if (body?.action === 'prompt-suggestion') {
          offers.push(body);
          return { json: async () => ({ok:true,suggestion:'Follow up after the matching receipt.'}) };
        }
        return { json: async () => ({ok:true,items:[]}) };
      };
      const input=host.querySelector('.rtc-composer textarea'), hint=host.querySelector('.rtc-prompt-suggestion');
      const type = value => {input.value=value; input.dispatchEvent(new w.Event('input',{bubbles:true}));};
      input.focus(); type('a draft waiting for its first HTTP receipt');
      input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
      assert.ok(dispatch?.id,'the real composer sent a client-owned ID');
      let cursor=0;
      const emit = event => w.observeRuntimeFrame({type:'runtime_event',owner,eventSequence:++cursor,event,
        execution:{startSequence:0,branchEpoch:0,observedAt:Date.now()}});
      emit({type:'execution_submission',command:'prompt',id:dispatch.id});
      if(outcome!=='not-confirmed') emit({type:'response',command:'prompt',id:dispatch.id,success:true,data:{disposition:'started'}});
      emit({type:'agent_start',generationRequestId:dispatch.id});
      emit({type:'agent_settled',generationRequestId:dispatch.id,generationResult:{requestId:dispatch.id,outcome:'success',hasVisibleOutput:true}});
      assert.equal(offers.length,0);
      assert.equal(hint.hidden,true);
      if (outcome==='edited') type('my newer draft');
      if (outcome==='left') view.leave();
      confirm({json: async()=>({ok:outcome!=='not-confirmed'})});
      for(let i=0;i<26 && hint.hidden;i++) await wait(20);
      if(outcome==='accepted') {
        assert.equal(input.value,'');
        assert.equal(hint.hidden,false);
        assert.equal(offers.length,1);
        assert.deepEqual(offers[0],{action:'prompt-suggestion',owner,cursor});
      } else {
        assert.equal(offers.length,0);
        assert.equal(hint.hidden,true);
        if (outcome==='edited') assert.equal(input.value,'my newer draft');
      }
    });
  }
});
