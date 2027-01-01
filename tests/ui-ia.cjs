/* P30: exercise the assembled UI, never real projects or Pi. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
let passed = 0, failed = 0;
async function check(name, run) { try { await run(); passed++; console.log(' ok ' + name); } catch (e) { failed++; console.error(' FAIL ' + name + ': ' + e.message); } }
const tick = () => new Promise(r => setTimeout(r, 40));
(async () => {
  const pub = path.resolve(__dirname, '../public');
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, d = w.document, $ = id => d.getElementById(id);
  const activateTool = id => {
    const surface = id === 'browser' && w.gitConversationScope?.() ? 'runtime-browser' : id;
    const existing = d.querySelector(`.work-surface-tab[data-surface="${surface}"] .work-surface-tab-select`);
    if (existing) { if ($('rightPane').hidden) $('btnWorkPanel').click(); existing.click(); return; }
    if ($('rightPane').hidden) $('btnWorkPanel').click(); else $('workPanelNew').click();
    const row = d.querySelector(`.work-panel-launcher-row[data-tool="${id}"]`);
    assert.ok(row, `missing Launcher tool ${id}`); row.click();
  };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.EventSource = class {
    constructor() { w.fixtureEvents = this; setImmediate(() => this.onopen?.()); }
    close() {}
  };
  w.fetch = async url => {
    const target = String(url);
    // 默认装配关闭管理接口；真实服务回 422 unsupported。旧列表是兼容路径，
    // 不能让一个缺少管理合同字段的 200 被误判成可用或合同异常。
    if (target === '/api/provider-management') {
      return { status: 422, ok: false, json: async () => ({ ok: false, code: 'unsupported', message: '管理能力未开放' }) };
    }
    return { ok: true, json: async () => {
      if (target === '/api/status') return { ok: true, cwd: 'C:\\fixture', hasProject: true };
      if (target === '/api/runtime-sessions') return { ok: true, backendInstance: 'fixture', items: [] };
      if (target === '/api/projects') return { ok: true, active: 'C:\\fixture', items: [{ name: 'Fixture', path: 'C:\\fixture' }] };
      if (target === '/api/git/status') return { ok: true, isRepo: true, files: [{ path: 'a.txt', status: 'M', working: 'M' }] };
      if (target.startsWith('/api/git/diff')) return { ok: true, working: '--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+new', staged: '' };
      if (target === '/api/sessions') return { ok: true, sessions: [] };
      return { ok: true, providers: [], counts: {}, plans: [], agents: [] };
    } };
  };
  let nativeCloses = 0;
  const nativeBrowserCalls = [], openedBrowsers = new Set();
  w.piGuiDesktop = { browser: { open: async () => ({ ok: true }), close: () => nativeCloses++,
    back() {}, forward() {}, stop() {}, reload() {}, openExternal() {}, setBounds() {}, setOccluded() {},
    onState: () => () => {}, onNotice: () => () => {} },
    // Match electron/preload.cjs: ordinary sessions use the full scoped bridge,
    // while the Classic bridge above remains available to the initial shell.
    runtimeBrowser: {
      status: async scope => ({ ok: true, opened: openedBrowsers.has(scope.conversationId),
        browserState: { url: 'http://localhost/' + scope.conversationId }, available: false }),
      open: async scope => { nativeBrowserCalls.push({ action: 'open', scope: { ...scope } }); openedBrowsers.add(scope.conversationId); return { ok: true }; },
      command: async (scope, action) => {
        nativeBrowserCalls.push({ action, scope: { ...scope } });
        if (action === 'close') { nativeCloses++; openedBrowsers.delete(scope.conversationId); }
        return { ok: true };
      },
      navigate: async () => ({ ok: true }), enable: async () => ({ ok: true }), bounds: async () => ({ ok: true }),
      occluded: async (scope, value) => { nativeBrowserCalls.push({ action: 'occluded', scope: { ...scope }, value }); return { ok: true }; },
      onOpen: () => () => {}, onState: () => () => {}, onAgentState: () => () => {},
    },
  };
  w.eval(bundle(path.join(pub, 'app.js')).code); await tick();
  w.S.hasProject = true; w.S.bridgeState = 'ready'; w.S.restoring = false; w.applyProjectState();
  await check('work tools are absent from legacy navigation and exposed through the shared panel trigger', () => {
    assert.equal(d.querySelector('#navChanges, #btnTerminal, #btnFiles, #btnBrowser, #btnSpecs, #btnTree, #btnCollab'), null);
    assert.ok(d.querySelector('.head-right #btnWorkPanel'));
    assert.ok($('workPanelTabs')?.matches('[role="tablist"]'));
    assert.ok($('workPanelNew') && $('workPanelMaximize'));
  });
  await check('Appearance is available in Settings without a duplicate sidebar shortcut', async () => {
    assert.equal($('btnTheme'), null);
    const footer = d.querySelector('#projectSidebar .sidebar-preferences');
    assert.ok(footer.contains($('navGlobalMore')));
    assert.ok(footer.contains($('sidebarAppUpdate')) && $('sidebarAppUpdate').querySelector('.sidebar-update-ring'));
    assert.ok(footer.contains($('sidebarNotifications')));
    try {
      $('navGlobalMore').click();
      const appearance = $('navAppearance');
      assert.ok($('globalMoreMenu').contains(appearance));
      appearance.click(); await tick();
      assert.equal(appearance.getAttribute('aria-current'), 'page');
      assert.ok(d.querySelector('#workSurface .appearance-theme-row .settings-theme-trigger'));
    } finally {
      if (!$('globalMoreMenu').hidden) $('settingsReturn').click();
    }
  });
  await check('Settings has all eight logical groups, none empty, and bound actions', () => {
    $('navGlobalMore').click();
    const labels = [...d.querySelectorAll('#globalMoreMenu h3')].map(n => n.textContent);
    assert.deepEqual(labels, ['常规与界面', '工作区', '模型与账户', 'Agent', 'Agent 能力', '扩展与 MCP', '系统与应用', '诊断']);
    assert.equal($('navSystem').nextElementSibling, $('navInfo'));
    /* 「Agent 能力」重新出现时只承载「技能」；29d4054f 移除的能力状态页不回来。
     * 「扩展与 MCP」只剩 MCP 配置 —— 扩展本身是应用主导航目的地。 */
    const group = id => $(id).closest('section');
    assert.equal(group('navAgentProfiles').querySelector('h3').textContent, 'Agent');
    assert.deepEqual([...group('navSkills').querySelectorAll('button')].map(b => b.id), ['navSkills']);
    assert.equal(group('navSkills').querySelector('h3').textContent, 'Agent 能力');
    assert.deepEqual([...group('navMcp').querySelectorAll('button')].map(b => b.id), ['navMcp']);
    assert.equal(group('navMcp').querySelector('h3').textContent, '扩展与 MCP');
    assert.equal($('navCapabilities'), null, 'removed capability status page stays removed');
    assert.ok([...$('globalMoreMenu').querySelectorAll('section')].every(section => section.querySelector('button')), 'no empty settings group');
    assert.ok($('navInfo'), 'unified info entry exists');
    assert.equal($('navAppUpdates'), null, 'old updates entry removed');
    assert.equal($('navRestartPi'), null, 'old restart entry removed');
    assert.ok([...$('globalMoreMenu').querySelectorAll('button')].every(b => typeof b.onclick === 'function'));
  });
  await check('Settings search resolves system keywords into the central System destination', async () => {
    const search = $('settingsSearchInput');
    for (const term of ['缓存', 'tray', 'proxy']) {
      search.value = term; search.dispatchEvent(new w.Event('input', { bubbles: true }));
      assert.equal($('navSystem').hidden, false);
      assert.equal($('navInfo').hidden, true);
    }
    search.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    assert.equal(d.activeElement, $('navSystem'));
    $('navSystem').click(); await tick();
    const card = d.querySelector('#workSurface .system-settings-card');
    assert.equal(card.querySelector('h2').textContent, '系统');
    assert.deepEqual([...card.querySelectorAll('h3')].map(h => h.textContent), ['运行环境', '网络', '存储', '电源', '关闭行为']);
    assert.equal($('navSystem').getAttribute('aria-current'), 'page');
    assert.ok($('navSystem').querySelector('svg[data-icon="monitor"] path'));
    search.value = ''; search.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  await check('Settings search finds 技能 and MCP 配置 by their own words and group headings', async () => {
    const search = $('settingsSearchInput');
    const visible = () => [...$('globalMoreMenu').querySelectorAll('button')]
      .filter(b => !b.hidden && !b.closest('section')?.hidden).map(b => b.id);
    for (const [term, ids] of [
      ['技能', ['navSkills']], ['skill', ['navSkills']], ['Agent 能力', ['navSkills']],
      ['扩展', ['navMcp']], ['mcp', ['navMcp']], ['能力报告', ['navMcp']], ['能力', ['navSkills', 'navMcp', 'navLogs']],
    ]) {
      search.value = term; search.dispatchEvent(new w.Event('input', { bubbles: true }));
      assert.deepEqual(visible(), ids, term);
    }
    search.value = ''; search.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  await check('MCP management has its own settings surface, not the extensions tab', async () => {
    $('navMcp').click(); await tick();
    assert.equal(d.querySelector('.ext-tab[aria-selected="true"], .extensions-tab[aria-selected="true"]'), null);
    assert.equal(d.querySelector('#globalMoreMenu [aria-current="page"]').id, 'navMcp');
    assert.equal($('workViewTitle').textContent, 'MCP 服务器');
  });
  await check('Extensions is a primary destination with installed and market tabs; Skills is a settings page', async () => {
    $('navExtensions').click(); await tick();
    assert.equal($('workspace').dataset.workspaceView, 'extensions');
    assert.deepEqual([...d.querySelectorAll('#workSurface .extensions-tab')].map(tab => tab.dataset.tab), ['installed', 'market']);
    assert.equal(d.querySelector('.extensions-tab[aria-selected="true"]').dataset.tab, 'installed');
    assert.equal($('extensionsTabSkills'), null); assert.equal($('extensionsTabMcp'), null);
    assert.equal($('navExtensions').getAttribute('aria-current'), 'page');
    assert.equal(d.querySelector('#globalMoreMenu [aria-current="page"]'), null);
    assert.equal($('globalMoreMenu').hidden, true);
    assert.equal($('workViewTitle').textContent, '扩展');
    /* 页签切换只改页面内状态，导航高亮与标题不跟着漂。 */
    $('extensionsTabMarket').click();
    assert.equal(d.querySelector('.extensions-tab[aria-selected="true"]').dataset.tab, 'market');
    assert.equal($('navExtensions').getAttribute('aria-current'), 'page');
    assert.equal($('workViewTitle').textContent, '扩展');
    $('navGlobalMore').click();
    $('navSkills').click(); await tick();
    assert.equal($('workspace').dataset.workspaceView, 'settings');
    assert.equal(d.querySelector('#globalMoreMenu [aria-current="page"]').id, 'navSkills');
    assert.equal($('navExtensions').getAttribute('aria-current'), null);
    const skills = d.querySelector('#workSurface .settings-detail-card.skills-page');
    assert.equal(skills.getAttribute('aria-label'), '技能');
    assert.equal(skills.querySelector('.skills-title').textContent, '技能');
    assert.equal(d.querySelector('#workSurface .ext-tab, #workSurface .extensions-tab'), null, 'no extension tabs inside the Skills page');
    $('navGlobalMore').click();
  });
  await check('Settings Escape returns focus to its visible trigger', () => {
    d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal($('globalMoreMenu').hidden, true); assert.equal(d.activeElement, $('navGlobalMore'));
  });
  await check('Tasks and resources live in Settings; returning preserves draft and chat node', async () => {
    Object.defineProperty($('stream'), 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty($('stream'), 'clientHeight', { value: 400, configurable: true });
    const chat = $('chatView'); $('input').value = 'settings round trip'; $('stream').scrollTop = 83;
    $('navGlobalMore').click();
    assert.equal($('workspace').dataset.workspaceView, 'settings');
    assert.ok($('globalMoreMenu').contains($('navPlanner')));
    assert.ok($('globalMoreMenu').contains($('navSkills')));
    assert.ok($('globalMoreMenu').contains($('navMcp')));
    assert.equal($('globalMoreMenu').contains($('navExtensions')), false);
    assert.ok(d.querySelector('#projectSidebar .rail-nav').contains($('navExtensions')));
    $('navPlanner').click(); await tick();
    assert.equal($('workspace').dataset.workspaceView, 'planner');
    assert.equal($('navPlanner').getAttribute('aria-current'), 'page');
    assert.equal($('globalMoreMenu').hidden, false);
    $('settingsReturn').click();
    assert.equal($('chatView'), chat); assert.equal($('input').value, 'settings round trip');
    assert.equal($('stream').scrollTop, 83); assert.equal($('globalMoreMenu').hidden, true);
  });
  await check('Extensions round trip is a primary view: no settings mode, chat draft and page disposal hold', async () => {
    const chat = $('chatView'); $('input').value = 'extensions round trip';
    $('navExtensions').click(); await tick();
    assert.equal($('workspace').dataset.workspaceView, 'extensions');
    assert.equal($('settingsReturn').hidden, true);
    assert.equal($('projectSidebar').classList.contains('settings-mode'), false);
    assert.ok($('workSurface').classList.contains('extensions-page'));
    assert.ok($('workSurface').querySelector('#extensionsTabPanel[role="tabpanel"]'));
    $('navHome').click();
    assert.equal($('workspace').dataset.workspaceView, 'chat');
    assert.equal($('chatView'), chat); assert.equal($('input').value, 'extensions round trip');
    assert.equal($('workSurface').classList.contains('extensions-page'), false);
    assert.equal($('workSurface').childElementCount, 0, 'extensions page disposed with its host content');
    assert.equal($('navHome').getAttribute('aria-current'), 'page');
    $('input').value = '';
  });
  await check('Work panel Launcher shows real registry tools, preserves chat and hides without a phantom tab', () => {
    $('btnWorkPanel').click();
    assert.equal($('rightPane').hidden, false);
    assert.deepEqual([...d.querySelectorAll('.work-panel-launcher-row')].map(row => row.dataset.tool), ['changes', 'terminal', 'files', 'specs', 'browser', 'tree', 'collab', 'process']);
    assert.equal(d.querySelectorAll('.work-panel-launcher-grid, .work-panel-launcher-card, .work-panel-launcher-more').length, 0);
    assert.equal($('workspace').dataset.workspaceView, 'chat');
    assert.equal(d.querySelectorAll('.work-surface-tab').length, 0, 'the empty Launcher is hosted in the pane body, not a tab');
    assert.ok(d.querySelector('#rightPane .work-tools-surface .work-panel-launcher-list'), 'tabless Launcher mounted in the pane body');
    $('workPanelClose').click(); assert.equal($('rightPane').hidden, true);
    assert.equal(d.querySelectorAll('.work-surface-tab').length, 0, 'hiding leaves no phantom Launcher tab');
    $('btnWorkPanel').click(); assert.equal($('rightPane').hidden, false);
    assert.ok(d.querySelector('#rightPane .work-tools-surface .work-panel-launcher-list'), 'reopening restores the live tabless Launcher');
    $('workPanelClose').click(); assert.equal($('rightPane').hidden, true);
  });
  await check('Settings keeps the work panel entrance visible and hide preserves its selected tool tab', () => {
    $('navGlobalMore').click();
    assert.equal($('btnWorkPanel').hidden, false);
    $('btnWorkPanel').click(); assert.equal($('rightPane').hidden, false);
    $('workPanelNew').click();
    d.querySelector('.work-panel-launcher-row[data-tool="changes"]').click();
    const changesTab = d.querySelector('.work-surface-tab[data-surface="changes"] .work-surface-tab-select');
    assert.ok(changesTab);
    $('workPanelClose').focus(); $('workPanelClose').click();
    assert.equal(d.activeElement, $('btnWorkPanel'));
    assert.ok(d.querySelector('.work-surface-tab[data-surface="changes"]'), 'hiding is not tab close');
    $('settingsReturn').click();
  });
  await check('Settings leaf is a central page with selected directory and no modal', async () => {
    const chat = $('chatView'); $('input').value = 'detail draft';
    $('navGlobalMore').click(); $('navProviders').click(); await tick();
    assert.equal($('workspace').dataset.workspaceView, 'settings');
    assert.equal($('modal').hidden, true);
    assert.ok(d.querySelector('#workSurface .settings-detail-card .providers'));
    assert.equal($('navProviders').getAttribute('aria-current'), 'page');
    assert.equal($('chatView'), chat); assert.equal($('input').value, 'detail draft');
    const detailCard = d.querySelector('.settings-detail-card');
    detailCard.focus();
    detailCard.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.ok(d.querySelector('#workSurface .settings-section'));
    assert.equal(d.activeElement, $('navProviders'));
    $('settingsReturn').click();
  });
  await check('Settings detail disposes once and stale close cannot close a new detail', () => {
    const isolated = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true });
    const module = isolated.window.eval(bundle(path.join(pub, 'ui/settings-surface.js')).code);
    const surface = module.initSettingsSurface();
    let oldClose, disposed = 0;
    surface.presentDetail('navProviders', (card, close) => { oldClose = close; card.textContent = 'old'; }, () => disposed++);
    surface.presentDetail('navLogs', card => { card.textContent = 'current'; });
    assert.equal(disposed, 1); oldClose(); assert.equal(disposed, 1);
    assert.equal(isolated.window.document.querySelector('.settings-detail-card').textContent, 'current');
    module.showChat(); assert.equal(disposed, 1); isolated.window.close();
  });
  await check('Saved settings destination that no longer exists falls back to overview', () => {
    const isolated = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true });
    const module = isolated.window.eval(bundle(path.join(pub, 'ui/settings-surface.js')).code);
    const surface = module.initSettingsSurface();
    let disposed = 0;
    const instance = surface.presentDetail('navCapabilities', () => { throw new Error('removed page must not build'); }, () => disposed++);
    assert.equal(instance.isCurrent(), false);
    assert.equal(isolated.window.document.querySelector('.settings-detail-card'), null);
    assert.ok(isolated.window.document.querySelector('#workSurface .settings-grid'));
    instance.dispose();
    assert.equal(disposed, 0);
    isolated.window.close();
  });
  await check('Late settings diagnostic result cannot replace the appearance page', async () => {
    const before = w.fetch; let release;
    try {
      w.fetch = (url, options) => String(url) === '/api/diagnostics' ? new Promise(resolve => { release = () => resolve({ ok: true, json: async () => ({ ok: false, error: 'fixture late' }) }); }) : before(url, options);
      $('navGlobalMore').click(); $('navLogs').click(); $('ui5-log-tab-export').click();
      const oldCard = d.querySelector('.settings-detail-card');
      $('navAppearance').click(); release(); await tick();
      assert.equal(oldCard.isConnected, false);
      assert.equal(d.querySelector('.settings-detail-card h3').textContent, '外观与主题');
      assert.equal($('modal').hidden, true);
    } finally { w.fetch = before; $('settingsReturn').click(); }
  });
  await check('Danger confirmation Escape keeps settings detail mounted', async () => {
    $('navGlobalMore').click(); $('navAppearance').click();
    const card = d.querySelector('.settings-detail-card');
    const answer = w.confirmModal({ title: 'Fixture confirmation', message: 'No real operation', danger: true });
    d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(await answer, false); assert.equal(card.isConnected, true);
    assert.equal($('workspace').dataset.workspaceView, 'settings');
    $('settingsReturn').click();
  });
  await check('Late provider save cannot reopen its page after newer navigation', async () => {
    const before = w.fetch; let release;
    const chat = $('chatView'); $('input').value = 'late provider save draft';
    const snapshot = {
      ok: true, schemaVersion: 1, revision: 'ui-ia-revision',
      capabilities: { rawKeyInput: false, keyStaging: false, nativeCredentialPersistence: false, privateDesktopBridge: false, oauthLogin: false, discoveryModes: [], modelOverrides: null, syncMode: 'unsupported', reasons: {} },
      catalog: [{ id: 'custom', name: '自定义服务', category: 'api-key', connection: null, authMode: 'environment' }],
      services: [], auth: { sdkAvailable: false, providers: [] }, sync: { state: 'idle' },
    };
    const input = (node, value) => {
      node.value = value;
      node.dispatchEvent(new w.Event('input', { bubbles: true }));
    };
    try {
      w.fetch = (url, options) => {
        const target = String(url);
        const method = options?.method || 'GET';
        if (target === '/api/provider-management' && method === 'GET') {
          return Promise.resolve({ ok: true, json: async () => snapshot });
        }
        if (target === '/api/provider-management/drafts' && method === 'POST') {
          return Promise.resolve({ ok: true, json: async () => ({ ok: true, draftId: 'late-draft', draftRevision: 2, revision: snapshot.revision }) });
        }
        if (target === '/api/provider-management/commit' && method === 'POST') {
          return new Promise(resolve => {
            release = () => resolve({
              ok: true,
              json: async () => ({ ok: true, serviceId: 'fixture-ui', saved: true, credentialSaved: null, credentialState: 'saved', sync: { state: 'pending', reason: 'runtime_sync_pending' }, revision: 'ui-ia-next' }),
            });
          });
        }
        return before(url, options);
      };
      $('navGlobalMore').click(); $('navProviders').click(); await tick();
      const providerPage = d.querySelector('.settings-detail-card');
      const addService = d.querySelector('.settings-detail-card .prov-btn-main');
      assert.ok(addService, 'provider add button must exist');
      addService.click(); await tick();
      const modalCard = $('modalCard');
      [...modalCard.querySelectorAll('.pm-service-tile')].find(tile => tile.dataset.serviceId === 'custom').click(); await tick();
      input(modalCard.querySelector('[aria-label="服务名称"]'), 'Fixture UI');
      input(modalCard.querySelector('[data-connection-base-url]'), 'http://127.0.0.1:7788');
      modalCard.querySelector('.pm-advanced-entry').click();
      assert.ok(modalCard.querySelector('[data-advanced-view]'), 'provider identifiers and environment references live in advanced settings');
      input(modalCard.querySelector('.pm-provider-id'), 'fixture-ui');
      input(modalCard.querySelector('.pm-env-input'), '$FIXTURE_KEY');
      modalCard.querySelector('.pm-advanced-entry').click();
      assert.ok(modalCard.querySelector('.pm-setup'), 'save from the ordinary configuration page');
      modalCard.querySelector('.pm-dialog-actions .pm-primary').click(); await tick();
      assert.equal(typeof release, 'function');
      $('navAppearance').click(); const current = d.querySelector('.settings-detail-card');
      const focus = d.activeElement;
      assert.equal(providerPage.isConnected, false, 'new navigation disposes the provider page owner');
      release(); await tick(); await tick();
      assert.equal(d.querySelector('.settings-detail-card'), current);
      assert.equal(current.querySelector('h3').textContent, '外观与主题');
      assert.equal($('navAppearance').getAttribute('aria-current'), 'page');
      assert.equal($('modal').hidden, true);
      assert.equal(d.activeElement, focus, 'late save must not steal focus from the newer page');
      assert.equal($('chatView'), chat); assert.equal($('input').value, 'late provider save draft');
    } finally {
      // A failed setup assertion must not leave a provider dialog or in-flight
      // commit intercepting Escape in the next assembled-page check.
      w.closeModal();
      if (!$('confirmLayer').hidden) d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      release?.();
      try { await tick(); await tick(); }
      finally { w.fetch = before; $('settingsReturn').click(); }
    }
  });
  await check('Settings leaf Escape returns to settings without losing chat draft', () => {
    const chat = $('chatView');
    try {
      assert.equal($('modal').hidden, true, 'a previous check must not leave a modal over settings');
      assert.equal($('confirmLayer').hidden, true);
      $('input').value = 'page escape draft'; $('navGlobalMore').click(); $('navAppearance').click();
      d.querySelector('.settings-detail-card .settings-theme-trigger').focus();
      d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.ok(d.querySelector('#workSurface .settings-section'));
      assert.equal(d.activeElement, $('navAppearance'));
      $('settingsReturn').click();
      assert.equal($('chatView'), chat); assert.equal($('input').value, 'page escape draft');
    } finally { w.closeModal(); $('settingsReturn').click(); }
  });
  await check('Model lists reserve source labels for useful provenance and keep configured details on demand', () => {
    const isolated = new JSDOM('', { url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true });
    let panes;
    try {
      const module = isolated.window.eval(bundle(path.join(pub, 'provider-management/model-panes.js')).code);
      panes = module.renderModelPanes({ draft: {
        models: [{ modelId: 'configured', name: 'Configured Model', source: 'configured' },
          { modelId: 'manual', source: 'manual' }, { modelId: 'cached', source: 'cache', cachedStale: true },
          { modelId: 'missing', source: 'configured', remoteMissing: true }],
        order: ['configured'], touchedSelection: true,
      }, discovery: { status: 'unapproved' } });
      isolated.window.document.body.append(panes.node);
      const row = panes.node.querySelector('[data-model-row="configured"]');
      const chosen = panes.node.querySelector('[data-chosen-model="configured"]');
      assert.ok(row.textContent.includes('Configured Model')); assert.ok(chosen.textContent.includes('Configured Model'));
      assert.equal(row.textContent.includes('已配置'), false, 'routine configured labels add no selection information');
      assert.equal(chosen.textContent.includes('已配置'), false);
      assert.ok(panes.node.querySelector('[data-model-row="manual"]').textContent.includes('手动添加'));
      assert.ok(panes.node.querySelector('[data-model-row="cached"]').textContent.includes('缓存已过期'));
      assert.ok(panes.node.querySelector('[data-model-row="missing"]').textContent.includes('远端未列出'));
      panes.node.querySelector('[data-model-advanced-toggle="configured"]').click();
      assert.ok(panes.node.querySelector('[data-model-advanced="configured"]').textContent.includes('已配置'));
    } finally { panes?.destroy(); isolated.window.close(); }
  });
  await check('Discovery idle shows available actions without progress and clears its busy indication after completion', () => {
    const isolated = new JSDOM('', { url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true });
    let panes;
    try {
      const module = isolated.window.eval(bundle(path.join(pub, 'provider-management/model-panes.js')).code);
      panes = module.renderModelPanes({ draft: { models: [], order: [], touchedSelection: true }, discovery: { status: 'unapproved' } });
      isolated.window.document.body.append(panes.node);
      const note = () => panes.node.querySelector('[data-discovery-status]');
      assert.equal(note().getAttribute('aria-busy'), 'false');
      assert.equal(note().querySelector(':scope > svg'), null, 'an idle action row must not resemble active progress');
      assert.equal(note().querySelector('[data-refresh-models]').disabled, false);
      panes.setDiscovery({ status: 'refreshing' });
      assert.equal(note().getAttribute('aria-busy'), 'true');
      assert.ok(note().textContent.includes('正在拉取模型'));
      assert.ok(note().querySelector('[data-cancel-discovery]'));
      panes.setDiscovery({ status: 'ready', models: [] });
      assert.equal(note().getAttribute('aria-busy'), 'false');
      assert.equal(note().querySelector('[data-cancel-discovery]'), null);
      assert.equal(note().querySelector('[data-refresh-models]').disabled, false);
    } finally { panes?.destroy(); isolated.window.close(); }
  });
  await check('Ordinary modal cannot invalidate the central provider render owner', async () => {
    const before = w.fetch; let removed = false;
    try {
      w.fetch = (url, options) => String(url) === '/api/providers' ? Promise.resolve({ ok: true, json: async () => ({ ok: true, providers: removed ? {} : { fixture: { models: [] } }, keyStates: {} }) })
        : String(url) === '/api/providers/fixture' && options?.method === 'DELETE' ? (removed = true, Promise.resolve({ ok: true, json: async () => ({ ok: true }) })) : before(url, options);
      $('navGlobalMore').click(); $('navProviders').click(); await tick();
      const box = d.querySelector('.settings-detail-card .providers'); assert.equal(box.querySelectorAll('.prov').length, 1);
      w.openShortcutHelp(); w.closeModal();
      assert.equal(w.panels.providers, box);
      box.querySelector('.prov-del').click(); await tick();
      const confirm = d.getElementById('confirmCard');
      assert.equal(d.getElementById('confirmLayer').hidden, false);
      [...confirm.querySelectorAll('button')].find(button => button.textContent === '删除').click();
      await tick();
      assert.equal(removed, true); assert.equal(box.querySelectorAll('.prov').length, 0);
    } finally { w.fetch = before; $('settingsReturn').click(); }
  });
  await check('Keyboard and command settings share the central owner instead of overlapping modals', async () => {
    $('navGlobalMore').click(); $('navInfo').click(); const previous = d.querySelector('.settings-detail-card');
    d.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: '/', code: 'Slash', ctrlKey: true, bubbles: true }));
    assert.equal($('modal').hidden, true); assert.equal(previous.isConnected, false);
    assert.equal(d.querySelector('.settings-detail-card h3').textContent, '键盘快捷键');
    $('input').value = '/diagnostics'; $('input').dispatchEvent(new w.Event('input', { bubbles: true }));
    d.querySelector('[data-command-id="app.diagnostics"]').dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true })); await tick();
    assert.equal($('modal').hidden, true); assert.equal(d.querySelectorAll('.settings-detail-card').length, 1);
    assert.equal($('navDiagnostics'), null);
    assert.equal($('navLogs').getAttribute('aria-current'), 'page');
    assert.equal($('ui5-log-tab-export').getAttribute('aria-selected'), 'true');
    $('settingsReturn').click();
  });
  await check('Settings return restores Runtime scope and draft through the composition owner', async () => {
    const owner = { backendInstance: 'fixture', projectId: 'p', repoId: 'repo', workspaceId: 'ws', workspaceEpoch: 'one', conversationId: 'A', runtimeId: 'rt', runtimeGeneration: 'one', sessionId: 'native-A' };
    w.runtimeStore.seed({ backendInstance: 'fixture', items: [{ conversationId: 'A', kind: 'project', createdAt: '2026-01-01T00:00:00.000Z', nativeSessionId: 'native-A', hasHistory: false, owner, workspace: { projectId: 'p', repoId: 'repo', workspaceId: 'ws', workspaceEpoch: 'one', cwd: 'C:\\fixture' }, lifecycle: 'ready', activity: 'idle' }] });
    await w.focusRuntimeById('A'); await tick();
    const input = d.querySelector('#runtimeView textarea[aria-label="给当前会话的任务"]');
    input.value = 'Runtime draft'; input.dispatchEvent(new w.Event('input', { bubbles: true }));
    const fetchBefore = w.fetch; const actions = [];
    try {
      w.fetch = (url, options) => { if (String(url) === '/api/runtime-sessions' && options?.body) actions.push(JSON.parse(options.body)); return fetchBefore(url, options); };
      /* 归属作用域在覆盖页存活（会话作用域契约），但资源焦点随离开 runtime
       * 视图解除 —— blur/focus 仍各发生一次。 */
      $('navGlobalMore').click(); assert.equal(w.gitConversationScope(), 'A');
      // Resource focus is serial and may coalesce rapid navigation. Let this
      // actual departure settle before testing the separate return intent.
      await tick();
      $('settingsReturn').click(); await tick();
      assert.equal($('workspace').dataset.workspaceView, 'runtime');
      assert.equal(w.gitConversationScope(), 'A');
      assert.deepEqual(actions.filter(action => ['blur', 'focus'].includes(action.action)).map(action => action.action), ['blur', 'focus']);
      assert.deepEqual(actions.find(action => action.action === 'blur').owner, owner);
      assert.deepEqual(actions.find(action => action.action === 'focus').owner, owner);
      assert.equal(d.querySelector('#runtimeView textarea[aria-label="给当前会话的任务"]'), input);
      assert.equal(input.value, 'Runtime draft'); assert.equal(d.activeElement, input);
      $('navGlobalMore').click(); await tick();
      w.setUiLanguage('en');
      $('settingsReturn').click(); await tick();
      assert.equal(input.getAttribute('aria-label'), 'Task for the current session');
      assert.equal(d.activeElement, input, 'settings return must not depend on translated accessible names');
      assert.equal(input.value, 'Runtime draft');
    } finally { w.setUiLanguage('zh-CN'); w.fetch = fetchBefore; $('navHome').click(); }
  });
  await check('Rejected resource focus preserves the selected Runtime and retries on a new intent', async () => {
    await w.focusRuntimeById('A'); await tick();
    const input = d.querySelector('#runtimeView textarea[aria-label="给当前会话的任务"]');
    const owner = { ...w.runtimeStore.get('A').owner }, focuses = [];
    $('navGlobalMore').click(); await tick();
    const fetchBefore = w.fetch;
    try {
      w.fetch = (url, options) => {
        const action = String(url) === '/api/runtime-sessions' && options?.body ? JSON.parse(options.body) : null;
        if (action?.action !== 'focus') return fetchBefore(url, options);
        focuses.push(action);
        return Promise.resolve({ ok: true, json: async () => focuses.length === 1
          ? { ok: false, code: 'fixture_focus_rejected' } : { ok: true } });
      };
      $('settingsReturn').click();
      assert.equal($('workspace').dataset.workspaceView, 'runtime', 'selection does not wait for resource focus');
      assert.equal(w.gitConversationScope(), 'A');
      await tick();
      assert.equal(focuses.length, 1, 'the rejected focus must actually run');
      assert.deepEqual(focuses[0].owner, owner);
      assert.equal(d.querySelector('.settings-return-status').hidden, true);
      assert.equal(d.querySelector('#runtimeView textarea[aria-label="给当前会话的任务"]'), input);
      assert.equal(input.value, 'Runtime draft'); assert.equal(d.activeElement, input);
      $('navGlobalMore').click(); await tick();
      $('settingsReturn').click(); await tick();
      assert.equal(focuses.length, 2, 'a new return intent retries resource focus');
      assert.deepEqual(focuses[1].owner, owner);
      assert.equal($('workspace').dataset.workspaceView, 'runtime');
      assert.equal(w.gitConversationScope(), 'A');
      assert.equal(d.querySelector('.settings-return-status').hidden, true);
      assert.equal(input.value, 'Runtime draft'); assert.equal(d.activeElement, input);
    } finally { w.fetch = fetchBefore; $('navHome').click(); }
  });
  await check('Late Runtime resource focus cannot replace a newer navigation intent', async () => {
    await w.focusRuntimeById('A'); await tick();
    $('navGlobalMore').click(); await tick();
    const fetchBefore = w.fetch; const actions = []; let release;
    try {
      w.fetch = (url, options) => {
        const action = String(url) === '/api/runtime-sessions' && options?.body ? JSON.parse(options.body) : null;
        if (action) actions.push(action);
        return action?.action === 'focus'
          ? new Promise(resolve => { release = () => resolve({ ok: true, json: async () => ({ ok: true }) }); }) : fetchBefore(url, options);
      };
      $('settingsReturn').click(); await tick();
      assert.equal(typeof release, 'function', 'the delayed focus must be in flight');
      assert.equal($('workspace').dataset.workspaceView, 'runtime'); assert.equal(w.gitConversationScope(), 'A');
      $('navPlanner').click();
      /* planner 是该会话的覆盖页：切换表面只换视图，不解除归属作用域。 */
      assert.equal($('workspace').dataset.workspaceView, 'planner'); assert.equal(w.gitConversationScope(), 'A');
      release(); await tick();
      /* 迟到聚焦完成时视图与 scope 都仍是 planner 的状态：planner 作为覆盖页
       * 保留归属作用域，迟到的 focus 不得把它拉回 runtime。 */
      assert.equal($('workspace').dataset.workspaceView, 'planner'); assert.equal(w.gitConversationScope(), 'A');
      assert.equal(d.querySelector('.settings-return-status').hidden, true);
      assert.deepEqual(actions.filter(action => ['focus', 'blur'].includes(action.action)).map(action => [action.action, action.owner.sessionId]), [['focus', 'native-A'], ['blur', 'native-A']]);
    } finally { release?.(); w.fetch = fetchBefore; $('navHome').click(); }
  });
  for (const method of ['click', 'Enter', 'Send']) await check('Inline command settings hands off menu and focus via ' + method, async () => {
    $('input').focus();
    $('input').value = method === 'Send' ? '/SETTINGS ' : '/settings'; $('input').dispatchEvent(new w.Event('input', { bubbles: true }));
    const item = d.querySelector('[data-command-id="app.preferences"]');
    if (method !== 'Send') {
      assert.ok(item, '/settings must select global preferences');
      assert.equal(d.querySelector('[data-command-id="app.settings"]'), null, '/settings must not select project settings');
    }
    if (method === 'click') item.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    else if (method === 'Send') $('btnSend').click();
    else $('input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick(); assert.equal($('globalMoreMenu').hidden, false);
    assert.equal($('input').value, '', 'handled command must not become a prompt');
    assert.equal(d.activeElement, $('settingsSearchInput'));
    d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await check('Changes preserves mounted conversation, scroll and draft', async () => {
    await w.focusRuntimeById('A'); await tick();
    const conversation = d.querySelector('#runtimeView .runtime-conversation');
    const input = conversation.querySelector('textarea[aria-label="给当前会话的任务"]');
    const output = conversation.querySelector('.rtc-output'), composer = conversation.querySelector('.rtc-composer');
    Object.defineProperty(output, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(output, 'clientHeight', { value: 400, configurable: true });
    input.value = 'draft'; input.dispatchEvent(new w.Event('input', { bubbles: true }));
    output.scrollTop = 71; output.dispatchEvent(new w.Event('scroll'));
    activateTool('changes'); await tick();
    assert.equal($('workspace').dataset.workspaceView, 'runtime');
    assert.equal(w.gitConversationScope(), 'A');
    assert.equal($('runtimeView').hidden, false); assert.equal(composer.hidden, false);
    assert.equal(d.querySelector('#runtimeView .runtime-conversation'), conversation);
    assert.equal(conversation.dataset.conversationId, 'A');
    assert.equal(conversation.querySelector('.rtc-output'), output);
    assert.equal(conversation.querySelector('textarea[aria-label="给当前会话的任务"]'), input);
    assert.equal($('rightPane').hidden, false); assert.equal($('rightPane').dataset.surface, 'changes');
    assert.equal(input.value, 'draft'); assert.equal(output.scrollTop, 71);
    assert.equal(w.runtimeStore.get('A').draft, 'draft');
    assert.equal(d.querySelectorAll('#rightPane .chg-row').length, 1);
    d.querySelector('#rightPane .chg-main').click(); await tick();
    assert.equal(d.querySelector('#rightPane .chg-diff').hidden, false);
    assert.equal(input.value, 'draft'); assert.equal(output.scrollTop, 71);
  });
  await check('closing the last Changes tab keeps the pane on the tabless Launcher and moves focus into it', async () => {
    const close = d.querySelector('.work-surface-tab[data-surface="changes"] .work-surface-tab-close');
    close.focus(); close.click();
    assert.equal($('rightPane').hidden, false); assert.equal(d.querySelector('#rightPane .chg-row'), null);
    assert.equal(d.querySelector('.work-surface-tab[data-surface="changes"]'), null);
    assert.equal(d.querySelectorAll('.work-surface-tab').length, 0, 'the last tool close creates no phantom tab');
    const launcher = d.querySelector('#rightPane .work-tools-surface .work-panel-launcher-list');
    assert.ok(launcher, 'pane stays open on the tabless empty-state Launcher');
    await tick();
    assert.equal(d.activeElement, launcher.querySelector('button:not([hidden]):not(:disabled)'), 'focus lands on the surviving Launcher');
  });
  await check('Browser and Changes remain live as independent tabs; explicit Browser close releases native view', async () => {
    const { repoId, ...scope } = w.runtimeStore.get('A').owner;
    assert.equal(w.gitConversationScope(), 'A');
    activateTool('browser'); await tick(); assert.ok(d.querySelector('#browserViewport'));
    assert.deepEqual(nativeBrowserCalls.find(call => call.action === 'open').scope, scope);
    assert.equal(openedBrowsers.has('A'), true);
    const viewport = d.querySelector('#browserViewport'), closesBefore = nativeCloses;
    activateTool('changes'); await tick();
    const browserTab = d.querySelector('.work-surface-tab[data-surface="runtime-browser"]');
    assert.ok(browserTab); assert.equal(d.querySelector('#browserViewport'), viewport, 'switching tabs must retain Browser DOM');
    assert.equal(viewport.closest('[role="tabpanel"]').hidden, true);
    assert.equal(nativeCloses, closesBefore, 'background tab switch is not explicit close');
    assert.equal(openedBrowsers.has('A'), true);
    assert.ok(nativeBrowserCalls.some(call => call.action === 'occluded' && call.scope.conversationId === 'A' && call.value === true));
    browserTab.querySelector('.work-surface-tab-select').click();
    assert.equal(viewport.closest('[role="tabpanel"]').hidden, false);
    browserTab.querySelector('.work-surface-tab-close').click(); await tick();
    assert.equal(d.querySelector('#browserViewport'), null); assert.equal(nativeCloses, closesBefore + 1);
    assert.deepEqual(nativeBrowserCalls.find(call => call.action === 'close').scope, scope);
    assert.equal(openedBrowsers.has('A'), false);
    assert.ok(d.querySelector('.work-surface-tab[data-surface="changes"] .work-surface-tab-select[aria-selected="true"]'));
  });
  await check('Changes remains mounted and refreshes while Browser is selected', async () => {
    activateTool('browser'); await tick();
    const changesTab = d.querySelector('.work-surface-tab[data-surface="changes"] .work-surface-tab-select');
    const changesHost = d.getElementById(changesTab?.getAttribute('aria-controls'));
    assert.ok(changesHost?.hidden); assert.equal(changesHost.querySelectorAll('.chg-row').length, 1);
    const fetchBefore = w.fetch, requests = [];
    try {
      w.fetch = (url, options) => { if (String(url) === '/api/git/status') requests.push(options?.headers?.['X-Pi-Gui-Conversation']); return fetchBefore(url, options); };
      await w.refreshGitNow();
      assert.deepEqual(requests, ['A'], 'background Changes refresh retains its conversation scope');
      assert.equal(d.getElementById(changesTab.getAttribute('aria-controls')), changesHost);
      assert.equal(changesHost.hidden, true);
      assert.equal(changesHost.querySelectorAll('.chg-row').length, 1);
      assert.ok(d.querySelector('#browserViewport'));
      assert.ok(d.querySelector('.work-surface-tab[data-surface="runtime-browser"] .work-surface-tab-select[aria-selected="true"]'));
    } finally { w.fetch = fetchBefore; }
  });
  await check('Every project row has its own New action', async () => {
    await w.loadProjects();
    const rows = [...d.querySelectorAll('#projects .project')];
    assert.ok(rows.length >= 1, 'fixture project missing');
    /* 加号是**每个项目行**的入口：当前项目不再独占，也不再因此把
     * 「新对话」从这一行拿走。全局 navNew / navSearch 仍然存在。 */
    assert.equal(d.querySelectorAll('#projects .pj-header-action').length, rows.length);
    for (const row of rows) assert.ok(row.querySelector('.pj-header-action[aria-label^="在「"]'), 'row missing new action');
    assert.ok($('navNew')); assert.ok($('navSearch'));
  });
  await check('Sidebar collapse hands focus to expand, and back', () => {
    $('btnSidebarCollapse').focus(); $('btnSidebarCollapse').click(); assert.equal(d.activeElement, $('btnSidebarExpand'));
    $('btnSidebarExpand').click(); assert.equal(d.activeElement, $('btnSidebarCollapse'));
  });
  await check('Stop pending disables its visible control until authoritative confirmation', async () => {
    const original = w.fetch; let release;
    w.fetch = (url, opts) => String(url) === '/api/command' && JSON.parse(opts.body).type === 'abort'
      ? new Promise(r => { release = () => r({ ok: true, json: async () => ({ ok: true }) }); }) : original(url, opts);
    w.setStreaming(true); const stopping = w.stop(); await tick();
    assert.equal($('btnStop').disabled, true); assert.equal($('btnSend').disabled, true);
    release(); await stopping;
    assert.equal($('btnStop').disabled, false); w.fetch = original;
  });
  dom.window.close(); console.log(`\nP30 IA ${passed}/${passed + failed} passed`); process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
