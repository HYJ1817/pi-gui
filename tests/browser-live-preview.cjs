'use strict';
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

(async () => {
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('PASS ' + label); };
  const dom = new JSDOM('<div id="host"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  global.window = dom.window; global.document = dom.window.document;
  const { createRuntimeStore } = await import('../public/runtime-store.js');
  const module = await import('../public/browser-live-preview.js').catch(() => ({}));
  ok('browser preview exposes an isolated view factory', typeof module.createBrowserLivePreview === 'function');
  const store = createRuntimeStore();
  const owner = (id, generation = 'g') => ({ backendInstance: 'backend', projectId: 'project', repoId: 'repo',
    workspaceId: 'ws-' + id, workspaceEpoch: 'epoch', conversationId: id, runtimeId: 'rt-' + id,
    runtimeGeneration: generation, sessionId: 'session-' + id });
  const scope = (id, generation) => { const { repoId, ...value } = owner(id, generation); return value; };
  const seed = (generation = 'g') => store.seed({ backendInstance: 'backend', items: ['A', 'B', 'child'].map(id => ({
    conversationId: id, owner: owner(id, id === 'A' ? generation : 'g'), workspace: { projectId: 'project' },
    lifecycle: 'ready', activity: 'running', revision: generation === 'g' ? 1 : 2,
  })) });
  seed();
  const listeners = new Set(), tabsListeners = new Set(), agentListeners = new Set(), frameListeners = new Set();
  const calls = [], expand = [], decodes = [], releases = [];
  let statusCalls = 0;
  let subscriptionSequence = 0, lateSubscription = null, statusReply = null;
  let expandReply = () => ({ ok: false });
  const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
  const api = {
    status: async captured => { statusCalls++; return statusReply ? statusReply(captured) : { ok: true, tabs: [], preview: null }; },
    onTabs: fn => { tabsListeners.add(fn); return () => tabsListeners.delete(fn); },
    onAgentState: fn => { agentListeners.add(fn); return () => agentListeners.delete(fn); },
    onPreviewFrame: fn => { frameListeners.add(fn); return () => frameListeners.delete(fn); },
    subscribePreview: (captured, tabId) => {
      calls.push(['subscribe', captured, tabId]);
      const result = { ok: true, subscriptionId: 'sub-' + ++subscriptionSequence, tabId };
      return lateSubscription ? lateSubscription(result) : Promise.resolve(result);
    },
    unsubscribePreview: async (captured, id) => { calls.push(['unsubscribe', captured, id]); return { ok: true }; },
    ackPreview: async (captured, id, sequence) => { calls.push(['ack', captured, id, sequence]); return { ok: true }; },
  };
  const view = module.createBrowserLivePreview({ store, api, getHost: () => document.querySelector('#host'),
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); }, onExpand: target => { expand.push(target); return expandReply(target); },
    decodeFrame: (payload, { signal }) => new Promise(resolve => decodes.push({ payload, signal, finish: () => resolve({ src: 'blob:fixture-' + payload.sequence,
      dispose: () => releases.push(payload.sequence) }) })),
  });
  const tabs = (id, revision, { tabId = 'target-' + id, state = 'running', generation = 'g', activeTabId = 'selected-other', documentGeneration, title = 'Page ' + id } = {}) => {
    const value = { scope: scope(id, generation), state: { activeTabId,
      tabs: [{ id: tabId, title, documentGeneration, url: 'https://site.fixture/private?q=SECRET', control: 'agent', open: true }],
      preview: { tabId, activityId: id + revision, operation: 'act', name: 'scroll', revision, state } } };
    for (const fn of tabsListeners) fn(value);
    return value;
  };
  const frame = (id, sequence, subscriptionId = 'sub-1', tabId = 'target-' + id, generation = 'g') => {
    const value = { scope: scope(id, generation), tabId, subscriptionId, sequence, mimeType: 'image/jpeg', data: '/9j/fixture', width: 1280, height: 800 };
    for (const fn of frameListeners) fn(value);
  };
  const changed = () => { for (const fn of listeners) fn(); };
  const settled = id => { store.apply({ type: 'runtime_event', owner: owner(id), eventSequence: 1, event: { type: 'agent_settled' } }); changed(); };
  view.show('A'); await tick();
  ok('ordinary running conversation has no browser window', view.element.hidden && calls.length === 0);
  tabs('A', 1); await tick();
  ok('real browser activity mounts a single conversation window', !view.element.hidden && document.querySelectorAll('.browser-live-preview').length === 1);
  ok('subscription binds explicit tool target rather than selected native tab', calls.find(call => call[0] === 'subscribe')[2] === 'target-A');
  for (const fn of agentListeners) fn({ scope: scope('A'), state: { activeTabId: 'selected-other', control: 'user', enabled: true, available: true } });
  ok('selected human-controlled Tab cannot contaminate explicit Agent target control', !view.element.textContent.includes('你正在控制') && !view.element.querySelector('[data-browser-preview-take-control]').hidden);
  for (const fn of agentListeners) fn({ scope: scope('A'), state: { activeTabId: 'selected-other', enabled: true, available: false } });
  ok('unavailable selected Tab cannot stop the healthy explicit Agent target', !calls.some(call => call[0] === 'unsubscribe'));
  ok('UI displays page and site without query arguments', view.element.textContent.includes('Page A') && view.element.textContent.includes('site.fixture') && !view.element.textContent.includes('SECRET'));
  frame('A', 1); frame('A', 2); frame('A', 3);
  ok('only one frame decode runs at once', decodes.length === 1);
  ok('superseded waiting frame is acknowledged promptly', calls.some(call => call[0] === 'ack' && call[3] === 2));
  decodes[0].finish(); await tick();
  ok('decoder skips to newest waiting frame', decodes.length === 2 && decodes[1].payload.sequence === 3);
  decodes[1].finish(); await tick();
  ok('latest real frame is displayed', view.element.querySelector('img').getAttribute('src') === 'blob:fixture-3');
  ok('previous decoded resources are released', releases.includes(1));
  const stableCalls = calls.filter(call => call[0] === 'subscribe').length, stableStatusCalls = statusCalls;
  view.show('A'); view.show('A'); changed(); await tick();
  ok('routine redraw neither repeats subscriptions nor status reads', calls.filter(call => call[0] === 'subscribe').length === stableCalls && statusCalls === stableStatusCalls);
  frame('A', 2); frame('B', 5); frame('A', 4, 'sub-1', 'wrong-tab');
  await tick();
  ok('old, wrong-scope and wrong-tab frames cannot decode', decodes.length === 2);
  tabs('A', 2, { state: 'completed' }); await tick();
  ok('tool end keeps continuous task subscription alive', !calls.some(call => call[0] === 'unsubscribe'));
  view.element.querySelector('[data-browser-preview-expand]').click();
  await tick();
  view.element.querySelector('[data-browser-preview-take-control]').click();
  await tick();
  ok('expand callback carries exact target scope and tab', expand[0].tabId === 'target-A' && expand[0].scope.runtimeId === 'rt-A');
  ok('takeover is an explicit injected route action', expand[1].takeControl === true);
  view.element.querySelector('[data-browser-preview-collapse]').click(); await tick();
  ok('collapse keeps recoverable compact row and releases subscription', view.element.dataset.collapsed === 'true' && calls.some(call => call[0] === 'unsubscribe' && call[2] === 'sub-1'));
  view.element.querySelector('[data-browser-preview-collapse]').click(); await tick();
  ok('restore resumes only the still active task', calls.filter(call => call[0] === 'subscribe').length === 2);
  view.leave(); await tick();
  ok('leaving releases stream without closing task or browser', calls.some(call => call[0] === 'unsubscribe' && call[2] === 'sub-2') && !document.querySelector('.browser-live-preview'));
  view.show('B'); tabs('child', 1); await tick();
  ok('child activity cannot appear in parent conversation', view.element.hidden);
  tabs('B', 1); await tick();
  ok('B owns a separate scope subscription', calls.filter(call => call[0] === 'subscribe').at(-1)[1].conversationId === 'B');
  view.show('A'); await tick();
  ok('A to B to A retains A last frame and exactly one window', view.element.querySelector('img').getAttribute('src') === 'blob:fixture-3' && document.querySelectorAll('.browser-live-preview').length === 1);
  settled('A'); await tick();
  ok('accepted agent settled stops stream while retaining last frame', view.element.textContent.includes('浏览已结束') && view.element.querySelector('img').getAttribute('src') === 'blob:fixture-3');
  const countAfterSettle = calls.filter(call => call[0] === 'subscribe').length;
  tabs('A', 3); view.leave(); view.show('A'); await tick();
  ok('stale browser activity cannot revive settled conversation', calls.filter(call => call[0] === 'subscribe').length === countAfterSettle);
  view.show('A', { history: true }); await tick();
  ok('history never reopens browser activity', view.element.hidden);
  store.apply({ type: 'runtime_event', owner: owner('A'), eventSequence: 2, event: { type: 'agent_start' } }); changed();
  const completedOld = tabs('A', 4, { state: 'completed' });
  completedOld.state.preview.activityId = 'A1';
  for (const fn of tabsListeners) fn({ ...completedOld, state: { ...completedOld.state, preview: { ...completedOld.state.preview, revision: 5 } } });
  view.show('A'); await tick();
  ok('new ordinary turn cannot revive previous turn terminal browser activity', calls.filter(call => call[0] === 'subscribe').length === countAfterSettle);
  seed('g2'); changed(); view.show('A'); await tick();
  ok('owner generation clears old frame and card', view.element.hidden && releases.includes(3));
  tabs('A', 4); await tick();
  ok('old generation browser events stay rejected', view.element.hidden);
  let resolveSubscription;
  lateSubscription = result => new Promise(resolve => { resolveSubscription = () => resolve(result); });
  tabs('A', 1, { generation: 'g2' }); await tick();
  const earlyId = 'sub-' + subscriptionSequence;
  frame('A', 10, earlyId, 'target-A', 'g2'); frame('A', 11, earlyId, 'target-A', 'g2');
  ok('frames before subscribe response retain only newest', decodes.length === 2 && calls.some(call => call[0] === 'ack' && call[3] === 10));
  resolveSubscription(); await tick();
  ok('early frame decodes once subscription identity is proven', decodes.at(-1).payload.sequence === 11);
  view.leave();
  ok('leave acknowledges and aborts in-flight decode immediately', decodes.at(-1).signal.aborted && calls.some(call => call[0] === 'ack' && call[3] === 11));
  decodes.at(-1).finish(); await tick();
  ok('decode completing after leave is discarded and freed', releases.includes(11));
  view.show('A'); await tick();
  const lateId = 'sub-' + subscriptionSequence;
  const resolvePendingA = resolveSubscription;
  view.show('B'); resolvePendingA(); await tick();
  ok('late subscribe result is unsubscribed with captured A scope', calls.some(call => call[0] === 'unsubscribe' && call[2] === lateId && call[1].conversationId === 'A'));
  lateSubscription = null;
  view.show('B'); await tick();
  tabs('B', 4, { state: 'failed' }); await tick();
  ok('browser failure is not reported as success', view.element.textContent.includes('失败') && !view.element.textContent.includes('成功'));
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  document.dispatchEvent(new dom.window.Event('visibilitychange')); await tick();
  ok('document hidden releases current subscription', calls.filter(call => call[0] === 'unsubscribe').length >= 5);
  const hiddenCount = calls.filter(call => call[0] === 'subscribe').length;
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  document.dispatchEvent(new dom.window.Event('visibilitychange')); await tick();
  ok('visible document can resume an active task', calls.filter(call => call[0] === 'subscribe').length === hiddenCount + 1);
  let completeExpand;
  expandReply = () => new Promise(resolve => { completeExpand = resolve; });
  const beforeExpand = expand.length;
  view.element.querySelector('[data-browser-preview-take-control]').click();
  view.element.querySelector('[data-browser-preview-take-control]').click();
  ok('pending takeover disables repeated control requests', expand.length === beforeExpand + 1 && view.element.querySelector('[data-browser-preview-take-control]').disabled);
  ok('pending takeover never claims confirmed human control', !view.element.textContent.includes('你正在控制'));
  completeExpand({ ok: false }); await tick();
  ok('failed expand remains visible and offers a retry', !view.element.hidden && view.element.textContent.includes('打开浏览器失败') && !view.element.querySelector('[data-browser-preview-expand]').disabled);
  view.element.querySelector('[data-browser-preview-expand]').click(); completeExpand({ ok: true }); await tick();
  ok('successful expand collapses preview and stops its stream', view.element.dataset.collapsed === 'true' && calls.filter(call => call[0] === 'unsubscribe').at(-1)[2] === 'sub-' + subscriptionSequence);
  view.element.querySelector('[data-browser-preview-collapse]').click(); await tick();
  const beforeNavigation = calls.filter(call => call[0] === 'subscribe').length;
  const interruptedSubscription = 'sub-' + subscriptionSequence;
  for (const fn of frameListeners) fn({ scope: scope('B'), tabId: 'target-B', subscriptionId: interruptedSubscription, code: 'stale_browser_generation' });
  await tick();
  ok('document navigation safely renews active preview stream', calls.filter(call => call[0] === 'subscribe').length === beforeNavigation + 1);
  const sameRevision = tabs('B', 4, { state: 'failed' });
  sameRevision.state.tabs[0].title = 'Navigated title'; sameRevision.state.tabs[0].control = 'user';
  for (const fn of tabsListeners) fn(sameRevision);
  await tick();
  ok('same activity revision still refreshes page metadata and manual control', view.element.textContent.includes('Navigated title') && view.element.querySelector('[data-browser-preview-take-control]').hidden);
  sameRevision.state.revision = 100;
  for (const fn of tabsListeners) fn(sameRevision);
  const oldMetadata = { ...sameRevision, state: { ...sameRevision.state, revision: 99,
    tabs: [{ ...sameRevision.state.tabs[0], title: 'OUTDATED PAGE', control: 'agent' }] } };
  for (const fn of tabsListeners) fn(oldMetadata);
  ok('out-of-order Tab snapshot cannot overwrite page metadata', view.element.textContent.includes('Navigated title') && !view.element.textContent.includes('OUTDATED PAGE'));
  const baselineHost = document.createElement('div'); document.body.append(baselineHost);
  statusReply = () => ({ ok: true, ...sameRevision.state });
  const baseline = module.createBrowserLivePreview({ store, api, getHost: () => baselineHost, subscribe: () => () => {} });
  const baselineSubs = calls.filter(call => call[0] === 'subscribe').length;
  baseline.show('B'); await tick();
  ok('completed initial status never resurrects old browser card', baseline.element.hidden && calls.filter(call => call[0] === 'subscribe').length === baselineSubs);
  baseline.dispose();
  const failedHost = document.createElement('div'); document.body.append(failedHost);
  let refused = 0;
  const refusedView = module.createBrowserLivePreview({ store, getHost: () => failedHost, subscribe: () => () => {},
    api: { ...api, status: async () => ({ ok: true, tabs: [], preview: null }), subscribePreview: async () => { refused++; return { ok: false, code: 'preview_unavailable' }; } } });
  refusedView.show('B'); tabs('B', 5); await tick();
  refusedView.refresh(); refusedView.refresh(); await tick();
  ok('refused subscription shows an error without redraw retry loop', refused === 1 && refusedView.element.textContent.includes('实时预览不可用'));
  refusedView.dispose();
  frame('B', 20, 'sub-' + subscriptionSequence); decodes.at(-1).finish(); await tick();
  tabs('B', 6, { tabId: 'new-target-B' }); await tick();
  ok('switching tool target never relabels previous Tab pixels as the new page', view.element.querySelector('img').hidden && !view.element.querySelector('img').hasAttribute('src'));
  const subscriptionsBeforeCreate = calls.filter(call => call[0] === 'subscribe').length;
  tabs('B', 7, { tabId: null }); await tick();
  ok('pending create Tab never subscribes to implicit default target', calls.filter(call => call[0] === 'subscribe').length === subscriptionsBeforeCreate && view.element.querySelector('[data-browser-preview-expand]').disabled);
  tabs('B', 8, { tabId: 'new-target-B' }); await tick();
  const endingId = 'sub-' + subscriptionSequence;
  frame('B', 30, endingId, 'new-target-B');
  for (const fn of frameListeners) fn({ scope: scope('B'), tabId: 'new-target-B', subscriptionId: endingId, code: 'preview_unavailable' });
  decodes.at(-1).finish(); await tick();
  ok('decode completing after stream failure cannot erase error or publish pixels', view.element.textContent.includes('实时预览已暂停') && !view.element.querySelector('img').hasAttribute('src'));
  const documentTabs = (revision, documentGeneration) => tabs('B', revision, {
    tabId: 'new-target-B', documentGeneration, title: 'Document ' + documentGeneration,
  });
  const collapsed = view.element.querySelector('[data-browser-preview-collapse]');
  collapsed.click(); documentTabs(9, 1); collapsed.click(); await tick();
  const doc1Id = 'sub-' + subscriptionSequence;
  frame('B', 40, doc1Id, 'new-target-B'); decodes.at(-1).finish(); await tick();
  frame('B', 41, doc1Id, 'new-target-B');
  // onTabs can reach the renderer before the old stream's terminal event.
  documentTabs(9, 2);
  ok('same-Tab navigation releases the old document pixels and aborts its decode',
    releases.includes(40) && decodes.at(-1).signal.aborted && !view.element.querySelector('img').hasAttribute('src'));
  for (const fn of frameListeners) fn({ scope: scope('B'), tabId: 'new-target-B', subscriptionId: doc1Id, code: 'stale_browser_generation' });
  decodes.at(-1).finish(); await tick();
  const doc2Id = 'sub-' + subscriptionSequence;
  frame('B', 42, doc2Id, 'new-target-B'); decodes.at(-1).finish(); await tick();
  ok('late old document terminal does not interrupt replacement frames', view.element.querySelector('img').getAttribute('src') === 'blob:fixture-42');
  for (const fn of frameListeners) fn({ scope: scope('B'), tabId: 'new-target-B', subscriptionId: doc2Id, code: 'stale_browser_generation' });
  ok('navigation terminal clears displayed pixels even before updated Tab metadata', releases.includes(42) && !view.element.querySelector('img').hasAttribute('src'));
  await tick();
  let settleStale, attempt = 0;
  lateSubscription = result => ++attempt === 1 ? new Promise(resolve => { settleStale = resolve; }) : Promise.resolve(result);
  documentTabs(9, 3);
  const staleId = 'sub-' + subscriptionSequence;
  for (const code of ['stale_browser_generation', 'stale_preview']) {
    for (const fn of frameListeners) fn({ scope: scope('B'), tabId: 'new-target-B', subscriptionId: staleId, code });
  }
  ok('terminal events with an unconfirmed subscription ID do not preempt its reply', attempt === 1);
  settleStale({ ok: false, code: 'stale_preview' }); await tick();
  frame('B', 43, 'sub-' + subscriptionSequence, 'new-target-B');
  if (decodes.at(-1).payload.sequence === 43) decodes.at(-1).finish();
  await tick();
  ok('a navigation-invalidated pending subscription recovers once on the current document',
    attempt === 2 && view.element.querySelector('img').getAttribute('src') === 'blob:fixture-43');
  let permanentlyStale = 0;
  lateSubscription = () => { permanentlyStale++; return Promise.resolve({ ok: false, code: 'stale_preview' }); };
  documentTabs(9, 4); await tick();
  ok('repeated stale replies cannot cause an unbounded subscription loop', permanentlyStale === 2);
  view.dispose(); await tick();
  ok('dispose removes all owned listeners', [listeners, tabsListeners, agentListeners, frameListeners].every(set => set.size === 0));
  ok('dispose removes the preview window', !document.querySelector('.browser-live-preview'));

  // Drive the default renderer decoder with one unresponsive native decode.
  // The next real-frame event must remain eligible without resubscribing.
  let nativeDecodes = 0, pendingImage;
  const previousImage = global.Image;
  global.Image = class {
    decode() {
      if (++nativeDecodes !== 1) return Promise.resolve();
      pendingImage = this;
      return new Promise(() => {});
    }
  };
  lateSubscription = null; statusReply = null;
  const decoderView = module.createBrowserLivePreview({ store, api, getHost: () => document.querySelector('#host'), subscribe: () => () => {} });
  try {
    decoderView.show('B'); tabs('B', 12); await tick();
    const subId = 'sub-' + subscriptionSequence;
    const realEvent = sequence => {
      for (const fn of frameListeners) fn({ scope: scope('B'), tabId: 'target-B', subscriptionId: subId,
        sequence, mimeType: 'image/jpeg', data: '/9j/' });
    };
    realEvent(91);
    await new Promise(resolve => setTimeout(resolve, 1650));
    ok('unresponsive native decode releases its image and acknowledges the frame before host timeout',
      pendingImage?.src === '' && calls.some(call => call[0] === 'ack' && call[2] === subId && call[3] === 91));
    realEvent(92); await tick();
    ok('next frame can draw on the same subscription after a decode timeout', nativeDecodes === 2 && !decoderView.element.querySelector('img').hidden);
  } finally { decoderView.dispose(); global.Image = previousImage; }
  // Renderer intent precedes the main-process focus receipt in app.js.
  // Exercise both IPC response orders without timing-based retries.
  for (const eventFirst of [false, true]) {
    const focusListeners = new Set(), localTabs = new Set(), requests = [];
    const localStore = createRuntimeStore();
    localStore.seed({ backendInstance: 'backend', items: ['A', 'B', 'C', 'D'].map(id => ({
      conversationId: id, owner: owner(id), workspace: { projectId: 'project' },
      lifecycle: 'ready', activity: 'running', revision: 1,
    })) });
    const host = document.createElement('div'); document.body.append(host);
    const localView = module.createBrowserLivePreview({ store: localStore, getHost: () => host, subscribe: () => () => {},
      api: { ...api, onTabs: fn => { localTabs.add(fn); return () => localTabs.delete(fn); },
        onFocus: fn => { focusListeners.add(fn); return () => focusListeners.delete(fn); },
        subscribePreview: (captured, tabId) => new Promise(resolve => requests.push({ captured, tabId, resolve })),
      } });
    const focus = (id, generation = 'g') => { for (const fn of focusListeners) fn({ scope: scope(id, generation) }); };
    const activity = (id, generation = 'g') => { for (const fn of localTabs) fn({ scope: scope(id, generation), state: {
      tabs: [{ id: 'target-' + id, open: true, control: 'agent' }],
      preview: { tabId: 'target-' + id, activityId: id, revision: 1, state: 'running' },
    } }); };
    const label = eventFirst ? 'focus event before refusal' : 'focus event after refusal';
    try {
      localView.show('A'); activity('A'); await tick();
      const first = requests[0];
      if (eventFirst) focus('A');
      first.resolve({ ok: false, code: 'not_focused' }); await tick();
      if (!eventFirst) {
        localView.refresh(); focus('B'); focus('A', 'old'); await tick();
        ok(label + ': redraw and wrong owner never retry', requests.length === 1);
        focus('A'); await tick();
      }
      ok(label + ': matching confirmation renews subscription', requests.length === 2);
      requests[1].resolve({ ok: true, subscriptionId: 'focus-' + label, tabId: 'target-A' }); await tick();
      focus('A'); localView.refresh(); await tick();
      ok(label + ': healthy stream is not replaced by repeated focus', requests.length === 2);
      for (const fn of frameListeners) fn({ scope: scope('A'), tabId: 'target-A', subscriptionId: 'focus-' + label, code: 'not_focused' });
      await tick();
      ok(label + ': focus confirmed before a terminal lease event also renews', requests.length === 3);
      for (const id of ['B', 'C', 'D', 'A']) { localView.show(id); activity(id); }
      await tick();
      const last = requests.at(-1), before = requests.length;
      last.resolve({ ok: false, code: 'not_focused' }); await tick();
      focus('B'); focus('C'); focus('D'); await tick();
      ok(label + ': rapid switch only waits for current A', requests.length === before);
      focus('A'); await tick();
      ok(label + ': A B C D A recovers current owner', requests.length === before + 1);
      localView.element.querySelector('[data-browser-preview-collapse]').click();
      const collapsedCount = requests.length;
      focus('A'); requests.at(-1).resolve({ ok: false, code: 'not_focused' }); await tick();
      ok(label + ': manual collapse blocks late focus recovery', requests.length === collapsedCount);
      localView.show('A', { history: true }); focus('A'); await tick();
      ok(label + ': history cannot recover a subscription', requests.length === collapsedCount);
      localStore.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: owner('A', 'g2'),
        workspace: { projectId: 'project' }, lifecycle: 'ready', activity: 'running', revision: 2 }] });
      localView.refresh(); localView.show('A'); activity('A', 'g2'); await tick();
      requests.at(-1).resolve({ ok: false, code: 'not_focused' }); await tick();
      const restartCount = requests.length;
      focus('A'); await tick();
      ok(label + ': old generation focus cannot recover replacement Runtime', requests.length === restartCount);
      focus('A', 'g2'); await tick();
      ok(label + ': replacement Runtime waits for its own focus confirmation', requests.length === restartCount + 1);
      localStore.apply({ type: 'runtime_event', owner: owner('A', 'g2'), eventSequence: 1, event: { type: 'agent_settled' } }); localView.refresh();
      requests.at(-1).resolve({ ok: false, code: 'not_focused' }); focus('A', 'g2'); await tick();
      ok(label + ': task end rejects late failure and focus recovery', requests.length === restartCount + 1);
    } finally { localView.dispose(); host.remove(); }
    ok(label + ': focus listener is disposed', focusListeners.size === 0);
  }
  {
    const localStore = createRuntimeStore(), host = document.createElement('div'); document.body.append(host);
    localStore.seed({ backendInstance: 'backend', items: [{ conversationId: 'A', owner: owner('A'),
      workspace: { projectId: 'project' }, lifecycle: 'ready', activity: 'running', revision: 1 }] });
    const prefsListeners = new Set(), localTabs = new Set();
    let readPreferences, subscriptions = 0, unsubscriptions = 0, revision = 0;
    const preferences = { livePreviewAutoShow: true, livePreviewDefaultExpanded: true, livePreviewSize: 'medium',
      livePreviewRetainLastFrame: true, livePreviewReopen: 'next-task' };
    const publish = patch => { Object.assign(preferences, patch); for (const fn of prefsListeners) fn({ ok: true, ...preferences }); };
    const localView = module.createBrowserLivePreview({ store: localStore, getHost: () => host, subscribe: () => () => {},
      decodeFrame: async () => ({ src: 'blob:preferences', dispose() {} }),
      api: { ...api, preferences: () => new Promise(resolve => { readPreferences = resolve; }),
        onPreferences: fn => { prefsListeners.add(fn); return () => prefsListeners.delete(fn); },
        onTabs: fn => { localTabs.add(fn); return () => localTabs.delete(fn); },
        subscribePreview: async (_scope, tabId) => ({ ok: true, subscriptionId: 'prefs-' + ++subscriptions, tabId }),
        unsubscribePreview: async () => { unsubscriptions++; return { ok: true }; },
      } });
    const activity = () => { for (const fn of localTabs) fn({ scope: scope('A'), state: {
      tabs: [{ id: 'target-A', control: 'agent', open: true }],
      preview: { tabId: 'target-A', revision: ++revision, activityId: 'settings-' + revision, state: 'running' },
    } }); };
    try {
      localView.show('A'); activity(); await tick();
      ok('saved preferences resolve before first automatic subscription', subscriptions === 0 && localView.element.hidden);
      publish({ livePreviewAutoShow: false });
      readPreferences({ ok: true, livePreviewAutoShow: true }); await tick();
      ok('late initial preferences cannot overwrite a newer saved event', subscriptions === 0 && localView.element.hidden);
      publish({ livePreviewAutoShow: true, livePreviewDefaultExpanded: false, livePreviewSize: 'small' }); await tick();
      ok('default collapsed and size settings apply immediately', !localView.element.hidden && localView.element.dataset.collapsed === 'true'
        && localView.element.dataset.size === 'small' && subscriptions === 0);
      publish({ livePreviewDefaultExpanded: true, livePreviewSize: 'large' }); await tick();
      ok('default expanded resumes untouched card and changes its size', subscriptions === 1 && localView.element.dataset.size === 'large');
      for (const fn of frameListeners) fn({ scope: scope('A'), tabId: 'target-A', subscriptionId: 'prefs-1', sequence: 1,
        mimeType: 'image/jpeg', data: '/9j/' }); await tick();
      ok('preferences view displays its own decoded frame', localView.element.querySelector('img').getAttribute('src') === 'blob:preferences');
      publish({ livePreviewAutoShow: false }); await tick();
      ok('turning off automatic mini player releases only its subscription', localView.element.hidden && unsubscriptions === 1
        && localStore.get('A').item.activity === 'running');
      publish({ livePreviewAutoShow: true }); await tick();
      localView.element.querySelector('[data-browser-preview-collapse]').click(); await tick();
      const beforeCollapse = subscriptions;
      publish({ livePreviewDefaultExpanded: false }); publish({ livePreviewDefaultExpanded: true }); activity(); await tick();
      ok('manual collapse survives settings and browser actions within the task', subscriptions === beforeCollapse && localView.element.dataset.collapsed === 'true');
      localStore.apply({ type: 'runtime_event', owner: owner('A'), eventSequence: 1, event: { type: 'agent_settled' } }); localView.refresh();
      ok('retain-last-frame keeps the completed task image without streaming', localView.element.querySelector('img').getAttribute('src') === 'blob:preferences'
        && localView.element.textContent.includes('浏览已结束'));
      publish({ livePreviewRetainLastFrame: false }); await tick();
      ok('disabling last frame immediately clears completed pixels and card', localView.element.hidden && !localView.element.querySelector('img').hasAttribute('src'));
      localStore.apply({ type: 'runtime_event', owner: owner('A'), eventSequence: 2, event: { type: 'agent_start' } }); localView.refresh(); activity(); await tick();
      ok('next-task policy restores a manually collapsed previous task', subscriptions === beforeCollapse + 1 && localView.element.dataset.collapsed === 'false');
      publish({ livePreviewReopen: 'never' }); localView.element.querySelector('[data-browser-preview-collapse]').click();
      localStore.apply({ type: 'runtime_event', owner: owner('A'), eventSequence: 3, event: { type: 'agent_settled' } }); localView.refresh();
      localStore.apply({ type: 'runtime_event', owner: owner('A'), eventSequence: 4, event: { type: 'agent_start' } }); localView.refresh(); activity(); await tick();
      ok('never policy keeps next task collapsed until explicit restore', subscriptions === beforeCollapse + 1 && localView.element.dataset.collapsed === 'true');
      localView.element.querySelector('[data-browser-preview-collapse]').click(); await tick();
      ok('explicit restore remains available with never policy', subscriptions === beforeCollapse + 2);
    } finally { localView.dispose(); host.remove(); }
    ok('preferences event listener is disposed', prefsListeners.size === 0);
  }
  dom.window.close();
  console.log(`Browser live preview: ${checks}/${checks}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
