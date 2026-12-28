const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const wait = (ms = 30) => new Promise(r => setTimeout(r, ms));
let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log('ok', name); }
  catch (e) { failed++; console.error('FAIL', name, e.message); }
}
async function main() {
  const pub = path.resolve(__dirname, '../public');
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'), { url: 'http://fixture', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, calls = [], sources = [];
  const sessions = ['A', 'B'].map(id => ({ id, title: 'Session ' + id, sessionId: id, updatedAt: 1, messageCount: 3 }));
  const runtimeIds = { A: 'aaaaaaaa-0000-4000-8000-000000000001', B: 'bbbbbbbb-0000-4000-8000-000000000002' };
  const ordinary = new Map();
  const history = [
    { role: 'user', content: [{ type: 'text', text: 'historical warning' }] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'memory-call', name: 'memory_search', arguments: { query: 'fixture' } }] },
    { role: 'toolResult', toolCallId: 'memory-call', toolName: 'memory_search', isError: true, content: [{ type: 'text', text: 'memory_search requires qmd fixture warning' }] },
  ];
  const auth = { ok: true, capability: { sdkAvailable: true }, sync: {}, providers: [
    { providerId: 'bedrock', displayName: 'Amazon Bedrock', status: 'unknown', authenticated: null, authConfigured: null, models: [], methods: [] },
    { providerId: 'anthropic', displayName: 'Anthropic', status: 'unknown', authConfigured: null, models: [], methods: [] },
    { providerId: 'configured', status: 'unknown', authConfigured: true, models: [], methods: [] },
    { providerId: 'authenticated', status: 'connected', authenticated: true, models: [], methods: [{ type: 'oauth', canLogin: true }], canLogin: true, canLogout: true },
    { providerId: 'current', status: 'unknown', models: [], methods: [] },
    { providerId: 'models', status: 'unknown', models: [{ id: 'fixture' }], methods: [] },
  ] };
  const management = {
    ok: true, schemaVersion: 1, revision: 'fixture-revision',
    capabilities: { rawKeyInput: false, keyStaging: false, nativeCredentialPersistence: false, privateDesktopBridge: false, oauthLogin: false, discoveryModes: [], modelOverrides: null, syncMode: 'unsupported', reasons: {} },
    catalog: [{ id: 'custom', name: '自定义服务', category: 'api-key', connection: null, authMode: 'environment' }],
    services: [], auth: { sdkAvailable: false, providers: [] }, sync: { state: 'idle' },
  };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.EventSource = class {
    constructor() { sources.push(this); setImmediate(() => this.onopen?.()); }
    emit(e) { this.onmessage({ data: JSON.stringify(e) }); }
    close() {}
  };
  let active = 'A';
  w.fetch = async (url, opts = {}) => {
    const u = String(url); calls.push([u, opts]);
    let j = { ok: true };
    if (u === '/api/status') j = { ok: true, cwd: 'C:\\fixture', hasProject: true, bridgeState: 'ready', bridgeRun: 1, bridgeInstance: 'fixture', bridgeRevision: 1 };
    else if (u === '/api/projects') j = { ok: true, active: 'C:\\fixture', items: [{ path: 'C:\\fixture', name: 'fixture' }] };
    else if (u === '/api/sessions' || u.startsWith('/api/sessions?')) j = { ok: true, hasProject: true, sessions: sessions.map(s => ({ ...s, current: s.id === active })) };
    else if (u.startsWith('/api/sessions/search')) j = { ok: true, results: [{ ...sessions[0], matches: [{ userIndex: 0, role: 'user', text: 'historical warning', snippet: 'historical warning' }] }], scanned: {} };
    else if (u === '/api/sessions/switch') active = JSON.parse(opts.body).id;
    else if (u === '/api/runtime-sessions') {
      const request = opts.body && JSON.parse(opts.body);
      if (request?.action === 'open-session' && (runtimeIds[request.args?.session] || request.args?.requestId)) {
        const id = request.args.session || 'A', conversationId = runtimeIds[id];
        if (!ordinary.has(id)) ordinary.set(id, { conversationId, kind: 'project', title: 'Session ' + id, titleRevision: 1,
          nativeSessionId: id, hasHistory: true, revision: 1, lifecycle: 'dormant', activity: 'idle', owner: null,
          workspace: { projectId: 'fixture', repoId: null, workspaceId: 'project-fixture', workspaceEpoch: 'epoch', cwd: 'C:\\fixture' } });
        j = { ok: true, conversationId };
      } else if (!request) j = { ok: true, backendInstance: 'fixture-backend', items: [...ordinary.values()] };
    }
    else if (u === '/api/provider-management') j = management;
    else if (u === '/api/providers') j = { ok: true, providers: {}, keyStates: {} };
    else if (u === '/api/provider-auth') j = auth;
    else if (u === '/api/command') {
      const c = JSON.parse(opts.body);
      let data = {};
      if (c.type === 'get_messages') data = { messages: history };
      if (c.type === 'get_state') data = { sessionId: active, model: { provider: 'current', id: 'fixture' } };
      if (c.type === 'get_available_models') data = { models: [] };
      if (c.type === 'get_tree') data = { entries: [] };
      setTimeout(() => sources.at(-1)?.emit({ type: 'response', command: c.type, id: c.id, success: true, data }), 0);
    }
    return { ok: true, json: async () => j };
  };
  w.eval(bundle(path.join(pub, 'app.js')).code);
  await wait(100);
  const toasts = () => [...w.document.querySelectorAll('#toasts .toast')];
  const clear = () => w.document.querySelector('#toasts').replaceChildren();
  const replayWarnings = () => {
    for (const e of [
      { type: 'extension_ui_request', method: 'notify', message: 'historical extension warning', notifyType: 'warning' },
      { type: 'extension_error', error: 'historical tool error' },
      { type: 'project_config_notice', message: 'historical config warning' },
      { type: 'response', command: 'fixture_error', success: false, error: 'historical RPC error' },
    ]) sources.at(-1).emit({ ...e, _replay: true });
  };
  await check('startup restore and SSE replay produce no historical toasts', () => { replayWarnings(); assert.equal(toasts().length, 0); });
  clear();
  await check('ten A/B switches have no success or history toasts', async () => {
    for (let i = 0; i < 20; i++) {
      const row = [...w.document.querySelectorAll('.pj-sess')].find(n => n.textContent.includes('Session ' + (i % 2 ? 'A' : 'B')));
      assert.ok(row); const button = row.querySelector('button.pj-sess-primary'); assert.ok(button); button.click(); await wait(280); replayWarnings();
    }
    assert.equal(toasts().length, 0);
    assert.equal(calls.filter(([u]) => u === '/api/sessions/switch').length, 0);
    assert.deepEqual([...ordinary.keys()].sort(), ['A', 'B']);
    assert.equal(w.document.querySelector('.runtime-conversation').dataset.conversationId, runtimeIds.A);
  });
  await check('session switches never register another SSE listener', () => { assert.equal(sources.length, 1); assert.equal(typeof sources[0].onmessage, 'function'); });
  await check('historical tool warning remains in chat', () => assert.ok(w.document.querySelector('#stream').textContent.includes('Memory search failed')));
  await check('replayed new/fork acknowledgements never restart session rebuild', async () => {
    const before = calls.filter(([u]) => u === '/api/command').length;
    for (const command of ['new_session', 'fork']) sources[0].emit({ type: 'response', command, success: true, _replay: true });
    await wait(300);
    assert.equal(calls.filter(([u]) => u === '/api/command').length, before);
    assert.equal(toasts().length, 0);
  });
  clear();
  await check('search result uses quiet history restore', async () => {
    const input = w.document.querySelector('.pj-search-input'); input.value = 'historical'; input.dispatchEvent(new w.Event('input'));
    await wait(300);
    const result = w.document.querySelector('.pj-sr-hit'); assert.ok(result); result.click();
    await wait(300); replayWarnings(); assert.equal(toasts().length, 0);
  });
  clear();
  await check('live extension warning is retained in status without a popup', () => { sources[0].emit({ type: 'extension_ui_request', method: 'notify', notifyType: 'warning', message: 'live unique warning' }); assert.equal(toasts().length, 0); assert.ok(w.extensionNotices().some(item => item.text === 'live unique warning')); });
  clear();
  await check('live extension error still produces exactly one toast', () => { sources[0].emit({ type: 'extension_error', error: 'live unique error' }); assert.equal(toasts().length, 1); });
  await check('custom provider management contains no Pi auth catalog', async () => { w.document.querySelector('#navProviders').click(); await wait(); assert.equal(w.document.querySelector('.provider-auth'), null); });
  await check('add provider opens the final service chooser without the Pi auth catalog', async () => {
    const page = w.document.querySelector('#workSurface .settings-detail-card');
    const addService = page.querySelector('.prov-btn-main');
    assert.ok(addService, 'provider add button must exist');
    addService.click(); await wait();
    const modal = w.document.querySelector('#modal');
    const card = w.document.querySelector('#modalCard');
    assert.equal(modal.hidden, false);
    assert.ok(card.querySelector('.pm-chooser'));
    assert.equal(card.querySelector('.auth-provider'), null);
    assert.ok(!card.textContent.includes('Amazon Bedrock'));
    assert.ok(!card.textContent.includes('/login anthropic'));
    const custom = [...card.querySelectorAll('.pm-service-tile')].find(tile => tile.dataset.serviceId === 'custom');
    assert.ok(custom, 'custom service tile must exist');
    custom.click(); await wait();
    assert.ok(card.querySelector('[aria-label="服务名称"]'));
    assert.ok(card.querySelector('[aria-label="Base URL"]'));
    assert.ok(card.querySelector('.ds-picker-trigger'));
    const keyInput = card.querySelector('[data-provider-api-key]');
    assert.ok(keyInput, 'normal setup retains the inline credential field');
    assert.equal(keyInput.getAttribute('type'), 'password');
    assert.equal(keyInput.value, '', 'saved credential values never enter the form');
    assert.equal(keyInput.disabled, true, 'web capability keeps raw input disabled');
    assert.equal(card.querySelector('[data-toggle-api-key-visibility]').disabled, true);
    assert.ok(card.querySelector('#pmCredentialNote'), 'the unavailable reason remains reachable');
    assert.equal(card.querySelector('[data-credential-trigger]'), null);
    assert.equal(card.querySelector('.pm-provider-id'), null, 'provider identity belongs to advanced settings');
    card.querySelector('.pm-advanced-entry').click();
    assert.ok(card.querySelector('.pm-provider-id'));
    [...card.querySelectorAll('.pm-advanced-foot button')].find(button => button.textContent === '返回服务配置').click();
    [...card.querySelectorAll('.pm-dialog-actions .pm-btn')].find(button => button.textContent === '取消').click(); await wait();
    assert.equal(modal.hidden, true);
  });
  await check('old provider-auth settings destination aliases to model providers', async () => {
    assert.equal(w.resolveSettingsDestination('navProviderAuth'), 'navProviders');
    assert.equal(w.document.querySelector('#navProviderAuth'), null);
  });
  await check('model provider is the sole settings destination and mounts no generic auth catalog', async () => {
    w.document.querySelector('#navProviders').click(); await wait();
    assert.ok(w.document.querySelector('.providers'));
    assert.equal(w.document.querySelector('.provider-auth'), null);
  });
  await check('OAuth settings search resolves to the single model-provider destination', async () => {
    w.document.querySelector('#navGlobalMore').click(); await wait();
    const input = w.document.querySelector('#settingsSearchInput'); input.value = 'OAuth';
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    const visible = [...w.document.querySelectorAll('#globalMoreMenu section button')].filter(node => !node.hidden);
    assert.equal(visible.length, 1); assert.equal(visible[0].id, 'navProviders');
  });
  await check('OAuth command search exposes one canonical provider action', () => {
    const rows = w.filterCommands(w.allCommands(), 'OAuth');
    assert.equal(rows.filter(item => ['app.providers', 'app.providerAuth'].includes(item.id)).length, 1);
    assert.equal(rows.find(item => item.id === 'app.providers').title, '模型供应商');
  });
  await check('old authentication command ID remains callable and opens model providers', async () => {
    w.registeredCommands().find(item => item.id === 'app.providerAuth').run(); await wait();
    assert.ok(w.document.querySelector('.pm-settings-page'));
    assert.equal(w.document.querySelector('.provider-auth'), null);
  });
  dom.window.close();
  console.log(`${passed}/${passed + failed} passed`); process.exitCode = failed ? 1 : 0;
}
main().catch(e => { console.error(e); process.exitCode = 1; });
