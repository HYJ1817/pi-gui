import { createExecutionTurnView } from '../../../public/execution-timeline-view.js';

let nextId = 0;
const ids = new WeakMap();
const uid = node => { if (!node) return null; if (!ids.has(node)) ids.set(node, ++nextId); return ids.get(node); };
const describe = node => node ? { uid: uid(node), tag: node.nodeName, className: typeof node.className === 'string' ? node.className : '',
  dataset: { ...node.dataset }, connected: node.isConnected, parentUid: uid(node.parentNode), rootUid: uid(node.getRootNode()),
  outerHTML: (node.outerHTML || '').slice(0, 200) } : null;
function tree(node) {
  if (!node) return null;
  if (node.nodeType === 8) return [uid(node), '#comment'];
  if (node.nodeType !== 1) return null;
  return [uid(node), node.localName, node.getAttribute('class') || '', { ...node.dataset }, node.hidden || false,
    [...node.childNodes].map(tree).filter(Boolean)];
}
let context = null;
let trackedElements = null;
const nativeCreateElement = Document.prototype.createElement;
Document.prototype.createElement = function(...args) {
  const element = Reflect.apply(nativeCreateElement, this, args);
  trackedElements?.add(element);
  return element;
};
function failure(error, parent, node, cursor, method) {
  return { name: error.name, message: error.message, stack: error.stack, method,
    parent: describe(parent), node: describe(node), cursor: describe(cursor),
    relations: { nodeEqualsParent: node === parent, nodeContainsParent: Boolean(node?.contains?.(parent)),
      parentContainsNode: Boolean(parent?.contains?.(node)), sameRoot: parent?.getRootNode() === node?.getRootNode(),
      sameOwnerDocument: parent?.ownerDocument === node?.ownerDocument,
      cursorIsDirectChild: cursor === null || cursor?.parentNode === parent,
      nodeContainsCursor: Boolean(cursor && node?.contains?.(cursor)) } };
}
const nativeMove = Element.prototype.moveBefore;
if (nativeMove) Element.prototype.moveBefore = function(node, cursor) {
  if (context) { context.moves++; if (node.parentNode !== this) context.crossParentMoves++; }
  try { return Reflect.apply(nativeMove, this, [node, cursor]); }
  catch (error) { if (context) context.failures.push(failure(error, this, node, cursor, 'moveBefore')); throw error; }
};
const nativeInsert = Node.prototype.insertBefore;
Node.prototype.insertBefore = function(node, cursor) {
  try { return Reflect.apply(nativeInsert, this, [node, cursor]); }
  catch (error) { if (context) context.failures.push(failure(error, this, node, cursor, 'insertBefore')); throw error; }
};
window.addEventListener('error', event => {
  context?.globalErrors.push({ name: event.error?.name || 'ErrorEvent', message: event.message, stack: event.error?.stack });
  event.preventDefault();
});
window.addEventListener('unhandledrejection', event => {
  context?.globalErrors.push({ name: event.reason?.name, message: event.reason?.message, stack: event.reason?.stack });
  event.preventDefault();
});
export function capabilities() {
  return { moveBefore: Boolean(nativeMove), userAgent: navigator.userAgent, protocol: location.protocol,
    module: new URL('../../../public/execution-timeline-view.js', import.meta.url).href };
}
const ACTIVE = new Set(['queued', 'running', 'waiting', 'stopping']);
function makeNode(ref) {
  const node = document.createElement('div');
  node.dataset.fixtureId = ref;
  node.dataset.blockId = 'block-' + ref;
  node.dataset.anchorId = 'message-' + ref;
  node.className = ref.startsWith('s') || ref.startsWith('i') ? 'rtc-timeline-message msg user'
    : ref.startsWith('b') ? 'html-artifact' : ref === 'plan0' ? 'plan'
      : ref.startsWith('o') ? 'turn-outcome' : ref.startsWith('d') ? 'native-detail' : 'rtc-timeline-message msg assistant';
  if (ref === 'plan0') {
    const head = document.createElement('button'); head.className = 'plan-head';
    const chev = document.createElement('span'); chev.className = 'plan-chev'; head.append(chev);
    const list = document.createElement('div'); list.className = 'plan-list';
    for (let i = 0; i < 12; i++) { const row = document.createElement('div'); row.className = 'plan-item'; row.dataset.status = 'in_progress'; list.append(row); }
    head.addEventListener('click', () => { list.hidden = !list.hidden; }); node.append(head, list);
  } else {
    const body = document.createElement('div'); body.className = 'msg-body'; body.textContent = 'synthetic ' + ref; node.append(body);
  }
  return node;
}
function createInput(view, pool, s) {
  const status = s.status || 'running';
  const input = { turn: { id: 'turn-0', status, timing: { startedAt: 1000, endedAt: ACTIVE.has(status) ? null : 9000, evidence: 'observed' } },
    group: { id: 'activity-root', turnId: 'turn-0', status }, items: [], details: new Map(),
    input: pool.get(s.input || 'i0'), plan: s.plan ? pool.get(s.plan === true ? 'plan0' : s.plan) : null,
    progress: [], steers: [], boundaries: [], thinking: (s.thinking || []).map(x => pool.get(x)),
    answer: (s.answer || []).map(x => pool.get(x)), outcomes: (s.outcomes || []).map(x => pool.get(x)), workOrder: [] };
  for (let i = 0; i < (s.count || 0); i++) {
    const position = s.work?.find(w => w.activity === i) || { sequence: 4 + i * 4, part: 0 };
    const itemStatus = ACTIVE.has(status) && i === s.count - 1 ? 'running' : status === 'failed' && i === 0 ? 'failed' : 'completed';
    input.items.push({ id: 'item-' + i, turnId: 'turn-0', parentId: 'activity-root', position: { sequence: position.sequence, part: position.part },
      status: itemStatus, kind: 'tool', title: 'Synthetic tool ' + i, toolName: ['read', 'bash', 'edit'][i % 3], summary: {},
      timing: { startedAt: 1100 + i, endedAt: itemStatus === 'running' ? null : 2100 + i, evidence: 'observed' }, detailRef: { state: 'available' } });
    let detail;
    if (s.detailMode === 'separate') detail = pool.get('d' + (i % 6));
    else if (s.detailMode === 'shared-work') detail = pool.get('p0');
    else if (s.detailMode === 'shared-input') detail = input.input;
    else if (s.detailMode === 'shared-outcome') detail = pool.get('o0');
    else if (s.detailMode === 'shared-detail') detail = pool.get('d0');
    if (detail) input.details.set('item-' + i, detail);
  }
  for (const w of s.work || []) {
    if (typeof w.activity === 'number') { input.workOrder.push({ activityId: 'item-' + w.activity, sequence: w.sequence, part: w.part }); continue; }
    const node = pool.get(w.ref);
    node.dataset.status = ACTIVE.has(status) ? 'running' : 'completed';
    const bucket = w.kind === 'steer' ? 'steers' : w.kind === 'boundary' ? 'boundaries' : 'progress';
    input[bucket].push(node);
    input.workOrder.push({ node, sequence: w.sequence, part: w.part,
      ...(w.kind === 'steer' ? { steer: true, steerKey: w.steerKey || node.dataset.anchorId, startedAt: 1500 + w.sequence } : {}),
      ...(w.kind === 'boundary' ? { boundary: true } : {}) });
  }
  if (s.reuse) {
    const n = input.progress[0] || pool.get('p0');
    if (!input.progress.includes(n)) { input.progress.push(n); input.workOrder.unshift({ node: n, sequence: 0, part: 0 }); }
    if (s.reuse === 'input-work' || s.reuse === 'all-slots') input.input = n;
    if (s.reuse === 'plan-work' || s.reuse === 'all-slots') input.plan = n;
    if (s.reuse === 'outcome-work' || s.reuse === 'all-slots') input.outcomes = [n];
    if (s.reuse === 'all-slots') { input.thinking = [n]; input.answer = [n]; }
  }
  if (s.orderMode === 'null') input.workOrder = null;
  else if (s.orderMode === 'partial') input.workOrder.pop();
  else if (s.orderMode === 'duplicate' && input.workOrder.length) input.workOrder.push(input.workOrder[0]);
  else if (s.orderMode === 'reverse') input.workOrder.reverse();
  if (s.poison) {
    const n = s.poison === 'turn' ? view.node : s.poison === 'group' ? view.node.querySelector('.execution-activity-group')
      : s.poison === 'flow' ? view.node.querySelector('[data-execution-part="activity-flow"]') : view.node.querySelector('.execution-activity-list');
    input.progress = [n]; input.workOrder = [{ node: n, sequence: 1, part: 0 }];
  }
  return input;
}
function serializeInput(input) {
  return { turn: input.turn, group: input.group, items: input.items,
    input: describe(input.input), plan: describe(input.plan),
    progress: input.progress.map(describe), steers: input.steers.map(describe), boundaries: input.boundaries.map(describe),
    thinking: input.thinking.map(describe), answer: input.answer.map(describe), outcomes: input.outcomes.map(describe),
    workOrder: input.workOrder?.map(w => ({ ...w, ...(w.node ? { node: describe(w.node) } : {}) })),
    details: [...input.details].map(([id, n]) => [id, describe(n)]) };
}
function snapshot(pool) {
  return { body: tree(document.body),
    detachedRootForest: [...new Set([...(trackedElements || [])].map(n => n.getRootNode()))].filter(root => root !== document).map(tree),
    detachedNativeRoots: [...pool.values()].filter(n => !n.isConnected && ![...pool.values()].some(p => p !== n && p.contains(n))).map(tree) };
}
async function runCase(test) {
  if (test.nativeProbe) {
    const { connectedParent, connectedNode, sameDetachedTree } = test.nativeProbe;
    const root = document.createElement('section'); root.className = 'probe-common-root';
    const parent = document.createElement('div'); parent.className = 'probe-target';
    const source = document.createElement('div'); source.className = 'probe-source';
    const native = document.createElement('span'); native.className = 'probe-child'; source.append(native);
    if (sameDetachedTree) root.append(source, parent);
    if (connectedParent) document.body.append(sameDetachedTree ? root : parent);
    if (connectedNode && !native.isConnected) document.body.append(source);
    context = { moves: 0, crossParentMoves: 0, failures: [], globalErrors: [] };
    const before = { parent: describe(parent), node: describe(native), sameRoot: parent.getRootNode() === native.getRootNode() };
    let error = null;
    try { parent.moveBefore(native, null); } catch (e) { error = { name: e.name, message: e.message }; }
    const summary = { id: test.id, domain: test.domain, updates: 0, actions: 1, moves: context.moves,
      crossParentMoves: context.crossParentMoves, positiveControl: true, error, failures: context.failures, before };
    context = null; document.body.replaceChildren();
    return { records: [{ caseId: test.id, spec: test.nativeProbe, before, summary, snapshot: { root: tree(root), source: tree(source), parent: tree(parent) } }], summary };
  }
  const records = [];
  trackedElements = new Set();
  const pool = new Map();
  const stage = document.createElement('div'); stage.className = 'fixture-stage';
  if (test.connectFixture !== false) document.body.append(stage);
  for (const ref of ['i0', 'plan0', 'a0', 'o0', 'b0', ...Array.from({ length: 8 }, (_, i) => 'p' + i),
    ...Array.from({ length: 4 }, (_, i) => 's' + i), ...Array.from({ length: 6 }, (_, i) => 'd' + i)]) {
    const node = makeNode(ref); pool.set(ref, node); stage.append(node);
  }
  const preferences = new Map();
  if (typeof test.choice === 'boolean') preferences.set('activity', test.choice);
  if (test.expandItems) for (let i = 0; i < 250; i++) preferences.set('activity-item:item-' + i, true);
  const view = createExecutionTurnView({ document, now: () => 10000, preferences });
  if (test.mountView !== false) document.body.append(view.node);
  context = { moves: 0, crossParentMoves: 0, failures: [], globalErrors: [] };
  let invariantChecks = 0, peakRows = 0, peakGroups = 0, actualClicks = 0, pagerClicks = 0;
  const structuralOverlaps = [];
  let updates = 0, actions = 0, error = null;
  for (const [index, step] of test.steps.entries()) {
    const record = { caseId: test.id, domain: test.domain, step: index, spec: step };
    try {
      if (step.action) {
        actions++;
        const selector = step.action === 'toggle-groups' ? '.execution-activity-group > .execution-head'
          : step.action === 'toggle-rows' ? '.execution-activity-item > .execution-head'
            : step.action === 'page-earlier' ? '.execution-activity-earlier' : '.execution-activity-more';
        if (step.action === 'reveal') for (const n of pool.values()) view.reveal(n);
        else for (const button of [...view.node.querySelectorAll(selector)]) if (!button.hidden) {
          actualClicks++; if (step.action.startsWith('page-')) pagerClicks++; button.click();
        }
      } else {
        const input = createInput(view, pool, step); record.input = serializeInput(input);
        record.preInputContainerOverlap = input.workOrder?.filter(w => w.node && [...view.node.querySelectorAll('.execution-activity-list')].some(list => w.node.contains(list))).map(w => describe(w.node)) || [];
        updates++; view.update(input);
      }
      await Promise.resolve();
      if (step.awaitFrame) await new Promise(resolve => requestAnimationFrame(resolve));
      if (context.globalErrors.length) { const e = context.globalErrors[0]; throw Object.assign(new Error(e.message), { name: e.name, stack: e.stack }); }
    } catch (e) { error = { name: e.name, message: e.message, stack: e.stack }; record.error = error; }
    const lists = [...view.node.querySelectorAll('.execution-activity-list')];
    for (const n of pool.values()) for (const list of lists) {
      invariantChecks++;
      if (n.contains(list)) structuralOverlaps.push({ step: index, native: describe(n), list: describe(list) });
    }
    peakRows = Math.max(peakRows, view.node.querySelectorAll('.execution-activity-item').length);
    peakGroups = Math.max(peakGroups, view.node.querySelectorAll('.execution-activity-group').length);
    record.snapshot = snapshot(pool);
    if (context.failures.length) record.failures = context.failures.slice();
    if (context.globalErrors.length) record.globalErrors = context.globalErrors.slice();
    records.push(record);
    if (error) break;
  }
  const summary = { id: test.id, domain: test.domain, positiveControl: Boolean(test.positiveControl), updates, actions,
    moves: context.moves, crossParentMoves: context.crossParentMoves, invariantChecks, peakRows, peakGroups,
    actualClicks, pagerClicks, structuralOverlaps, error, failures: context.failures, globalErrors: context.globalErrors,
    forensicTripwires: (window.__orderForensics || []).length };
  /* Per-case accounting: the tripwire log is additive, so reset between cases. */
  window.__orderForensics = [];
  try { view.release(); } catch (e) { summary.releaseError = { name: e.name, message: e.message, stack: e.stack }; }
  context = null; trackedElements = null; document.body.replaceChildren();
  await Promise.resolve();
  return { records, summary };
}
export async function runBatch(tests) {
  const records = [], summaries = [];
  for (const test of tests) { const result = await runCase(test); records.push(...result.records); summaries.push(result.summary); }
  return { records, summaries };
}
