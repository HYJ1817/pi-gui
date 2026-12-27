/* MCP 管理页 / 市场页的装配级 UI 契约。
 *
 * jsdom + 真实 bundler 产物，stub 掉 HTTP 边界：
 * 只验证「按钮真的发请求」「请求体不含明文凭据 / 客户端命令」「状态不混用」。
 * 不跑真 pi、不联网、不写真实 mcp.json。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');

let passed = 0;
let failed = 0;
async function check(name, run) {
  try {
    await run();
    passed++;
    console.log(' ok  ' + name);
  } catch (e) {
    failed++;
    console.error(' FAIL ' + name + ': ' + e.message);
  }
}
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const pub = path.resolve(__dirname, '../public');
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), {
    url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  const d = w.document;
  /* document 级监听账本：MCP 页的 Pi 就绪监听必须在关闭时摘掉。 */
  const docListeners = new Map();
  const addDocListener = d.addEventListener.bind(d);
  const removeDocListener = d.removeEventListener.bind(d);
  d.addEventListener = (type, fn, options) => {
    if (!docListeners.has(type)) docListeners.set(type, new Set());
    docListeners.get(type).add(fn);
    return addDocListener(type, fn, options);
  };
  d.removeEventListener = (type, fn, options) => {
    docListeners.get(type)?.delete(fn);
    return removeDocListener(type, fn, options);
  };
  const listenerCount = (type) => docListeners.get(type)?.size || 0;
  const $ = (id) => d.getElementById(id);
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.EventSource = class { constructor() { w.fixtureEvents = this; } close() {} };

  const summary = {
    ok: true, fresh: true, at: new Date().toISOString(),
    native: { state: 'active', reason: '内置 MCP 生效中' },
    trust: { trusted: true, requiresTrust: false },
    servers: [
      { name: 'memory', scope: 'user', enabled: true, exposure: 'deferred', description: '长期记忆', transportType: 'stdio', argsCount: 2, hasSecrets: true, toolExposure: null, effective: { active: true, reason: '' } },
      { name: 'remote', scope: 'user', enabled: true, exposure: 'deferred', description: '远端服务', transportType: 'http', argsCount: 0, hasSecrets: true, toolExposure: null, effective: { active: true, reason: '' } },
      { name: 'proj', scope: 'project', enabled: true, exposure: 'deferred', description: '项目工具', transportType: 'stdio', argsCount: 1, hasSecrets: false, toolExposure: null, effective: { active: true, reason: '' } },
    ],
    configInvalid: [], configError: { user: '', project: '' },
    files: { user: { exists: true, path: '~/.pi/agent/mcp.json' }, project: { exists: true, path: 'C:/workspace/.pi/mcp.json' } },
    runtime: {
      ok: true, at: new Date().toISOString(), servers: [
        { name: 'memory', scope: 'user', state: 'connected', toolCount: 3, tools: [], resources: 0, resourceTemplates: 0, error: '' },
        { name: 'remote', scope: 'user', state: 'needs-auth', toolCount: 0, tools: [], resources: 0, resourceTemplates: 0, error: '' },
      ],
    },
  };
  const calls = [];
  let projectItems = [{ name: 'Workspace', path: 'C:\\workspace' }];
  let activeProject = projectItems[0].path;
  let serversFail = false;
  let staleConversation = false;
  let serversGate = null;
  let trustPreview = null;
  let forceArgsProtected = false;
  let forceUrlProtected = false;
  let testResponse = null;
  let testGate = null;
  let diagnoseResponse = null;
  let diagnoseGate = null;
  const postBodies = (target) => calls.filter((c) => c.target === target && c.method === 'POST').map((c) => c.body);
  let customSources = [];
  let marketInstalls = [];

  const builtinItems = [
    { id: 'builtin:filesystem', source: 'builtin', sourceLabel: '内置精选', catalogId: 'filesystem', name: 'Filesystem', installName: 'filesystem', identifier: 'modelcontextprotocol/server-filesystem', version: '', category: '开发工具', trust: 'official', trustEvidence: 'Anthropic 官方仓库', description: '在明确授权的目录内读写文件。', transport: 'stdio', commandSummary: 'npx -y @modelcontextprotocol/server-filesystem <允许访问的目录>', commandTemplate: 'npx -y @modelcontextprotocol/server-filesystem {path}', urlPreview: '', homepage: 'https://github.com/modelcontextprotocol/servers', requires: ['node', 'npx'], fields: [{ key: 'path', label: '允许访问的目录', type: 'path', required: true, placeholder: 'C:/workspace' }], envFields: [{ key: 'env.FS_TOKEN', label: '访问令牌（环境变量名）', secret: true, required: false, help: '可选。' }], headerFields: [], warning: '只授予必要目录。', installable: true, installReason: '' },
    { id: 'builtin:memory', source: 'builtin', sourceLabel: '内置精选', catalogId: 'memory', name: 'Memory', installName: 'memory', identifier: 'modelcontextprotocol/server-memory', version: '', category: '效率', trust: 'official', trustEvidence: 'Anthropic 官方仓库', description: '长期记忆。', transport: 'stdio', commandSummary: 'npx -y @modelcontextprotocol/server-memory', urlPreview: '', homepage: '', requires: ['node', 'npx'], fields: [], envFields: [], headerFields: [], warning: '', installable: true, installReason: '' },
    { id: 'builtin:playwright', source: 'builtin', sourceLabel: '内置精选', catalogId: 'playwright', name: 'Playwright', installName: 'playwright', identifier: 'microsoft/playwright-mcp', version: '', category: '开发工具', trust: 'official', trustEvidence: 'Microsoft 官方仓库', description: '浏览器自动化。', transport: 'stdio', commandSummary: 'npx -y @playwright/mcp', urlPreview: '', homepage: '', requires: ['node', 'npx'], fields: [], envFields: [], headerFields: [], warning: '', installable: true, installReason: '' },
  ];
  const registryItems = Array.from({ length: 209 }, (_, i) => {
    const index = String(i).padStart(3, '0');
    return {
      ...builtinItems[1],
      id: `registry:io.example/server-${index}`,
      source: 'registry',
      sourceLabel: '官方 Registry',
      catalogId: `registry:io.example/server-${index}`,
      name: `Registry ${index}`,
      installName: `registry-${index}`,
      identifier: `io.example/server-${index}`,
      version: '1.0.0',
      category: i % 2 === 0 ? '开发工具' : '效率',
      trust: 'registry',
      trustEvidence: 'MCP 官方 Registry 收录；收录不代表安全性审核',
      description: `Fixture registry server ${index}`,
    };
  });
  /* 后台刷新完成时用不同的目录规模证明“自动换成新总数”，测试结束后恢复。 */
  let registryPool = registryItems;
  const marketDelay = { ms: () => 0 };
  const marketStale = { on: false, refreshing: false };
  const marketFail = { match: () => false, throw: false };
  const marketProgress = { active: false, pages: 0, items: 0 };
  /* 边加载边显示的 fixture：只暴露 registryItems 的前 loaded 条。 */
  const marketPartial = { on: false, loaded: 0, loadedPages: 0, pages: 0, items: 0 };
  const marketPayload = (target) => {
    const u = new URL(target, 'http://fixture');
    const source = u.searchParams.get('source') || 'builtin';
    const q = (u.searchParams.get('q') || '').toLowerCase();
    const category = u.searchParams.get('category') || '全部';
    const offset = Number(u.searchParams.get('offset') || 0);
    if (source === 'registry') {
      const pageSize = Math.max(1, Number(u.searchParams.get('pageSize') || 24));
      const requestedPage = Math.max(1, Number(u.searchParams.get('page') || 1));
      const partial = marketPartial.on && u.searchParams.get('partial') === '1';
      const pool = partial ? registryPool.slice(0, marketPartial.loaded) : registryPool;
      const filtered = pool.filter((item) => {
        if (category !== '全部' && item.category !== category) return false;
        if (!q) return true;
        return `${item.name} ${item.identifier} ${item.description}`.toLowerCase().includes(q);
      });
      const total = filtered.length;
      const totalPages = total ? Math.ceil(total / pageSize) : 0;
      const page = totalPages ? Math.min(requestedPage, totalPages) : 1;
      const start = (page - 1) * pageSize;
      if (partial) {
        return {
          ok: true, source, partial: true, loading: true,
          loaded: total, loadedPages: totalPages,
          progress: { pages: marketPartial.pages, items: marketPartial.items },
          page, pageSize,
          categories: ['全部', '开发工具', '效率'],
          sources: { ok: true, builtin: { count: 10 }, registry: {}, custom: customSources },
          items: filtered.slice(start, start + pageSize),
          network: { route: 'proxied', source: 'system-proxy', addressVerified: false, dns: 'proxy', fakeIp: true },
        };
      }
      return {
        ok: true, source, total, page, pageSize, totalPages,
        hasMore: page < totalPages, nextCursor: null,
        categories: ['全部', '开发工具', '效率'],
        sources: { ok: true, builtin: { count: 10 }, registry: {}, custom: customSources },
        items: filtered.slice(start, start + pageSize),
        network: { route: 'proxied', source: 'system-proxy', addressVerified: false, dns: 'proxy', fakeIp: true },
        ...(marketStale.on ? {
          stale: true,
          ...(marketStale.refreshing
            ? { refreshing: true }
            : { refreshError: { code: 'network', error: 'Registry 暂时不可达（fixture）' } }),
        } : {}),
      };
    }
    if (source.startsWith('custom:')) {
      return {
        ok: true, source, total: 1, hasMore: false, nextCursor: null,
        categories: ['全部'], sources: { ok: true, builtin: { count: 10 }, registry: {}, custom: customSources },
        items: [{ ...builtinItems[2], id: `${source}:fixture`, source, sourceLabel: 'Fixture Market', catalogId: 'fixture', name: 'Fixture Server', installName: 'fixture-server', trust: 'third-party', trustEvidence: '来源自述' }],
      };
    }
    const filtered = builtinItems.filter((i) => (!q || i.name.toLowerCase().includes(q) || i.description.includes(q))
      && (category === '全部' || i.category === category));
    const page = offset ? filtered.slice(offset) : filtered.slice(0, 2);
    const hasMore = filtered.length > offset + page.length;
    return {
      ok: true, source: 'builtin', total: filtered.length, hasMore, nextCursor: null,
      categories: ['全部', '开发工具', '效率'], sources: { ok: true, builtin: { count: 10 }, registry: {}, custom: customSources },
      items: page,
    };
  };

  w.fetch = async (url, opts = {}) => {
    const target = String(url);
    const method = (opts.method || 'GET').toUpperCase();
    let body = null;
    if (typeof opts.body === 'string') {
      try { body = JSON.parse(opts.body); } catch { body = null; }
    }
    calls.push({ target, method, body, mcpScope: opts.headers?.['X-Pi-Gui-Mcp-Workspace'] });
    const ok = (data) => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) });
    const pathOnly = target.split('?')[0];

    if (target === '/api/status') return ok({ ok: true, cwd: activeProject, hasProject: true });
    if (target === '/api/projects') return ok({ ok: true, active: activeProject, items: projectItems });
    if (target === '/api/projects/activate') {
      activeProject = body.path;
      return ok({ ok: true, cwd: activeProject });
    }
    if (target === '/api/mcp/servers' && method === 'GET') {
      if (staleConversation) return ok({ ok: false, code: 'workspace-stale', error: 'MCP 工作区不可用。' });
      if (serversGate) await serversGate;
      return ok(serversFail ? { ok: false, error: '读取 MCP 摘要失败（fixture）' } : summary);
    }
    if (target === '/api/mcp/servers' && method === 'POST') return ok({ ok: true, action: body?.action, name: body?.name });
    if (pathOnly === '/api/mcp/config' && method === 'POST') {
      if (body?.action === 'set-project-trust') {
        summary.trust = { trusted: body.trusted, requiresTrust: true };
        summary.runtime = null;
        trustPreview = { trusted: body.trusted, token: 'revoked-token' };
        return ok({ ok: true, trusted: body.trusted });
      }
      const action = body?.action;
      if (action === 'save') return ok({ ok: true, scope: body.scope, name: body.name, revision: 'rev-next', revisions: { user: 'rev-next', project: 'rev-project' }, backup: null });
      if (action === 'test') {
        const response = testResponse || { ok: true, connected: true, configured: true, loaded: null, state: 'connected', runtimeAt: new Date().toISOString(),
          server: { name: body.name, scope: body.scope, state: 'connected', tools: 3 }, code: '', revisions: { user: 'rev-user', project: 'rev-project' } };
        if (testGate) await testGate;
        return ok(response);
      }
      if (action === 'diagnose') {
        const response = diagnoseResponse || { ok: true, at: new Date().toISOString(), outcome: 'running', startError: null,
          missingEnv: [], exitCode: null, signal: null, stopped: true, elapsedMs: 10012, waitMs: 10000, stderr: null, stdout: null };
        if (diagnoseGate) await diagnoseGate;
        return ok(response);
      }
      if (action === 'set-enabled') {
        const server = summary.servers.find((s) => s.name === body.name);
        if (server) server.enabled = body.enabled;
        return ok({ ok: true, revisions: { user: 'rev-user', project: 'rev-project' } });
      }
      if (action === 'delete') {
        summary.servers = summary.servers.filter((s) => s.name !== body.name);
        return ok({ ok: true, revisions: { user: 'rev-user', project: 'rev-project' }, backup: null });
      }
      return ok({ ok: false, code: 'bad-action', error: '未知动作' });
    }
    if (target === '/api/mcp/config' && method === 'GET') return ok({ ok: true, revisions: { user: 'rev-user', project: 'rev-project' }, limits: {}, projectTrust: trustPreview });
    if (pathOnly === '/api/mcp/config' && method === 'GET') {
      const u = new URL(target, 'http://fixture');
      const name = u.searchParams.get('name');
      if (name === 'remote') {
        return ok({
          ok: true, scope: 'user', name: 'remote', revision: 'rev-user', trust: null, overrideOnly: false,
          entry: {
            type: 'http', command: null, args: [],
            url: forceUrlProtected ? null : 'https://example.com/mcp',
            urlPreview: 'https://example.com', urlProtected: forceUrlProtected,
            env: [], headers: [{ key: 'Authorization', value: null, reference: false, secret: true }],
            description: '远端服务', timeout: null, exposure: 'deferred', enabled: true, oauth: true, auth: false,
          },
        });
      }
      if (name === 'proj') {
        return ok({
          ok: true, scope: 'project', name: 'proj', revision: 'rev-project', trust: summary.trust, overrideOnly: false,
          entry: {
            type: 'stdio', command: 'node', url: null, args: ['tools/server.js'], cwd: 'tools',
            env: [], headers: [], description: '项目工具', timeout: null, exposure: 'deferred', enabled: true,
          },
        });
      }
      return ok({
        ok: true, scope: 'user', name: 'memory', revision: 'rev-user', trust: null, overrideOnly: false,
        entry: {
          type: 'stdio', command: 'npx', url: null,
          ...(forceArgsProtected
            ? { args: [], argsProtected: true, argsCount: 2 }
            : { args: ['-y', '@modelcontextprotocol/server-memory'] }),
          env: [
            { key: 'MEMORY_FILE_PATH', value: 'C:/data/memory.json', reference: false, secret: false },
            { key: 'API_TOKEN', value: null, reference: false, secret: true },
          ],
          headers: [], description: '长期记忆', timeout: null, exposure: 'deferred', enabled: true,
        },
      });
    }
    if (pathOnly === '/api/mcp/market/sources') {
      return ok({ ok: true, builtin: { count: 10 }, registry: {}, custom: customSources, categories: ['全部', '开发工具', '效率'] });
    }
    if (pathOnly === '/api/mcp/market' && method === 'GET' && target.includes('progress=1')) {
      return ok({ ok: true, ...marketProgress });
    }
    if (pathOnly === '/api/mcp/market' && method === 'GET') {
      const delay = marketDelay.ms(target);
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      if (marketFail.match(target)) {
        if (marketFail.throw) throw new Error('本地连接失败（fixture）');
        return ok({ ok: false, code: 'network', error: 'Registry 暂时不可达（fixture）', items: [] });
      }
      return ok(marketPayload(target));
    }
    if (pathOnly === '/api/mcp/market' && method === 'POST') {
      if (body?.action === 'install') {
        marketInstalls.push(body);
        return ok({
          ok: true, configured: true, connected: null, loaded: null, name: body.name, scope: body.scope,
          revisions: { user: 'rev-market-1', project: 'rev-project' },
          commandPreview: body.catalogId === 'filesystem' ? 'npx -y @modelcontextprotocol/server-filesystem C:/workspace' : '',
          dependencyProbe: [{ name: 'node', found: true }, { name: 'npx', found: true }], message: '配置已保存。',
        });
      }
      if (body?.action === 'add-source') {
        const source = { id: 'custom-1', name: 'Fixture Market', url: body.url };
        customSources = [source];
        return ok({ ok: true, source, count: 1 });
      }
      if (body?.action === 'remove-source') {
        customSources = customSources.filter((s) => s.id !== body.id);
        return ok({ ok: true });
      }
      return ok({ ok: false, code: 'bad-action', error: '未知动作' });
    }
    if (pathOnly === '/api/mcp/import' && method === 'GET') {
      return ok({
        ok: true,
        tools: [{ id: 'claude-desktop', name: 'Claude Desktop', path: '~/AppData/Claude/claude_desktop_config.json', detected: true, readable: true, count: 2, error: '' }],
        entries: [
          { id: 'claude-desktop:memory', source: 'claude-desktop', sourceLabel: 'Claude Desktop', name: 'memory', transport: 'stdio', commandSummary: 'npx -y @modelcontextprotocol/server-memory', urlPreview: '', argsCount: 2, envKeys: ['MEMORY_TOKEN'], headerKeys: [], status: 'importable', reason: '', code: '', conflicts: [{ kind: 'existing', scope: 'user', diff: [{ field: 'args', from: 1, to: 2 }, { field: 'env', added: ['MEMORY_TOKEN'], removed: [] }, { field: 'auth', from: '现有 OAuth / auth 配置', to: '会被移除', warn: true }] }] },
          { id: 'claude-desktop:leaky', source: 'claude-desktop', sourceLabel: 'Claude Desktop', name: 'leaky', transport: 'stdio', commandSummary: 'npx -y leaky', urlPreview: '', argsCount: 0, envKeys: ['API_KEY'], headerKeys: [], status: 'blocked', reason: '包含明文凭据', code: 'plaintext-secret', conflicts: [] },
        ],
        detected: 1, importable: 1, blocked: 1, trust: { trusted: true },
      });
    }
    if (pathOnly === '/api/mcp/import' && method === 'POST') {
      if (!body?.allowReplace) return ok({ ok: false, code: 'name-conflict', error: '“memory” 已经存在' });
      return ok({ ok: true, imported: [{ name: 'memory', scope: body.scope }], backup: null, revision: 'rev-next' });
    }
    if (target === '/api/sessions') return ok({ ok: true, sessions: [] });
    if (target === '/api/git/status') return ok({ ok: true, isRepo: true, files: [] });
    return ok({ ok: true, providers: [], counts: {}, plans: [], agents: [], models: [], sessions: [] });
  };
  w.piGuiDesktop = { browser: { open: async () => ({ ok: true }), close() {}, back() {}, forward() {}, stop() {}, reload() {}, openExternal() {}, setBounds() {}, setOccluded() {}, onState: () => () => {}, onNotice: () => () => {} } };
  w.eval(bundle(path.join(pub, 'app.js')).code);
  await tick(80);
  w.S.hasProject = true; w.S.bridgeState = 'ready'; w.S.restoring = false; w.applyProjectState();

  await check('页码窗口边界：1 / 2 / 7 / 8 / 9 / 20 页与首中末位置', () => {
    const window = (current, total) => w.mcpMarketInternals.paginationWindow(current, total).join(' ');
    assert.equal(window(1, 1), '1');
    assert.equal(window(1, 2), '1 2');
    assert.equal(window(4, 7), '1 2 3 4 5 6 7');
    assert.equal(window(1, 8), '1 2 3 4 … 7 8');
    assert.equal(window(1, 9), '1 2 3 4 … 8 9');
    assert.equal(window(5, 9), '1 2 3 4 5 6 7 8 9');
    assert.equal(window(9, 9), '1 2 … 6 7 8 9');
    assert.equal(window(1, 20), '1 2 3 4 … 19 20');
    assert.equal(window(10, 20), '1 2 … 8 9 10 11 12 … 19 20');
    assert.equal(window(20, 20), '1 2 … 17 18 19 20');
    for (const [current, total] of [[1, 9], [5, 9], [9, 9], [10, 20], [20, 20]]) {
      const items = w.mcpMarketInternals.paginationWindow(current, total);
      const numbers = items.filter((x) => typeof x === 'number');
      assert.equal(new Set(numbers).size, numbers.length, '不能有重复页码');
      assert.ok(numbers.every((p) => p >= 1 && p <= total), '不能越界');
      assert.equal(numbers[0], 1, '首页必须可访问');
      assert.equal(numbers[numbers.length - 1], total, '末页必须可访问');
      assert.ok(items.filter((x) => x === '…').length <= 2, '省略号不能滥用');
    }
  });

  const page = () => d.querySelector('.mcp-page');
  const cards = () => [...d.querySelectorAll('.mcp-server')];
  const clickText = (root, selector, text) => {
    const btn = [...root.querySelectorAll(selector)].find((b) => b.textContent.trim() === text);
    assert.ok(btn, `找不到按钮 ${text}`);
    btn.click();
    return btn;
  };
  const confirmYes = (text) => {
    const btn = [...$('confirmCard').querySelectorAll('button')].find((b) => b.textContent.trim() === text);
    assert.ok(btn, `确认框里找不到 ${text}`);
    btn.click();
  };
  const fieldTrigger = (root, field) => {
    const node = root.querySelector(`[data-field="${field}"]`);
    assert.ok(node, `找不到字段 ${field}`);
    return node;
  };
  const openFieldPicker = async (trigger) => {
    /* jsdom 没有布局：锚点矩形必须非零，portaled 菜单才不会立即收起。 */
    trigger.getBoundingClientRect = () => ({
      x: 100, y: 100, top: 100, bottom: 134, left: 100, right: 340, width: 240, height: 34, toJSON() {},
    });
    trigger.click();
    await tick(20);
    const menu = d.querySelector('.pi-anchored-menu.ds-picker-menu');
    assert.ok(menu, '字段选择器没有打开主题化 listbox');
    return menu;
  };
  const pickerOptionValues = (menu) => [...menu.querySelectorAll('[role="option"]')].map((node) => node.dataset.value);

  $('navMcp').click();
  await tick(160);

  await check('管理页打开真实 MCP 页面而不是旧扩展标签', () => {
    assert.equal($('workspace').dataset.workspaceView, 'settings');
    assert.equal($('workViewTitle').textContent, 'MCP 服务器');
    assert.ok(page());
    assert.equal(d.querySelector('.ext-tab[aria-selected="true"], .extensions-tab[aria-selected="true"]'), null);
  });

  await check('重开 / 关闭 MCP 页不会累积 Pi 就绪监听', async () => {
    const ready = 'pi-gui:capability-bridge-ready';
    const openCount = listenerCount(ready);
    $('navMcp').click();
    await tick(80);
    assert.equal(listenerCount(ready), openCount, 'reopening replaces the old page listener');
    $('settingsReturn').click();
    await tick(80);
    assert.equal(listenerCount(ready), openCount - 1, 'closing the page removes its listener');
    $('navMcp').click();
    await tick(80);
    assert.equal(listenerCount(ready), openCount, 'reopening restores exactly one');
  });

  await check('全局 / 项目分组、路径、状态与操作都来自真实摘要', () => {
    assert.equal(cards().length, 3);
    assert.ok(page().textContent.includes('~/.pi/agent/mcp.json'));
    assert.ok(page().textContent.includes('C:/workspace/.pi/mcp.json'));
    const status = (name) => d.querySelector(`.mcp-server[data-name="${name}"] .mcp-status-pill`).textContent.trim();
    assert.equal(status('memory'), '已连接');
    assert.equal(status('remote'), '需要授权');
    assert.equal(status('proj'), '未列出');
    assert.ok(d.querySelector('[data-focus-key="test:user:memory"]'));
    assert.ok(d.querySelector('[data-focus-key="edit:user:memory"]'));
    assert.ok(d.querySelector('[data-focus-key="delete:user:memory"]'));
    assert.ok(d.querySelector('[data-focus-key="auth:user:remote"]'));
  });

  await check('筛选计数、项目筛选与搜索保持一致', async () => {
    /* 范围筛选与技能页共用 createSegmentedControl：条数在 .ds-segment-count。 */
    const scope = d.querySelector('.mcp-toolbar .ds-segmented');
    assert.ok(scope, '范围筛选是共享分段控件');
    assert.equal(scope.getAttribute('role'), 'radiogroup');
    const projectPicker = d.querySelector('.mcp-toolbar .project-picker');
    assert.ok(projectPicker, '项目切换使用共享 project picker，而不是原生 select');
    assert.equal(d.querySelector('.mcp-toolbar select'), null);
    const projectTrigger = projectPicker.querySelector('.project-picker-trigger');
    assert.equal(projectTrigger.getAttribute('aria-label'), '切换当前项目，当前：Workspace');
    assert.equal(projectTrigger.getAttribute('aria-haspopup'), 'listbox');
    assert.equal(projectTrigger.textContent.trim(), 'Workspace');
    const counts = [...scope.querySelectorAll('.ds-segment-count')].map((n) => n.textContent);
    assert.deepEqual(counts, ['3', '2', '1']);
    assert.equal(scope.querySelector('[data-value="all"]').getAttribute('aria-checked'), 'true');
    d.querySelector('[data-focus-key="filter:user"]').click();
    await tick(20);
    assert.equal(d.querySelector('.mcp-toolbar .ds-segmented [data-value="user"]').getAttribute('aria-checked'), 'true');
    assert.equal(cards().length, 2);
    d.querySelector('[data-focus-key="filter:project"]').click();
    await tick(20);
    assert.deepEqual(cards().map((c) => c.dataset.name), ['proj']);
    d.querySelector('[data-focus-key="filter:all"]').click();
    await tick(20);

    const input = d.querySelector('#mcpServerSearch');
    input.focus();
    input.value = 'remote';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(20);
    assert.deepEqual(cards().map((c) => c.dataset.name), ['remote']);
    assert.equal(d.activeElement?.id, 'mcpServerSearch', '搜索后焦点必须留在输入框');
    assert.equal(d.activeElement.value, 'remote');

    d.querySelector('#mcpServerSearch').value = '';
    d.querySelector('#mcpServerSearch').dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(20);
    assert.equal(cards().length, 3);
  });

  await check('项目选择器：主题 listbox、键盘与选中状态', async () => {
    projectItems = [
      { name: 'Workspace', path: 'C:\\workspace' },
      { name: 'Second', path: 'C:\\second' },
    ];
    try {
      await w.loadProjects(); // 实际页面的侧栏也已登记 Second
      $('navMcp').click();
      await tick();
      const trigger = () => d.querySelector('.mcp-toolbar .project-picker-trigger');
      const options = () => [...d.querySelectorAll('.ds-picker-menu [role="option"]')];
      const key = (name) => d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', {
        key: name, bubbles: true, cancelable: true,
      }));
      assert.ok(trigger(), 'the toolbar has the shared project picker');
      /* jsdom has no layout: the anchored layer needs a real anchor rect. */
      trigger().getBoundingClientRect = () => ({
        x: 100, y: 100, top: 100, bottom: 134, left: 100, right: 340, width: 240, height: 34, toJSON() {},
      });
      trigger().click();
      await tick();
      const menu = d.querySelector('.pi-anchored-menu.ds-picker-menu');
      assert.ok(menu, 'the options are a themed listbox, not a native select popup');
      assert.equal(menu.parentElement, d.body, 'the menu is portaled above the settings card');
      assert.equal(menu.getAttribute('role'), 'listbox');
      assert.equal(trigger().getAttribute('aria-expanded'), 'true');
      assert.deepEqual(options().map((node) => node.textContent.trim()), ['Workspace', 'Second']);
      assert.equal(d.activeElement?.textContent.trim(), 'Workspace', 'opening starts on the current project');
      key('ArrowDown');
      assert.equal(d.activeElement?.textContent.trim(), 'Second');
      key('Home');
      assert.equal(d.activeElement?.textContent.trim(), 'Workspace');
      key('End');
      assert.equal(d.activeElement?.textContent.trim(), 'Second');
      key('Escape');
      await tick();
      assert.equal(d.querySelector('.pi-anchored-menu'), null);
      assert.equal(d.activeElement, trigger(), 'Escape returns focus to the trigger');
      trigger().click();
      await tick();
      key('Tab');
      await tick();
      assert.equal(d.querySelector('.pi-anchored-menu'), null);
      assert.equal(d.activeElement, trigger(), 'Tab closes without leaking focus');

      const switches = calls.filter((call) => call.target === '/api/projects/activate').length;
      trigger().click();
      await tick();
      options().find((node) => node.textContent.trim() === 'Second').click();
      await tick(40);
      const activation = calls.filter((call) => call.target === '/api/projects/activate');
      assert.equal(activation.length, switches + 1, '选择项目仍走既有的 activateProject');
      assert.equal(activation.at(-1).body?.path, 'C:\\second');
      assert.equal(w.S.cwd, 'C:\\second');
      assert.match(trigger().textContent, /Second/);
    } finally {
      projectItems = [{ name: 'Workspace', path: 'C:\\workspace' }];
      activeProject = projectItems[0].path;
      await w.loadStatus();
      await w.loadProjects();
      $('navMcp').click();
      await tick(80);
    }
  });

  await check('失效的会话作用域必须显式重选登记项目，不能自动回退 Classic', async () => {
    const card = d.createElement('div');
    d.body.append(card);
    const current = { conversationId: '10000000-0000-4000-8000-000000000000', projectPath: projectItems[0].path };
    let close;
    const start = calls.length;
    const scopes = () => calls.slice(start).filter(c => c.target === '/api/mcp/servers')
      .map(c => JSON.parse(decodeURIComponent(c.mcpScope)));
    try {
      staleConversation = true;
      w.openMcpSettings({ workspace: current, present: (build, dispose) => { close = dispose; build(card); } });
      await tick();
      assert.match(card.textContent, /MCP 工作区不可用/);
      clickText(card, 'button', '重试');
      await tick();
      assert.deepEqual(scopes(), Array(2).fill({ conversationId: current.conversationId }));
      const trigger = card.querySelector('.is-error .project-picker-trigger');
      assert.ok(trigger, '失效工作区应保留项目选择器');
      trigger.getBoundingClientRect = () => ({ top: 100, bottom: 134, left: 100, right: 340, width: 240, height: 34 });
      trigger.click();
      await tick();
      staleConversation = false;
      clickText(d, '.ds-picker-menu [role="option"]', 'Workspace');
      await tick();
      assert.deepEqual(scopes().at(-1), { project: current.projectPath });
      assert.ok(card.querySelector('.mcp-toolbar'));
      assert.ok(!calls.slice(start).some(c => c.method === 'POST'));
    } finally {
      staleConversation = false;
      close?.();
      card.remove();
    }
  });

  await check('项目选择器：没有项目列表时显示当前项目且不可打开', async () => {
    projectItems = [];
    try {
      $('navMcp').click();
      await tick();
      const trigger = d.querySelector('.mcp-toolbar .project-picker-trigger');
      assert.ok(trigger);
      assert.equal(trigger.disabled, true, 'a missing project list cannot pretend to switch');
      assert.match(trigger.textContent.trim(), /workspace|Workspace|未选择项目/);
      trigger.click();
      await tick();
      assert.equal(d.querySelector('.pi-anchored-menu'), null);
    } finally {
      projectItems = [{ name: 'Workspace', path: 'C:\\workspace' }];
      $('navMcp').click();
      await tick(80);
    }
  });

  await check('项目选择器：页面重绘会关闭旧菜单并归还焦点', async () => {
    projectItems = [
      { name: 'Workspace', path: 'C:\\workspace' },
      { name: 'Second', path: 'C:\\second' },
    ];
    try {
      $('navMcp').click();
      await tick();
      const open = () => {
        const trigger = d.querySelector('.mcp-toolbar .project-picker-trigger');
        trigger.getBoundingClientRect = () => ({
          x: 100, y: 100, top: 100, bottom: 134, left: 100, right: 340, width: 240, height: 34, toJSON() {},
        });
        trigger.click();
        return trigger;
      };
      const first = open();
      await tick();
      assert.ok(d.querySelector('.pi-anchored-menu.ds-picker-menu'));
      /* A background Pi restart re-renders the page while focus is inside the
       * portaled menu: the old menu must go and focus returns to the new trigger. */
      d.dispatchEvent(new w.CustomEvent('pi-gui:capability-bridge-ready'));
      await tick(40);
      assert.equal(d.querySelector('.pi-anchored-menu'), null, 'the old portaled menu does not outlive its trigger');
      const next = d.querySelector('.mcp-toolbar .project-picker-trigger');
      assert.notEqual(next, first, 'the toolbar was rebuilt');
      assert.equal(d.activeElement, next, 'focus returns to the project trigger instead of body');

      /* If the user is typing in the search box, that focus must win over the
       * rebuild (the menu closes, search keeps the caret). */
      open();
      await tick();
      const input = d.querySelector('#mcpServerSearch');
      input.focus();
      input.value = 'mem';
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
      await tick();
      assert.equal(d.querySelector('.pi-anchored-menu'), null);
      assert.equal(d.activeElement, d.querySelector('#mcpServerSearch'), 'search focus is preserved');
    } finally {
      projectItems = [{ name: 'Workspace', path: 'C:\\workspace' }];
      $('navMcp').click();
      await tick(80);
    }
  });

  await check('范围筛选：radiogroup 键盘语义、焦点与读屏状态', async () => {
    const group = () => d.querySelector('.mcp-toolbar .ds-segmented');
    const item = (value) => group().querySelector(`.ds-segment-item[data-value="${value}"]`);
    const active = () => [...group().querySelectorAll('.ds-segment-item')]
      .filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.dataset.value);
    const tabStops = () => [...group().querySelectorAll('.ds-segment-item')]
      .filter((b) => b.tabIndex === 0).map((b) => b.dataset.value);
    const key = (value, keyName, init = {}) => item(value)
      .dispatchEvent(new w.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init }));
    const counts = () => [...group().querySelectorAll('.ds-segment-count')].map((n) => n.textContent);

    /* 读屏与 Tab：组有名字、三项都是 radio、只有选中项在 Tab 顺序里。 */
    assert.equal(group().getAttribute('role'), 'radiogroup');
    assert.equal(group().getAttribute('aria-label'), '按范围筛选');
    assert.deepEqual([...group().querySelectorAll('.ds-segment-item')].map((b) => b.getAttribute('role')), ['radio', 'radio', 'radio']);
    assert.deepEqual([...group().querySelectorAll('.ds-segment-item')].map((b) => b.textContent.trim()), ['全部3', '全局2', '项目1']);
    assert.deepEqual(active(), ['all']);
    assert.deepEqual(tabStops(), ['all'], '整组只有一个 Tab 停靠点');

    /* 方向键：选中下一项、列表跟着变、重绘后焦点回到同一筛选项。 */
    item('all').focus();
    key('all', 'ArrowRight');
    await tick(20);
    assert.deepEqual(active(), ['user']);
    assert.deepEqual(cards().map((c) => c.dataset.name), ['memory', 'remote']);
    assert.deepEqual(tabStops(), ['user']);
    assert.equal(d.activeElement?.dataset.focusKey, 'filter:user', '重绘后焦点回到新选中项');
    assert.deepEqual(counts(), ['3', '2', '1'], '切换筛选不改变计数');

    key('user', 'End');
    await tick(20);
    assert.deepEqual(active(), ['project']);
    assert.deepEqual(cards().map((c) => c.dataset.name), ['proj']);
    assert.equal(d.activeElement?.dataset.focusKey, 'filter:project');

    key('project', 'ArrowRight'); // 末项回绕
    await tick(20);
    assert.deepEqual(active(), ['all'], 'wrap right selects all');
    assert.equal(cards().length, 3, 'wrap right shows all rows: '
      + cards().map((c) => c.dataset.name).join(',')
      + ' filter=' + (d.querySelector('.mcp-toolbar .ds-segmented .is-active')?.dataset.value || 'none'));
    key('all', 'ArrowLeft'); // 首项回绕
    await tick(20);
    assert.deepEqual(active(), ['project']);
    key('project', 'Home');
    await tick(20);
    assert.deepEqual(active(), ['all']);
    assert.equal(cards().length, 3);

    /* 鼠标点击同样保留焦点（jsdom 的 click 不自动聚焦，先 focus 模拟真实按钮）。 */
    item('user').focus();
    item('user').click();
    await tick(20);
    assert.deepEqual(active(), ['user']);
    assert.equal(d.activeElement?.dataset.focusKey, 'filter:user');

    /* 搜索与筛选组合：计数是全量，行只显示匹配项；工具栏重绘后要重新取输入框。 */
    const inputField = () => d.querySelector('#mcpServerSearch');
    let search = inputField();
    search.value = 'remote';
    search.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(20);
    assert.deepEqual(cards().map((c) => c.dataset.name), ['remote']);
    assert.deepEqual(counts(), ['3', '2', '1'], '搜索不改变全量计数');
    search = inputField();
    search.value = '';
    search.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(20);
    assert.equal(cards().length, 2, '清空搜索后仍停留在「全局」筛选');
    assert.deepEqual(tabStops(), ['user']);
    key('user', 'Home');
    await tick(20);
    assert.deepEqual(active(), ['all']);
    assert.equal(cards().length, 3);
    assert.deepEqual(tabStops(), ['all']);

    /* 修饰键不劫持，留给浏览器 / 系统。 */
    key('all', 'ArrowRight', { ctrlKey: true });
    await tick(20);
    assert.deepEqual(active(), ['all']);
  });

  await check('Pi 重启后重新读取 MCP 状态且不主动连接 server', async () => {
    const previousRuntime = summary.runtime;
    const statusReads = postBodies('/api/mcp/status').length;
    const reads = calls.filter((c) => c.target === '/api/mcp/servers' && c.method === 'GET').length;
    try {
      summary.runtime = null;
      d.dispatchEvent(new w.CustomEvent('pi-gui:capability-bridge-ready'));
      await tick();
      assert.equal(calls.filter((c) => c.target === '/api/mcp/servers' && c.method === 'GET').length, reads + 1);
      assert.doesNotMatch(d.querySelector('[data-name="memory"] .mcp-status-pill').textContent, /已连接/);
      assert.equal(postBodies('/api/mcp/status').length, statusReads);
    } finally {
      summary.runtime = previousRuntime;
      $('navMcp').click();
      await tick();
    }
  });

  await check('运行时刷新失败只在页顶说一次，行内标未验证', async () => {
    const previous = summary.runtime;
    try {
      summary.runtime = { ok: false, error: 'fixture runtime down' };
      $('navMcp').click();
      await tick();
      const banners = [...page().querySelectorAll('.mcp-banner.is-warn')].map((node) => node.textContent);
      assert.equal(banners.filter((text) => text.includes('运行时状态刷新失败')).length, 1, 'the reason appears once');
      const pills = [...page().querySelectorAll('.mcp-status-pill')].map((node) => node.textContent.trim());
      assert.ok(pills.length && pills.every((text) => text === '未验证'), pills.join(','));
      for (const row of page().querySelectorAll('.mcp-server')) {
        assert.doesNotMatch(row.textContent, /刷新失败/, 'the per-row status does not repeat the page-level failure');
      }
    } finally {
      summary.runtime = previous;
      $('navMcp').click();
      await tick();
    }
  });

  await check('原生 MCP 被扩展接管：只在页头说一次，不复制到每行，也不再请求能力报告', async () => {
    const previous = summary.native;
    try {
      summary.native = { state: 'replaced', reason: '扩展注册了 /mcp' };
      $('navMcp').click();
      await tick();
      assert.equal(page().querySelector('.mcp-report'), null, '页尾能力报告已移除');
      assert.equal(calls.filter((call) => call.target === '/api/mcp').length, 0, '不再请求 /api/mcp');
      const statusLines = page().querySelectorAll('.mcp-page-status');
      assert.equal(statusLines.length, 1, '只保留一条运行状态');
      assert.match(statusLines[0].textContent, /内置 MCP 由扩展接管/);
      const banners = [...page().querySelectorAll('.mcp-banner')].map((node) => node.textContent);
      assert.ok(!banners.some((text) => text.includes('内置 MCP')), '不再用黄色横幅重复同一条状态');
      for (const row of page().querySelectorAll('.mcp-server')) {
        assert.doesNotMatch(row.textContent, /内置 MCP 被扩展接管/);
        assert.doesNotMatch(row.querySelector('.mcp-status-pill')?.textContent || '', /接管/);
      }
      assert.equal(d.querySelector('[data-name="memory"] .mcp-status-pill').textContent.trim(), '已连接');
      assert.equal(d.querySelector('[data-name="proj"] .mcp-status-pill').textContent.trim(), '未列出');
      const memoryMeta = d.querySelector('[data-name="memory"] .mcp-server-meta').textContent;
      assert.match(memoryMeta, /3 个工具/);
      assert.doesNotMatch(memoryMeta, /已连接/, 'the status label is not repeated in the meta line');
    } finally {
      summary.native = previous;
      $('navMcp').click();
      await tick();
    }
  });

  await check('Pi 就绪后读取成功会清除上一次的 MCP 页面错误', async () => {
    try {
      serversFail = true;
      $('navMcp').click();
      await tick();
      assert.ok(page().querySelector('.mcp-empty.is-error'));
      serversFail = false;
      d.dispatchEvent(new w.CustomEvent('pi-gui:capability-bridge-ready'));
      await tick();
      assert.equal(page().querySelector('.mcp-empty.is-error'), null);
      assert.equal(cards().length, summary.servers.length);
    } finally {
      serversFail = false;
      $('navMcp').click();
      await tick();
    }
  });

  await check('新增表单拒绝空名称与明文凭据，不产生写请求', async () => {
    const before = postBodies('/api/mcp/config').length;
    const add = [...page().querySelectorAll('button')].find((b) => b.textContent.trim() === '新增');
    add.focus();
    add.click();
    await tick(20);
    let form = d.querySelector('.mcp-form-modal');
    assert.ok(form);
    form.querySelector('[data-field="save"]').click();
    await tick(20);
    assert.ok(form.textContent.includes('名称只能包含字母、数字、下划线和连字符'));

    clickText(form, 'button', 'HTTP 端点');
    await tick(20);
    form = d.querySelector('.mcp-form-modal');
    const name = form.querySelector('[data-field="name"]');
    name.value = 'leaky';
    name.dispatchEvent(new w.Event('input', { bubbles: true }));
    const url = form.querySelector('[data-field="url"]');
    url.value = 'https://example.com/mcp';
    url.dispatchEvent(new w.Event('input', { bubbles: true }));
    form.querySelector('[data-field="add-header"]').click();
    await tick(20);
    form = d.querySelector('.mcp-form-modal');
    const key = form.querySelector('[data-field="header-key-0"]');
    key.value = 'Authorization';
    key.dispatchEvent(new w.Event('input', { bubbles: true }));
    const value = form.querySelector('[data-field="header-value-0"]');
    value.value = 'Bearer sk-live-abcdef';
    value.dispatchEvent(new w.Event('input', { bubbles: true }));
    form.querySelector('[data-field="save"]').click();
    await tick(30);
    const after = d.querySelector('.mcp-form-modal');
    assert.ok(after.textContent.includes('看起来包含凭据'));
    assert.equal(postBodies('/api/mcp/config').length, before, '非法表单不能发写请求');
    clickText(after, 'button', '取消');
    assert.equal($('confirmLayer').hidden, false, '放弃未保存的改动前须确认');
    confirmYes('放弃修改');
    await tick(30);
  });

  await check('stdio 新增发送结构化配置与 revision 守卫', async () => {
    const add = [...page().querySelectorAll('button')].find((b) => b.textContent.trim() === '新增');
    add.click();
    await tick(20);
    const form = d.querySelector('.mcp-form-modal');
    const set = (field, value) => {
      const el = form.querySelector(`[data-field="${field}"]`);
      assert.ok(el, field);
      el.value = value;
      el.dispatchEvent(new w.Event('input', { bubbles: true }));
    };
    set('name', 'demo');
    set('description', 'Demo server');
    const exposure = fieldTrigger(form, 'exposure');
    assert.equal(exposure.tagName, 'BUTTON', 'exposure 是主题化 listbox 触发器，不再是原生 select');
    assert.equal(form.querySelector('select[data-field="exposure"]'), null);
    assert.equal(exposure.getAttribute('aria-haspopup'), 'listbox');
    assert.equal(exposure.dataset.value, 'codemode', '新条目默认 codemode');
    assert.equal(exposure.getAttribute('aria-label'), '工具暴露方式（exposure），当前：codemode（默认：按需代码模式）',
      '可访问名称同时说明字段与当前值');
    const menu = await openFieldPicker(exposure);
    assert.deepEqual(pickerOptionValues(menu), ['', 'codemode', 'deferred', 'direct', 'hidden']);
    assert.equal(menu.querySelector('[role="option"][aria-selected="true"]').dataset.value, 'codemode');
    menu.querySelector('[role="option"][data-value="hidden"]').click();
    await tick(20);
    assert.equal(exposure.dataset.value, 'hidden');
    assert.match(exposure.textContent, /hidden/, '触发器显示选中的 exposure');
    assert.match(exposure.getAttribute('aria-label'), /^工具暴露方式（exposure），当前：hidden/, '选值后可访问名称跟随当前值');
    form.querySelector('[data-field="add-arg"]').click();
    await tick(15);
    d.querySelector('.mcp-form-modal [data-field="args-0"]').value = '-y';
    d.querySelector('.mcp-form-modal [data-field="args-0"]').dispatchEvent(new w.Event('input', { bubbles: true }));
    d.querySelector('.mcp-form-modal [data-field="add-env"]').click();
    await tick(15);
    const f2 = d.querySelector('.mcp-form-modal');
    f2.querySelector('[data-field="env-key-0"]').value = 'DEMO_PATH';
    f2.querySelector('[data-field="env-key-0"]').dispatchEvent(new w.Event('input', { bubbles: true }));
    f2.querySelector('[data-field="env-value-0"]').value = 'C:/demo';
    f2.querySelector('[data-field="env-value-0"]').dispatchEvent(new w.Event('input', { bubbles: true }));
    f2.querySelector('[data-field="save"]').click();
    await tick(100);
    const posts = postBodies('/api/mcp/config').filter((b) => b.action === 'save');
    assert.equal(posts.length, 1, JSON.stringify(posts));
    const body = posts[0];
    assert.equal(body.scope, 'user');
    assert.equal(body.name, 'demo');
    assert.equal(body.transport, 'stdio');
    assert.equal(body.command, 'npx');
    assert.deepEqual(body.args, ['-y']);
    assert.deepEqual(body.env, [{ key: 'DEMO_PATH', value: 'C:/demo' }]);
    assert.equal(body.exposure, 'hidden');
    assert.equal(body.expectedRevision, 'rev-user');
    assert.equal(body.__expectedCwd, 'C:\\workspace');
    assert.equal(d.querySelector('.mcp-form-modal'), null);
    assert.ok(page().textContent.includes('配置已保存到'));
  });

  await check('切回自定义命令还原路径；慢保存期间阻止重复写入、改动与关闭，失败可恢复编辑', async () => {
    const original = w.fetch;
    const writes = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    w.fetch = async (url, opts = {}) => {
      if (url !== '/api/mcp/config' || opts.method !== 'POST') return original(url, opts);
      writes.push(JSON.parse(opts.body));
      await gate;
      return { ok: true, status: 200, json: async () => writes.length === 1
        ? { ok: false, error: '模拟保存失败' }
        : { ok: true, scope: 'user', name: 'manual', revision: 'own-write', revisions: { user: 'not-this-write' } } };
    };
    const form = () => d.querySelector('.mcp-form-modal');
    const set = (key, value, event = 'input') => {
      const input = fieldTrigger(form(), key);
      input.value = value;
      input.dispatchEvent(new w.Event(event, { bubbles: true }));
    };
    try {
      clickText(page(), 'button', '新增');
      await tick();
      set('name', 'manual');
      const choose = async value => {
        const trigger = fieldTrigger(form(), 'command-choice');
        assert.equal(trigger.getAttribute('aria-haspopup'), 'listbox');
        const menu = await openFieldPicker(trigger);
        menu.querySelector('[data-value="' + value + '"]').click();
        await tick(10);
        assert.equal(fieldTrigger(form(), 'command-choice').dataset.value, value);
      };
      await choose('custom');
      assert.equal(d.activeElement, fieldTrigger(form(), 'command-custom'));
      fieldTrigger(form(), 'save').click(); await tick(10);
      assert.equal(writes.length, 0, '空的自定义路径不能悄悄保存为 npx');
      assert.match(form().textContent, /请填写要启动的可执行文件/);
      set('command-custom', 'C:/tools/fixture.exe');
      await choose('uvx');
      assert.equal(form().querySelector('[data-field="command-custom"]'), null);
      await choose('custom');
      assert.equal(fieldTrigger(form(), 'command-custom').value, 'C:/tools/fixture.exe');
      const save = fieldTrigger(form(), 'save');
      save.click(); save.click();
      await tick();
      assert.equal(writes.length, 1);
      assert.equal(writes[0].command, 'C:/tools/fixture.exe');
      assert.equal(form().getAttribute('aria-busy'), 'true');
      assert.ok(fieldTrigger(form(), 'name').disabled);
      clickText(form(), 'button', 'HTTP 端点');
      clickText(form(), 'button', '取消');
      $('modal').click();
      assert.equal(fieldTrigger(form(), 'save'), save);
      assert.equal(writes.length, 1);
      release(); await tick();
      assert.equal(fieldTrigger(form(), 'name').disabled, false);
      assert.match(form().textContent, /模拟保存失败/);
      // 模拟提交锁前排队的编辑事件在请求发出后才送达；不能关闭更新的草稿。
      save.click();
      set('description', 'after-click');
      await tick();
      assert.equal(writes.length, 2);
      assert.equal(writes[1].description, '');
      assert.equal(fieldTrigger(form(), 'description').value, 'after-click');
      assert.match(form().textContent, /上一版已保存，当前修改尚未保存/);
      $('modal').click(); await tick();
      confirmYes('取消'); await tick();
      assert.equal(fieldTrigger(form(), 'name').value, 'manual');
      fieldTrigger(form(), 'save').click(); await tick();
      assert.equal(writes.length, 3);
      assert.equal(writes[2].description, 'after-click');
      assert.equal(writes[2].expectedRevision, 'own-write', '仅使用本次写入返回的 revision');
      assert.equal(writes[2].originalName, 'manual', '续存刚创建的条目，而非新建覆盖');
      assert.equal(form(), null);
    } finally {
      release(); w.fetch = original;
      if (!$('confirmLayer').hidden) confirmYes('取消');
      if (form()) {
        form().querySelector('.mcp-modal-head button').click();
        if (!$('confirmLayer').hidden) confirmYes('放弃修改');
      }
    }
  });

  await check('编辑续存绑定成功的改名与快照；后台刷新不能替草稿跳过旧版本', async () => {
    const original = w.fetch;
    const writes = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const form = () => d.querySelector('.mcp-form-modal');
    const set = (key, value) => {
      const input = fieldTrigger(form(), key);
      input.value = value;
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
    };
    let externallyUpdated = false;
    w.fetch = async (url, opts = {}) => {
      if (url !== '/api/mcp/config') return original(url, opts);
      if (opts.method !== 'POST') {
        if (!externallyUpdated) return original(url, opts);
        return { ok: true, status: 200, json: async () => ({ ok: true, revisions: { user: 'external-write' } }) };
      }
      const payload = JSON.parse(opts.body);
      writes.push(payload);
      if (writes.length === 1) {
        await gate;
        return { ok: true, status: 200, json: async () => ({
          ok: true, scope: 'user', name: 'renamed-memory', renamedFrom: 'memory', revision: 'own-rename',
        }) };
      }
      return { ok: false, status: 409, json: async () => ({
        ok: false, code: 'stale-config', error: '配置在其他窗口已更新',
      }) };
    };
    try {
      d.querySelector('[data-focus-key="edit:user:memory"]').click(); await tick();
      set('name', 'renamed-memory');
      set('description', '提交时的描述');
      fieldTrigger(form(), 'save').click();
      set('name', 'renamed-again');
      set('description', '迟到的描述');
      release(); await tick();
      assert.equal(writes[0].originalName, 'memory');
      assert.equal(writes[0].name, 'renamed-memory');
      assert.equal(writes[0].description, '提交时的描述');
      assert.equal(fieldTrigger(form(), 'name').value, 'renamed-again');
      assert.equal(fieldTrigger(form(), 'description').value, '迟到的描述');
      externallyUpdated = true;
      d.dispatchEvent(new w.Event('pi-gui:capability-bridge-ready'));
      await tick();
      fieldTrigger(form(), 'save').click();
      set('description', '错误返回前再次修改');
      await tick();
      assert.equal(writes[1].originalName, 'renamed-memory');
      assert.equal(writes[1].name, 'renamed-again');
      assert.equal(writes[1].expectedRevision, 'own-rename');
      assert.equal(writes[1].description, '迟到的描述');
      assert.match(form().textContent, /配置在其他窗口已更新.*关闭表单并刷新/);
      assert.equal(fieldTrigger(form(), 'description').value, '错误返回前再次修改');
      set('name', 'renamed-memory');
      set('description', '提交时的描述');
      form().querySelector('.mcp-modal-head button').click(); await tick();
      assert.equal(form(), null, '回到已保存快照后不应再提示放弃');
      assert.equal($('confirmLayer').hidden, true);
    } finally {
      release(); w.fetch = original;
      if (!$('confirmLayer').hidden) confirmYes('取消');
      if (form()) {
        form().querySelector('.mcp-modal-head button').click();
        if (!$('confirmLayer').hidden) confirmYes('放弃修改');
      }
      d.dispatchEvent(new w.Event('pi-gui:capability-bridge-ready'));
      await tick();
    }
  });

  await check('迟到编辑不采纳用于其它范围或条目的保存版本', async () => {
    const original = w.fetch;
    const form = () => d.querySelector('.mcp-form-modal');
    const confirmFrame = $('confirmLayer');
    const writes = [];
    let reply;
    w.fetch = async (url, opts = {}) => {
      if (url !== '/api/mcp/config' || opts.method !== 'POST') return original(url, opts);
      writes.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => reply };
    };
    try {
      for (const [scope, name, revision] of [['project', 'wrong-result', 'bad'], ['user', 'other', 'bad'], ['user', 'wrong-result', '']]) {
        clickText(page(), 'button', '新增'); await tick();
        const set = (field, value) => {
          const input = fieldTrigger(form(), field);
          input.value = value;
          input.dispatchEvent(new w.Event('input', { bubbles: true }));
        };
        set('name', 'wrong-result');
        reply = { ok: true, scope, name, revision };
        fieldTrigger(form(), 'save').click();
        set('description', '仍在表单内');
        await tick();
        assert.match(form().textContent, /无法核对上一版的保存结果/);
        assert.equal(fieldTrigger(form(), 'description').value, '仍在表单内');
        reply = { ok: false, code: 'stale-config', error: '配置已变化' };
        fieldTrigger(form(), 'save').click(); await tick();
        assert.equal(writes.at(-1).expectedRevision, 'rev-user');
        assert.equal(writes.at(-1).originalName, undefined);
        form().querySelector('.mcp-modal-head button').click(); await tick();
        confirmYes('放弃修改'); await tick();
        assert.equal(form(), null);
      }
    } finally {
      w.fetch = original;
      if (!confirmFrame.hidden) confirmYes('取消');
      if (form()) {
        form().querySelector('.mcp-modal-head button').click();
        if (!confirmFrame.hidden) confirmYes('放弃修改');
      }
    }
  });

  await check('覆盖同名条目后仍独立确认端点，取消不写第三次；再次保存不沿用旧授权', async () => {
    const original = w.fetch;
    const writes = [];
    const form = () => d.querySelector('.mcp-form-modal');
    w.fetch = async (url, opts = {}) => {
      if (url !== '/api/mcp/config' || opts.method !== 'POST') return original(url, opts);
      const data = JSON.parse(opts.body);
      writes.push(data);
      const payload = !data.allowReplace
        ? { ok: false, canReplace: true, code: 'name-conflict', error: 'fixture' }
        : !data.endpointAuthorization
          ? { ok: false, needsEndpointAuthorization: true, endpointChallenge: 'mock-' + writes.length,
            targetSummary: { scope: 'user', name: 'fixture', url: 'http://localhost:5555/mcp' } }
          : { ok: true, name: data.name, scope: data.scope };
      return { ok: true, status: 200, json: async () => payload };
    };
    try {
      clickText(page(), 'button', '新增');
      await tick();
      clickText(form(), 'button', 'HTTP 端点');
      for (const [field, value] of [['name', 'fixture'], ['url', 'http://localhost:5555/mcp']]) {
        const element = fieldTrigger(form(), field);
        element.value = value;
        element.dispatchEvent(new w.Event('input', { bubbles: true }));
      }
      for (const accept of [false, true]) {
        const save = fieldTrigger(form(), 'save');
        save.click(); await tick();
        assert.equal(save.disabled, true);
        confirmYes('覆盖保存'); await tick();
        assert.equal(save.disabled, true);
        assert.match($('confirmCard').textContent, /localhost:5555/);
        confirmYes(accept ? '授权并保存' : '取消');
        await tick();
        if (!accept) {
          assert.equal(writes.length, 2);
          assert.equal(save.disabled, false);
        }
      }
      assert.equal(form(), null);
      assert.equal(writes.length, 5);
      assert.deepEqual(writes[2], writes[0], '第二次保存须从未授权的草稿开始');
      assert.equal(writes[4].allowReplace, true);
      assert.equal(writes[4].endpointAuthorization, 'mock-4');
      assert.ok(writes.every(row => row.expectedRevision === 'rev-user'));
    } finally {
      w.fetch = original;
      if (!$('confirmLayer').hidden) confirmYes('取消');
      if (form()) {
        form().querySelector('.mcp-modal-head button').click();
        if (!$('confirmLayer').hidden) confirmYes('放弃修改');
      }
    }
  });

  await check('exposure 选择器：键盘移动、Enter 选择与 Escape/Tab 归还焦点', async () => {
    const before = postBodies('/api/mcp/config').length;
    const add = [...page().querySelectorAll('button')].find((b) => b.textContent.trim() === '新增');
    add.click();
    await tick(20);
    const form = d.querySelector('.mcp-form-modal');
    const trigger = fieldTrigger(form, 'exposure');
    trigger.getBoundingClientRect = () => ({
      x: 100, y: 100, top: 100, bottom: 134, left: 100, right: 340, width: 240, height: 34, toJSON() {},
    });
    const key = (name) => d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', {
      key: name, bubbles: true, cancelable: true,
    }));
    const menu = () => d.querySelector('.pi-anchored-menu.ds-picker-menu');
    trigger.focus();
    key('ArrowDown');
    await tick(20);
    assert.ok(menu(), '键盘方向键打开 listbox');
    assert.equal(d.activeElement?.dataset.value, 'codemode', '打开后焦点落在当前值');
    key('ArrowDown');
    assert.equal(d.activeElement?.dataset.value, 'deferred');
    key('End');
    assert.equal(d.activeElement?.dataset.value, 'hidden');
    key('Home');
    assert.equal(d.activeElement?.dataset.value, '');
    key('Escape');
    await tick(20);
    assert.equal(menu(), null, 'Escape 收起菜单');
    assert.equal(d.activeElement, trigger, 'Escape 把焦点还给触发器');
    assert.ok(d.querySelector('.mcp-form-modal'), 'Escape 只收菜单，不关闭整个表单');
    assert.equal(d.querySelector('.mcp-form-modal').querySelector('[data-field="exposure"]'), trigger);

    key('ArrowDown');
    await tick(20);
    assert.ok(menu());
    key('Tab');
    await tick(20);
    assert.equal(menu(), null, 'Tab 收起菜单');
    assert.equal(d.activeElement, trigger, 'Tab 把焦点还给触发器');

    key('ArrowDown');
    await tick(20);
    key('ArrowDown');
    key('Enter');
    await tick(20);
    assert.equal(menu(), null, 'Enter 选择后收起菜单');
    assert.equal(trigger.dataset.value, 'deferred', '键盘选择更新 draft 对应的值');
    assert.match(trigger.textContent, /deferred/);
    assert.equal(postBodies('/api/mcp/config').length, before, '选择 exposure 本身不写配置');

    /* 菜单开着时表单重绘：旧 picker 的 portal 节点必须跟着销毁，不能残留。 */
    trigger.focus();
    key('ArrowDown');
    await tick(20);
    assert.ok(menu(), '再次打开菜单');
    clickText(d.querySelector('.mcp-form-modal'), 'button', 'HTTP 端点');
    await tick(30);
    assert.equal(menu(), null, '表单重绘会销毁旧 picker 的菜单');
    assert.ok(d.querySelector('.mcp-form-modal'), '重绘不关闭表单');
    const refreshed = d.querySelector('.mcp-form-modal [data-field="exposure"]');
    assert.equal(refreshed.dataset.value, 'deferred', '重绘保留 draft 里的 exposure');
    clickText(d.querySelector('.mcp-form-modal'), 'button', '取消');
    assert.equal($('confirmLayer').hidden, false, '放弃未保存的改动前须确认');
    confirmYes('放弃修改');
    await tick(30);
    assert.equal(d.querySelector('.pi-anchored-menu'), null, '关闭表单后没有残留菜单');
  });

  await check('新增弹窗：头部/正文/底部三段，正文独立滚动，窄窗口不溢出', async () => {
    const add = [...page().querySelectorAll('button')].find((b) => b.textContent.trim() === '新增');
    add.click();
    await tick(30);
    const form = d.querySelector('.mcp-form-modal');
    assert.ok(form.querySelector('.mcp-modal-head'));
    const body = form.querySelector('.mcp-modal-body');
    assert.ok(body, '正文必须是独立的滚动容器');
    const foot = form.querySelector('.mcp-modal-foot');
    assert.ok(foot, '保存 / 取消按钮在固定底部');
    assert.ok(foot.querySelector('[data-field="save"]'));
    assert.ok(body.contains(form.querySelector('[data-field="name"]')));
    assert.equal(foot.contains(form.querySelector('[data-field="name"]')), false);
    const css = fs.readFileSync(path.join(pub, 'mcp.css'), 'utf8');
    const bodyRule = css.match(/\.mcp-modal-body\s*\{[^}]*\}/);
    assert.ok(bodyRule && /overflow:\s*auto/.test(bodyRule[0]), '正文需要 overflow:auto');
    assert.ok(/\.modal-card\.mcp-form-modal[\s\S]*?max-height:\s*min\(88vh,\s*900px\)/.test(css));
    assert.ok(/width:\s*min\(640px,\s*calc\(100vw - 40px\)\)/.test(css), '窄窗口要按视口收缩');
    form.querySelector('.mcp-modal-head button')?.click();
    await tick(30);
    assert.equal(d.querySelector('.mcp-form-modal'), null);
  });

  await check('编辑回填非敏感值，敏感值只以 keep 回传', async () => {
    d.querySelector('[data-focus-key="edit:user:memory"]').click();
    await tick(80);
    const form = d.querySelector('.mcp-form-modal');
    assert.ok(form, '编辑表单应已打开');
    assert.equal(form.querySelector('[data-field="name"]').value, 'memory');
    assert.equal(form.querySelector('[data-field="description"]').value, '长期记忆');
    assert.equal(form.querySelector('[data-field="args-1"]').value, '@modelcontextprotocol/server-memory');
    assert.equal(form.querySelector('[data-field="env-key-0"]').value, 'MEMORY_FILE_PATH');
    assert.equal(form.querySelector('[data-field="env-value-0"]').value, 'C:/data/memory.json');
    assert.equal(form.querySelector('[data-field="env-key-1"]').value, 'API_TOKEN');
    assert.equal(form.querySelector('[data-field="env-value-1"]').value, '');
    assert.ok(form.querySelector('[data-field="env-value-1"]').placeholder.includes('已设置'));
    const exposureTrigger = fieldTrigger(form, 'exposure');
    assert.equal(exposureTrigger.dataset.value, 'deferred', '编辑时必须回填原 exposure');
    assert.match(exposureTrigger.textContent, /deferred/);
    const exposureMenu = await openFieldPicker(exposureTrigger);
    assert.equal(exposureMenu.querySelector('[role="option"][aria-selected="true"]').dataset.value, 'deferred');
    exposureTrigger.click();
    await tick(20);
    assert.equal(d.querySelector('.pi-anchored-menu'), null, '再次点击触发器收起菜单');
    const desc = form.querySelector('[data-field="description"]');
    desc.value = '更新后的记忆';
    desc.dispatchEvent(new w.Event('input', { bubbles: true }));
    form.querySelector('[data-field="save"]').click();
    await tick(100);
    const body = postBodies('/api/mcp/config').filter((b) => b.action === 'save').at(-1);
    assert.equal(body.originalName, 'memory');
    assert.equal(body.description, '更新后的记忆');
    assert.equal(body.exposure, 'deferred', '普通编辑不能把未改动的 exposure 冲掉');
    assert.deepEqual(body.env, [
      { key: 'MEMORY_FILE_PATH', value: 'C:/data/memory.json' },
      { key: 'API_TOKEN', keep: true },
    ]);
    assert.equal(body.expectedRevision, 'rev-user');
  });

  await check('含凭据的 args 不回填，保存时省略以免改写原值', async () => {
    forceArgsProtected = true;
    d.querySelector('[data-focus-key="edit:user:memory"]').click();
    await tick(80);
    const form = d.querySelector('.mcp-form-modal');
    assert.ok(form, '编辑表单应已打开');
    assert.equal(form.querySelector('[data-field="args-0"]'), null, '不应回填任何参数');
    assert.ok(form.textContent.includes('原有参数含疑似敏感值'));
    assert.ok(form.textContent.includes('清空并重写参数'));
    const desc = form.querySelector('[data-field="description"]');
    desc.value = '保持参数不变';
    desc.dispatchEvent(new w.Event('input', { bubbles: true }));
    form.querySelector('[data-field="save"]').click();
    await tick(100);
    const body = postBodies('/api/mcp/config').filter((b) => b.action === 'save').at(-1);
    assert.equal(body.description, '保持参数不变');
    assert.equal(Object.prototype.hasOwnProperty.call(body, 'args'), false, '受保护时不应把空参数写回');
    forceArgsProtected = false;
  });

  await check('含凭据的 URL 留空保存时发送 keepUrl，不改写原地址', async () => {
    forceUrlProtected = true;
    d.querySelector('[data-focus-key="edit:user:remote"]').click();
    await tick(80);
    const form = d.querySelector('.mcp-form-modal');
    assert.ok(form, '编辑表单应已打开');
    const urlInput = form.querySelector('[data-field="url"]');
    assert.equal(urlInput.value, '', '敏感 URL 不应回填');
    assert.ok(form.textContent.includes('留空表示保留原地址'), form.textContent.slice(0, 300));
    const desc = form.querySelector('[data-field="description"]');
    desc.value = '只改描述';
    desc.dispatchEvent(new w.Event('input', { bubbles: true }));
    form.querySelector('[data-field="save"]').click();
    await tick(100);
    const body = postBodies('/api/mcp/config').filter((b) => b.action === 'save').at(-1);
    assert.equal(body.keepUrl, true);
    assert.equal(Object.prototype.hasOwnProperty.call(body, 'url'), false, '受保护时不能发送空 URL');
    assert.equal(body.description, '只改描述');
    forceUrlProtected = false;
  });

  await check('测试连接真的调用 test 动作并区分“已连接”', async () => {
    const before = postBodies('/api/mcp/config').filter((b) => b.action === 'test').length;
    d.querySelector('[data-focus-key="test:user:memory"]').click();
    await tick(100);
    const after = postBodies('/api/mcp/config').filter((b) => b.action === 'test');
    assert.equal(after.length, before + 1);
    assert.equal(after.at(-1).name, 'memory');
    assert.equal(after.at(-1).scope, 'user');
    assert.ok(page().textContent.includes('连接来自独立的 pi mcp list'));
  });

  await check('测试连接无法查询时显示未知，不冒充“未连接”', async () => {
    testResponse = { ok: false, code: 'list-timeout', error: 'pi mcp list 超时', connected: null, loaded: null };
    d.querySelector('[data-focus-key="test:user:memory"]').click();
    await tick(100);
    assert.ok(page().textContent.includes('连接状态未知'), page().textContent.slice(0, 200));
    assert.ok(!page().textContent.includes('未连接：'), '未知不能显示成连接失败');
    testResponse = null;
  });

  const memoryTest = () => d.querySelector('[data-focus-key="test:user:memory"]');
  const memoryRow = () => memoryTest().closest('.mcp-server');
  await check('可停止等待 MCP 测试，迟到结果不盖住状态，并可重新测试', async () => {
    let release;
    const originalFetch = w.fetch;
    let signal;
    try {
      testGate = new Promise(resolve => { release = resolve; });
      w.fetch = (url, opts = {}) => {
        if (url === '/api/mcp/config' && opts.method === 'POST' && JSON.parse(opts.body).action === 'test') signal = opts.signal;
        return originalFetch(url, opts);
      };
      memoryTest().click();
      const cancel = memoryRow().querySelector('button[aria-label="停止等待 memory 的连接测试"]');
      assert.ok(cancel);
      cancel.focus(); cancel.click();
      assert.equal(signal?.aborted, true);
      assert.equal(d.activeElement, memoryTest());
      assert.match(memoryRow().textContent, /已停止等待/);
      release(); testGate = null;
      await tick();
      assert.match(memoryRow().textContent, /已停止等待/, '迟到的成功结果不覆盖停止等待');
      memoryTest().click(); await tick();
      assert.match(memoryRow().textContent, /已连接/);
    } finally {
      testGate = null; release?.(); w.fetch = originalFetch; await tick();
      $('navMcp').click(); await tick();
    }
  });

  await check('MCP 测试等待有上限，网络无响应也会解除等待', async () => {
    let release;
    const nativeTimer = w.setTimeout;
    try {
      testGate = new Promise(resolve => { release = resolve; });
      w.setTimeout = (fn, wait, ...args) => nativeTimer.call(w, fn, wait === 35000 ? 5 : wait, ...args);
      memoryTest().click();
      w.setTimeout = nativeTimer;
      await tick();
      assert.match(memoryRow().textContent, /等待连接测试结果超时/);
      assert.notEqual(memoryTest().getAttribute('aria-busy'), 'true');
      release(); testGate = null;
      await tick();
      assert.match(memoryRow().textContent, /等待连接测试结果超时/);
    } finally {
      testGate = null; release?.(); w.setTimeout = nativeTimer; await tick();
      $('navMcp').click(); await tick();
    }
  });

  const failure = (name = 'memory') => ({
    ok: false, configured: true, connected: false, loaded: null, code: 'connect-failed', state: 'failed', runtimeAt: new Date().toISOString(),
    listExitCode: 17, stderr: 'SECRET-TEST', error: 'SECRET-TEST C:/private/secret',
    server: { name, scope: 'user', state: 'failed', transport: name === 'memory' ? 'stdio' : 'http', error: 'SECRET-TEST' },
  });
  await check('连接失败定位到实际范围和服务，重试清旧结果，不碰聊天栏', async () => {
    const old = $('statusText').textContent;
    let release;
    try {
      $('statusText').textContent = '聊天状态不应被改写';
      testGate = new Promise(resolve => { release = resolve; });
      testResponse = failure();
      memoryTest().focus(); memoryTest().click();
      assert.equal($('statusText').textContent, '聊天状态不应被改写');
      assert.match(memoryRow().textContent, /正在测试连接/);
      const before = postBodies('/api/mcp/config').length;
      memoryTest().click();
      assert.equal(postBodies('/api/mcp/config').length, before, '重复点击不能启动第二次测试');
      release(); testGate = null;
      await tick();
      assert.equal(d.activeElement, memoryTest());
      assert.match(memoryRow().querySelector('.mcp-status-pill.is-err').textContent, /连接失败/);
      assert.match(memoryRow().querySelector('.mcp-server-status-text.is-err').textContent, /命令/);
      assert.match(memoryRow().textContent, /pi mcp list 退出码 17/);
      assert.match(memoryRow().textContent, /不是单个服务/);
      assert.doesNotMatch(memoryRow().textContent, /已连接/);
      assert.match(page().querySelector('.mcp-banner.is-err').textContent, /全局.*memory.*连接失败/);
      assert.doesNotMatch(page().querySelector('.mcp-banners').textContent, /重启|信任|reload|没有返回结果/);
      assert.doesNotMatch(d.body.textContent, /SECRET-TEST|C:\/private/);
      d.querySelector('[data-focus-key="filter:project"]').click();
      assert.equal(memoryTest(), null);
      d.querySelector('[data-focus-key="locate-test"]').click();
      assert.equal(d.activeElement, memoryTest());
      assert.equal(postBodies('/api/mcp/config').length, before, '定位不能自动重试');
      testResponse = null;
      memoryTest().click();
      await tick();
      assert.match(memoryRow().textContent, /已连接/);
      assert.equal(page().querySelector('[data-focus-key="locate-test"]'), null);
    } finally {
      testGate = null; release?.(); testResponse = null; await tick();
      $('statusText').textContent = old;
      $('navMcp').click(); await tick();
    }
  });

  await check('stdio 列表、测试与详情区分列表退出码和服务退出码，服务退出码指向诊断启动，只显示固定线索', async () => {
    const old = summary.runtime;
    // 列表行和页顶横幅叫人去详情；详情窗口里按钮就在下方，不能再说“在详情中”。
    const verify = (el, where = 'row') => {
      assert.match(el.textContent, /pi mcp list 退出码 1\D/);
      if (where === 'modal') {
        assert.match(el.textContent, /服务退出码可点下方“诊断启动”查看/);
        assert.doesNotMatch(el.textContent, /在详情中/);
      } else {
        assert.match(el.textContent, /服务退出码可在详情中“诊断启动”查看/);
      }
      assert.doesNotMatch(el.textContent, /服务退出码未知|原文已隐藏/);
      assert.match(el.textContent, /stderr.*模块/);
      assert.doesNotMatch(el.textContent, /SECRET-TEST|退出码 97/);
    };
    try {
      testResponse = failure();
      testResponse.listExitCode = 1;
      Object.assign(testResponse.server, { stdioHint: 'module-missing', stderr: 'SECRET-TEST 退出码 97' });
      summary.runtime = { ok: true, exitCode: 1, servers: [{ ...testResponse.server, transportType: 'stdio' }] };
      $('navMcp').click(); await tick();
      verify(memoryRow());
      d.querySelector('[data-focus-key="detail:user:memory"]').click(); await tick();
      const modal = d.querySelector('.mcp-detail-modal');
      verify(modal.querySelector('.mcp-detail-status'), 'modal');
      clickText(modal.querySelector('.mcp-modal-foot-actions'), 'button', '测试连接'); await tick();
      verify(modal.querySelector('.mcp-detail-status'), 'modal');
      verify(memoryRow());
      verify(page().querySelector('.mcp-banner.is-err'));
    } finally {
      testResponse = null; summary.runtime = old;
      const foot = d.querySelector('.mcp-detail-modal .mcp-modal-foot-actions');
      if (foot) clickText(foot, 'button', '关闭');
      $('navMcp').click(); await tick();
    }
  });

  await check('详情显示后端给出的错误输出：紧跟状态、可键盘滚动、标出截断，测试中隐藏旧输出，形状不对不渲染', async () => {
    const old = summary.runtime;
    let release;
    const modal = () => d.querySelector('.mcp-detail-modal');
    const errorBox = () => modal()?.querySelector('.mcp-detail-output');
    const openMemory = async () => { d.querySelector('[data-focus-key="detail:user:memory"]').click(); await tick(); };
    const closeDetail = async () => { clickText(modal().querySelector('.mcp-modal-foot-actions'), 'button', '关闭'); await tick(); };
    try {
      summary.runtime = { ok: true, exitCode: 1, servers: [{
        name: 'memory', scope: 'user', state: 'failed', transportType: 'stdio', stdioHint: 'stderr',
        errorDetail: { text: 'MCP connection closed\nError: listen failed at ~\\demo\\server.js', truncated: true, raw: 'SECRET-TEST' },
        stderr: 'SECRET-TEST',
      }] };
      $('navMcp').click(); await tick();
      assert.match(memoryRow().textContent, /stderr 输出见详情/);
      assert.doesNotMatch(memoryRow().textContent, /listen failed/, '行内只给线索，原文只在详情');
      await openMemory();
      const box = errorBox();
      assert.ok(box && !box.hidden, '有 errorDetail 时显示错误输出');
      assert.match(box.querySelector('h4').textContent, /Pi 报告的错误/);
      const code = box.querySelector('code.mcp-detail-output-text');
      assert.equal(code.textContent, 'MCP connection closed\nError: listen failed at ~\\demo\\server.js');
      assert.equal(code.tabIndex, 0, '滚动区可用键盘到达');
      assert.equal(code.getAttribute('role'), 'region');
      assert.match(code.getAttribute('aria-label'), /memory/);
      assert.match(box.textContent, /只显示最后一部分/);
      const parts = [...modal().querySelector('.mcp-modal-body').children];
      const at = sel => parts.indexOf(modal().querySelector(sel));
      assert.ok(at('.mcp-detail-status') < at('.mcp-detail-output'), '错误输出排在状态之后');
      assert.ok(at('.mcp-detail-output') < at('.mcp-detail-grid'), '错误输出排在配置明细之前');
      assert.doesNotMatch(modal().textContent, /SECRET-TEST/);
      const detailStatus = modal().querySelector('.mcp-detail-status').textContent;
      assert.match(detailStatus, /stderr 输出见下方/, '详情里指向下方的输出，不再说“见详情”');
      assert.doesNotMatch(detailStatus, /见详情|在详情中/);

      testGate = new Promise(resolve => { release = resolve; });
      testResponse = failure();
      testResponse.server.errorDetail = { text: 'MCP connection closed\nfresh failure', truncated: false };
      clickText(modal().querySelector('.mcp-modal-foot-actions'), 'button', '测试连接'); await tick();
      assert.equal(errorBox().hidden, true, '测试进行中不显示上一轮的错误');
      release(); testGate = null; await tick();
      assert.equal(errorBox().querySelector('code').textContent, 'MCP connection closed\nfresh failure', '测试结果优先于上次刷新的报告');
      assert.doesNotMatch(errorBox().textContent, /只显示最后一部分/);
      testResponse = null;
      clickText(modal().querySelector('.mcp-modal-foot-actions'), 'button', '测试连接'); await tick();
      assert.equal(errorBox().hidden, true, '测试成功后不再显示错误输出');
      await closeDetail();

      for (const errorDetail of ['MCP connection closed SECRET-TEST', { text: 42 }, { text: '' }, ['SECRET-TEST'], null]) {
        summary.runtime = { ok: true, servers: [{ name: 'memory', scope: 'user', state: 'failed', transportType: 'stdio', errorDetail }] };
        $('navMcp').click(); await tick();
        await openMemory();
        assert.equal(errorBox().hidden, true, `形状不对不渲染：${JSON.stringify(errorDetail)}`);
        assert.doesNotMatch(modal().textContent, /SECRET-TEST/);
        await closeDetail();
      }
    } finally {
      testGate = null; release?.(); testResponse = null; summary.runtime = old;
      const foot = d.querySelector('.mcp-detail-modal .mcp-modal-foot-actions');
      if (foot) clickText(foot, 'button', '关闭');
      $('navMcp').click(); await tick();
    }
  });

  await check('诊断启动先确认将运行的命令，单次请求带两份配置版本，结果只按闭集字段显示', async () => {
    let release;
    const diagnoseBodies = () => postBodies('/api/mcp/config').filter((b) => b.action === 'diagnose');
    const modal = () => d.querySelector('.mcp-detail-modal');
    const diagnoseButton = () => modal()?.querySelector('[data-focus-key="diagnose:user:memory"]');
    const diagnosis = () => modal()?.querySelector('.mcp-detail-diagnosis');
    const run = async (response) => {
      diagnoseResponse = response;
      diagnoseButton().click(); await tick();
      confirmYes('运行诊断'); await tick();
      return diagnosis().textContent;
    };
    try {
      d.querySelector('[data-focus-key="detail:user:memory"]').click(); await tick();
      assert.ok(diagnoseButton(), 'stdio 详情提供诊断启动');
      assert.equal(diagnosis().hidden, true, '运行前不占位');
      const before = diagnoseBodies().length;
      diagnoseButton().click(); await tick();
      const card = $('confirmCard').textContent;
      assert.match(card, /诊断启动 memory？/);
      assert.match(card, /npx -y @modelcontextprotocol\/server-memory/, '确认框列出将运行的命令');
      assert.match(card, /最多等待 10 秒/);
      assert.match(card, /只诊断你信任的服务/);
      confirmYes('取消'); await tick();
      assert.equal(diagnoseBodies().length, before, '取消不运行');
      assert.equal(diagnosis().hidden, true);

      diagnoseGate = new Promise(resolve => { release = resolve; });
      diagnoseResponse = {
        ok: true, outcome: 'exited', exitCode: 3, signal: null, elapsedMs: 412, waitMs: 10000,
        stderr: { text: 'Error: Cannot find module ~\\demo\\missing.js\nAPI_KEY=[已隐藏]', truncated: false }, stdout: null,
        command: 'SECRET-TEST', env: { TOKEN: 'SECRET-TEST' },
      };
      diagnoseButton().click(); await tick();
      confirmYes('运行诊断'); await tick();
      assert.equal(diagnoseButton().getAttribute('aria-busy'), 'true');
      assert.match(diagnosis().textContent, /正在运行/);
      diagnoseButton().click(); await tick();
      assert.equal($('confirmCard').textContent.includes('诊断启动 memory'), false, '运行中再点不弹第二个确认');
      assert.equal(diagnoseBodies().length, before + 1, '运行中不能启动第二次');
      const body = diagnoseBodies().at(-1);
      assert.deepEqual(body, {
        action: 'diagnose', scope: 'user', name: 'memory',
        expectedRevisions: { user: 'rev-user', project: 'rev-project' }, __expectedCwd: 'C:\\workspace',
      }, '请求只带范围、名字和两份配置版本，命令由后端从 mcp.json 读取');
      release(); diagnoseGate = null; await tick();
      assert.match(diagnosis().textContent, /进程退出，退出码 3/);
      assert.match(diagnosis().textContent, /启动后 0\.4 秒退出/);
      assert.equal(diagnosis().querySelector('code.mcp-detail-output-text').textContent,
        'Error: Cannot find module ~\\demo\\missing.js\nAPI_KEY=[已隐藏]');
      assert.match(diagnosis().querySelector('code').getAttribute('aria-label'), /memory 诊断启动的 stderr/);
      assert.equal(diagnoseButton().getAttribute('aria-busy'), 'false');
      assert.doesNotMatch(modal().textContent, /SECRET-TEST/);

      for (const [response, pattern] of [
        [{ ok: true, outcome: 'running', stopped: true, exitCode: null, elapsedMs: 10010, waitMs: 10000, stderr: null, stdout: null }, /10 秒内没有退出.*诊断进程已结束/],
        [{ ok: true, outcome: 'running', stopped: false, elapsedMs: 15010, waitMs: 10000 }, /未能确认诊断进程已结束/],
        [{ ok: true, outcome: 'exited', exitCode: 0, elapsedMs: 120, waitMs: 10000 }, /退出码 0.*没有等待 Pi 的 MCP 握手/],
        [{ ok: true, outcome: 'exited', exitCode: null, signal: 'SIGTERM', elapsedMs: 50, waitMs: 10000 }, /信号 SIGTERM/],
        [{ ok: true, outcome: 'not-started', startError: 'not-found', stderr: null }, /找不到命令/],
        [{ ok: true, outcome: 'not-started', startError: 'cwd-missing' }, /工作目录不存在/],
        [{ ok: true, outcome: 'not-started', startError: 'env-missing', missingEnv: ['MEMORY_TOKEN', '<img src=x>'] }, /缺少环境变量.*MEMORY_TOKEN 没有设置/],
        [{ ok: false, code: 'command-value', key: 'API_TOKEN', error: 'SECRET-TEST' }, /环境变量 API_TOKEN 使用 !命令 取值/],
        [{ ok: false, code: 'command-value', key: '<b>SECRET-TEST</b>' }, /有环境变量使用 !命令 取值/],
        [{ ok: false, code: 'stale-config', error: 'SECRET-TEST' }, /配置在打开详情后发生了变化/],
        [{ ok: false, code: 'busy' }, /另一项诊断启动还在进行/],
        [{ ok: false, code: 'SECRET-TEST', error: 'SECRET-TEST' }, /诊断启动未完成，请重试/],
        [{ ok: false, network: true, error: 'SECRET-TEST' }, /诊断未完成.*本地请求/],
        [{ ok: true, outcome: 'SECRET-TEST' }, /诊断结果无法识别/],
      ]) {
        const text = await run(response);
        assert.match(text, pattern, JSON.stringify(response));
        assert.doesNotMatch(modal().textContent, /SECRET-TEST|<img|<b>/);
      }
      assert.equal(diagnosis().querySelector('code'), null, '没有输出时不留空的输出框');

      diagnoseGate = new Promise(resolve => { release = resolve; });
      diagnoseResponse = { ok: true, outcome: 'exited', exitCode: 3, elapsedMs: 100, waitMs: 10000, stderr: { text: 'late diagnose output', truncated: false } };
      diagnoseButton().click(); await tick();
      confirmYes('运行诊断'); await tick();
      clickText(modal().querySelector('.mcp-modal-foot-actions'), 'button', '关闭'); await tick();
      release(); diagnoseGate = null; await tick();
      assert.doesNotMatch(d.body.textContent, /late diagnose output/, '关闭详情后迟到的结果丢弃');
      d.querySelector('[data-focus-key="detail:user:memory"]').click(); await tick();
      assert.equal(diagnosis().hidden, true, '重开的详情不带旧结果');
      assert.notEqual(diagnoseButton().getAttribute('aria-busy'), 'true');
    } finally {
      diagnoseGate = null; release?.(); diagnoseResponse = null; await tick();
      if ($('confirmCard').textContent.includes('诊断启动')) confirmYes('取消');
      const foot = d.querySelector('.mcp-detail-modal .mcp-modal-foot-actions');
      if (foot) clickText(foot, 'button', '关闭');
      $('navMcp').click(); await tick();
    }
  });

  await check('诊断启动只给 stdio：HTTP 没有入口，项目条目仅在项目已信任时提供，确认框列出工作目录', async () => {
    const trust = summary.trust;
    const modal = () => d.querySelector('.mcp-detail-modal');
    const closeDetail = async () => { clickText(modal().querySelector('.mcp-modal-foot-actions'), 'button', '关闭'); await tick(); };
    try {
      d.querySelector('[data-focus-key="detail:user:remote"]').click(); await tick();
      assert.equal(modal().querySelector('[data-focus-key^="diagnose:"]'), null, 'HTTP 服务没有诊断启动');
      assert.equal(modal().querySelector('.mcp-detail-diagnosis'), null);
      await closeDetail();

      summary.trust = { trusted: false, requiresTrust: true };
      $('navMcp').click(); await tick();
      d.querySelector('[data-focus-key="detail:project:proj"]').click(); await tick();
      assert.match(modal().textContent, /tools\/server\.js/, '详情正常打开');
      assert.equal(modal().querySelector('[data-focus-key="diagnose:project:proj"]'), null, '未信任项目不提供诊断启动');
      await closeDetail();

      summary.trust = { trusted: true, requiresTrust: true };
      $('navMcp').click(); await tick();
      d.querySelector('[data-focus-key="detail:project:proj"]').click(); await tick();
      const diag = modal().querySelector('[data-focus-key="diagnose:project:proj"]');
      assert.ok(diag, '已信任项目提供诊断启动');
      diag.click(); await tick();
      assert.match($('confirmCard').textContent, /node tools\/server\.js/);
      assert.match($('confirmCard').textContent, /工作目录：tools/);
      confirmYes('取消'); await tick();
      await closeDetail();
    } finally {
      summary.trust = trust;
      if ($('confirmCard').textContent.includes('诊断启动')) confirmYes('取消');
      const foot = d.querySelector('.mcp-detail-modal .mcp-modal-foot-actions');
      if (foot) clickText(foot, 'button', '关闭');
      $('navMcp').click(); await tick();
    }
  });

  await check('测试和报告都不借用另一范围同名服务，附注不推断项目信任', async () => {
    const old = summary.runtime;
    try {
      summary.runtime = { ok: true, servers: [{ name: 'memory', scope: 'project', state: 'connected' }],
        note: 'SECRET-TEST 检查项目配置与信任状态' };
      $('navMcp').click(); await tick();
      assert.doesNotMatch(memoryRow().textContent, /已连接|未信任|尚未重载/);
      assert.doesNotMatch(page().textContent, /SECRET-TEST|信任状态/);
      testResponse = { ok: true, connected: true, state: 'connected', server: summary.runtime.servers[0] };
      memoryTest().click(); await tick();
      assert.doesNotMatch(memoryRow().textContent, /已连接/);
      assert.match(memoryRow().textContent, /范围/);
    } finally {
      testResponse = null; summary.runtime = old; $('navMcp').click(); await tick();
    }
  });

  await check('列表超时、状态读取和本地请求失败不冒充服务连接失败，迟到结果不篡改焦点', async () => {
    let release;
    const old = summary.runtime;
    try {
      for (const [code, detail] of [['list-timeout', /超时/], ['bad-json', /解析/], ['spawn-failed', /启动/], ['network', /本地/]]) {
        testResponse = { ok: false, connected: null, code, network: code === 'network', error: 'SECRET-TEST' };
        summary.runtime = { ok: false, code, error: 'SECRET-TEST' };
        memoryTest().click(); await tick();
        const text = memoryRow().textContent;
        assert.match(text, /连接状态未知/); assert.match(text, detail);
        assert.doesNotMatch(text, /连接失败|已连接/);
        assert.doesNotMatch(d.body.textContent, /SECRET-TEST/);
      }
      testGate = new Promise(resolve => { release = resolve; });
      testResponse = failure(); memoryTest().click();
      const search = $('mcpServerSearch');
      search.focus(); search.value = 'remote'; search.dispatchEvent(new w.Event('input'));
      release(); testGate = null; await tick();
      assert.equal(d.activeElement, $('mcpServerSearch'));
      assert.equal(memoryTest(), null, '不强行清除筛选');
      d.querySelector('[data-focus-key="locate-test"]').click();
      assert.equal(d.activeElement, memoryTest());
    } finally {
      testGate = null; release?.(); testResponse = null; summary.runtime = old;
      $('navMcp').click(); await tick();
    }
  });

  await check('详情测试失败同步到对应行，不再显示过期授权或连接状态，关闭回到原行', async () => {
    const key = '[data-focus-key="detail:user:remote"]';
    try {
      testResponse = failure('remote');
      d.querySelector(key).focus(); d.querySelector(key).click(); await tick();
      const modal = d.querySelector('.mcp-detail-modal');
      const test = [...modal.querySelectorAll('button')].find(b => b.textContent === '测试连接');
      test.focus(); test.click(); await tick();
      assert.equal(d.activeElement, test);
      assert.match(modal.querySelector('.mcp-detail-status').textContent, /连接失败/);
      assert.match(modal.querySelector('.mcp-detail-test-status').textContent, /地址/);
      assert.doesNotMatch(modal.textContent, /SECRET-TEST|需要授权/);
      clickText(modal.querySelector('.mcp-modal-foot-actions'), 'button', '关闭'); await tick();
      assert.equal(d.activeElement, d.querySelector(key));
      assert.match(d.querySelector(key).closest('article').textContent, /连接失败/);
    } finally {
      testResponse = null;
      const foot = d.querySelector('.mcp-detail-modal .mcp-modal-foot-actions');
      if (foot) clickText(foot, 'button', '关闭');
      $('navMcp').click(); await tick();
    }
  });

  await check('测试返回时目标消失或失去信任，不保留失效定位，也不把成功贴给别的范围', async () => {
    const servers = summary.servers, trust = summary.trust;
    try {
      testResponse = failure();
      summary.servers = servers.filter(server => server.name !== 'memory');
      memoryTest().click(); await tick();
      assert.equal(memoryTest(), null);
      assert.equal(page().querySelector('[data-focus-key="locate-test"]'), null);
      testResponse = null;
      summary.trust = { trusted: false, requiresTrust: true };
      d.querySelector('[data-focus-key="test:project:proj"]').click(); await tick();
      const project = d.querySelector('[data-focus-key="test:project:proj"]').closest('article');
      assert.match(project.textContent, /项目未信任/);
      assert.doesNotMatch(project.textContent, /已连接/);
    } finally {
      testResponse = null; summary.servers = servers; summary.trust = trust;
      $('navMcp').click(); await tick();
    }
  });

  await check('Pi 重启后旧测试响应不能覆盖当前工作区摘要', async () => {
    let release;
    try {
      testGate = new Promise(resolve => { release = resolve; });
      testResponse = failure(); memoryTest().click();
      d.dispatchEvent(new w.CustomEvent('pi-gui:capability-bridge-ready'));
      await tick(); release(); await tick();
      assert.match(memoryRow().textContent, /已连接/);
      assert.doesNotMatch(page().textContent, /连接失败|正在测试连接/);
      assert.equal(memoryTest().disabled, false);
      assert.doesNotMatch(d.body.textContent, /SECRET-TEST/);
    } finally {
      testGate = null; release?.(); testResponse = null; $('navMcp').click(); await tick();
    }
  });

  await check('较早的刷新先后返回均不能吞掉后发的定向测试或替换其焦点', async () => {
    const originalFetch = w.fetch;
    let releaseTest, releaseRefresh;
    try {
      for (const refreshFirst of [true, false]) {
        const gate = new Promise(resolve => { releaseRefresh = resolve; });
        w.fetch = async (url, opts) => {
          if (url !== '/api/mcp/status') return originalFetch(url, opts);
          await gate;
          return { ok: true, status: 200, json: async () => summary.runtime };
        };
        testResponse = failure();
        testGate = new Promise(resolve => { releaseTest = resolve; });
        d.querySelector('[data-focus-key="refresh"]').click();
        memoryTest().focus(); memoryTest().click();
        const refresh = d.querySelector('[data-focus-key="refresh"]');
        assert.equal(refresh.disabled, true, '测试中禁用返回旧缓存的全局刷新');
        refresh.click();
        if (refreshFirst) {
          releaseRefresh(); await tick();
          assert.equal(memoryTest().getAttribute('aria-busy'), 'true');
        }
        releaseTest(); testGate = null; await tick();
        if (!refreshFirst) { releaseRefresh(); await tick(); }
        assert.match(memoryRow().textContent, /连接失败/);
        assert.equal(d.activeElement, memoryTest());
        assert.equal(d.querySelector('[data-focus-key="refresh"]').disabled, false);
      }
    } finally {
      releaseRefresh?.(); releaseTest?.(); testGate = null;
      w.fetch = originalFetch; testResponse = null; $('navMcp').click(); await tick();
    }
  });

  await check('详情测试期间条目消失、配置版本变化或读取不确定时撤销旧操作并区分提示', async () => {
    const originalFetch = w.fetch;
    const key = '[data-focus-key="detail:user:memory"]';
    let release;
    try {
      for (const [mode, reason] of [['missing', /不在.*列表/], ['changed', /配置已变化/], ['unavailable', /无法核对/]]) {
        d.querySelector(key).focus(); d.querySelector(key).click(); await tick();
        const modal = d.querySelector('.mcp-detail-modal');
        const actions = () => [...modal.querySelectorAll('.mcp-modal-foot-actions button')];
        const test = actions().find(b => b.textContent === '测试连接');
        const prior = actions().filter(b => b.textContent !== '关闭');
        testGate = new Promise(resolve => { release = resolve; });
        test.focus(); test.click();
        w.fetch = async (url, opts = {}) => {
          const response = await originalFetch(url, opts);
          if (url === '/api/mcp/servers' && mode !== 'changed') {
            const list = { ...summary, servers: summary.servers.filter(s => s.name !== 'memory') };
            if (mode === 'unavailable') list.configError = { user: 'unreadable' };
            return { ...response, json: async () => list };
          }
          if (url === '/api/mcp/config' && !opts.method && mode === 'changed') {
            return { ...response, json: async () => ({ ok: true, revisions: { user: 'rev-other', project: 'rev-project' } }) };
          }
          return response;
        };
        release(); testGate = null; await tick();
        assert.match(modal.querySelector('[role="alert"]')?.textContent || '', reason);
        assert.doesNotMatch(modal.textContent, /已连接|正在测试/);
        assert.deepEqual(actions().filter(b => !b.disabled).map(b => b.textContent), ['关闭']);
        const before = postBodies('/api/mcp/config').length;
        for (const stale of prior) stale.click();
        assert.equal(postBodies('/api/mcp/config').length, before);
        assert.equal(d.activeElement.textContent, '关闭');
        clickText(modal, '.mcp-modal-foot-actions button', '关闭');
        assert.equal(d.activeElement, d.querySelector(key) || d.querySelector('[data-focus-key="refresh"]'));
        w.fetch = originalFetch; $('navMcp').click(); await tick();
      }
    } finally {
      release?.(); testGate = null; w.fetch = originalFetch;
      const foot = d.querySelector('.mcp-detail-modal .mcp-modal-foot-actions');
      if (foot) clickText(foot, 'button', '关闭');
      $('navMcp').click(); await tick();
    }
  });

  await check('启停写入 set-enabled 并提示需要重载', async () => {
    d.querySelector('[data-focus-key="toggle:user:memory"]').click();
    await tick(100);
    const body = postBodies('/api/mcp/config').filter((b) => b.action === 'set-enabled').at(-1);
    assert.equal(body.name, 'memory');
    assert.equal(body.enabled, false);
    assert.equal(body.expectedRevision, 'rev-user');
    assert.ok(page().textContent.includes('/reload'));
  });

  await check('详情不显示明文凭据，OAuth 登录走 Pi 原生动作', async () => {
    d.querySelector('[data-focus-key="detail:user:remote"]').click();
    await tick(100);
    const modal = d.querySelector('.mcp-detail-modal');
    assert.ok(modal);
    assert.ok(modal.textContent.includes('已设置（值不显示）'));
    assert.ok(!modal.textContent.includes('Bearer literal'));
    clickText(modal.querySelector('.mcp-modal-foot-actions'), 'button', '关闭');
    await tick(30);

    d.querySelector('[data-focus-key="auth:user:remote"]').click();
    await tick(40);
    assert.ok($('confirmCard').textContent.includes('通过 Pi 登录'));
    confirmYes('登录');
    await tick(100);
    const body = postBodies('/api/mcp/servers').at(-1);
    assert.equal(body.action, 'login');
    assert.equal(body.name, 'remote');
  });

  await check('外部扫描只读展示，冲突需要显式覆盖后才导入', async () => {
    clickText(page(), 'button', '从其他工具扫描');
    await tick(100);
    const modal = d.querySelector('.mcp-scan-modal');
    assert.ok(modal);
    assert.ok(modal.textContent.includes('Claude Desktop'));
    assert.ok(modal.textContent.includes('包含明文凭据'));
    assert.ok(modal.textContent.includes('与已存在的全局配置比较'));
    assert.ok(modal.textContent.includes('参数个数'));
    assert.ok(modal.textContent.includes('1 → 2'));
    assert.ok(modal.textContent.includes('授权配置'));
    assert.ok(modal.textContent.includes('会被移除'));
    const apply = modal.querySelector('[data-field="import-apply"]');
    assert.ok(apply.textContent.includes('1'));
    apply.click();
    await tick(80);
    assert.ok($('confirmCard').textContent.includes('已有同名条目'));
    confirmYes('覆盖并导入');
    await tick(120);
    const posts = postBodies('/api/mcp/import');
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[0].ids, ['claude-desktop:memory']);
    assert.deepEqual(posts[0].rename, {});
    assert.equal(posts[0].allowReplace, false);
    assert.equal(posts[1].allowReplace, true);
    assert.equal(posts[1].expectedRevision, 'rev-user');
  });

  await check('市场加载卡片、搜索、分类与分页都发真实查询', async () => {
    clickText(page(), 'button', '市场');
    await tick(120);
    assert.equal((d.querySelector('.mcp-market-page .settings-page-title') || {}).textContent, 'MCP 市场');
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 2);
    assert.ok(d.querySelector('.mcp-market-page').textContent.includes('2 个市场源'));
    const marketCard = (name) => [...d.querySelectorAll('.mcp-market-card')]
      .find((c) => c.querySelector('h4')?.textContent === name);
    const memoryInstall = marketCard('Memory').querySelector('button.mcp-market-install');
    assert.ok(memoryInstall.textContent.includes('已配置'), '已在 mcp.json 里的 server 必须显示已配置');
    assert.equal(memoryInstall.disabled, true);
    assert.ok(marketCard('Memory').textContent.includes('已配置'));
    assert.equal(marketCard('Filesystem').querySelector('button.mcp-market-install').disabled, false);

    const search = d.querySelector('#mcpMarketSearch');
    search.focus();
    search.value = 'memory';
    search.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(420);
    assert.deepEqual([...d.querySelectorAll('.mcp-market-card h4')].map((h) => h.textContent), ['Memory']);
    assert.equal(d.activeElement?.id, 'mcpMarketSearch');

    d.querySelector('#mcpMarketSearch').value = '';
    d.querySelector('#mcpMarketSearch').dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(420);
    d.querySelector('[data-focus-key="category:效率"]').click();
    await tick(80);
    assert.deepEqual([...d.querySelectorAll('.mcp-market-card h4')].map((h) => h.textContent), ['Memory']);
    d.querySelector('[data-focus-key="category:全部"]').click();
    await tick(80);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 2);
    d.querySelector('[data-focus-key="load-more"]').click();
    await tick(100);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 3);
    const marketGets = calls.filter((c) => c.target.startsWith('/api/mcp/market?'));
    assert.ok(marketGets.some((c) => c.target.includes('q=memory')));
    assert.ok(marketGets.some((c) => c.target.includes('category=%E6%95%88%E7%8E%87')));
    assert.ok(marketGets.some((c) => c.target.includes('offset=2')));

    d.querySelector('[data-focus-key="source:registry"]').click();
    await tick(120);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 24, 'Registry 默认每页 24 条');
    const proxyNotice = d.querySelector('.mcp-market-page .mcp-banner.is-info');
    assert.ok(proxyNotice, '代理线路必须给用户可见的说明');
    assert.ok(proxyNotice.textContent.includes('代理侧解析'));
    assert.ok(proxyNotice.textContent.includes('固定校验'));
    const pagination = () => d.querySelector('.mcp-market-page .mcp-pagination');
    assert.ok(pagination(), 'Registry 必须在列表底部显示页码导航');
    assert.ok(pagination().textContent.includes('第 1 / 9 页'));
    assert.ok(pagination().textContent.includes('共 209 条'));
    const pageBtn = (n) => pagination().querySelector(`[data-focus-key="page:${n}"]`);
    assert.equal(pagination().querySelector('[data-focus-key="page:prev"]').disabled, true, '第一页的上一页必须禁用');
    assert.equal(pagination().querySelector('[data-focus-key="page:next"]').disabled, false);
    assert.equal(pageBtn(1).classList.contains('on'), true);
    assert.equal(pageBtn(1).getAttribute('aria-current'), 'page');

    const scrollHost = d.querySelector('.work-surface.settings-detail') || d.querySelector('.settings-detail');
    scrollHost.scrollTop = 480;
    pageBtn(2).click();
    await tick(120);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 24);
    assert.equal(pageBtn(2).classList.contains('on'), true, '当前页码必须突出');
    assert.equal(scrollHost.scrollTop, 0, '翻页后列表回到顶部');
    assert.ok(calls.some((c) => c.target.includes('source=registry') && c.target.includes('page=2') && c.target.includes('pageSize=24')));
    assert.ok(!calls.some((c) => c.target.includes('source=registry') && c.target.includes('cursor=')), '翻页不能继续走 cursor');

    pagination().querySelector('[data-focus-key="page:9"]').click();
    await tick(120);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 17, '最后一页不足 24 条');
    assert.equal(pageBtn(9).classList.contains('on'), true);
    assert.ok(pagination().textContent.includes('第 9 / 9 页'));
    assert.equal(pagination().querySelector('[data-focus-key="page:next"]').disabled, true);
    assert.equal(pagination().querySelector('[data-focus-key="page:prev"]').disabled, false);

    /* 搜索 / 分类变化必须回到第一页，且筛选基于完整目录（服务端本地筛选）。 */
    const registrySearch = d.querySelector('#mcpMarketSearch');
    registrySearch.value = 'server-1';
    registrySearch.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(420);
    assert.equal(pagination().querySelector('[aria-current="page"]').textContent, '1');
    assert.ok(pagination().textContent.includes('共 100 条'));
    assert.ok(pagination().textContent.includes('/ 5 页'));
    assert.ok(calls.some((c) => c.target.includes('source=registry') && c.target.includes('q=server-1') && c.target.includes('page=1')));
    registrySearch.value = '';
    registrySearch.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(420);

    pageBtn(2).click();
    await tick(120);
    d.querySelector('[data-focus-key="category:效率"]').click();
    await tick(120);
    assert.equal(pagination().querySelector('[aria-current="page"]').textContent, '1');
    assert.ok(pagination().textContent.includes('共 104 条'));
    assert.ok(calls.some((c) => c.target.includes('source=registry') && c.target.includes('category=%E6%95%88%E7%8E%87') && c.target.includes('page=1')));
    d.querySelector('[data-focus-key="category:全部"]').click();
    await tick(120);

    registrySearch.value = 'no-such-server';
    registrySearch.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(420);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 0);
    assert.ok(d.querySelector('.mcp-market-page .mcp-empty')?.textContent.includes('没有匹配'));
    assert.equal(pagination(), null, '空结果不显示页码');
    registrySearch.value = '';
    registrySearch.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(420);

    /* 键盘焦点：翻页后仍停在同一页码按钮上，而不是掉回 body。 */
    const focusedPage = pageBtn(2);
    focusedPage.focus();
    focusedPage.click();
    await tick(120);
    assert.equal(d.activeElement?.dataset?.focusKey, 'page:2', '翻页后焦点保留在当前页码');
    assert.equal(pagination().querySelector('[aria-current="page"]').textContent, '2');

    /* 页码请求失败：重试必须回到刚才请求的那一页。 */
    marketFail.match = (target) => target.includes('source=registry') && target.includes('page=3');
    pageBtn(3).click();
    await tick(120);
    assert.ok(d.querySelector('.mcp-market-page .mcp-empty')?.textContent.includes('暂时不可用'));
    marketFail.match = () => false;
    clickText(d.querySelector('.mcp-market-page .mcp-empty-actions'), 'button', '重试');
    await tick(120);
    assert.equal(pagination().querySelector('[aria-current="page"]').textContent, '3', '重试不能把用户扔回第 1 页');
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 24);
    assert.ok(calls.some((c) => c.target.includes('source=registry') && c.target.includes('page=3')));

    /* 过期目录后台刷新时是一行信息状态，不冒充失败。 */
    marketStale.on = true;
    marketStale.refreshing = true;
    pageBtn(2).click();
    await tick(120);
    const refreshingNote = [...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-info')]
      .find((b) => b.textContent.includes('正在后台刷新'));
    assert.ok(refreshingNote, '后台刷新必须说明当前显示的是旧缓存');
    assert.equal(
      [...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-warn')]
        .some((b) => b.textContent.includes('刷新失败')),
      false,
      '后台刷新不是失败，不能用失败状态',
    );
    marketStale.refreshing = false;

    /* 刷新失败时显示一行旧缓存状态；恢复成功后状态消失。 */
    pageBtn(1).click();
    await tick(120);
    pageBtn(2).click();
    await tick(120);
    const staleNote = [...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-warn')]
      .find((b) => b.textContent.includes('上次成功加载的缓存'));
    assert.ok(staleNote, '刷新失败必须明确提示正在显示旧缓存');
    assert.equal(staleNote.querySelector('.mcp-banner, .mcp-banner-copy'), null, '旧缓存状态不能画成横幅');
    assert.equal(staleNote.textContent.includes('Registry 暂时不可达'), false, '界面不暴露原始刷新错误');
    assert.equal(staleNote.textContent.includes('fixture'), false, '界面不带诊断细节');
    marketStale.on = false;
    pageBtn(1).click();
    await tick(120);
    assert.equal(
      [...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-warn')]
        .some((b) => b.textContent.includes('上次成功加载的缓存')),
      false,
      '刷新成功后旧缓存状态必须消失',
    );

    d.querySelector('[data-focus-key="source:builtin"]').click();
    await tick(120);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 2);
    assert.equal(d.querySelector('.mcp-market-page .mcp-banner.is-info'), null, '离线精选不显示代理说明');
    assert.equal(d.querySelector('.mcp-market-page .mcp-pagination'), null, '精选目录保持加载更多，不显示页码');
  });

  await check('过期缓存的后台刷新完成后自动更新当前页', async () => {
    const pagination = () => d.querySelector('.mcp-market-page .mcp-pagination');
    const pageBtn = (n) => pagination().querySelector(`[data-focus-key="page:${n}"]`);
    const registryGets = () => calls.filter((c) => c.target.startsWith('/api/mcp/market?')
      && c.target.includes('source=registry') && !c.target.includes('partial=1'));

    d.querySelector('[data-focus-key="source:registry"]').click();
    await tick(120);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 24);
    assert.ok(pagination().textContent.includes('第 1 / 9 页'));

    marketStale.on = true;
    marketStale.refreshing = true;
    pageBtn(2).click();
    await tick(120);
    assert.ok(pagination().textContent.includes('第 2 / 9 页'));
    assert.ok([...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-info')]
      .some((b) => b.textContent.includes('正在后台刷新')), '后台刷新期间必须显示提示');

    /* 用户焦点停在搜索框；后台轮询更新不能把它抢走。 */
    const search = d.querySelector('#mcpMarketSearch');
    search.focus();
    const resultsHost = d.querySelector('.mcp-market-results');
    const before = registryGets().length;

    /* 刷新还没完成：轮询只探测状态，不能每 2s 重绘结果区。 */
    await tick(2300);
    assert.equal(registryGets().length - before, 1, '刷新中每轮只发一次列表请求');
    assert.equal(d.activeElement?.id, 'mcpMarketSearch', '刷新中的轮询不能打断搜索框焦点');
    assert.equal(d.querySelector('.mcp-market-results'), resultsHost, '刷新中的轮询不能重建结果区');
    assert.ok([...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-info')]
      .some((b) => b.textContent.includes('正在后台刷新')), '刷新中提示应保留');

    /* 后台刷新完成：新目录只有 100 条（5 页），页面应自动换成新总数。 */
    registryPool = registryItems.slice(0, 100);
    marketStale.on = false;
    await tick(2300);

    assert.equal(registryGets().length - before, 2, '完成检测每轮只发一次列表请求');
    assert.equal(
      [...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note')].some((b) => b.textContent.includes('后台刷新')),
      false,
      '刷新完成后旧缓存提示必须消失',
    );
    assert.equal(d.querySelector('.mcp-market-total').textContent, '共 100 个结果');
    assert.ok(pagination().textContent.includes('第 2 / 5 页'));
    assert.ok(pagination().textContent.includes('共 100 条'));
    assert.equal(pagination().querySelector('[aria-current="page"]').textContent, '2', '保留当前页码');
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 24);
    assert.equal(d.activeElement?.id, 'mcpMarketSearch', '轮询不能打断搜索框焦点');

    registryPool = registryItems;
    pageBtn(1).click();
    await tick(120);
  });

  await check('过期缓存：后台刷新失败保留旧列表并停止轮询', async () => {
    const pagination = () => d.querySelector('.mcp-market-page .mcp-pagination');
    const pageBtn = (n) => pagination().querySelector(`[data-focus-key="page:${n}"]`);
    const registryGets = () => calls.filter((c) => c.target.startsWith('/api/mcp/market?')
      && c.target.includes('source=registry') && !c.target.includes('partial=1'));

    marketStale.on = true;
    marketStale.refreshing = true;
    pageBtn(2).click();
    await tick(120);
    assert.ok([...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-info')]
      .some((b) => b.textContent.includes('正在后台刷新')));

    /* 轮询还没到点时切到第 3 页：旧定时器必须作废，只对当前页轮询。 */
    pageBtn(3).click();
    await tick(120);
    assert.ok(pagination().textContent.includes('第 3 / 9 页'));

    const before = registryGets().length;
    marketStale.refreshing = false; // 下一次轮询返回 refreshError
    await tick(2300);
    const after = registryGets().length;
    assert.equal(after - before, 1, '翻页后每轮也只请求一次');
    const warn = [...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-warn')]
      .find((b) => b.textContent.includes('上次成功加载的缓存'));
    assert.ok(warn, '刷新失败必须明确提示');
    assert.equal(warn.textContent.includes('Registry 暂时不可达'), false, '界面不暴露原始刷新错误');
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 24, '失败不能清空已有列表');
    assert.ok(pagination().textContent.includes('第 3 / 9 页'), '轮询不能把用户翻回旧页');
    assert.equal(pagination().querySelector('[aria-current="page"]').textContent, '3');
    assert.ok(pagination().textContent.includes('共 209 条'));

    await tick(2300);
    assert.equal(registryGets().length, after, '刷新失败后必须停止轮询（服务端退避）');

    marketStale.on = false;
    pageBtn(1).click();
    await tick(120);
  });

  await check('过期缓存：本地请求失败不误报 Registry 故障', async () => {
    const pagination = () => d.querySelector('.mcp-market-page .mcp-pagination');
    const pageBtn = (n) => pagination().querySelector(`[data-focus-key="page:${n}"]`);
    const registryGets = () => calls.filter((c) => c.target.startsWith('/api/mcp/market?')
      && c.target.includes('source=registry') && !c.target.includes('partial=1'));

    marketStale.on = true;
    marketStale.refreshing = true;
    pageBtn(2).click();
    await tick(120);
    const before = registryGets().length;
    /* 只让后台轮询这一发在 renderer 侧失败：本地接口故障不是 Registry 故障。 */
    marketFail.match = (target) => target.includes('source=registry') && target.includes('page=2');
    marketFail.throw = true;
    await tick(2300);

    assert.equal(registryGets().length - before, 1, '本地失败也只发一次轮询');
    const warn = [...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-warn')]
      .find((b) => b.textContent.includes('暂时无法确认后台刷新状态'));
    assert.ok(warn, '本地请求失败不能误报成 Registry 刷新失败');
    assert.equal(warn.textContent.includes('本地连接失败'), false, '界面不带本地请求的诊断细节');
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 24, '失败不能清空已有列表');
    await tick(2300);
    assert.equal(registryGets().length - before, 1, '本地失败后必须停止轮询');

    marketFail.match = () => false;
    marketFail.throw = false;
    marketStale.on = false;
    pageBtn(1).click();
    await tick(120);
  });

  await check('后台刷新缩页时焦点落到当前页而不是 body', async () => {
    const pagination = () => d.querySelector('.mcp-market-page .mcp-pagination');
    const pageBtn = (n) => pagination().querySelector(`[data-focus-key="page:${n}"]`);

    marketStale.on = true;
    marketStale.refreshing = true;
    pageBtn(9).click();
    await tick(120);
    assert.ok(pagination().textContent.includes('第 9 / 9 页'));
    pagination().querySelector('[data-focus-key="page:9"]').focus();
    assert.equal(d.activeElement?.dataset.focusKey, 'page:9');

    /* 新目录只剩 5 页：page:9 节点会消失，焦点应落到新的当前页。 */
    registryPool = registryItems.slice(0, 100);
    marketStale.on = false;
    await tick(2300);

    assert.ok(pagination().textContent.includes('第 5 / 5 页'));
    assert.equal(d.activeElement?.dataset.focusKey, 'page:5', '焦点不能掉到 body');
    assert.equal(d.activeElement?.getAttribute('aria-current'), 'page');

    registryPool = registryItems;
    pageBtn(1).click();
    await tick(120);
  });

  await check('过期缓存：切换来源 / 销毁市场页会停止轮询', async () => {
    const registryGets = () => calls.filter((c) => c.target.startsWith('/api/mcp/market?')
      && c.target.includes('source=registry') && !c.target.includes('partial=1'));

    d.querySelector('[data-focus-key="source:builtin"]').click();
    await tick(120);
    marketStale.on = true;
    marketStale.refreshing = true;
    d.querySelector('[data-focus-key="source:registry"]').click();
    await tick(120);
    assert.ok([...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-info')]
      .some((b) => b.textContent.includes('正在后台刷新')));

    const beforeSwitch = registryGets().length;
    d.querySelector('[data-focus-key="source:builtin"]').click();
    await tick(120);
    await tick(2300);
    assert.equal(registryGets().length, beforeSwitch, '切到精选后不能再轮询 Registry');

    d.querySelector('[data-focus-key="source:registry"]').click();
    await tick(120);
    assert.ok([...d.querySelectorAll('.mcp-market-page .mcp-market-refresh-note.is-info')]
      .some((b) => b.textContent.includes('正在后台刷新')));
    const beforeDispose = registryGets().length;
    d.querySelector('[data-focus-key="market-back"]').click();
    await tick(120);
    await tick(2300);
    assert.equal(registryGets().length, beforeDispose, '销毁市场页后不能再轮询');

    marketStale.on = false;
    clickText(page(), 'button', '市场');
    await tick(120);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 2, '重新打开市场回到精选');
  });

  await check('完整目录边加载边显示，完成后换成真实总数', async () => {
    /* 全新市场页实例：catalogLoaded 只有在成功加载过 Registry 后才为 true。 */
    d.querySelector('[data-focus-key="market-back"]').click();
    await tick(120);
    clickText(page(), 'button', '市场');
    await tick(120);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 2);

    /* 只加载了前 48 条：页面必须先显示这 48 条，而不是干等完整目录。 */
    marketPartial.on = true;
    marketPartial.loaded = 48;
    marketPartial.pages = 2;
    marketPartial.items = 200;
    d.querySelector('[data-focus-key="source:registry"]').click();
    await tick(160);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 24);
    const note = d.querySelector('.mcp-market-loading-note');
    assert.ok(note, '加载中必须显示“已显示”提示');
    assert.ok(note.textContent.includes('已显示 48 条'));
    assert.ok(note.textContent.includes('第 2 页'));
    assert.equal(d.querySelector('.mcp-market-total').textContent, '已加载 48 条');
    const partialSummary = d.querySelector('.mcp-pagination-summary').textContent;
    assert.ok(partialSummary.includes('已加载 48 条（加载中）'));
    assert.ok(!partialSummary.includes('共 48 条'), '不能把已加载条数当成总数');

    /* 完整目录到手后：提示收起，总数 / 页码换成真实值。 */
    marketPartial.on = false;
    await tick(2300);
    assert.equal(d.querySelector('.mcp-market-loading-note'), null, '加载完成后提示必须收起');
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 24);
    assert.equal(d.querySelector('.mcp-market-total').textContent, '共 209 个结果');
    const fullSummary = d.querySelector('.mcp-pagination-summary').textContent;
    assert.ok(fullSummary.includes('第 1 / 9 页'));
    assert.ok(fullSummary.includes('共 209 条'));

    marketPartial.loaded = 0;
    marketPartial.pages = 0;
    marketPartial.items = 0;
    marketDelay.ms = () => 0;
    marketProgress.active = false;
    marketProgress.pages = 0;
    marketProgress.items = 0;
    d.querySelector('[data-focus-key="source:builtin"]').click();
    await tick(120);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 2);
  });

  await check('快速切换搜索词时旧响应不能覆盖新结果', async () => {
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 2);
    marketDelay.ms = (target) => {
      const u = new URL(target, 'http://fixture');
      return u.searchParams.get('q') === 'memory' ? 700 : 0;
    };
    const search = d.querySelector('#mcpMarketSearch');
    search.value = 'memory';
    search.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(340);
    search.value = 'filesystem';
    search.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(680);
    await tick(500);
    assert.deepEqual(
      [...d.querySelectorAll('.mcp-market-card h4')].map((h) => h.textContent),
      ['Filesystem'],
      '较慢的旧搜索响应不能覆盖新结果',
    );
    marketDelay.ms = () => 0;
    search.value = '';
    search.dispatchEvent(new w.Event('input', { bubbles: true }));
    await tick(420);
    assert.equal(d.querySelectorAll('.mcp-market-card').length, 2);
  });

  await check('市场安装继承当前 scope 筛选：项目筛选 → 默认项目级', async () => {
    clickText(d.querySelector('.mcp-market-page'), 'button', '我的服务');
    await tick(100);
    d.querySelector('[data-focus-key="filter:project"]').click();
    await tick(40);
    assert.deepEqual(cards().map((c) => c.dataset.name), ['proj']);
    clickText(page(), 'button', '市场');
    await tick(120);
    const card = [...d.querySelectorAll('.mcp-market-card')].find((c) => c.querySelector('h4')?.textContent === 'Filesystem');
    card.querySelector('button.mcp-market-install').click();
    await tick(40);
    const scope = d.querySelector('.mcp-install-modal [data-field="install-scope"]');
    assert.equal(scope.value, 'project', '从项目筛选进入市场时默认安装到项目');
    assert.equal(scope.querySelector('option[value="project"]').disabled, false);
    clickText(d.querySelector('.mcp-install-modal'), '.mcp-modal-foot-actions button', '取消');
    await tick(30);
    clickText(d.querySelector('.mcp-market-page'), 'button', '我的服务');
    await tick(100);
    d.querySelector('[data-focus-key="filter:all"]').click();
    await tick(40);
    assert.equal(cards().length, 3, '回到全部筛选');
    clickText(page(), 'button', '市场');
    await tick(120);
  });

  await check('市场安装确认支持 Escape 关闭并把焦点还给触发按钮', async () => {
    const card = [...d.querySelectorAll('.mcp-market-card')].find((c) => c.querySelector('h4')?.textContent === 'Filesystem');
    const trigger = card.querySelector('button.mcp-market-install');
    assert.equal(trigger.disabled, false);
    trigger.focus();
    trigger.click();
    await tick(40);
    assert.equal($('modal').hidden, false);
    const active = d.activeElement;
    assert.ok(active && $('modal').contains(active), '打开后焦点必须进入弹层');
    active.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick(40);
    assert.equal($('modal').hidden, true);
    assert.equal(d.activeElement, trigger, '关闭后焦点回到安装按钮');
  });

  await check('安装只送 catalogId，成功页区分保存 / 连接 / 会话加载', async () => {
    const card = [...d.querySelectorAll('.mcp-market-card')].find((c) => c.querySelector('h4')?.textContent === 'Filesystem');
    card.querySelector('button.mcp-market-install').click();
    await tick(40);
    const modal = d.querySelector('.mcp-install-modal');
    assert.ok(modal);
    assert.ok(modal.textContent.includes('Anthropic 官方仓库'));
    assert.ok(modal.textContent.includes('npx -y @modelcontextprotocol/server-filesystem'));
    const preview = modal.querySelector('[data-market-preview]');
    assert.ok(preview, '安装确认必须显示实际命令预览');
    assert.ok(preview.textContent.includes('<允许访问的目录>'), preview.textContent);
    assert.ok(modal.textContent.includes('敏感值不会显示'));
    assert.ok(modal.textContent.includes('不会在安装时执行命令'));
    assert.ok(modal.textContent.includes('填写系统环境变量名'));
    assert.ok(modal.querySelector('[data-field="install-env-env.FS_TOKEN"]'));
    const pathField = modal.querySelector('[data-field="install-field-path"]');
    pathField.value = 'C:/my docs';
    pathField.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.ok(preview.textContent.includes('"C:/my docs"'), '含空格的值必须加引号显示');
    pathField.value = 'C:/workspace';
    pathField.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.ok(preview.textContent.includes('npx -y @modelcontextprotocol/server-filesystem C:/workspace'));
    modal.querySelector('[data-field="install-submit"]').click();
    await tick(120);
    const posted = marketInstalls.at(-1);
    assert.deepEqual(posted, {
      action: 'install', source: 'builtin', catalogId: 'filesystem', scope: 'user',
      name: 'filesystem', values: { path: 'C:/workspace' },
      expectedRevision: 'rev-user', __expectedCwd: 'C:\\workspace',
    });
    assert.ok(!JSON.stringify(posted).includes('@modelcontextprotocol/server-filesystem'), '客户端不能注入命令');
    const success = d.querySelector('.mcp-install-modal');
    assert.ok(success.textContent.includes('配置已写入'));
    assert.ok(success.textContent.includes('连接未测试'));
    assert.ok(success.textContent.includes('尚未加载'));
    assert.ok(success.textContent.includes('已写入的实际启动命令 / 端点'));
    assert.ok(success.textContent.includes('npx -y @modelcontextprotocol/server-filesystem C:/workspace'));
    clickText(success, '.mcp-modal-foot-actions button', '完成');
    await tick(30);
  });

  await check('连续安装使用上一次安装返回的 revision', async () => {
    const more = d.querySelector('[data-focus-key="load-more"]');
    if (more) { more.click(); await tick(100); }
    const card = [...d.querySelectorAll('.mcp-market-card')]
      .find((c) => c.querySelector('h4')?.textContent === 'Playwright');
    assert.ok(card, '加载更多后应出现 Playwright');
    card.querySelector('button.mcp-market-install').click();
    await tick(40);
    d.querySelector('.mcp-install-modal [data-field="install-submit"]').click();
    await tick(120);
    const posted = marketInstalls.at(-1);
    assert.equal(posted.catalogId, 'playwright');
    assert.equal(posted.expectedRevision, 'rev-market-1', '第二次安装必须使用第一次安装返回的 revision');
    clickText(d.querySelector('.mcp-install-modal'), '.mcp-modal-foot-actions button', '完成');
    await tick(30);
  });

  await check('返回“我的服务”后仍能新增第三方市场源', async () => {
    clickText(d.querySelector('.mcp-market-page'), 'button', '我的服务');
    await tick(100);
    assert.ok(page(), '应返回 MCP 管理页');
    assert.equal($('workViewTitle').textContent, 'MCP 服务器');

    clickText(page(), 'button', '市场');
    await tick(100);
    clickText(d.querySelector('.mcp-market-page'), 'button', '管理来源');
    await tick(40);
    const modal = d.querySelector('.mcp-sources-modal');
    assert.ok(modal, '来源管理弹窗');
    const input = modal.querySelector('[data-field="source-url"]');
    input.value = 'https://market.example.com/catalog.json';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    modal.querySelector('[data-field="source-add"]').click();
    await tick(100);
    const body = postBodies('/api/mcp/market').filter((b) => b.action === 'add-source').at(-1);
    assert.deepEqual(body, { action: 'add-source', url: 'https://market.example.com/catalog.json', __expectedCwd: 'C:\\workspace' });
    assert.ok(d.querySelector('.mcp-sources-modal').textContent.includes('Fixture Market'));
    assert.ok([...d.querySelectorAll('.mcp-source-tab')].some((t) => t.textContent.includes('Fixture Market')));
    clickText(d.querySelector('.mcp-sources-modal'), '.mcp-modal-foot-actions button', '完成');
    await tick(30);
  });

  await check('删除需要确认并带 revision 守卫', async () => {
    clickText(d.querySelector('.mcp-market-page'), 'button', '我的服务');
    await tick(100);
    const before = postBodies('/api/mcp/config').filter((b) => b.action === 'delete').length;
    d.querySelector('[data-focus-key="delete:user:memory"]').click();
    await tick(40);
    assert.ok($('confirmCard').textContent.includes('删除 memory'));
    confirmYes('删除');
    await tick(120);
    const posts = postBodies('/api/mcp/config').filter((b) => b.action === 'delete');
    assert.equal(posts.length, before + 1);
    assert.equal(posts.at(-1).scope, 'user');
    assert.equal(posts.at(-1).name, 'memory');
    assert.equal(posts.at(-1).expectedRevision, 'rev-user');
    assert.equal(cards().length, 2);
  });

  await check('Escape 关闭表单并把焦点还给触发按钮', async () => {
    const add = [...page().querySelectorAll('button')].find((b) => b.textContent.trim() === '新增');
    add.focus();
    add.click();
    await tick(30);
    assert.equal($('modal').hidden, false);
    const active = d.activeElement;
    assert.ok(active && $('modal').contains(active));
    active.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick(40);
    assert.equal($('modal').hidden, true);
    assert.equal(d.activeElement, add);
  });

  await check('Classic 工作树只为实际 cwd 确认信任，不能用登记的主项目替代，确认中切换不提交', async () => {
    const original = w.S.cwd;
    const tree = 'C:\\worktrees\\feature';
    const before = calls.length;
    try {
      w.S.cwd = tree;
      summary.trust = { trusted: false, requiresTrust: true };
      trustPreview = { trusted: false, token: 'fixture-tree' };
      $('navMcp').click();
      await tick(160);
      assert.equal(page().querySelector('.project-picker-trigger').textContent.trim(), 'feature');
      clickText(page(), 'button', '信任此项目…');
      await tick(30);
      assert.equal($('ui4ConfirmContext').textContent, tree);
      w.S.cwd = original;
      confirmYes('确认信任');
      await tick(60);
      assert.equal(calls.slice(before).filter(c => c.method === 'POST').length, 0);
    } finally {
      w.S.cwd = original;
      trustPreview = null;
    }
  });

  await check('项目组可就地确认信任，预览缺失、空白或不匹配只允许重新读取，不启动服务', async () => {
    const before = calls.length;
    summary.trust = { trusted: false, requiresTrust: true };
    trustPreview = null;
    $('navMcp').click();
    await tick(160);
    const group = () => page().querySelector('.mcp-group.is-project');
    const button = () => group().querySelector('[data-focus-key="group-project-trust"]');
    for (const next of [{ trusted: false, token: ' ' }, { trusted: true, token: 'old' }, { trusted: false, token: 'fresh' }]) {
      assert.equal(button(), null);
      assert.equal(page().querySelector('[data-focus-key="project-trust"]'), null);
      trustPreview = next;
      clickText(page(), 'button', '重新获取预览');
      await tick(90);
    }
    button().click();
    await tick(30);
    assert.equal($('ui4ConfirmContext').textContent, 'C:\\workspace');
    assert.match($('confirmCard').textContent, /运行本地代码/);
    assert.equal(calls.slice(before).filter(c => c.method === 'POST').length, 0);
    confirmYes('确认信任');
    await tick(90);
    const posts = calls.slice(before).filter(c => c.method === 'POST');
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.action, 'set-project-trust');
    assert.equal(posts[0].body.token, 'fresh');
    assert.equal(posts[0].body.confirm, true);
    assert.equal(posts[0].body.trusted, true);
    assert.match(group().textContent, /撤销信任/);
    trustPreview = null;
  });

  await check('项目 MCP 的信任需二次确认，取消无副作用，信任后不自动运行或伪报连接，可显式撤销', async () => {
    summary.trust = { trusted: false, requiresTrust: true };
    trustPreview = { trusted: false, token: 'grant-token' };
    $('navMcp').click();
    await tick(160);
    const start = postBodies('/api/mcp/config').length;
    const writes = () => postBodies('/api/mcp/config').slice(start).filter(b => b.action === 'set-project-trust');
    const runs = () => postBodies('/api/mcp/status').length + postBodies('/api/mcp/config').filter(b => b.action === 'test').length;
    const before = runs();
    const approve = clickText(page(), 'button', '信任此项目…');
    assert.ok(approve.closest('.mcp-project-picker'));
    assert.doesNotMatch(page().querySelector('.mcp-banners').textContent, /当前项目未被信任/);
    await tick(30);
    assert.equal($('ui4ConfirmContext').textContent, 'C:\\workspace');
    assert.match($('confirmCard').textContent, /子目录/);
    assert.match($('confirmCard').textContent, /运行本地代码/);
    assert.equal(writes().length, 0);
    confirmYes('取消');
    await tick(40);
    assert.equal(writes().length, 0);
    approve.click();
    await tick(30);
    confirmYes('确认信任');
    await tick(90);
    assert.deepEqual(writes(), [{ action: 'set-project-trust', scope: 'project', trusted: true, confirm: true,
      token: 'grant-token', __expectedCwd: 'C:\\workspace' }]);
    assert.match(page().textContent, /已信任此项目.*重启/);
    assert.ok([...page().querySelectorAll('.mcp-banners button')].some(b => b.textContent === '重启 Pi…'));
    assert.equal(d.querySelector('[data-focus-key="toggle:project:proj"]').disabled, false);
    assert.match(d.querySelector('.mcp-server[data-name="proj"]').textContent, /未测试/);
    clickText(page(), 'button', '撤销信任…');
    await tick(30);
    confirmYes('撤销信任');
    await tick(90);
    assert.equal(writes().at(-1).trusted, false);
    assert.equal(writes().at(-1).token, 'revoked-token');
    assert.equal(d.querySelector('[data-focus-key="toggle:project:proj"]').disabled, true);
    assert.equal(runs(), before);
    trustPreview = null;
  });

  await check('运行时会话的信任结果可以重启本会话，切换到其他项目后只能提示', async () => {
    $('settingsReturn').click();
    await tick(40);
    const card = d.createElement('section');
    d.body.appendChild(card);
    const current = { conversationId: '00000000-0000-4000-8000-000000000000', projectPath: 'C:\\workspace' };
    projectItems = [{ name: 'Workspace', path: current.projectPath }, { name: 'Second', path: 'C:\\second' }];
    const needsApproval = () => {
      summary.trust = { trusted: false, requiresTrust: true };
      trustPreview = { trusted: false, token: 'grant-token' };
    };
    const restartButton = () => [...card.querySelectorAll('.mcp-banners button')].find(b => b.textContent === '重启 Pi…');
    const grant = async path => {
      clickText(card, 'button', '信任此项目…');
      await tick(30);
      assert.equal($('ui4ConfirmContext').textContent, path);
      confirmYes('确认信任');
      await tick(90);
    };
    const target = () => {
      const posted = calls.findLast(c => c.body?.action === 'set-project-trust');
      return JSON.parse(decodeURIComponent(posted.mcpScope));
    };
    const restarts = [];
    let close;
    try {
      needsApproval();
      w.openMcpSettings({ workspace: current,
        present: (build, dispose) => { close = dispose; build(card); },
        restart: async workspace => {
          restarts.push(workspace);
          return restarts.length === 1 ? { ok: false, cancelled: true, error: 'cancel-is-not-failure' } : { ok: true };
        } });
      await tick(120);
      await grant(current.projectPath);
      assert.deepEqual(target(), { conversationId: current.conversationId });
      assert.ok(restartButton());
      restartButton().click();
      assert.deepEqual(restarts, [current]);
      await tick(30);
      assert.ok(restartButton() && !restartButton().disabled);
      assert.ok(!d.body.textContent.includes('cancel-is-not-failure'));
      restartButton().click(); await tick(30);
      assert.deepEqual(restarts, [current, current]);
      needsApproval();
      const trigger = card.querySelector('.project-picker-trigger');
      trigger.getBoundingClientRect = () => ({
        x: 100, y: 100, top: 100, bottom: 134, left: 100, right: 340, width: 240, height: 34, toJSON() {},
      });
      trigger.click();
      await tick(40);
      clickText(d, '.ds-picker-menu [role="option"]', 'Second');
      await tick(90);
      await grant('C:\\second');
      assert.deepEqual(target(), { project: 'C:\\second' });
      assert.match(card.textContent, /请打开该项目的 Pi 会话.*如果会话已经在运行，请先重启它/);
      assert.equal(restartButton(), undefined);
      assert.deepEqual(restarts, [current, current]);
    } finally {
      close?.();
      card.remove();
      projectItems = [{ name: 'Workspace', path: 'C:\\workspace' }];
      trustPreview = null;
    }
  });

  await check('读不到信任决定时即使有旧令牌也不展示授权按钮', async () => {
    summary.trust = null;
    trustPreview = { trusted: false, token: 'stale' };
    $('navMcp').click();
    await tick(160);
    assert.equal(page().querySelector('[data-focus-key="project-trust"]'), null);
    assert.match(page().textContent, /读不到当前项目的信任状态/);
    assert.equal(page().querySelector('.mcp-project-trust').closest('details:not([open])'), null);
    assert.match(page().querySelector('.mcp-project-trust').textContent, /\/trust/);
    trustPreview = null;
  });

  await check('项目未信任时禁止项目写入并如实标注', async () => {
    summary.trust = { trusted: false, requiresTrust: true };
    summary.servers.find((s) => s.name === 'proj').effective = { active: false, reason: '项目未信任' };
    $('navMcp').click();
    await tick(160);
    assert.ok(page().textContent.includes('当前项目未被信任'));
    const blocked = page().querySelector('.mcp-project-trust');
    assert.equal(blocked.closest('details:not([open])'), null);
    assert.match(blocked.textContent, /无法.*安全.*预览/);
    assert.match(blocked.textContent, /项目目录.*pi.*\/trust.*重新打开/);
    assert.equal(page().querySelector('[data-focus-key="project-trust"]'), null);
    const projRow = d.querySelector('.mcp-server[data-name="proj"]');
    assert.ok(projRow.textContent.includes('项目未信任'));
    assert.equal(projRow.querySelector('[data-focus-key="toggle:project:proj"]').disabled, true);
    const add = [...page().querySelectorAll('button')].find((b) => b.textContent.trim() === '新增');
    add.click();
    await tick(30);
    const scope = d.querySelector('.mcp-form-modal [data-field="scope"]');
    assert.equal(scope.value, 'user');
    assert.equal(scope.querySelector('option[value="project"]').disabled, true);
    d.querySelector('.mcp-form-modal button').click();
    await tick(30);

    /* 市场也必须遵守同一信任边界：从项目筛选进来时不能偷偷回退成可写。 */
    d.querySelector('[data-focus-key="filter:project"]').click();
    await tick(40);
    clickText(page(), 'button', '市场');
    await tick(120);
    const card = [...d.querySelectorAll('.mcp-market-card')].find((c) => c.querySelector('h4')?.textContent === 'Filesystem');
    card.querySelector('button.mcp-market-install').click();
    await tick(40);
    const install = d.querySelector('.mcp-install-modal');
    const installScope = install.querySelector('[data-field="install-scope"]');
    assert.equal(installScope.value, 'user', '未信任时必须回退到全局，而不是默认项目');
    assert.equal(installScope.querySelector('option[value="project"]').disabled, true);
    assert.ok(install.textContent.includes('当前项目未信任'));
    assert.ok(install.textContent.includes('已回退到全局'));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
