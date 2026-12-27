// Replaces only the application bootstrap in the isolated Electron renderer.
import { S } from '/state.js';
import { runtimeSessionAction } from '/api.js';
import { setThemePreference } from '/theme.js';
import { applyFontScale } from '/fonts.js';
import { getUiLanguage, setUiLanguage } from '/ui-language.js';
import { hydrateIcons } from '/ui/icons.js';
import { showRuntimeConversation } from '/ui/workspace-surface.js';
import { createRuntimeConversation } from '/runtime-conversation.js';
import { createRuntimeRecovery } from '/runtime-recovery.js';
import { restartRuntimeSession } from '/runtime-restart.js';
import { getRuntimeTransport, observeRuntimeFrame, refreshRuntimeViews, runtimeStore, seedRuntimeSnapshot, setRuntimeTransport } from '/runtime-state.js';
import { captureReadingPosition, releasedFollow } from '/reading-position.js';

const find = selector => document.querySelector(selector);
const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
const recover = createRuntimeRecovery({ store: runtimeStore, observe: observeRuntimeFrame,
  read: runtimeSessionAction, seed: seedRuntimeSnapshot, changed: refreshRuntimeViews });
const inputs = [];
for (const type of ['click', 'keydown', 'wheel']) {
  document.addEventListener(type, event => {
    const target = event.target.closest?.('[data-history-page],.scroll-bottom,.rtc-output');
    inputs.push({ type, trusted: event.isTrusted, target: target?.dataset.historyPage || target?.classList[0],
      key: event.key, dy: event.deltaY, scrollTop: output?.scrollTop, at: Math.round(performance.now()) });
  }, { capture: true, passive: true });
}
let view, output, id, original;
function seed(items) {
  if (!seedRuntimeSnapshot({ backendInstance: items[0].owner?.backendInstance || 'offline', items })) throw Error('snapshot rejected');
}
async function configure(config, cwd) {
  if (!await setThemePreference(config.theme) || !setUiLanguage(config.language)) throw Error('appearance rejected');
  applyFontScale(config.scale);
  Object.assign(S, { cwd, hasProject: true, bridgeState: 'ready' });
  hydrateIcons(document);
  view = createRuntimeConversation({ host: find('#runtimeView'), batchToolUpdates: true,
    hydrate: config.autoHydrate ? (key, owner) => recover.one(key, owner) : null,
    onTitle: title => { find('#title').textContent = title; } });
  showRuntimeConversation();
  output = find('#runtimeView .rtc-output');
  const computed = getComputedStyle(document.documentElement);
  return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme,
    language: getUiLanguage(), scale: computed.getPropertyValue('--font-scale'),
    opacity: computed.getPropertyValue('--ds-glass-opacity'), reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    css: [...document.styleSheets].map(sheet => sheet.href && new URL(sheet.href).pathname) };
}
function select(key, automaticHistory = true) {
  id = key;
  original = runtimeStore.get(id);
  view.show(id, { automaticHistory, autoResume: false });
}
async function hydrate() {
  const record = runtimeStore.get(id);
  if (!await recover.one(id, record.owner) || record.needsNativeHistory) throw Error('recovery failed');
  await paint();
}
const round = n => Math.round(n * 100) / 100;
function point(node) {
  if (!node) return null;
  const rect = node.getBoundingClientRect();
  const x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
  return { x, y, hit: node.contains(document.elementFromPoint(x, y)), width: round(rect.width), height: round(rect.height) };
}
// Localized role labels are visually hidden but adjacent to the body in textContent.
const marker = node => node?.textContent.match(/[AB]\d{3}(?= · )/)?.[0] || null;
function snapshot() {
  const record = runtimeStore.get(id), rect = output.getBoundingClientRect();
  const nav = output.querySelector('.rtc-history-pages'), source = output.querySelector('.rtc-history-source');
  const controls = [...output.querySelectorAll('[data-history-page]')];
  function control(button) {
    const p = point(button);
    const rect = button.getBoundingClientRect(), bar = nav?.getBoundingClientRect();
    const style = getComputedStyle(button);
    // Shared disabled buttons deliberately pass pointer events through to
    // the bar. Verify the visible box and the hit target independently.
    const exposed = Boolean(bar && p.width && p.height && rect.left >= bar.left - 1 && rect.right <= bar.right + 1
      && rect.top >= bar.top - 1 && rect.bottom <= bar.bottom + 1 && style.visibility === 'visible'
      && Number(style.opacity) > 0 && (p.hit || document.elementFromPoint(p.x, p.y) === nav));
    return { ...p, label: button.innerText, hidden: button.hidden, exposed,
      disabled: button.disabled || button.getAttribute('aria-disabled') === 'true', clipped: button.scrollWidth > button.clientWidth + 1 };
  }
  const rows = [...output.querySelectorAll('.rtc-history-message')];
  const top = Math.max(rect.top, nav?.getBoundingClientRect().bottom || 0);
  const bottom = Math.min(rect.bottom, find('#runtimeView .rtc-composer').getBoundingClientRect().top);
  const visible = rows.find(node => {
    const box = node.getBoundingClientRect();
    return box.bottom > top + 1 && box.top < bottom - 1 && box.height > 0;
  });
  const box = visible?.getBoundingClientRect(), focus = document.activeElement;
  const paragraphs = [...visible?.querySelectorAll('.rtc-markdown p') || []];
  const paragraph = paragraphs.findIndex(p => p.getBoundingClientRect().bottom > top + 1);
  const firstLine = paragraphs[paragraph]?.getBoundingClientRect();
  const button = find('#runtimeView .scroll-bottom');
  return { at: Math.round(performance.now()), selected: view.conversationId, lifecycle: record.item.lifecycle,
    transport: getRuntimeTransport(), backend: runtimeStore.backendInstance(), generation: record.owner?.runtimeGeneration,
    revision: record.item.revision, cursor: record.cursor, branch: record.item.execution?.branchEpoch ?? null,
    sameRecord: record === original, bound: !!record.owner?.sessionId, needsNative: record.needsNativeHistory,
    first: marker(rows[0]), last: marker(rows.at(-1)), count: rows.length, page: !!nav,
    sequence: nav ? rows.map(marker) : undefined, range: nav?.querySelector('.modal-desc')?.textContent,
    visible: marker(visible), messageId: visible?.dataset.historyMessageId ?? null,
    offset: box ? round(box.top - rect.top) : null, rowHeight: box && round(box.height),
    paragraph, paragraphOffset: firstLine && round(firstLine.top - rect.top),
    visibleStart: round(top - rect.top), fontScale: getComputedStyle(document.documentElement).getPropertyValue('--font-scale'),
    viewport: round(bottom - top), scrollTop: output.scrollTop, scrollHeight: output.scrollHeight,
    gap: output.scrollHeight - output.clientHeight - output.scrollTop, released: releasedFollow(output),
    focus: focus.dataset.historyPage || (focus === output ? 'output' : focus.tagName),
    focusVisible: focus.matches(':focus-visible'), outline: getComputedStyle(focus).outline,
    focusHit: point(focus)?.hit, notice: source?.innerText, sourceVisible: !!source?.getClientRects().length,
    tools: [...output.querySelectorAll('.rtc-history-tool')].map(el => [el.dataset.toolName, el.dataset.status]),
    controls: Object.fromEntries(controls.map(b => [b.dataset.historyPage, control(b)])),
    // Plain-text copy is valid without authority. Edit, image and link actions are not.
    copyButtons: output.querySelectorAll('.message-copy').length, links: output.querySelectorAll('a[href="#example"]').length,
    actions: output.querySelectorAll('a[href],button:enabled:not([data-history-page],.message-copy),[role=button]:not([aria-disabled=true])').length,
    overflow: Math.max(document.documentElement.scrollWidth - innerWidth, output.scrollWidth - output.clientWidth),
    jump: { ...point(button), shown: button.getAttribute('aria-hidden') === 'false', running: button.dataset.running },
    inputCount: inputs.length };
}

let answer = '';
// Observe reflow without writing scrollTop or changing production styles.
// A scroll from Chromium anchoring can precede the first resize notification.
async function enlarge() {
  const trace = [];
  const reading = snapshot();
  const row = [...output.querySelectorAll('.rtc-history-message')].find(node => marker(node) === reading.visible);
  const paragraph = row.querySelectorAll('.rtc-markdown p')[reading.paragraph];
  function sample(reason) {
    const top = output.getBoundingClientRect().top;
    const first = output.firstElementChild;
    trace.push({ reason, at: performance.now(), first: first.className, edge: round(first.getBoundingClientRect().bottom - top),
      paragraphTop: round(paragraph.getBoundingClientRect().top - top), scrollTop: output.scrollTop,
      anchorId: captureReadingPosition(output, output, { isPinned: false }).anchorId });
  }
  const onScroll = () => sample('scroll');
  const resize = new ResizeObserver(() => sample('resize'));
  resize.observe(row);
  output.addEventListener('scroll', onScroll, { passive: true });
  try {
    sample('initial');
    applyFontScale(120);
    await document.fonts.ready;
    for (let n = 1; n <= 4; n++) {
      await new Promise(requestAnimationFrame);
      sample('frame ' + n);
    }
  } finally {
    resize.disconnect();
    output.removeEventListener('scroll', onScroll);
  }
  return trace;
}
function emit(event) {
  const record = runtimeStore.get(id);
  if (!observeRuntimeFrame({ type: 'runtime_event', owner: record.owner, eventSequence: record.cursor + 1,
    event: { bridgeRun: 1, ...event } })) throw Error('frame refused ' + event.type);
}
const message = (role, content = []) => ({ role, content, timestamp: Date.now() });
const text = text => ({ type: 'text', text });
function start() {
  answer = '';
  emit({ type: 'agent_start' });
  emit({ type: 'turn_start' });
  const input = message('user', [text('A320 · Continue the reading exercise.')]);
  emit({ type: 'message_start', message: input });
  emit({ type: 'message_end', message: input });
  emit({ type: 'message_start', message: message('assistant') });
}
function delta(chunk) {
  const update = (type, fields = {}) => {
    const partial = message('assistant', [text(answer)]);
    emit({ type: 'message_update', message: partial, assistantMessageEvent: { type, partial, contentIndex: 0, ...fields } });
  };
  if (!answer) update('text_start');
  answer += chunk;
  update('text_delta', { delta: chunk });
}
function end() {
  emit({ type: 'message_end', message: message('assistant', [text(answer)]) });
  emit({ type: 'turn_end' });
  emit({ type: 'agent_end' });
  emit({ type: 'agent_settled', aborted: false });
}
function restart() {
  const record = runtimeStore.get(id);
  void restartRuntimeSession({ ...record.owner }, () => runtimeStore.get(id) === record)
    .then(result => { window.reading.restarted = result.ok; });
}
async function search(locator, userIndex) {
  if (!await view.openHistory(locator, userIndex === undefined ? null : { userIndex })) throw Error('search rejected');
  await paint();
  return output.dataset.historyMatchState;
}
window.reading = { configure, seed, select, search, hydrate, paint, snapshot, inputs, start, delta, end, applyFontScale, enlarge, emit, restart,
  openHistory: locator => view.openHistory(locator),
  point: selector => point(find(selector)), setRuntimeTransport, dispose: () => view.dispose() };
