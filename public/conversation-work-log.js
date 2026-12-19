/* Native conversation presentation, not an execution model.
 * A work log groups only consecutive display nodes. It never supplies run,
 * attempt, owner, success, or authorization evidence to the P5 observer.
 * Existing nodes, order, anchors and event handlers remain recoverable.
 * Inspired by T3 Code's WorkLog organization; independently implemented for
 * Pi's native DOM / ToolEntry contract, without copying React or backend code. */
import { getUiLanguage, uiText } from './ui-language.js';
import { setGroupEmbedded, groupEntries } from './tool-view.js';
import { createDisclosureMotion } from './ui/disclosure-motion.js';
import { preserveTextSelection, selectionIntersects } from './ui/text-selection.js';
import { iconMarkup } from './ui/icons.js';
import { activityNote, isAbnormalTurnStatus, isActiveTurnStatus, segmentFoldState, turnFoldLabel } from './ui/turn-fold.js';
import { englishCount, englishWorkStatus, workSummary, workSummaryIcon } from './ui/work-presentation.js';
import { updateThinkingFloatText } from './thinking-float.js';

const CONTROLS = 'button:not(:disabled), a[href], summary, [tabindex="0"]';
function visibleControl(node) {
  return [node, ...node.querySelectorAll(CONTROLS)].find(control => control.matches(CONTROLS)
    && control.isConnected && !control.closest('[hidden]'));
}

/* Forensic tripwire for host-supplied ordering input. moveBefore/insertBefore
 * throw HierarchyRequestError when the node is the parent or its ancestor, and
 * a throw inside a draw pass previously cascaded into hundreds of repeated
 * renderer crashes (one per redraw) that killed the composer mid-stream.
 * The ordering contract belongs to the caller — but a caller bug must not
 * take down the renderer. Record the structural identity of the first few
 * offenses (never text content), skip the illegal move, and keep going. */
const ORDER_FORENSIC_LIMIT = 24;
function describeForForensics(node) {
  if (!node || typeof node !== 'object') return { kind: typeof node };
  const data = {};
  for (const key of ['blockId', 'executionTurn', 'executionPart', 'conversationWorkKind', 'anchorId', 'status']) {
    /* 白名单内的值也截断：这些字段按设计是内部生成的短标识符，但取证报告
     * 会被贴进公开 issue —— 万一上游把长文本写进 dataset，报告不能成为
     * 用户内容的搬运通道。 */
    const value = node.dataset?.[key];
    if (value) data[key] = String(value).slice(0, 64);
  }
  return {
    nodeType: node.nodeType, tag: node.tagName || null, className: typeof node.className === 'string' ? node.className.slice(0, 120) : null,
    connected: node.isConnected === true, data,
    parentTag: node.parentNode?.tagName || null, parentClass: typeof node.parentNode?.className === 'string' ? node.parentNode.className.slice(0, 120) : null,
  };
}
function forensicChain(node) {
  const chain = [];
  let current = node;
  for (let depth = 0; current && depth < 8; depth++, current = current.parentNode) chain.push(describeForForensics(current));
  return chain;
}
function recordOrderForensics(parent, node, cursor) {
  const view = parent.ownerDocument?.defaultView;
  if (!view) return;
  const log = view.__orderForensics || (view.__orderForensics = []);
  if (log.length < ORDER_FORENSIC_LIMIT) {
    log.push({
      at: Date.now(),
      nodeIsParent: node === parent,
      nodeContainsParent: typeof node?.contains === 'function' ? node.contains(parent) : false,
      cursorIsChild: Boolean(cursor) && cursor.parentNode === parent,
      node: describeForForensics(node),
      parent: describeForForensics(parent),
      cursor: describeForForensics(cursor),
      nodeChain: forensicChain(node),
      parentChain: forensicChain(parent),
      frames: String(new Error().stack || '').split('\n').filter(line => /^\s+at /.test(line)).slice(0, 8),
    });
    view.console?.error?.('orderConversationNodes: illegal host node skipped (see __orderForensics)');
  }
}

/** State-preserving ordering shared by native and verified timelines. */
export function orderConversationNodes(parent, nodes) {
  if (parent.childNodes.length === nodes.length && nodes.every((node, i) => node === parent.childNodes[i])) return;
  return preserveTextSelection(parent, () => {
    const focused = parent.ownerDocument.activeElement;
    /* null 容错必须先成立：下面的循环有 !node 防护，但这里的 contains 解引用
     * 在防护之前 —— nodes 混入 null 时会先抛 TypeError，防护形同虚设。 */
    const retainedFocus = focused && nodes.some(node => node?.contains?.(focused));
    let cursor = parent.firstChild;
    for (const node of nodes) {
      if (node === cursor) { cursor = cursor.nextSibling; continue; }
      if (!node || node === parent || typeof node.contains === 'function' && node.contains(parent)) {
        recordOrderForensics(parent, node, cursor);
        continue;
      }
      /* moveBefore is stricter than insertBefore: it is a state-preserving atomic
       * move within ONE tree. Both endpoints detached does not make them movable —
       * a node in a detached host fragment and the view's own detached list are in
       * different roots, and Chromium throws HierarchyRequestError ("invalid
       * hierarchy") while insertBefore reparents legally. This exact first-render
       * shape (fresh block nodes and a fresh turn view created in the same pass,
       * neither yet in the document) is what the unified runtime hits on every
       * redraw after the first throw aborts mount. Only moveBefore within the
       * same root; everything else takes the reparenting path. */
      const sameTree = node.getRootNode?.() === parent.getRootNode?.();
      if (node.parentNode && sameTree && typeof parent.moveBefore === 'function') parent.moveBefore(node, cursor);
      else parent.insertBefore(node, cursor);
    }
    while (cursor) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
    if (retainedFocus && focused.isConnected && parent.ownerDocument.activeElement !== focused) {
      focused.focus?.({ preventScroll: true });
    }
  });
}

/** Flatten presentation wrappers only, including P5's original-order markers.
 * This is used by editing and native rendering, not to infer message identity. */
export function nativeConversationChildren(parent) {
  const result = [];
  for (const node of parent?.childNodes || []) {
    if (node.nodeType === 1 && node.hasAttribute('data-conversation-work')) {
      result.push(...nativeConversationChildren(node.querySelector(':scope > .conversation-work-list')));
    } else result.push(node);
  }
  return result;
}

function nativeGroups(node) {
  if (node.matches?.('.tl-group')) return [node];
  return [...node.querySelectorAll?.('.tl-group') || []];
}

/** Read only the existing presentation's live step, in actual display order.
 * The native tool row owns motion eligibility (waiting/history/subagents);
 * reasoning must be the current streaming text, not a completed trace. */
export function activeNativeWorkStep(nodes) {
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index];
    if (node.matches?.('.tl-group, .ui2-runtime-tools')) {
      const tools = nativeGroups(node).flatMap(groupEntries);
      const current = tools.findLast(row => row.dataset.status === 'running' && row.dataset.waiting !== 'true'
        && row._tlEntry?.fromHistory !== true && row._tlEntry?.nativeReadOnly !== true
        && row.querySelector('.tl-label[data-tf-active="true"]'));
      if (current) return [current.querySelector('.tl-label').textContent, current._tlEntry?.summary].filter(Boolean).join(' ').slice(0, 240);
    }
    const preview = node.querySelector?.('.think-preview[data-tf-active="true"], .ui2-runtime-thinking-preview[data-tf-active="true"]');
    if (preview?.closest('[data-state="streaming"]')) return preview.textContent.slice(0, 240);
  }
  return '';
}

function workKind(node) {
  if (node.nodeType !== 1 || node.hasAttribute('data-execution-turn') || node.matches('.html-artifact')) return null;
  if (node.matches('.tl-group, .ui2-runtime-tools')) return 'tools';
  return node.dataset.conversationWorkKind || null;
}

function safeChoiceKey(node) {
  return node.dataset.anchorId || node.dataset.blockId || null;
}

/** Authorized display descriptors for the compact summary row. Only nodes the
 * caller already owns are inspected; nothing is fetched and no run evidence is
 * derived from tool counts. */
function workDescriptors(nodes) {
  const result = [];
  for (const node of nodes) {
    if (node.matches?.('.tl-group, .ui2-runtime-tools')) {
      const entries = nativeGroups(node).flatMap(groupEntries);
      if (!entries.length) result.push({ kind: 'tool' });
      for (const entry of entries) {
        const value = entry._tlEntry;
        result.push({ name: value?.name, title: value?.label, kind: value?.kind,
          targetId: typeof value?.path === 'string' ? value.path : undefined });
      }
    } else if (node.dataset?.conversationWorkKind === 'thinking') {
      result.push({ kind: 'thinking' });
    } else {
      result.push({ kind: 'progress' });
    }
  }
  return result;
}

const STATUS = { running: '运行中', waiting: '等待', error: '失败', incomplete: '未完成',
  interrupted: '已中断', cancelled: '已取消', get unknown() { return uiText('状态未知', 'Status unknown'); } };
let logId = 0;

const USER_NODE = '.msg.user, .rtc-timeline-message[data-role="user"], [data-role="user"]';
const OWNER_BOUNDARY = '.plan, .execution-turn, [data-execution-turn], .turn-outcome';

/** The nearest real user input in the caller's ordered node list owns this
 * batch. Reading the ordered list instead of DOM siblings is required because
 * Runtime mounts a first render before its nodes are connected. A Plan or
 * another execution boundary in between is a hard stop: never borrow a
 * previous turn's clock. */
function timingOwner(nodes, end) {
  for (let index = end - 1; index >= 0; index--) {
    const node = nodes[index];
    if (node?.nodeType !== 1) continue;
    if (node.matches?.(USER_NODE)) return node;
    if (node.matches?.(OWNER_BOUNDARY)) return null;
  }
  return null;
}

function readTiming(node) {
  if (!node?.dataset) return null;
  const start = Number(node.dataset.turnStartAt);
  const end = Number(node.dataset.turnEndedAt);
  const status = node.dataset.turnStatus || '';
  if (!Number.isFinite(start) && !Number.isFinite(end) && !status) return null;
  return {
    startedAt: Number.isFinite(start) ? start : null,
    endedAt: Number.isFinite(end) ? end : null,
    durationMs: null,
    evidence: Number.isFinite(start) ? 'observed' : 'unknown',
    status,
    continued: node.hasAttribute('data-turn-continued'),
  };
}

function createLog(document, first, preferences) {
  const node = document.createElement('section');
  node.className = 'conversation-work-log';
  node.dataset.conversationWork = '';
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'conversation-work-head';
  const icon = document.createElement('span');
  icon.className = 'conversation-work-icon';
  icon.setAttribute('aria-hidden', 'true');
  const title = document.createElement('span');
  title.className = 'conversation-work-title';
  title.textContent = uiText('工作记录', 'Work log');
  const summary = document.createElement('span');
  summary.className = 'conversation-work-summary';
  const currentStep = document.createElement('span');
  currentStep.className = 'execution-current-step';
  currentStep.hidden = true;
  const count = document.createElement('span');
  count.className = 'conversation-work-count';
  const state = document.createElement('span');
  state.className = 'conversation-work-state';
  const chevron = document.createElement('span');
  chevron.className = 'conversation-work-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  chevron.innerHTML = iconMarkup('chevronRight'); // local constant only
  head.append(icon, title, currentStep, summary, count, state, chevron);
  const list = document.createElement('div');
  list.className = 'conversation-work-list';
  list.id = 'conversation-work-' + ++logId;
  head.setAttribute('aria-controls', list.id);
  node.append(head, list);
  const key = safeChoiceKey(first);
  if (key) node.dataset.anchorId = 'work-' + key;
  node.dataset.collapsible = '';
  let choice = key ? preferences?.get(key) : undefined;
  let adopted = new Set();
  let runningText = '';
  let parallelCount = 0;
  let timingOwnerNode = null;
  let latestNote = '';
  let laterSteer = false;
  let localStatuses = [];
  let observedEnd = null;
  let frozenAt = null;
  const disclosure = createDisclosureMotion(list, { anchor: head, container: node });

  function paintStep() {
    const visible = list.hidden && Boolean(runningText);
    currentStep.hidden = !visible;
    updateThinkingFloatText(currentStep, visible ? runningText : '', visible);
  }
  function open(value) {
    if (!value && list.contains(document.activeElement)) head.focus({ preventScroll: true });
    list.hidden = !value;
    head.setAttribute('aria-expanded', String(value));
    paintStep();
  }
  open(choice === true);
  head.addEventListener('click', () => disclosure.run(() => {
    choice = list.hidden;
    open(choice);
    if (key) preferences?.set(key, choice);
  }));

  function foldTiming() {
    const timing = readTiming(timingOwnerNode);
    if (!timing || !isActiveTurnStatus(timing.status)) return timing;
    const fold = segmentFoldState({
      turn: { status: timing.status, timing }, index: timing.continued ? 1 : 0, lastPart: !laterSteer,
      localStatuses, startedAt: timing.startedAt, partEnd: observedEnd,
    });
    return { ...fold.timing, status: fold.status, continued: timing.continued };
  }

  function paintClock(now = Date.now()) {
    const timing = foldTiming();
    const note = timing && isAbnormalTurnStatus(timing.status) ? '' : latestNote;
    const label = turnFoldLabel({ status: timing?.status || '', timing, now, frozenAt,
      language: getUiLanguage(), continued: timing?.continued === true });
    const parallel = parallelCount > 1 && runningText ? parallelCount + uiText(' 项并行', ' in parallel') : '';
    const text = [label || uiText('工作记录', 'Work log'), parallel, note].filter(Boolean).join(' · ');
    if (title.textContent !== text) title.textContent = text;
    const accessible = [text, summary.textContent, state.textContent].filter(Boolean).join(' · ');
    if (head.title !== accessible) head.title = accessible;
    return needsClock(timing);
  }

  function needsClock(timing = foldTiming()) {
    return frozenAt === null && node.isConnected && isActiveTurnStatus(timing?.status) && Number.isFinite(timing?.startedAt)
      && timing.endedAt === null;
  }

  return {
    node, paintClock, needsClock,
    update(nodes, owner, hasLaterSteer, cut) {
      frozenAt = cut;
      const groups = new Set(nodes.flatMap(nativeGroups));
      for (const group of adopted) if (!groups.has(group) && list.contains(group)) setGroupEmbedded(group, false);
      for (const group of groups) {
        if (group._tlGroup?.head === document.activeElement) head.focus({ preventScroll: true });
        setGroupEmbedded(group, true);
      }
      adopted = groups;
      orderConversationNodes(list, nodes);
      const descriptors = workDescriptors(nodes);
      const summaryText = workSummary(descriptors, getUiLanguage()) || uiText(nodes.length + ' 项工作记录', englishCount(nodes.length, 'work item'));
      if (summary.textContent !== summaryText) summary.textContent = summaryText;
      const tools = [...groups].flatMap(groupEntries);
      runningText = frozenAt === null ? activeNativeWorkStep(nodes) : '';
      parallelCount = tools.filter(tool => tool.dataset.status === 'running' && tool.dataset.waiting !== 'true'
        && tool.querySelector('.tl-label[data-tf-active="true"]')).length;
      // Preserve real segment boundaries even when an active row is projected
      // as unknown. Its presence still prevents an earlier fold from settling.
      const statuses = tools.map(tool => tool.dataset.lastKnownStatus || (tool.dataset.status === 'running' && tool.dataset.waiting === 'true'
        ? 'waiting' : tool.dataset.status || 'unknown'));
      laterSteer = hasLaterSteer;
      localStatuses = runningText ? [...statuses, 'running'] : statuses;
      observedEnd = null;
      const consider = at => {
        if (Number.isFinite(at) && (observedEnd === null || at > observedEnd)) observedEnd = at;
      };
      for (const row of tools) {
        const entry = row._tlEntry;
        if (!entry || !Number.isFinite(entry.startedAt)) continue;
        consider(Number.isFinite(entry.endedAt) ? entry.endedAt
          : Number.isFinite(entry.durationMs) && row.dataset.status !== 'running' ? entry.startedAt + entry.durationMs : null);
      }
      for (const item of nodes) {
        consider(Number(item.dataset.turnObservedAt));
        for (const mark of item.querySelectorAll('[data-turn-observed-at]')) consider(Number(mark.dataset.turnObservedAt));
      }
      const counts = new Map();
      for (const status of statuses) if (status !== 'success') {
        const key = frozenAt !== null && isActiveTurnStatus(status) ? 'unknown' : status;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      count.textContent = tools.length ? uiText(tools.length + ' 次工具', englishCount(tools.length, 'tool call'))
        : uiText(nodes.length + ' 条记录', englishCount(nodes.length, 'entry', 'entries'));
      state.textContent = [...counts].map(([status, total]) =>
        uiText(STATUS[status] || STATUS.unknown, englishWorkStatus(status)) + ' ' + total).join(' · ');
      const active = statuses.some(isActiveTurnStatus) || Boolean(runningText);
      /* Every abnormal tool state opens by default, including cancellation.
       * The P5 timeline uses the same set (failed/interrupted/cancelled/
       * incomplete); running and waiting already open as active work. */
      const needsAttention = counts.has('error') || counts.has('interrupted')
        || counts.has('cancelled') || counts.has('incomplete');
      // This is an activity summary, never a task/run outcome.
      node.dataset.status = active && frozenAt !== null ? 'unknown'
        : active ? !counts.has('running') && counts.has('waiting') ? 'waiting' : 'running'
        : counts.has('error') ? 'failed' : counts.has('cancelled') ? 'cancelled'
          : counts.size ? 'incomplete' : 'recorded';
      timingOwnerNode = owner;
      const timing = foldTiming();
      if (timing?.status && timing.status !== 'running') runningText = '';
      const note = activityNote(statuses, getUiLanguage());
      latestNote = note;
      paintClock();
      node.dataset.turnStatus = timing?.status || '';
      node.dataset.attention = note ? 'true' : 'false';
      const iconName = timing?.status === 'failed' || node.dataset.status === 'failed' ? 'circleAlert'
        : ['interrupted', 'cancelled', 'stopped'].includes(timing?.status) || node.dataset.status === 'cancelled'
          ? 'stop'
          : timing?.status === 'incomplete' || node.dataset.status === 'incomplete' ? 'warning'
            : workSummaryIcon(descriptors);
      if (icon.dataset.icon !== iconName) {
        icon.dataset.icon = iconName;
        icon.innerHTML = iconMarkup(iconName); // local constant only
      }
      const viewingDetails = !!list.querySelector('.tl-item.open, .think-head[aria-expanded="true"], details[open]');
      const selecting = selectionIntersects(list);
      if (choice === undefined) open(active || needsAttention || viewingDetails || list.contains(document.activeElement) || selecting);
      else paintStep();
    },
    reveal(target) {
      if (list.contains(target)) open(true);
    },
    release() {
      disclosure.cancel();
      const focused = document.activeElement;
      const hadFocus = node.contains(focused);
      for (const group of adopted) if (list.contains(group)) setGroupEmbedded(group, false);
      adopted.clear();
      if (node.parentNode) {
        const parent = node.parentNode;
        const children = [...list.childNodes];
        for (const child of children) {
          /* Same one-tree rule as orderConversationNodes: moveBefore only when
           * child and parent share a root; cross-fragment reparenting is
           * insertBefore's job. */
          if (typeof parent.moveBefore === 'function' && child.getRootNode?.() === parent.getRootNode?.()) parent.moveBefore(child, node);
          else parent.insertBefore(child, node);
        }
        node.remove();
        if (focused?.isConnected && !focused.closest('[hidden]') && parent.contains(focused)) {
          if (focused !== document.activeElement) focused.focus?.({ preventScroll: true });
        } else if (hadFocus) {
          // The removed work header cannot be its own focus fallback. Restore to
          // the surviving native batch/entry/Thinking control, never a hidden row.
          children.filter(child => child.nodeType === 1).map(visibleControl).find(Boolean)?.focus({ preventScroll: true });
        }
      }
    },
  };
}

/** Caller owns lifecycle and supplies the actual ordered native nodes. */
export function createConversationFlow({ document = globalThis.document, preferences } = {}) {
  let logs = new Map();
  let timer = null;
  let ticking = new Set();
  const win = document.defaultView;
  function stopClock() {
    if (timer !== null) win?.clearInterval(timer);
    timer = null;
  }
  function paintClocks() {
    for (const log of ticking) if (!log.paintClock()) ticking.delete(log);
    if (!ticking.size) stopClock();
  }
  return {
    render(parent, nodes = nativeConversationChildren(parent), { frozenAt = null } = {}) {
      return preserveTextSelection(parent, () => {
        const focused = document.activeElement;
        const focusedLog = [...logs.values()].find(log => log.node.contains(focused));
        const focusMembers = focusedLog ? nativeConversationChildren(focusedLog.node.querySelector('.conversation-work-list')) : [];
        const nextLogs = new Map();
        const result = [];
        const priorToSteer = new Set();
        let nextUser = null;
        for (let i = nodes.length - 1; i >= 0; i--) {
          const candidate = nodes[i];
          if (candidate?.matches?.('[data-execution-turn], .turn-outcome')) nextUser = null;
          if (!candidate?.matches?.(USER_NODE)) continue;
          if (nextUser?.hasAttribute('data-turn-continued')) priorToSteer.add(candidate);
          nextUser = candidate;
        }
        let batch = [];
        let batchStart = -1;
        const flush = () => {
          if (!batch.length) return;
          /* A settled turn with timing always gets one fold entry, including a
           * lone row. Without trustworthy timing, a lone thought/single tool
           * keeps its own native disclosure instead of gaining a second
           * generic "工作记录" heading. */
          const first = batch[0];
          const owner = timingOwner(nodes, batchStart);
          const hasTurnEvidence = Boolean(owner?.dataset.turnStatus || owner?.dataset.turnStartAt
            || owner?.dataset.turnEndedAt);
          const single = batch.length === 1;
          const tools = single
            ? (nativeGroups(batch[0]).reduce((total, group) => total + (group._tlGroup?.count || 0), 0))
            : 0;
          if (single && !hasTurnEvidence && (workKind(batch[0]) !== 'tools' || tools < 2)) {
            result.push(batch[0]);
          } else {
            const log = logs.get(first) || createLog(document, first, preferences);
            if (!log.node.parentNode) parent.append(log.node);
            log.update(batch, owner, priorToSteer.has(owner), frozenAt);
            result.push(log.node);
            nextLogs.set(first, log);
          }
          batch = [];
          batchStart = -1;
        };
        for (const [index, node] of nodes.entries()) {
          if (workKind(node)) {
            if (!batch.length) batchStart = index;
            batch.push(node);
          } else { flush(); result.push(node); }
        }
        flush();
        // Release before aligning the host, so no detached wrapper can retain
        // a native node used by editing, restored history, or verified adoption.
        for (const [first, log] of logs) if (!nextLogs.has(first)) log.release();
        logs = nextLogs;
        orderConversationNodes(parent, result);
        ticking = new Set([...logs.values()].filter(log => log.needsClock()));
        if (!ticking.size) stopClock();
        else if (timer === null && win) timer = win.setInterval(paintClocks, 1000);
        if (focusedLog && !focused.isConnected && document.activeElement === document.body) {
          // A batch can move to a new log before its old header is released.
          // Prefer that surviving member's control, not an unrelated composer.
          const successors = result.filter(node => focusMembers.some(member => node === member || node.contains(member)));
          [...successors, ...result].filter(node => node.nodeType === 1).map(visibleControl).find(Boolean)?.focus({ preventScroll: true });
        }
        return result;
      });
    },
    suspend: stopClock,
    restore() {
      stopClock();
      ticking.clear();
      for (const log of logs.values()) preserveTextSelection(log.node.parentNode || log.node, () => log.release());
      logs.clear();
    },
    reveal(target) {
      for (const log of logs.values()) log.reveal(target);
    },
  };
}
