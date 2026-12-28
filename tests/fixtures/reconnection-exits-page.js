// Only the application bootstrap is replaced. All clicks and keystrokes come from Chromium.
import { S } from '/state.js';
import { fetchRuntimeSessions, runtimeSessionAction } from '/api.js';
import { setTransportOnline } from '/shell.js';
import { setThemePreference } from '/theme.js';
import { applyFontScale } from '/fonts.js';
import { getUiLanguage, setUiLanguage } from '/ui-language.js';
import { hydrateIcons } from '/ui/icons.js';
import { runtimeComposerInput, showRuntimeConversation } from '/ui/workspace-surface.js';
import { createRuntimeConversation } from '/runtime-conversation.js';
import { createRuntimeRecovery } from '/runtime-recovery.js';
import { createReconnection } from '/reconnection.js';
import { acknowledgeRuntimeExecutionReplay, runtimeExecutionCursor } from '/execution-timeline-state.js';
import { extractStableLocator, restoreRuntimeDraft, runtimeDraftKey, syncApprovalNotice } from '/runtime-draft.js';
import {
  getRuntimeTransport, observeRuntimeFrame, observeRecoveredRuntimeFrame, onRuntimeChange, refreshRuntimeViews,
  runtimeStore, seedRuntimeSnapshot, setRuntimeApprovalObserver, setRuntimeTransport,
} from '/runtime-state.js';

const find = selector => document.querySelector(selector);
const selectors = {
  exit: '#runtime-reconnection button', send: '#runtimeView .rtc-send', stop: '#runtimeView .rtc-stop',
  approve: '#runtimeView .rtc-approval-actions button.primary', draft: '#runtimeView .rtc-composer > textarea',
  approvalInput: '#runtimeView .rtc-approval textarea',
};
const target = node => Object.keys(selectors).find(key => node?.closest?.(selectors[key])) || node?.tagName;
const time = () => Math.round(performance.now());
const log = { rounds: [], ready: [], failures: [], transport: [], inputs: [], reads: [], replay: [] };
let view, connection, selected, recover, firstButton;
for (const type of ['keydown', 'click', 'input']) {
  document.addEventListener(type, event => {
    log.inputs.push({ type, target: target(event.target), key: event.key, trusted: event.isTrusted, at: time() });
  }, true);
}
async function paint() {
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}
function select(id) {
  selected = id;
  view.show(id, { autoResume: false });
}
function apply(frames) {
  for (const frame of frames) if (!observeRuntimeFrame(frame)) throw Error('rejected fixture frame ' + frame.type);
}
async function configure(config, initial) {
  if (!await setThemePreference(config.theme) || !setUiLanguage(config.language)) throw Error('appearance rejected');
  applyFontScale(config.scale);
  Object.assign(S, { cwd: initial.registry.items[0].workspace.cwd, hasProject: true, bridgeState: 'ready' });
  hydrateIcons(document);
  setRuntimeApprovalObserver(syncApprovalNotice);
  onRuntimeChange(frame => {
    if (frame?.type === 'runtime_transport') log.transport.push({ ...getRuntimeTransport(), at: time() });
  });
  const production = createRuntimeRecovery({
    readTimeoutMs: config.readTimeoutMs, roundTimeoutMs: config.roundTimeoutMs,
    readSnapshot: fetchRuntimeSessions, seed: seedRuntimeSnapshot, store: runtimeStore,
    executionCursor: runtimeExecutionCursor, executionReplay: acknowledgeRuntimeExecutionReplay,
    observe(frame) {
      log.replay.push({ id: frame.owner.conversationId, sequence: frame.eventSequence, type: frame.event.type });
      return observeRecoveredRuntimeFrame(frame);
    },
    changed: refreshRuntimeViews, failed: code => log.failures.push(code),
    async read(body, { signal }) {
      // A transport that fails to honour abort. Only the old A request is held
      // beyond cancellation/timeout. Still use the real API and response parser.
      const id = body.owner.conversationId;
      const hold = id === 'A' && !log.reads.some(read => read.id === id);
      const read = { id, hold, started: time(), done: false, aborted: false };
      log.reads.push(read);
      signal.addEventListener('abort', () => {
        read.aborted = true;
        read.reason = signal.reason;
      }, { once: true });
      const result = await runtimeSessionAction(body, hold ? {} : { signal });
      Object.assign(read, { done: true, ok: result.ok, finished: time() });
      return result;
    },
  });
  recover = Object.assign(epoch => {
    const round = { epoch, start: time(), result: null };
    log.rounds.push(round);
    const promise = production(epoch);
    promise.then(ok => Object.assign(round, { result: ok, end: time() }));
    return promise;
  }, production);
  connection = createReconnection({ recover, setRuntimeTransport, setTransportOnline, onReady: epoch => log.ready.push(epoch) });
  view = createRuntimeConversation({ host: find('#runtimeView'), batchToolUpdates: true,
    hydrate: (id, owner) => recover.one(id, owner), onTitle: title => { find('#title').textContent = title; } });
  showRuntimeConversation();
  if (!seedRuntimeSnapshot(initial.registry)) throw Error('registry refused');
  apply(initial.frames);
  select('A');
  await paint();
  const style = getComputedStyle(document.documentElement);
  return {
    width: innerWidth, height: innerHeight, dpr: devicePixelRatio, theme: document.documentElement.dataset.theme,
    language: getUiLanguage(), scale: Number(style.getPropertyValue('--font-scale')) * 100,
    opacity: style.getPropertyValue('--ds-glass-opacity'), reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    css: [...document.styleSheets].map(sheet => sheet.href && new URL(sheet.href).pathname),
  };
}

function box(node) {
  if (!node || !node.getClientRects().length) return null;
  const { left, top, width, height, right, bottom } = node.getBoundingClientRect();
  const x = Math.round(left + width / 2), y = Math.round(top + height / 2);
  return { x, y, width, height, left, top, hit: node.contains(document.elementFromPoint(x, y)),
    inside: left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight,
    clipped: node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1 };
}
function control(node) {
  return node && { box: box(node), label: node.getAttribute('aria-label') || node.innerText, disabled: node.disabled,
    focus: document.activeElement === node, ring: node.matches(':focus-visible') };
}

// Let Chromium resolve oklch and color-mix into sRGB. The toast is opaque,
// with a transparent/alpha button and status text on the same surface.
const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
function pixel(...layers) {
  ctx.clearRect(0, 0, 1, 1);
  for (const layer of layers) {
    ctx.fillStyle = layer;
    ctx.fillRect(0, 0, 1, 1);
  }
  return [...ctx.getImageData(0, 0, 1, 1).data];
}
function contrast(a, b) {
  const luminance = rgba => [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = rgba[i] / 255;
    return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
  const x = luminance(a), y = luminance(b);
  return Number(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(3));
}
function panel() {
  const panel = find('#runtime-reconnection');
  if (!panel) return null;
  const button = panel.querySelector('button'), status = panel.querySelector('[role=status]');
  firstButton ??= button;
  const css = getComputedStyle(button), statusCss = getComputedStyle(status);
  const surface = getComputedStyle(panel).backgroundColor;
  const bg = pixel(surface), statusInk = pixel(surface, statusCss.color);
  const buttonBg = pixel(surface, css.backgroundColor), ink = pixel(surface, css.backgroundColor, css.color);
  const outline = pixel(surface, css.outlineColor);
  const bounds = panel.getBoundingClientRect();
  function coverage(selector) {
    const node = find(selector);
    if (!node?.getClientRects().length) return null;
    const rect = node.getBoundingClientRect();
    const left = Math.max(bounds.left, rect.left), top = Math.max(bounds.top, rect.top);
    const width = Math.max(0, Math.min(bounds.right, rect.right) - left);
    const height = Math.max(0, Math.min(bounds.bottom, rect.bottom) - top);
    const point = box(node);
    return { x: point.x, y: point.y, hit: point.hit, coveredCenter: panel.contains(document.elementFromPoint(point.x, point.y)),
      overlap: width * height, covered: width * height > 0 && panel.contains(document.elementFromPoint(left + width / 2, top + height / 2)) };
  }
  return {
    count: document.querySelectorAll('#runtime-reconnection').length,
    box: box(panel), status: status.innerText, statusBox: box(status), button: control(button),
    sameButton: button === firstButton, hover: button.matches(':hover'), pressed: button.matches(':active'),
    outline: css.outline, offset: css.outlineOffset, font: css.fontFamily, fontSize: css.fontSize,
    fontWeight: css.fontWeight, statusSize: statusCss.fontSize, radius: css.borderRadius,
    colors: { bg, statusInk, buttonBg, ink, outline },
    statusContrast: contrast(statusInk, bg), contrast: contrast(ink, buttonBg), ringContrast: contrast(outline, bg),
    coverage: { search: coverage('#navSearch'), newChat: coverage('#navNew'), topSearch: coverage('#btnTopbarSearch'),
      message: coverage('#runtimeView .rtc-history-user-text'), draft: coverage(selectors.draft),
      stop: coverage(selectors.stop), approve: coverage(selectors.approve) },
  };
}
function record(id) {
  const r = runtimeStore.get(id);
  return {
    owner: r.owner, revision: r.item.revision, branch: r.branchEpoch, activity: r.item.activity,
    stopTarget: r.item.stopTarget, cursor: r.cursor, executionCursor: runtimeExecutionCursor(r.owner),
    draft: r.draft, saved: restoreRuntimeDraft(runtimeDraftKey(extractStableLocator(r.item, r.owner))),
    text: r.text, approvals: r.approvals.map(a => a.id), settled: r.settled, blocks: r.timeline.length,
  };
}
function snapshot() {
  return {
    at: time(), transport: getRuntimeTransport(), classic: { online: S.transportOnline, recovering: S.transportRecovering },
    panel: panel(), active: target(document.activeElement), selected: view.element.dataset.conversationId,
    overflow: document.documentElement.scrollWidth - innerWidth, input: runtimeComposerInput().value,
    output: find('#runtimeView .rtc-output').innerText.includes('B-REPLY'),
    stop: control(find(selectors.stop)), send: control(find(selectors.send)), approve: control(find(selectors.approve)),
    approvalButtons: [...document.querySelectorAll('#runtimeView .rtc-approval-actions button')].map(control),
    approvalInput: find(selectors.approvalInput)?.value, approvalEditable: !find(selectors.approvalInput)?.disabled,
    draft: control(runtimeComposerInput()), a: record('A'), b: record('B'),
    counts: { rounds: log.rounds.length, ready: log.ready.length, failures: log.failures.length,
      replay: log.replay.length, reads: log.reads.length, changes: log.transport.length },
  };
}
window.reconnectionTest = {
  configure, apply, select, paint, snapshot, log: () => log,
  disconnect: epoch => connection.disconnect(epoch),
  start(epoch) {
    const observer = new MutationObserver(() => {
      if (find(selectors.exit)) {
        log.appeared = time();
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    void connection.start(epoch);
  },
  join() { void recover.one(selected, runtimeStore.get(selected).owner).then(ok => { log.joined = ok; }); },
  point: key => box(find(selectors[key])),
  focused: key => document.activeElement === find(selectors[key]),
  dispose() { view.dispose(); },
};
