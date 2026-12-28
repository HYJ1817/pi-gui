// Regression test for Bug 11: Right pane ordinary panel auto-restore and scroll retention
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

// Exercise the real startup order with a registered Runtime and no Classic project.
async function checkRuntimeRestore(html, ok) {
  const code = bundle(path.resolve(__dirname, '../public/app.js')).code;
  const project = { path: 'C:\\fixture\\example', name: 'example', skillsProjectId: '12345678abcdef00', worktreeProjectId: 'p' };
  const worktree = { path: 'C:\\fixture\\4a11669b-8f05-45c1-b712-69fc81bfb7f6', name: 'worktree', skillsProjectId: '12345678abcdef01', worktreeProjectId: 'other' };
  const id = 'fdb2a6e7-e18d-4cb7-a0d5-90b6771199d4';
  const workspace = { projectId: 'p', repoId: 'repo', workspaceId: 'project-ws', workspaceEpoch: 'epoch', cwd: project.path };
  const owner = { backendInstance: 'backend', projectId: 'p', repoId: 'repo', workspaceId: 'project-ws', workspaceEpoch: 'epoch',
    conversationId: id, runtimeId: 'rt', runtimeGeneration: 'one', sessionId: '90243267-5c96-494b-805d-837647a745b1' };
  const item = { kind: 'project', conversationId: id, owner, nativeSessionId: owner.sessionId, workspace,
    lifecycle: 'ready', activity: 'idle', revision: 1, hasHistory: true, eventSequence: 0,
    execution: { startSequence: 0, branchEpoch: 0, observedAt: 1 } };
  const worktreeOwner = { ...owner, conversationId: '98e79ae3-cdac-4a4d-b388-93fe1faa6dc0', workspaceId: 'worktree-ws',
    runtimeId: 'worktree-rt', sessionId: 'a4657d77-8d1f-47a6-9110-be96833fae77' };
  const worktreeItem = { ...item, kind: 'worktree', conversationId: worktreeOwner.conversationId, owner: worktreeOwner,
    nativeSessionId: worktreeOwner.sessionId, workspace: { ...workspace, cwd: worktree.path, branch: 'fix/search', workspaceId: worktreeOwner.workspaceId } };
  const key = 'pi-gui:secondary-tabs:v1';
  const scope = JSON.stringify([id, workspace.workspaceId, owner.sessionId]);
  const checkpoint = (view, target = scope) => JSON.stringify([[target, { tabs: [{ id: 'tab', view }], active: 'tab' }]]);
  const draft = { ...item, conversationId: '5888ef24-89a2-42cc-9741-6f742514c8c6', owner: null,
    nativeSessionId: null, provisional: true, projectDraft: true, lifecycle: 'dormant', error: null, hasHistory: false };
  const sameOwner = (a, b) => a && b && Object.keys(a).length === Object.keys(b).length
    && Object.keys(b).every(key => Object.hasOwn(a, key) && a[key] === b[key]);
  const launch = async (tabs, paneState = '', projects = [project], recovery = 'current', concurrentPanel = false, holdRead = 0) => {
    const registered = [item, worktreeItem], gate = Promise.withResolvers(), calls = [];
    const retryGate = Promise.withResolvers(), startupGate = Promise.withResolvers();
    const lateStartup = recovery.startsWith('late-');
    const dormant = { ...item, conversationId: draft.conversationId, owner: null, error: null, lifecycle: 'dormant',
      nativeSessionId: 'fcc36e59-e410-4d48-b1e0-02c349ada7c1' };
    if (lateStartup) registered.push(dormant);
    const { window: w } = new JSDOM(html, { url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true });
    const requests = [], restarts = [], writes = [], eventReads = [], historyReads = [], probes = [];
    if (!lateStartup) w.localStorage.setItem('pi-gui.selected-conversation.v1', id);
    w.sessionStorage.setItem(key, tabs);
    w.sessionStorage.setItem('pi-gui:secondary-pane-state:v2', paneState);
    w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    w.ResizeObserver = class { observe() {} disconnect() {} };
    w.HTMLElement.prototype.scrollIntoView = () => {};
    let opened = false, earlyRegistryReads = 0, registryReads = 0;
    w.EventSource = class {
      constructor() {
        w.fixtureEvents = this;
        this.open = () => { opened = true; this.onopen?.(); };
        if (holdRead !== 'before-open') setTimeout(this.open, 0);
      }
      close() {}
    };
    w.fetch = async (url, options = {}) => {
      requests.push(url);
      const json = data => ({ ok: true, status: 200, json: async () => ({ ok: true, ...data }) });
      if (lateStartup && url === '/api/status') return json({ cwd: project.path, hasProject: true, bridgeState: 'ready',
        bridgeInstance: 'classic', bridgeRun: 1, bridgeRevision: 1 });
      if (lateStartup && url.startsWith('/api/sessions?project=')) {
        if (recovery === 'late-list') await startupGate.promise;
        return json({ sessions: [{ id: dormant.nativeSessionId, title: 'Older conversation' }] });
      }
      if (url === '/api/status') return json({ cwd: '', hasProject: false, state: 'no-project', bridgeState: 'no-project' });
      if (url === '/api/projects') return json({ items: projects });
      if (url === '/api/runtime-sessions') {
        if (!options.body && !opened) earlyRegistryReads++;
        if (!options.body && ++registryReads === 1 && concurrentPanel) {
          // Hold recovery until a competing panel read has had time to seed.
          w.openRuntimeSessions(project, null, { selectedId: worktreeOwner.conversationId });
          await new Promise(resolve => setImmediate(resolve));
        }
        if (!options.body) {
          const items = structuredClone(registered);
          calls.push({ action: 'GET' });
          if (registryReads === holdRead) await gate.promise;
          if (registryReads === 3 && holdRead === 2) await retryGate.promise;
          return json({ backendInstance: 'backend', items });
        }
        const body = JSON.parse(options.body);
        calls.push(body);
        if (lateStartup && body.action === 'open-session') {
          if (recovery === 'late-registration') await startupGate.promise;
          return json({ backendInstance: 'backend', conversationId: dormant.conversationId, item: dormant, owner: null });
        }
        if (body.action === 'open-session' && body.args.readOnly && body.args.reuseDraft) {
          registered.push(draft);
          return json({ backendInstance: 'backend', conversationId: draft.conversationId, item: draft, owner: null });
        }
        if (body.action === 'restart-impact') {
          probes.push(body.owner);
          return json({ version: 'a'.repeat(64), impact: { turn: false, compaction: false, approvals: 0,
            processes: probes.length === 1 ? 1 : 0, writes: false, children: 0, deliveries: 0, unknown: false } });
        }
        if (body.action === 'events' || body.action === 'execution-history') {
          const target = registered.find(row => sameOwner(body.owner, row.owner));
          if (!target) return json({ ok: false, code: 'stale_runtime' });
          if (body.action === 'events') {
            eventReads.push(body);
            const receiptOwner = target === item && ['foreign', 'missing'].includes(recovery)
              ? recovery === 'foreign' ? worktreeOwner : undefined
              : target.owner;
            return json({ owner: receiptOwner, item: target, cursor: target.eventSequence,
              bytes: 0, historyRequired: false, events: [], approvals: [] });
          }
          historyReads.push(body.owner);
          const { conversationId, projectId, workspaceId, workspaceEpoch, sessionId } = target.owner;
          return json({ owner: target.owner, sessionId, cursor: target.eventSequence,
            branchEpoch: target.execution.branchEpoch, messages: [], execution: { timeline: [] },
            locator: { conversationId, projectId, workspaceId, workspaceEpoch, nativeSessionId: sessionId } });
        }
        if (body.action === 'restart') restarts.push(body.owner);
      }
      if (url.startsWith('/api/git/status')) return json({ isRepo: true, projectRoot: project.path,
        files: Array.from({ length: 50 }, (_, i) => ({ path: `file${i}.js`, status: 'M', working: 'M' })) });
      if (url.startsWith('/api/skills')) {
        if (options.method === 'PUT') {
          writes.push({ url, body: JSON.parse(options.body) });
          return json({ changed: true, restartRequired: false, warnings: [] });
        }
        const target = new URL(url, w.location.href).searchParams.get('project');
        const selected = projects.find(entry => entry.skillsProjectId === target);
        return json({ context: { project: target || 'none', live: false }, hasProject: Boolean(selected),
          projects: projects.map(entry => ({ id: entry.skillsProjectId, name: entry.name, path: entry.path, active: false })),
          skills: selected ? [{ id: 'aaaaaaaaaaaaa001', scope: 'project', name: 'lint', state: 'enabled', toggleable: true,
            disablePattern: '-skills/lint/SKILL.md', settingsPath: selected.path + '\\.pi\\settings.json' }] : [] });
      }
      return json({ data: { messages: [] }, sessions: [], providers: [], counts: {}, plans: [], agents: [] });
    };
    w.eval(code);
    await new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve)));
    return { w, requests, restarts, writes, probes, eventReads, historyReads, earlyRegistryReads, registryReads,
      registered, gate, retryGate, startupGate, calls, find: selector => w.document.querySelector(selector) };
  };

  const state = JSON.stringify([[scope, { changes: { lastChangesListScroll: 600 } }]]);
  const { w, find, requests, eventReads, historyReads, earlyRegistryReads } = await launch(checkpoint('changes'), state);
  let closed;
  try {
    ok('loadStatus does not race the EventSource recovery registry read', earlyRegistryReads === 0);
    ok('startup selects the saved Runtime', find('#workspace').dataset.workspaceView === 'runtime'
      && w.gitConversationScope() === id);
    ok('startup recovered the registered owner and its history before restoring the panel',
      eventReads.some(read => sameOwner(read.owner, owner) && read.cursor === item.eventSequence)
      && historyReads.some(read => sameOwner(read, owner)));
    ok('startup reopens Changes for the recovered Runtime and restores scroll',
      !find('#rightPane').hidden && find('.chg-list')?.scrollTop === 600);
    const initial = w.secondarySurfaceInstance('changes');
    const replacement = { ...owner, runtimeGeneration: 'two', runtimeId: 'next' };
    for (const [index, lifecycle] of ['starting', 'ready'].entries()) {
      w.observeRuntimeFrame({ type: 'runtime_state', owner: replacement, item: { ...item, owner: replacement, lifecycle, revision: index + 2 } });
    }
    await new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve)));
    ok('owner replacement in the same session rebuilds the mounted view', find('.chg-list')?.scrollTop === 600);
    const current = w.secondarySurfaceInstance('changes');
    ok('the old instance is retired before the replacement is used', initial.disposed && current !== initial && current.isCurrent());
    w.observeRuntimeFrame({ type: 'runtime_closed', backendInstance: owner.backendInstance, owner: replacement,
      conversationId: id, item: { ...item, lifecycle: 'dormant', owner: null, revision: 4 } });
    const next = { ...owner, runtimeGeneration: 'three', runtimeId: 'third' };
    const starting = { ...next, sessionId: null };
    w.observeRuntimeFrame({ type: 'runtime_state', owner: starting, item: { ...item, lifecycle: 'starting', owner: starting, revision: 5 } });
    w.observeRuntimeFrame({ type: 'runtime_state', owner: next, item: { ...item, owner: next, revision: 6 } });
    await new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve)));
    ok('close, starting without a bound session, then ready restore the same native session', current.disposed
      && w.secondarySurfaceInstance('changes')?.isCurrent() && find('.chg-list')?.scrollTop === 600);
    find('#workPanelClose').click();
    closed = w.sessionStorage.getItem(key);
    find('#navSkills').click();
    await new Promise(resolve => w.requestAnimationFrame(resolve));
    ok('Skills navigation sends the registered Skills id', requests.includes('/api/skills?project=' + project.skillsProjectId));
  } finally { w.close(); }

  const concurrent = await launch(checkpoint('changes'), state, [project], 'current', true);
  try {
    ok('opening isolated sessions during startup does not supersede the recovery GET',
      concurrent.registryReads === 1 && concurrent.eventReads.length === 2 && concurrent.historyReads.length === 2
      && concurrent.w.gitConversationScope() === id && !concurrent.find('#runtime-reconnection')
      && !concurrent.find('#rightPane').hidden && concurrent.find('.chg-list')?.scrollTop === 600);
    ok('the open dialog renders the recovered list and preserves its own preselection',
      concurrent.find('#modalCard .runtime-list [aria-pressed="true"]')?.dataset.conversationId === worktreeOwner.conversationId);
  } finally { concurrent.w.close(); }

  const settle = () => new Promise(resolve => setImmediate(resolve));
  for (const disconnected of [false, true]) {
    const early = await launch(checkpoint('changes'), state, [project], 'current', false, 'before-open');
    try {
      const { w, find, calls } = early;
      if (disconnected) w.fixtureEvents.onerror();
      find('.pj-header-action[aria-label^="在「"]').click();
      await settle();
      ok('the sidebar waits for SSE before registration, disconnected=' + disconnected, calls.length === 0);
      w.fixtureEvents.open();
      await settle();
      ok('a pre-open draft intent survives the verified snapshot once, disconnected=' + disconnected,
        calls.filter(call => call.action === 'open-session').length === 1 && w.gitConversationScope() === draft.conversationId);
    } finally { early.w.close(); }
  }

  const sidebar = await launch(checkpoint('changes'), state, [project], 'current', false, 1);
  try {
    const { w, find, calls, gate, eventReads, historyReads } = sidebar;
    find('.pj-header-action[aria-label^="在「"]').click();
    await settle();
    const earlyGets = calls.filter(call => call.action === 'GET').length;
    gate.resolve();
    await settle();
    ok('a sidebar draft cannot supersede the first registry GET or prevent startup recovery',
      earlyGets === 1 && eventReads.length === 2 && historyReads.length === 2
      && w.getRuntimeTransport().online && !find('#runtime-reconnection'));
    ok('startup keeps the requested draft instead of the saved conversation',
      calls.filter(call => call.action === 'open-session').length === 1 && w.gitConversationScope() === draft.conversationId);
  } finally { sidebar.gate.resolve(); sidebar.w.close(); }

  const retry = await launch(checkpoint('changes'), state, [project], 'current', false, 2);
  try {
    const { w, registered, calls, find } = retry;
    const source = w.fixtureEvents;
    const button = () => find('#runtime-reconnection button');
    source.onerror();
    source.onopen();
    w.seedRuntimeSnapshot({ backendInstance: 'backend', items: [draft] });
    const submission = w.beginRuntimeSubmission(draft.conversationId);
    find('.pj-header-action[aria-label^="在「"]').click();
    const next = { ...owner, runtimeGeneration: 'two', runtimeId: 'two' };
    registered[0] = { ...item, revision: 3, owner: next };
    for (const row of [{ ...item, lifecycle: 'starting', revision: 2, owner: { ...next, sessionId: null } }, registered[0]]) {
      source.onmessage({ data: JSON.stringify({ type: 'runtime_state', owner: row.owner, item: row }) });
    }
    await new Promise(resolve => setTimeout(resolve, 420));
    button().click();
    await settle();
    ok('cancelled recovery with a pending lifecycle refresh offers a recheck', w.getRuntimeTransport().failed && button());
    calls.length = 0;
    button().click();
    retry.retryGate.resolve();
    await settle();
    submission.release();
    retry.gate.resolve();
    await settle();
    ok('manual recheck verifies the new owner and flushes the deferred list',
      w.getRuntimeTransport().online && w.getRuntimeTransport().readOnly && !button()
      && calls.filter(call => call.action === 'GET').length === 2
      && calls.some(call => call.action === 'events' && sameOwner(call.owner, next)));
    ok('manual recheck and its trailing read never focus, blur or mutate',
      w.gitConversationScope() === id && calls.every(call => ['GET', 'events', 'execution-history', 'read'].includes(call.action)));
    await w.focusRuntimeById(worktreeOwner.conversationId);
    await w.focusRuntimeById(id);
    await settle();
    ok('deliberate selection after recheck still focuses the verified owner',
      calls.some(call => call.action === 'focus' && sameOwner(call.owner, next)));
  } finally { retry.gate.resolve(); retry.retryGate.resolve(); retry.w.close(); }

  const navigation = await launch(checkpoint('changes'), state, [project], 'current', false, 2);
  try {
    const { w, calls, find, retryGate } = navigation;
    const source = w.fixtureEvents;
    source.onerror(); source.onopen();
    await new Promise(resolve => setTimeout(resolve, 420));
    find('#runtime-reconnection button').click();
    await settle();
    calls.length = 0;
    find('.pj-header-action[aria-label^="在「"]').click();
    await settle();
    ok('failed recovery explains why New Chat cannot register yet',
      w.document.body.textContent.includes('请先重新核对会话') && !calls.some(call => call.action === 'open-session'));
    find('#runtime-reconnection button').click();
    await w.focusRuntimeById(worktreeOwner.conversationId);
    ok('explicit navigation waits for recheck before focusing', !calls.some(call => call.action === 'focus'));
    retryGate.resolve();
    await settle();
    w.refreshRuntimeViews();
    await settle();
    const focused = calls.filter(call => call.action === 'focus');
    ok('a selection made during recheck focuses the final verified owner once',
      w.gitConversationScope() === worktreeOwner.conversationId && focused.length === 1 && sameOwner(focused[0].owner, worktreeOwner));
  } finally { navigation.gate.resolve(); navigation.retryGate.resolve(); navigation.w.close(); }

  for (const mode of ['late-list', 'late-registration']) {
    const startup = await launch('', '', [project], mode, false, 2);
    try {
      const { w, requests, calls, find, retryGate, startupGate } = startup;
      const source = w.fixtureEvents;
      ok('initial project restoration reached ' + mode, requests.some(url => url.startsWith('/api/sessions?project='))
        && calls.filter(call => call.action === 'open-session').length === Number(mode === 'late-registration'));
      source.onerror(); source.onopen();
      await new Promise(resolve => setTimeout(resolve, 420));
      find('#runtime-reconnection button').click();
      await settle();
      find('#runtime-reconnection button').click();
      retryGate.resolve();
      await settle();
      calls.length = 0;
      startupGate.resolve();
      await settle();
      ok('old startup cannot select, register or resume after manual verification: ' + mode,
        w.getRuntimeTransport().online && w.getRuntimeTransport().readOnly && !w.gitConversationScope()
        && !calls.some(call => ['open-session', 'focus', 'blur', 'resume'].includes(call.action)));
      await w.focusRuntimeById(id);
      await settle();
      ok('explicit selection still works after ' + mode, w.gitConversationScope() === id);
    } finally { startup.gate.resolve(); startup.retryGate.resolve(); startup.startupGate.resolve(); startup.w.close(); }
  }

  for (const recovery of ['missing', 'foreign']) {
    const rejected = await launch(checkpoint('changes'), state, [project], recovery);
    try {
      ok('startup does not restore the Runtime or Changes when recovery owner is ' + recovery,
        rejected.eventReads.some(read => sameOwner(read.owner, owner))
        && !rejected.historyReads.some(read => sameOwner(read, owner))
        && rejected.find('#workspace').dataset.workspaceView === 'chat'
        && rejected.w.gitConversationScope() == null
        && rejected.find('#rightPane').hidden && !rejected.find('.chg-list'));
    } finally { rejected.w.close(); }
  }

  for (const [reason, tabs] of [['user closed', closed], ['other session', checkpoint('changes', 'another')],
    ['terminal', checkpoint('terminal')], ['browser', checkpoint('browser')]]) {
    const reload = await launch(tabs);
    try {
      ok('startup keeps panel hidden for ' + reason, reload.find('#rightPane').hidden && !reload.find('.chg-list'));
    } finally { reload.w.close(); }
  }

  const switching = await launch(checkpoint('changes'), state);
  try {
    const { w, find } = switching;
    const changes = w.secondarySurfaceInstance('changes');
    const newBackend = { ...owner, backendInstance: 'other' };
    w.seedRuntimeSnapshot({ backendInstance: 'other', items: [{ ...item, owner: newBackend }] });
    ok('backend replacement restores only the descriptor', changes.disposed && !find('.chg-list')
      && w.secondaryTabs().some(tab => tab.active && tab.view === 'changes' && !tab.mounted));
    w.seedRuntimeSnapshot({ backendInstance: 'backend', items: [item, worktreeItem] });
    w.showSecondaryPane();
    const original = w.secondarySurfaceInstance('changes');
    const moved = { ...owner, workspaceEpoch: 'changed' };
    w.observeRuntimeFrame({ type: 'runtime_state', owner: moved, item: { ...item, revision: 2, owner: moved,
      workspace: { ...workspace, workspaceEpoch: moved.workspaceEpoch } } });
    ok('a new workspace epoch retires the old surface and leaves the descriptor lazy', original.disposed && !find('.chg-list')
      && w.secondaryTabs().some(tab => tab.active && !tab.mounted));
    w.showSecondaryPane();
    const pending = w.secondarySurfaceInstance('changes');
    await w.focusRuntimeById(worktreeItem.conversationId);
    w.observeRuntimeFrame({ type: 'runtime_state', owner: moved, item: { ...item, revision: 3, owner: moved,
      workspace: { ...workspace, workspaceEpoch: moved.workspaceEpoch } } });
    await new Promise(resolve => w.requestAnimationFrame(resolve));
    ok('switching during restore discards the previous owner and its late work', pending.disposed && !find('.chg-list')
      && w.gitConversationScope() === worktreeItem.conversationId && !w.secondaryTabs().some(tab => tab.view === 'changes'));
  } finally { switching.w.close(); }

  for (const registered of [true, false]) {
    const app = await launch('[]', '', registered ? [project, worktree] : [project]);
    const tick = () => new Promise(resolve => app.w.requestAnimationFrame(resolve));
    try {
      await app.w.focusRuntimeById(worktreeItem.conversationId);
      ok('Worktree stays grouped under the parent project', app.w.projectForConversation(worktreeItem)?.path === project.path);
      ok('Worktree crumb identifies the project and branch while its tooltip retains the real cwd',
        app.find('#titleProject').textContent === 'example · fix/search' && app.find('#titleProjectContext').title === worktree.path);
      app.w.document.dispatchEvent(new app.w.CustomEvent('pi-gui:runtime-title', {
        detail: { conversationId: worktreeItem.conversationId, title: 'New title' },
      }));
      ok('Worktree label survives a title update', app.find('#titleProject').textContent === 'example · fix/search');
      app.find('#navSkills').click();
      await tick();
      const expected = registered ? '/api/skills?project=' + worktree.skillsProjectId : '/api/skills';
      ok('Skills resolves the actual Worktree directory to ' + (registered ? 'its own id' : 'the current workspace'),
        app.requests.includes(expected) && (registered || !app.requests.some(url => url.startsWith('/api/skills?project='))));
      if (!registered) {
        ok('an unregistered Worktree offers no parent-project toggle or restart',
          !app.find('.skill-toggle') && !app.find('.skills-notice-actions button') && !app.writes.length && !app.restarts.length);
        continue;
      }
      const toggle = async () => {
        app.find('.skill-toggle').click();
        await tick();
        const text = app.find('#confirmCard').textContent;
        ok('the confirmation names the Worktree settings file only',
          text.includes(worktree.path + '\\.pi\\settings.json') && !text.includes(project.path));
        [...app.w.document.querySelectorAll('#confirmCard button')].find(button => button.textContent === '停用').click();
        await tick();
        const write = app.writes.at(-1);
        ok('the confirmed PUT uses the same Worktree project', write?.body.enabled === false
          && write.url === '/api/skills/aaaaaaaaaaaaa001?project=' + worktree.skillsProjectId);
        return [...app.w.document.querySelectorAll('.skills-notice-actions button')].find(button => button.textContent === '重启 pi');
      };
      const first = await toggle(); first.click();
      await tick();
      ok('skill notice checks the exact owner and pauses for its running process', app.probes.length === 1
        && app.probes[0].runtimeId === worktreeOwner.runtimeId && !app.restarts.length && !app.find('#confirmLayer').hidden);
      app.find('#confirmCard button').click(); await tick();
      ok('cancel keeps the skill notice, restores retry and sends no restart', first.isConnected && !first.disabled
        && !first.hasAttribute('aria-busy') && !app.restarts.length);
      first.click();
      await tick();
      ok('restart reaches only the Worktree owner', app.restarts.length === 1
        && app.restarts[0].workspaceId === worktreeOwner.workspaceId && app.restarts[0].conversationId === worktreeItem.conversationId);
      const restart = await toggle();
      restart.click();
      app.w.observeRuntimeFrame({ type: 'runtime_state', owner: worktreeOwner,
        item: { ...worktreeItem, revision: 2, workspace: { ...worktreeItem.workspace, cwd: project.path } } });
      await tick();
      ok('a changed workspace invalidates the queued restart even with the same owner',
        app.restarts.length === 1 && !app.requests.includes('/api/restart') && app.writes.length === 2);
    } finally { app.w.close(); }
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
