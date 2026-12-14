// Regression test for Bug 11: Right pane ordinary panel auto-restore and scroll retention
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

// Exercise the real startup order with a registered Runtime and no Classic project.
async function checkRuntimeRestore(html, ok) {
  const code = bundle(path.resolve(__dirname, '../public/app.js')).code;
  const project = { path: 'C:\\fixture\\example', name: 'example', skillsProjectId: '12345678abcdef00' };
  const id = 'fdb2a6e7-e18d-4cb7-a0d5-90b6771199d4';
  const workspace = { projectId: 'p', repoId: 'repo', workspaceId: 'project-ws', workspaceEpoch: 'epoch', cwd: project.path };
  const owner = { backendInstance: 'backend', projectId: 'p', repoId: 'repo', workspaceId: 'project-ws', workspaceEpoch: 'epoch',
    conversationId: id, runtimeId: 'rt', runtimeGeneration: 'one', sessionId: '90243267-5c96-494b-805d-837647a745b1' };
  const item = { kind: 'project', conversationId: id, owner, nativeSessionId: owner.sessionId, workspace,
    lifecycle: 'ready', activity: 'idle', revision: 1, hasHistory: true };
  const key = 'pi-gui:secondary-tabs:v1';
  const scope = JSON.stringify([id, workspace.workspaceId, owner.sessionId]);
  const checkpoint = (view, target = scope) => JSON.stringify([[target, { tabs: [{ id: 'tab', view }], active: 'tab' }]]);
  const launch = async (tabs, paneState = '') => {
    const { window: w } = new JSDOM(html, { url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true });
    const requests = [];
    w.localStorage.setItem('pi-gui.selected-conversation.v1', id);
    w.sessionStorage.setItem(key, tabs);
    w.sessionStorage.setItem('pi-gui:secondary-pane-state:v2', paneState);
    w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    w.ResizeObserver = class { observe() {} disconnect() {} };
    w.HTMLElement.prototype.scrollIntoView = () => {};
    w.EventSource = class { close() {} };
    w.fetch = async (url, options = {}) => {
      requests.push(url);
      const json = data => ({ ok: true, status: 200, json: async () => ({ ok: true, ...data }) });
      if (url === '/api/status') return json({ cwd: '', hasProject: false, state: 'no-project', bridgeState: 'no-project' });
      if (url === '/api/projects') return json({ items: [project] });
      if (url === '/api/runtime-sessions' && !options.body) return json({ backendInstance: 'backend', items: [item] });
      if (url.startsWith('/api/git/status')) return json({ isRepo: true, projectRoot: project.path,
        files: Array.from({ length: 50 }, (_, i) => ({ path: `file${i}.js`, status: 'M', working: 'M' })) });
      if (url.startsWith('/api/skills')) return json({ skills: [], context: { project: project.skillsProjectId } });
      return json({ data: { messages: [] }, sessions: [], providers: [], counts: {}, plans: [], agents: [] });
    };
    w.eval(code);
    await new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve)));
    return { w, requests, find: selector => w.document.querySelector(selector) };
  };

  const state = JSON.stringify([[scope, { changes: { lastChangesListScroll: 600 } }]]);
  const { w, find, requests } = await launch(checkpoint('changes'), state);
  let closed;
  try {
    ok('startup selects the saved Runtime', find('#workspace').dataset.workspaceView === 'runtime');
    ok('startup reopens Changes for the recovered Runtime and restores scroll',
      !find('#rightPane').hidden && find('.chg-list')?.scrollTop === 600);
    const replacement = { ...owner, runtimeGeneration: 'two', runtimeId: 'next' };
    for (const [index, lifecycle] of ['starting', 'ready'].entries()) {
      w.observeRuntimeFrame({ type: 'runtime_state', owner: replacement, item: { ...item, owner: replacement, lifecycle, revision: index + 2 } });
    }
    await new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve)));
    ok('owner replacement in the same session rebuilds the mounted view', find('.chg-list')?.scrollTop === 600);
    find('#workPanelClose').click();
    closed = w.sessionStorage.getItem(key);
    find('#navSkills').click();
    await new Promise(resolve => w.requestAnimationFrame(resolve));
    ok('Skills navigation sends the registered Skills id', requests.includes('/api/skills?project=' + project.skillsProjectId));
  } finally { w.close(); }

  for (const [reason, tabs] of [['user closed', closed], ['other session', checkpoint('changes', 'another')],
    ['terminal', checkpoint('terminal')], ['browser', checkpoint('browser')]]) {
    const reload = await launch(tabs);
    try {
      ok('startup keeps panel hidden for ' + reason, reload.find('#rightPane').hidden && !reload.find('.chg-list'));
    } finally { reload.w.close(); }
  }
}

(async () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const dom = new JSDOM(indexHtml, { url: 'http://127.0.0.1/' });

  global.window = dom.window;
  global.document = dom.window.document;
  global.sessionStorage = dom.window.sessionStorage;
  global.localStorage = dom.window.localStorage;
  global.CustomEvent = dom.window.CustomEvent;
  global.MutationObserver = dom.window.MutationObserver;
  global.requestAnimationFrame = fn => setTimeout(fn, 0);
  global.cancelAnimationFrame = id => clearTimeout(id);

  const { initRightPane } = await import('../public/right-pane.js');
  const {
    configureSecondaryPane,
    openSecondarySurface,
    readPaneState,
    writePaneState,
    clearPaneState,
    readRestoredSurface,
    writeRestoredSurface,
    clearRestoredSurface,
  } = await import('../public/ui/secondary-surface.js');
  await import('../public/git.js');

  let checks = 0;
  const ok = (name, cond) => {
    assert.ok(cond, name);
    checks++;
    console.log('  ok  ' + name);
  };

  const pane = initRightPane();
  const { S } = await import('../public/state.js');
  let sessionId = 'A';
  configureSecondaryPane(pane, { getScope: () => JSON.stringify([S.workspaceGeneration, sessionId]) });

  // 1. Ordinary panel tracking in sessionStorage
  openSecondarySurface('changes', (host) => {
    const list = document.createElement('div');
    list.className = 'chg-list';
    host.append(list);
  }, { label: '文件变更' });

  ok('changes surface is recorded for restore', readRestoredSurface() === 'changes');
  ok('pane is open', pane.isOpen());

  // Save changes scroll position in pane state
  writePaneState('changes', {
    lastChangesListScroll: 350,
    diffViewState: [['file-a.js', { open: true, scrollLeft: 40 }]],
  });

  // Verify pane state survives in sessionStorage
  const storedChangesState = readPaneState('changes');
  ok('changes state has saved scroll', storedChangesState?.lastChangesListScroll === 350);
  ok('changes state has diff view state', storedChangesState?.diffViewState?.[0]?.[0] === 'file-a.js');

  // 2. Browser surface is NEVER recorded or restored (Safety Rule)
  openSecondarySurface('browser', host => { host.textContent = 'Browser descriptor fixture; no native open'; });
  ok('browser surface is NOT recorded in restored surface', readRestoredSurface() === null);

  // Directly attempting writeRestoredSurface('browser') is safely blocked
  writeRestoredSurface('browser');
  ok('writeRestoredSurface rejects browser', readRestoredSurface() === null);

  // 3. Specs panel tracking
  openSecondarySurface('specs', (host) => {
    const list = document.createElement('div');
    list.className = 'specs-tree-list';
    host.append(list);
  }, { label: 'Specs 项目文档' });

  ok('specs surface is recorded for restore', readRestoredSurface() === 'specs');

  // Save specs scroll and selection state
  writePaneState('specs', {
    workspaceId: 'ws-1',
    workspaceGeneration: 1,
    selectedPath: 'docs/arch.md',
    expanded: ['docs'],
    treeScroll: 120,
    docScroll: 480,
  });

  const storedSpecsState = readPaneState('specs');
  ok('specs state has treeScroll and docScroll', storedSpecsState?.treeScroll === 120 && storedSpecsState?.docScroll === 480);
  ok('specs state has selectedPath', storedSpecsState?.selectedPath === 'docs/arch.md');

  // 4. Manual close clears restored surface
  pane.close();
  ok('closing pane clears restored surface', readRestoredSurface() === null);

  // 5. Session switch clears session-specific changes scroll and diff
  writePaneState('changes', {
    lastChangesListScroll: 200,
    diffViewState: [['test.js', { open: true }]],
  });
  ok('pre-switch changes state exists', readPaneState('changes') !== null);

  // Dispatch session switch event (production event, no manual clearPaneState call)
  sessionId = 'B';
  document.dispatchEvent(new dom.window.CustomEvent('pi-gui:session-switch'));
  ok('session switch automatically clears changes pane state', readPaneState('changes') === null);

  // 6. Workspace switch clears all pane state and restored surface automatically
  writeRestoredSurface('changes');
  writePaneState('specs', { treeScroll: 100 });
  // Dispatch workspace generation event (production event, no manual clearPaneState call)
  S.workspaceGeneration++;
  document.dispatchEvent(new dom.window.CustomEvent('pi-gui:workspace-generation'));
  ok('workspace generation automatically clears restored surface', readRestoredSurface() === null);
  ok('workspace generation automatically clears specs pane state', readPaneState('specs') === null);

  dom.window.close();
  await checkRuntimeRestore(indexHtml, ok);
  console.log(`Panel restore UI: ${checks}/${checks} passed`);
})();
