const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
(async () => {
  let checks = 0; const ok = (name, value) => { assert.ok(value, name); checks++; console.log('PASS ' + name); };
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/index.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'http://localhost/' });
  for (const key of ['window', 'document', 'localStorage', 'sessionStorage', 'CustomEvent', 'MutationObserver']) global[key] = key === 'window' ? dom.window : dom.window[key];
  global.requestAnimationFrame = fn => setTimeout(fn, 0); global.cancelAnimationFrame = clearTimeout;
  const { runtimeStore: store } = await import('../public/runtime-state.js');
  const { createRuntimeSecondary } = await import('../public/runtime-secondary.js');
  const surfaces = await import('../public/ui/secondary-surface.js');
  const { initRightPane } = await import('../public/right-pane.js');
  const owner = id => ({ backendInstance: 'b', projectId: 'p', repoId: 'r', workspaceId: id, workspaceEpoch: 'e', conversationId: id, runtimeId: id, runtimeGeneration: 'g', sessionId: id });
  const browserScope = id => { const { repoId, ...scope } = owner(id); return scope; };
  store.seed({ backendInstance: 'b', items: ['A', 'B', 'D'].map(id => ({ conversationId: id, workspace: { branch: id }, owner: id === 'D' ? null : owner(id), lifecycle: id === 'D' ? 'dormant' : 'ready', activity: 'idle' })) });
  const pane = initRightPane(); let focusedId = 'classic';
  surfaces.configureSecondaryPane(pane, { getScope: () => focusedId });
  const states = new Set(), agentOpens = new Set(), events = [], opened = new Set(); let late;
  const desktop = {
    status: async scope => ({ ok: true, opened: opened.has(scope.conversationId), browserState: { url: 'http://localhost/' + scope.conversationId }, available: false }),
    open: async scope => { opened.add(scope.conversationId); events.push(['open', scope.conversationId]); return { ok: true }; },
    command: async (scope, action) => { events.push([action, scope.conversationId]); if (action === 'close') opened.delete(scope.conversationId); return { ok: true }; },
    occluded: async (scope, value) => { events.push(['occluded', scope.conversationId, value]); return { ok: true }; },
    bounds: async () => ({ ok: true }), onState: f => { states.add(f); return () => states.delete(f); }, onAgentState: () => () => {},
    onOpen: f => { agentOpens.add(f); return () => agentOpens.delete(f); },
  };
  window.piGuiDesktop = { runtimeBrowser: desktop };
  global.fetch = async (_url, opts = {}) => ({ json: async () => {
    if (!opts.body) return { ok: true, isRepo: true, files: [] };
    const body = JSON.parse(opts.body); events.push(body);
    if (body.action === 'process') {
      if (body.owner.conversationId === 'A') return new Promise(resolve => { late = resolve; });
      return { ok: true, available: true, enabled: true, generation: 'pb', processes: [] };
    }
    return { ok: true };
  } });
  const c = createRuntimeSecondary({ pane });
  const tick = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };
  const focus = id => { focusedId = id; c.focus(id); };
  const leave = () => { c.leave(); focusedId = 'classic'; surfaces.syncSecondaryScope(); };
  surfaces.registerSecondaryTool({ id: 'browser', views: ['runtime-browser'], label: '浏览器', icon: 'globe', open: () => c.openBrowser() });
  surfaces.registerSecondaryTool({ id: 'process', label: '开发进程', icon: 'terminal', open: () => c.openProcesses() });
  focus('A'); c.openBrowser(); await tick();
  ok('Browser A uses captured owner', events.some(e => e[0] === 'open' && e[1] === 'A'));
  ok('Browser chrome replaces loading placeholder', !document.querySelector('.rp-body').textContent.includes('正在读取 Browser') && document.querySelectorAll('#browserToolbar').length === 1);
  focus('B'); await tick();
  ok('B without Browser does not display A or implicitly open Browser', !document.querySelector('#browserAddress') && pane.surface() === 'work-tools' && !opened.has('B'));
  ok('focus switch preserves A Browser', opened.has('A') && !events.some(e => e[0] === 'close' && e[1] === 'A'));
  c.openBrowser(); await tick(); ok('Browser B is independent', opened.has('B'));
  focus('A'); await tick(); c.openBrowser(); await tick();
  ok('return A explicitly activates its own URL', document.querySelector('#browserAddress').value === 'http://localhost/A');
  focus('B'); c.openBrowser(); await tick();
  document.querySelector('#browserAddress').blur();
  for (const f of states) f({ scope: browserScope('A'), state: { url: 'http://localhost/LATE-A' } });
  ok('background A event cannot replace B', document.querySelector('#browserAddress').value === 'http://localhost/B');
  for (const f of states) f({ scope: { ...browserScope('B'), runtimeGeneration: 'old' }, state: { url: 'http://localhost/STALE' } });
  ok('stale browser generation ignored', !document.querySelector('#browserAddress').value.includes('STALE'));
  for (const f of states) f({ scope: browserScope('B'), state: { url: 'http://localhost/B-current' } });
  ok('current full Browser owner still accepts live events', document.querySelector('#browserAddress').value === 'http://localhost/B-current');
  document.querySelector('#browserClose').click(); await tick(); ok('close B leaves A alive', !opened.has('B') && opened.has('A'));
  focus('A'); c.openBrowser(); await tick(); c.openProcesses(); await tick();
  ok('Process status captures A', events.some(e => e.action === 'process' && e.owner.conversationId === 'A'));
  ok('Browser detaches native view when Process opens', events.some(e => e[0] === 'occluded' && e[1] === 'A' && e[2] === true));
  focus('B'); c.openProcesses(); await tick();
  late({ ok: true, enabled: true, generation: 'pa', processes: [{ id: 'same', command: 'A PRIVATE', revision: 1, state: 'ready' }] }); await tick();
  ok('late A Process cannot update B pane', !document.querySelector('.rp-body').textContent.includes('A PRIVATE'));
  ok('Process B only uses B owner', events.filter(e => e.action === 'process').at(-1).owner.conversationId === 'B');
  focus('D'); c.openProcesses(); await tick(); ok('dormant pane explicit empty state', document.querySelector('.rp-body').textContent.includes('恢复'));
  leave(); ok('leaving runtime retires prior Process pane through the shell scope', !document.querySelector('.process-panel') && states.size === 0 && pane.surface() === 'work-tools');
  focus('A'); await tick();
  const initialStatus = desktop.status; let statusReply;
  desktop.status = () => new Promise(resolve => { statusReply = resolve; });
  c.openBrowser(); await tick();
  const changes = surfaces.openSecondarySurface('changes', host => { host.textContent = 'Current Changes fixture'; });
  statusReply({ ok: true, opened: true, browserState: { url: 'http://localhost/LATE' } }); await tick();
  ok('late Browser status does not replace Changes', pane.surface() === 'changes' && changes.isVisible() && document.querySelector('#browserAddress').closest('[role="tabpanel"]').hidden);
  surfaces.closeSecondarySurface('runtime-browser');
  c.openBrowser(); await tick(); pane.close();
  statusReply({ ok: true, opened: true }); await tick();
  ok('late Browser status cannot reveal hidden pane', !pane.isOpen() && surfaces.secondarySurfaceInstance('runtime-browser').isVisible() === false);
  surfaces.closeSecondarySurface('runtime-browser');
  c.openBrowser(); await tick(); surfaces.closeSecondarySurface('runtime-browser');
  statusReply({ ok: true, opened: true, browserState: { url: 'http://localhost/CLOSED' } }); await tick();
  ok('late Browser status cannot resurrect explicitly closed tab', !document.querySelector('#browserAddress') && states.size === 0);
  desktop.status = initialStatus;
  c.openBrowserSplit(); await tick();
  const splitBrowser = document.querySelector('#browserViewport');
  ok('Browser split uses existing runtime owner and Changes', pane.surface() === 'browser-changes-split' && splitBrowser && document.querySelector('.workbench-pane-changes'));
  const opensBefore = events.filter(e => e[0] === 'open').length;
  document.querySelector('#browserSplit').click(); await tick();
  ok('runtime split exits without native recreation', pane.surface() === 'runtime-browser' && document.querySelector('#browserViewport') === splitBrowser && events.filter(e => e[0] === 'open').length === opensBefore);
  c.openBrowserSplit(); await tick(); focus('B'); await tick();
  ok('focus change retires old split without replaying Browser or Process actions', !document.querySelector('.workbench-split') && !document.querySelector('#browserViewport') && !document.querySelector('.process-panel'));
  c.openBrowserSplit(); await tick();
  for (const f of states) f({ scope: browserScope('A'), state: { url: 'http://localhost/LEAK-A' } });
  ok('late A state cannot contaminate focused B split', document.querySelector('#browserAddress').value === 'http://localhost/B');
  for (let i = 0; i < 20; i++) { document.querySelector('#browserSplit').click(); await tick(); c.openBrowserSplit(); await tick(); }
  ok('twenty runtime layout transitions keep single Browser subscription', states.size === 1 && document.querySelectorAll('#browserViewport').length === 1);
  focus('D'); c.openBrowserSplit(); await tick();
  ok('dormant session explicitly opens scoped split empty state without old Browser', pane.surface() === 'browser-changes-split' && !document.querySelector('#browserViewport') && document.querySelector('.workbench-pane-browser').textContent.includes('恢复'));
  leave(); ok('runtime leave retires split and all subscriptions', !document.querySelector('.workbench-split') && states.size === 0);
  // A preview routes to an existing owned tab, never to a fresh Browser page.
  const previewStatus = id => ({ ok: true, opened: true, activeTabId: 'tab-' + id,
    tabs: [{ id: 'tab-' + id }, { id: 'other-' + id }], browserState: { url: 'http://localhost/' + id } });
  desktop.status = async scope => previewStatus(scope.conversationId);
  desktop.selectTab = async (scope, tabId) => { events.push(['select-tab', scope.conversationId, tabId]); return { ok: true }; };
  desktop.control = async (scope, tabId, control) => { events.push(['control', scope.conversationId, tabId, control]); return { ok: true }; };
  focus('A'); await tick();
  const previewOpens = events.filter(e => e[0] === 'open').length;
  ok('preview expands exact existing tab', (await c.openBrowserPreview({ scope: browserScope('A'), tabId: 'tab-A' })).ok);
  await tick();
  ok('preview expansion neither creates nor replaces the page', events.filter(e => e[0] === 'open').length === previewOpens && document.querySelector('#browserAddress').value === 'http://localhost/A');
  ok('preview rejects another runtime generation', !(await c.openBrowserPreview({ scope: { ...browserScope('A'), runtimeGeneration: 'stale' }, tabId: 'tab-A' })).ok);
  ok('preview rejects an explicitly mismatched native session', !(await c.openBrowserPreview({ scope: { ...browserScope('A'), sessionId: 'other-session' }, tabId: 'tab-A' })).ok);
  ok('preview rejects unknown tab without opening it', !(await c.openBrowserPreview({ scope: browserScope('A'), tabId: 'missing' })).ok);
  ok('preview selects requested tab before scoped takeover', (await c.openBrowserPreview({ scope: browserScope('A'), tabId: 'other-A', takeControl: true })).ok
    && events.some(e => e[0] === 'select-tab' && e[1] === 'A' && e[2] === 'other-A')
    && events.some(e => e[0] === 'control' && e[1] === 'A' && e[2] === 'other-A' && e[3] === 'user'));
  let resolvePreview;
  desktop.status = () => new Promise(resolve => { resolvePreview = resolve; });
  const latePreview = c.openBrowserPreview({ scope: browserScope('A'), tabId: 'tab-A', takeControl: true });
  await tick(); focus('B');
  const lateEvents = events.length;
  resolvePreview(previewStatus('A'));
  ok('late preview expansion cannot select or take over B', !(await latePreview).ok && events.length === lateEvents);
  desktop.status = async scope => previewStatus(scope.conversationId);

  // Agent reveals target an existing tab. Once a person chooses a tab or tool,
  // subsequent reveals must leave that choice alone.
  const { showRuntimeConversation, showChat } = await import('../public/ui/workspace-surface.js');
  showRuntimeConversation();
  const tabUpdates = new Set(), activeTabs = new Map([['A', 'human'], ['B', 'human']]);
  const browserTabs = ['human', 'agent-1', 'agent-2', 'agent-3'].map(id => ({ id, title: id, url: 'http://localhost/' + id }));
  const tabStatus = scope => ({ ok: true, opened: true, activeTabId: activeTabs.get(scope.conversationId), tabs: browserTabs,
    browserState: { url: 'http://localhost/' + activeTabs.get(scope.conversationId) } });
  desktop.onTabs = cb => { tabUpdates.add(cb); return () => tabUpdates.delete(cb); };
  desktop.onProfiles = () => () => {};
  desktop.profile = async () => ({ ok: true, value: { available: false, profiles: [] } });
  desktop.status = async scope => tabStatus(scope);
  desktop.selectTab = async (scope, tabId) => {
    events.push(['select-tab', scope.conversationId, tabId]); activeTabs.set(scope.conversationId, tabId);
    for (const cb of tabUpdates) cb({ scope, state: tabStatus(scope) });
    for (const cb of states) cb({ scope, state: tabStatus(scope).browserState });
    return { ok: true };
  };
  desktop.control = async (scope, tabId, control) => {
    events.push(['control', scope.conversationId, tabId, control]);
    for (const cb of tabUpdates) cb({ scope, state: { ...tabStatus(scope),
      tabs: browserTabs.map(tab => ({ ...tab, control: tab.id === tabId ? control : 'agent' })) } });
    return { ok: true };
  };
  desktop.createTab = async () => { events.push(['create-tab']); return { ok: false }; };
  let preferenceCalls = 0;
  const autoPreferences = async () => { preferenceCalls++; return { autoShowAgent: true }; };
  desktop.preferences = autoPreferences;
  const emitOpen = (id = 'A', tabId = 'agent-1', scope = browserScope(id)) => Promise.all([...agentOpens].map(cb => cb({ scope, tabId })));
  const clearPane = () => { for (const tab of surfaces.secondaryTabs()) surfaces.closeSecondarySurface(tab.id); pane.close(); };
  clearPane(); focus('A'); await tick(); clearPane();
  const revealStart = events.length;
  await emitOpen(); await tick();
  ok('Agent auto-show selects the exact revealed tab rather than the old human tab', activeTabs.get('A') === 'agent-1'
    && document.querySelector('#browserAddress')?.value === 'http://localhost/agent-1');
  ok('Agent auto-show reuses the workbench without creating or taking over a page', !events.slice(revealStart).some(e => ['create-tab', 'control', 'open'].includes(e[0])));
  for (const cb of tabUpdates) {
    cb({ scope: browserScope('B'), state: { ...tabStatus(browserScope('B')), tabs: browserTabs.map(tab => ({ ...tab, control: 'user' })) } });
    cb({ scope: browserScope('A'), state: { ...tabStatus(browserScope('A')), tabs: browserTabs.map(tab => ({ ...tab, control: tab.id === 'human' ? 'user' : 'agent' })) } });
  }
  await emitOpen('A', 'agent-2'); await tick();
  ok('consecutive Agent reveals follow without confusing background user-controlled tabs or foreign state for a user choice', activeTabs.get('A') === 'agent-2');
  for (const cb of tabUpdates) cb({ scope: browserScope('A'), state: { ...tabStatus(browserScope('A')),
    tabs: browserTabs.map(tab => ({ ...tab, control: tab.id === 'agent-2' ? 'user' : 'agent' })) } });
  await emitOpen('A', 'agent-3'); await tick();
  ok('native page user control stops automatic following without a toolbar click', activeTabs.get('A') === 'agent-2');
  document.querySelector('#runtime-browser-tab-human').click(); await tick();
  await emitOpen('A', 'agent-3'); await tick();
  ok('user tab selection ends automatic following', activeTabs.get('A') === 'human' && pane.surface() === 'runtime-browser');
  ok('explicit preview expansion still selects and takes over its exact target after user selection',
    (await c.openBrowserPreview({ scope: browserScope('A'), tabId: 'agent-3', takeControl: true })).ok
    && activeTabs.get('A') === 'agent-3' && events.at(-1)?.[0] !== 'create-tab'
    && events.some(e => e[0] === 'control' && e[1] === 'A' && e[2] === 'agent-3' && e[3] === 'user'));
  pane.close(); const hiddenEvents = events.length;
  await emitOpen(); await tick();
  ok('Agent reveal cannot reopen a workbench the user hid', !pane.isOpen() && events.length === hiddenEvents);
  clearPane(); c.openBrowser(); await tick();
  await desktop.selectTab(browserScope('A'), 'human');
  await emitOpen('A', 'agent-2'); await tick();
  ok('a manually opened workbench keeps the selected tab', activeTabs.get('A') === 'human');
  clearPane();
  surfaces.openSecondarySurface('changes', host => { host.textContent = 'Human Changes'; });
  const changesEvents = events.length;
  await emitOpen(); await tick();
  ok('Agent auto-show does not replace another visible workbench tool', pane.surface() === 'changes' && events.length === changesEvents);
  clearPane();
  desktop.preferences = async () => ({ autoShowAgent: false });
  await emitOpen(); await tick();
  ok('disabled Agent auto-show never opens or selects a tab', !pane.isOpen() && activeTabs.get('A') === 'human');
  desktop.preferences = autoPreferences;
  const invalidCalls = preferenceCalls, invalidEvents = events.length;
  await emitOpen('B');
  await emitOpen('A', 'agent-1', { ...browserScope('A'), runtimeGeneration: 'stale' });
  await emitOpen('A', 'agent-1', { ...browserScope('A'), sessionId: 'different' });
  await emitOpen('A', null);
  await tick();
  ok('foreign, stale, mismatched-session and missing-tab reveals are rejected before preferences', preferenceCalls === invalidCalls && events.length === invalidEvents && !pane.isOpen());
  await emitOpen('A', 'missing'); await tick();
  ok('unknown revealed tab cannot open or substitute another page', !pane.isOpen() && activeTabs.get('A') === 'human');
  let resolvePreferences;
  desktop.preferences = () => new Promise(resolve => { resolvePreferences = resolve; });
  const lateReveal = emitOpen(); await tick();
  focus('B'); focus('A'); await tick(); clearPane();
  const abaEvents = events.length;
  resolvePreferences({ autoShowAgent: true }); await lateReveal; await tick();
  ok('late preferences from an earlier A focus cannot reopen after A to B to A', !pane.isOpen() && events.length === abaEvents);
  pane.open('work-tools');
  const pendingHide = emitOpen(); await tick();
  pane.close(); const hideEvents = events.length;
  resolvePreferences({ autoShowAgent: true }); await pendingHide; await tick();
  ok('hiding the empty workbench while preferences waits cancels automatic presentation', !pane.isOpen() && events.length === hideEvents);
  const pendingTool = emitOpen(); await tick();
  surfaces.openSecondarySurface('changes', host => { host.textContent = 'Human Changes'; }); clearPane();
  const toolEvents = events.length;
  resolvePreferences({ autoShowAgent: true }); await pendingTool; await tick();
  ok('a tool opened then closed while preferences waits cannot be replaced by a late reveal', !pane.isOpen() && events.length === toolEvents);
  const pendingView = emitOpen(); await tick();
  showChat(); showRuntimeConversation(); const viewEvents = events.length;
  resolvePreferences({ autoShowAgent: true }); await pendingView; await tick();
  ok('leaving and returning to Runtime invalidates its pending automatic reveal', !pane.isOpen() && events.length === viewEvents);
  const pendingGeneration = emitOpen(); await tick();
  const { seedRuntimeSnapshot } = await import('../public/runtime-state.js');
  const replaceGeneration = generation => seedRuntimeSnapshot({ backendInstance: 'b', items: [{ conversationId: 'A', workspace: { branch: 'A' },
    owner: { ...owner('A'), runtimeGeneration: generation }, lifecycle: 'ready', activity: 'idle' }] });
  replaceGeneration('next'); replaceGeneration('g'); const generationEvents = events.length;
  resolvePreferences({ autoShowAgent: true }); await pendingGeneration; await tick();
  ok('owner generation changes invalidate pending preferences even after the original owner returns', !pane.isOpen() && events.length === generationEvents);
  const pendingChoice = emitOpen(); await tick();
  c.openBrowser(); await tick();
  await desktop.selectTab(browserScope('A'), 'human');
  const choiceEvents = events.length;
  resolvePreferences({ autoShowAgent: true }); await pendingChoice; await tick();
  ok('manual workbench choice while preferences waits cancels automatic presentation', activeTabs.get('A') === 'human' && events.length === choiceEvents);
  clearPane(); desktop.preferences = autoPreferences;
  let resolveRevealStatus;
  desktop.status = () => new Promise(resolve => { resolveRevealStatus = resolve; });
  const oldReveal = emitOpen('A', 'agent-1'); await tick();
  desktop.status = async scope => tabStatus(scope);
  await emitOpen('A', 'agent-2'); await tick();
  const newerEvents = events.length;
  resolveRevealStatus(tabStatus(browserScope('A'))); await oldReveal; await tick();
  ok('a late older reveal status cannot replace the newer automatic target', activeTabs.get('A') === 'agent-2' && events.length === newerEvents);
  clearPane(); showChat();
  const chatEvents = events.length;
  await emitOpen(); await tick();
  ok('Agent reveal outside the visible Runtime never selects or opens a page', !pane.isOpen() && events.length === chatEvents);
  c.dispose(); for (const tab of surfaces.secondaryTabs()) surfaces.closeSecondarySurface(tab.id); pane.close(); dom.window.close();
  console.log(`Runtime secondary: ${checks}/${checks}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
