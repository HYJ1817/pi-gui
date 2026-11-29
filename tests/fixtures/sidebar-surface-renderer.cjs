'use strict';

// These matrices are shared by the no-window contract check and the real
// observer. They describe production selectors/owners, never substitute markup.
const STATUS_AA_THRESHOLD = 4.5;
const STATUS_CASES = Object.freeze(['dark', 'light'].flatMap(theme => [40, 100].map(opacity => Object.freeze({ theme, opacity }))));
const STATUS_TARGETS = Object.freeze({
  environmentCheck: [
    { id: 'environment-success-small', selector: '.env-list > .env-row:nth-child(1) .env-status.is-ok', sampleOwner: '.env-list > .env-row:nth-child(1)', surfaceOwner: '#modalCard', edge: 'right', token: '--ds-text-success' },
    { id: 'environment-warning-small', selector: '.env-list > .env-row:nth-child(3) .env-status.is-warn', sampleOwner: '.env-list > .env-row:nth-child(3)', surfaceOwner: '#modalCard', edge: 'right', token: '--ds-text-warning' },
    { id: 'environment-warning-kind', selector: '.env-kind.is-recommended', sampleOwner: '.env-kind.is-recommended', surfaceOwner: '#modalCard', edge: 'badge', token: '--ds-text-warning' },
  ],
  environmentError: [
    { id: 'environment-error-callout', selector: '.env-callout.is-error > span', sampleOwner: '.env-callout.is-error', surfaceOwner: '#modalCard', edge: 'right', token: '--ds-text-danger' },
  ],
  environmentInstall: [
    { id: 'environment-install-error-tile', selector: '.env-install-row:nth-child(3) .env-install-error:not([hidden])', sampleOwner: '.env-install-row:nth-child(3)', surfaceOwner: '#modalCard', edge: 'right', token: '--ds-text-danger' },
    { id: 'environment-install-success-small', selector: '.env-install-row:nth-child(1) .env-install-status.is-ok', sampleOwner: '.env-install-row:nth-child(1)', surfaceOwner: '#modalCard', edge: 'right', token: '--ds-text-success' },
    { id: 'environment-install-warning-small', selector: '.env-install-row:nth-child(3) .env-install-status.is-warn', sampleOwner: '.env-install-row:nth-child(3)', surfaceOwner: '#modalCard', edge: 'right', token: '--ds-text-warning' },
  ],
  providerPage: [
    { id: 'provider-page-error-title', selector: '.pm-sync-banner.is-error .pm-sync-title', sampleOwner: '.pm-sync-banner.is-error', surfaceOwner: '.prov-settings-page', edge: 'left', token: '--ds-text-danger' },
    { id: 'provider-page-error-reason', selector: '.pm-sync-banner.is-error .pm-sync-reason', sampleOwner: '.pm-sync-banner.is-error', surfaceOwner: '.prov-settings-page', edge: 'left', token: '--ds-text-danger' },
  ],
  providerDialog: [
    { id: 'provider-error-banner-title', selector: '.pm-status-banner.is-error .pm-status-title', sampleOwner: '.pm-status-banner.is-error', surfaceOwner: '#modalCard', edge: 'left', token: '--ds-text-danger' },
    { id: 'provider-error-banner-message', selector: '.pm-status-banner.is-error .pm-status-message', sampleOwner: '.pm-status-banner.is-error', surfaceOwner: '#modalCard', edge: 'left', token: '--ds-text-danger' },
  ],
  providerMenu: [
    { id: 'provider-enabled-api-menu-danger', selector: '.pm-service-row[data-service-id="surface-enabled-api"] .pm-row-menu:not([hidden]) .pm-row-menu-item.is-danger', sampleOwner: '.pm-service-row[data-service-id="surface-enabled-api"] .pm-row-menu:not([hidden]) .pm-row-menu-item.is-danger', surfaceOwner: '.pm-service-row[data-service-id="surface-enabled-api"] .pm-row-menu:not([hidden])', edge: 'right', token: '--ds-text-danger' },
  ],
});

function statusFixtureData() {
  // Shapes read from environment-setup.js and environment-install.js/runJob:
  // an optional Git failure is published while the overall job is still running.
  // Holding that real snapshot makes its otherwise transient error tile visible;
  // no installer, native confirmation, executable lookup or download is invoked.
  const components = {
    node: { id: 'node', kind: 'required', status: 'ready', present: true, version: '24.22.1', source: 'system', action: 'none', installAvailable: false, npm: { present: true, version: '11.6.0', status: 'ready' }, detail: 'Node.js 离线检测夹具已就绪。' },
    pi: { id: 'pi', kind: 'required', status: 'ready', present: true, version: '1.5.2', source: 'managed', action: 'none', installAvailable: false, rpc: { state: 'ready', code: null, ms: 1 }, detail: '仅展示假 Pi 的公共报告形状，不运行真实 Pi。' },
    git: { id: 'git', kind: 'recommended', status: 'needs-install', present: false, version: null, source: 'none', action: 'install-git', installAvailable: true, detail: '推荐组件尚未安装；这里不会启动安装。' },
  };
  const environment = { ok: true, requiredReady: true, ready: false, needsSetup: false, firstRun: false, shouldPrompt: false,
    setup: { completedAt: '2026-11-15T00:00:00.000Z', piBinOverride: null, piBinSource: 'managed' }, components, items: Object.values(components),
    plan: { planId: 'plan-' + 'c'.repeat(20), steps: ['git'], required: [], optional: ['git'], requiresAdmin: false, scope: 'user', components: [{ id: 'git', kind: 'recommended', version: '2.56.1', source: '离线报告夹具', scope: '当前用户' }] },
    install: { supported: true, busy: false, job: null, lastJob: null, interrupted: null, canInstall: true, requiresAdmin: false, scope: 'user' }, notes: [] };
  const job = { id: 'surface-status-job', state: 'running', phase: 'installing', current: 'git', order: ['node', 'pi', 'git'],
    startedAt: '2026-11-15T00:00:00.000Z', finishedAt: null, completedSteps: 2, totalSteps: 3, requiresAdmin: false, scope: 'user',
    components: ['node', 'pi', 'git'].map(id => ({ id, label: id === 'node' ? 'Node.js' : id === 'pi' ? 'Pi Coding Agent' : 'Git', kind: id === 'git' ? 'recommended' : 'required',
      status: id === 'git' ? 'failed' : 'done', phase: id === 'git' ? 'failed' : 'done', version: components[id].version, progress: null,
      errorCode: id === 'git' ? 'checksum-mismatch' : null, error: id === 'git' ? '安装包校验失败，已停止安装。' : null })),
    warnings: ['git-install-failed'], errorCode: null, error: null, result: null };
  // Public management DTO, based on provider-management-scenarios.json/live.
  // The API-key category is a normal enabled configuration service, not OAuth
  // and not the pre-existing .is-disabled opacity=.62 boundary.
  const service = { serviceId: 'surface-enabled-api', providerId: 'surface-enabled-api', catalogId: 'custom', displayName: '离线 API Key 服务 · 正常启用', source: 'configuration', enabled: true,
    connection: { baseUrl: 'https://surface-fixture.invalid/v1', api: 'openai-completions' }, authMode: 'environment', envReference: '$SIDEBAR_SURFACE_FIXTURE_KEY',
    credentialState: { state: 'saved', source: 'env' }, readOnly: false, compatibility: 'unknown',
    models: [{ modelId: 'surface-fixture-model', providerId: 'surface-enabled-api', configSource: 'configured', effectiveValues: { name: 'Offline fixture model', contextWindow: 32000, maxTokens: 4096 }, editableOverrides: { name: 'Offline fixture model', contextWindow: 32000, maxTokens: 4096 } }],
    selectedModelIds: ['surface-fixture-model'], modelOrder: ['surface-fixture-model'] };
  const management = { ok: true, schemaVersion: 1, revision: 'surface-status-revision', readbackFresh: true,
    capabilities: { rawKeyInput: false, keyStaging: false, nativeCredentialPersistence: false, privateDesktopBridge: false, oauthLogin: false, discoveryModes: [], modelOverrides: null, syncMode: 'deferred', reasons: {} },
    catalog: [{ id: 'custom', name: '自定义端点', category: 'api-key', authMode: 'none', connection: null }], services: [service],
    auth: { sdkAvailable: false, readbackFresh: true, providers: [], flow: null }, sync: { state: 'error', reason: 'runtime_readback_failed', runtimes: [] } };
  return { environment, job, management };
}

function sampleStatusPixel(target, pixels, dimensions, viewport) {
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y) || target.x < 0 || target.y < 0 || target.x >= viewport.width || target.y >= viewport.height
    || ![dimensions.width, dimensions.height, viewport.width, viewport.height].every(n => Number.isFinite(n) && n > 0)
    || pixels.length !== dimensions.width * dimensions.height * 4) throw Error('invalid_status_pixel_geometry');
  const x = Math.min(dimensions.width - 1, Math.floor(target.x * dimensions.width / viewport.width));
  const y = Math.min(dimensions.height - 1, Math.floor(target.y * dimensions.height / viewport.height)), i = (y * dimensions.width + x) * 4;
  if (!Array.isArray(target.ink) || target.ink.length !== 4 || target.ink.some(n => !Number.isFinite(n) || n < 0 || n > 255)
    || !Number.isFinite(target.effectiveOpacity) || target.effectiveOpacity < 0 || target.effectiveOpacity > 1 || pixels[i + 3] !== 255) throw Error('invalid_status_pixel_alpha');
  const bg = [pixels[i + 2], pixels[i + 1], pixels[i]], alpha = target.ink[3] / 255 * target.effectiveOpacity;
  const effectiveInk = bg.map((value, n) => target.ink[n] * alpha + value * (1 - alpha));
  const luminance = rgb => rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, value, n) => sum + value * [.2126, .7152, .0722][n], 0);
  const a = luminance(effectiveInk), b = luminance(bg);
  return { ...target, pixel: { x, y, bg, alpha: pixels[i + 3] }, effectiveInk, contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
}

// Executed inside the actual production renderer by the Electron observer.
// API overrides are fixture data, not alternate UI, CSS or preference storage.
const renderer = {
  async installFixture(paths, language = 'zh') {
    const { S } = await import('/state.js');
    window.sidebarSurfaceFixture = { paths, language, writes: 0, aborts: 0, requests: [], pointerEvents: [], runtimeItems: [] };
    const base = fetch.bind(window);
    window.fetch = async (url, options = {}) => {
      const u = new URL(String(url), location.href), fixture = window.sidebarSurfaceFixture;
      if (options.method && options.method !== 'GET') {
        fixture.writes++;
        let body; try { body = JSON.parse(options.body); } catch { body = {}; }
        const command = body?.command?.type || body?.type || null;
        if (command === 'abort') fixture.aborts++;
        fixture.requests.push({ route: u.pathname, method: options.method, action: body?.action || null, command });
      }
      let value;
      const status = fixture.statusApi, method = String(options.method || 'GET').toUpperCase();
      const guardedStatusRoute = /^\/api\/(?:environment(?:\/|$)|provider-management(?:\/|$)|provider-auth(?:\/|$)|providers(?:\/|$)|restart$)/.test(u.pathname);
      if (status && guardedStatusRoute) {
        const reply = status.respond(u.pathname, method);
        return new Response(JSON.stringify(reply.value), { status: reply.code, headers: { 'content-type': 'application/json' } });
      }
      if (u.pathname === '/api/projects' && !options.method) value = { ok: true, active: paths.a, items: [
        { path: paths.a, name: fixture.language === 'zh' ? 'Pi 侧栏与通用表面系统 · 中文长项目名称排版验收' : 'Sidebar surface system · exceptionally long English project title for layout acceptance' },
        { path: paths.b, name: fixture.language === 'zh' ? '离线测试与恢复验证项目' : 'Offline tests and restoration workspace' }] };
      else if (u.pathname === '/api/sessions') value = { ok: true, hasProject: true, currentId: 'aaaaaaaaaaaaaaaa', diagnostics: [], sessions: [
        { id: 'aaaaaaaaaaaaaaaa', sessionId: 'sid-cur', title: fixture.language === 'zh' ? '调宽侧栏，保留草稿、滚动及后台运行状态' : 'Resize the sidebar without rebuilding drafts, scroll state or background activity', current: true, archived: false, messageCount: 12, updatedAt: 1 },
        { id: 'bbbbbbbbbbbbbbbb', sessionId: 'sid-b', title: fixture.language === 'zh' ? '检查菜单、思考等级与毛玻璃材质的一致性' : 'Check menu, thinking controls and shared frosted material consistency', current: false, archived: false, messageCount: 8, updatedAt: 2 },
        { id: 'dddddddddddddddd', sessionId: 'sid-d', title: fixture.language === 'zh' ? '中英文超长标题不应遮挡项目行尾的操作按钮' : 'Long labels must not obscure project row action buttons or keyboard focus', current: false, archived: false, messageCount: 21, updatedAt: 3 }] };
      else if (u.pathname === '/api/runtime-sessions' && !options.method) value = { ok: true, backendInstance: 'sidebar-surface-fixture', items: fixture.runtimeItems, liveCount: fixture.runtimeItems.length, totalCount: fixture.runtimeItems.length };
      else if (u.pathname === '/api/worktrees') value = { ok: true, items: [] };
      else if (u.pathname === '/api/plans/relations') value = { ok: true, matches: [] };
      else return base(url, options);
      return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
    };
    Object.assign(S, { cwd: paths.a, hasProject: true, bridgeState: 'ready', switching: false });
    (await import('/shell.js')).applyProjectState();
    await (await import('/projects.js')).loadProjects();
    await (await import('/sessions.js')).refreshSidebarSessions();
    return { cwdTemporary: S.cwd === paths.a };
  },
  async language(value) {
    window.sidebarSurfaceFixture.language = value;
    await (await import('/projects.js')).loadProjects();
    await (await import('/sessions.js')).refreshSidebarSessions();
  },
  observePointer() {
    const f = window.sidebarSurfaceFixture, handle = document.querySelector('#sidebarResizeHandle');
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'click', 'dblclick']) {
      handle.addEventListener(type, event => {
        if (f.pointerEvents.length >= 400) return;
        f.pointerEvents.push({ type, trusted: event.isTrusted, pointerId: event.pointerId ?? null,
          pointerType: event.pointerType || null, buttons: event.buttons, x: event.clientX,
          captured: Number.isInteger(event.pointerId) ? handle.hasPointerCapture(event.pointerId) : false });
      });
    }
    window.addEventListener('blur', () => { f.blurEvents = (f.blurEvents || 0) + 1; });
    document.querySelector('#input').addEventListener('keydown', event => {
      if (event.key === 'Escape') f.inputEscapes = (f.inputEscapes || 0) + 1;
    });
    f.inputNode = document.querySelector('#input');
    f.streamNode = document.querySelector('#stream');
  },
  async layoutState() {
    const sidebar = document.querySelector('#projectSidebar'), handle = document.querySelector('#sidebarResizeHandle');
    const root = document.documentElement, input = document.querySelector('#input'), f = window.sidebarSurfaceFixture;
    const { SIDEBAR_WIDTH_STORAGE_KEY } = await import('/ui/sidebar-layout.js');
    const { SURFACE_OPACITY_KEY } = await import('/surface-preferences.js');
    const { S } = await import('/state.js');
    return { width: sidebar.getBoundingClientRect().width, viewport: innerWidth, dpr: devicePixelRatio,
      rootWidth: root.style.getPropertyValue('--ds-sidebar-width'), localWidth: sidebar.style.getPropertyValue('--ds-sidebar-width'),
      storedWidth: localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY), glass: root.dataset.surfaceOpacity,
      storedGlass: localStorage.getItem(SURFACE_OPACITY_KEY), collapsed: sidebar.hidden,
      handleHidden: !handle.getClientRects().length, handleTabIndex: handle.tabIndex, dragging: document.body.classList.contains('sidebar-resizing'),
      aria: Object.fromEntries(['role','aria-orientation','aria-controls','aria-valuemin','aria-valuemax','aria-valuenow','aria-disabled'].map(key => [key,handle.getAttribute(key)])),
      active: document.activeElement?.id, inputSame: f ? f.inputNode === input : null,
      streamSame: f ? f.streamNode === document.querySelector('#stream') : null,
      draft: input?.value, streaming: S.streaming, stopping: S.stopping, stopGeneration: S.stopGeneration,
      aborts: f?.aborts, inputEscapes: f?.inputEscapes || 0, blurEvents: f?.blurEvents || 0,
      pointerEvents: f?.pointerEvents || [], focus: document.hasFocus(), fontScale: getComputedStyle(root).getPropertyValue('--font-scale').trim() };
  },
  async classicThread(streaming) {
    const M = await import('/messages.js'), { S } = await import('/state.js');
    const messages = [];
    // Same native message/content shape as candidate-pi and the existing conversation fixture.
    for (let i = 0; i < 45; i++) {
      messages.push({ role:'user',content:[{type:'text',text:`离线长线程任务 ${i} · preserve reading position and draft owner.`}] });
      messages.push({ role:'assistant',content:[{type:'text',text:`### 验收段落 ${i}\n\nThe renderer must keep this thread while resizing.\n\n- 中文长内容与 English content\n- No real model or user session is involved.`}],stopReason:'stop' });
    }
    M.rebuildFromMessages(messages); M.setStreaming(streaming);
    Object.assign(S,{hasProject:true,switching:false,bridgeState:'ready',stopping:false,submitting:false});
    if (streaming) {
      M.onMessageStart({message:{role:'assistant',content:[]}});
      M.onMessageUpdate({assistantMessageEvent:{type:'text_delta',contentIndex:0,delta:'Streaming fixture · 正在生成，拖动不应停止。'}});
    }
    const output = document.querySelector('#stream'); output.scrollTop = Math.floor(output.scrollHeight / 3);
    window.sidebarSurfaceFixture.classic = { input:document.querySelector('#input'), stream:output, message:document.querySelector('.msg'), scrollTop:output.scrollTop };
    return { messages:messages.length, scrollTop:output.scrollTop, scrollHeight:output.scrollHeight };
  },
  async finishClassic() {
    const M = await import('/messages.js');
    M.onMessageEnd({message:{role:'assistant',content:[{type:'text',text:'Streaming fixture completed.'}],stopReason:'stop'}});
    M.setStreaming(false);
  },
  async makeHelpModal() {
    const { openModal } = await import('/ui/modal.js');
    const { createSettingsRow } = await import('/ui/primitives.js');
    openModal((card,close) => {
      const title=document.createElement('h3'); title.textContent='公共 Modal 与帮助浮层';
      const row=createSettingsRow({label:'材质说明',help:'这是通过公共 SettingsRow / HelpIcon 打开的真实 Popover。它应靠近帮助按钮，留在可见视口，不能被带 backdrop-filter 的 Modal 裁切。English help content remains readable.'});
      row.querySelector('.ds-help-icon').id='surfaceFixtureHelp';
      const actions=document.createElement('div'); actions.className='modal-actions';
      const done=document.createElement('button'); done.type='button'; done.className='btn';done.textContent='关闭';done.onclick=close;
      actions.append(done);card.append(title,row,actions);
    });
  },
  helpGeometry() {
    const anchor=document.querySelector('#surfaceFixtureHelp'),pop=document.querySelector('#composerPopover'),card=document.querySelector('#modalCard');
    const measure=e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom,filter:c.backdropFilter,overflow:c.overflow,position:c.position,material:e.dataset.material};};
    const a=measure(anchor),p=measure(pop),c=measure(card);
    const intended={x:parseFloat(pop.style.left),y:parseFloat(pop.style.top)};
    const middle={x:p.x+p.width/2,y:p.y+p.height/2};
    const hit=document.elementFromPoint(middle.x,middle.y);
    return {anchor:a,pop:p,card:c,intended,parent:pop.parentElement.id,
      inViewport:p.x>=0&&p.y>=0&&p.right<=innerWidth&&p.bottom<=innerHeight,
      visibleAtCenter:!!hit&&(hit===pop||pop.contains(hit)),offset:{x:p.x-intended.x,y:p.y-intended.y},
      focus:document.activeElement===anchor,described:anchor.getAttribute('aria-describedby')===pop.firstElementChild?.id,
      scroll:{viewportWidth:innerWidth,viewportHeight:innerHeight,viewportScrollWidth:document.documentElement.scrollWidth,viewportScrollHeight:document.documentElement.scrollHeight,
        cardClientWidth:card.clientWidth,cardClientHeight:card.clientHeight,cardScrollWidth:card.scrollWidth,cardScrollHeight:card.scrollHeight}};
  },
  surfaceState() {
    const root=document.documentElement,canvas=document.createElement('canvas');canvas.width=canvas.height=1;const c=canvas.getContext('2d',{willReadFrequently:true});
    const nodes={};for(const [name,selector] of Object.entries({composer:'#composerBox',sidebar:'#projectSidebar',popover:'#composerPopover',dialog:'#modalCard'})) {
      const node=document.querySelector(selector),css=getComputedStyle(node);c.clearRect(0,0,1,1);c.fillStyle=css.backgroundColor;c.fillRect(0,0,1,1);
      nodes[name]={background:css.backgroundColor,alpha:c.getImageData(0,0,1,1).data[3]/255,filter:css.backdropFilter,opacity:css.opacity,material:node.dataset.material||null};
    }
    const range=document.querySelector('.appearance-surface-row input');return {value:root.dataset.surfaceOpacity,token:root.style.getPropertyValue('--ds-glass-opacity'),slider:range?{value:range.value,min:range.min,max:range.max,step:range.step}:null,nodes,
      reduced:matchMedia('(prefers-reduced-transparency: reduce)').matches,forced:matchMedia('(forced-colors: active)').matches,supports:CSS.supports('backdrop-filter','blur(1px)')||CSS.supports('-webkit-backdrop-filter','blur(1px)')};
  },
  composerUnderlay(mode) {
    const runtime = mode === 'runtime';
    const scope = runtime ? document.querySelector('#surfaceRuntimeA') : document;
    const scroll = scope.querySelector(runtime ? '.rtc-output' : '#stream');
    const field = scope.querySelector(runtime ? '.rtc-composer' : '#composerBox');
    const rect = field.getBoundingClientRect(), bounds = scroll.getBoundingClientRect();
    const top = Math.max(rect.top, bounds.top), bottom = Math.min(rect.bottom, bounds.bottom);
    const rows = [...scroll.querySelectorAll(runtime ? '.rtc-timeline-message, .rtc-history-message' : '.msg-body')];
    const overlapping = rows.filter(el => {
      const r = el.getBoundingClientRect();
      return r.bottom > top && r.top < bottom && r.left < rect.right && r.right > rect.left;
    });
    return { overlapPx: Math.max(0, bottom - top), overlappingMessages: overlapping.length,
      lastMessageBottom: rows.at(-1)?.getBoundingClientRect().bottom ?? null,
      composerTop: rect.top, scrollTop: scroll.scrollTop, mask: getComputedStyle(scroll).maskImage };
  },
  hitVisible(selector) {
    const node = document.querySelector(selector);
    if (!node?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return r.width > 0 && r.height > 0 && Boolean(hit && node.contains(hit));
  },
  moveTranscript(mode, distance) {
    const output = document.querySelector(mode === 'runtime' ? '#surfaceRuntimeA .rtc-output' : '#stream');
    const before = output.scrollTop; output.scrollTop += distance;
    return output.scrollTop - before;
  },
  async bottomClearance(mode) {
    const runtime = mode === 'runtime', scope = runtime ? document.querySelector('#surfaceRuntimeA') : document;
    const output = scope.querySelector(runtime ? '.rtc-output' : '#stream'), field = scope.querySelector(runtime ? '.rtc-composer' : '#composerBox');
    const input = field.querySelector('textarea'), previousHeight = input.style.height, previousScroll = output.scrollTop;
    const rows = () => [...output.querySelectorAll(runtime ? '.rtc-timeline-message,.rtc-history-message' : '.msg-body')].filter(el => el.getClientRects().length);
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const measure = async () => {
      output.scrollTop = output.scrollHeight; await frame();
      const [last, box] = [rows().at(-1)?.getBoundingClientRect(), field.getBoundingClientRect()];
      const scrollBox = output.getBoundingClientRect();
      const gutterHit = runtime ? document.elementFromPoint(scrollBox.right - 2, Math.min(scrollBox.bottom - 4, box.top + 24)) : null;
      return { gap: last ? box.top - last.bottom : null, distanceToEnd: output.scrollHeight - output.clientHeight - output.scrollTop,
        gutterWidth: scrollBox.right - box.right, gutterHitsScroll: runtime && Boolean(gutterHit && output.contains(gutterHit)),
        inputHeight: input.getBoundingClientRect().height, ownerKept: output.isConnected && input.isConnected, width: innerWidth };
    };
    try {
      const normal = await measure();
      if (!runtime) return { normal };
      // Exercise the production textarea's user-resizable geometry; no mock
      // transcript, scroll reservation or product state is injected here.
      input.style.height = '128px'; await frame();
      return { normal, enlarged: await measure() };
    } finally {
      input.style.height = previousHeight;
      output.scrollTop = previousScroll;
    }
  },
  async pendingApprovalGeometry() {
    const f = window.sidebarSurfaceFixture, { observeRuntimeFrame } = await import('/runtime-state.js');
    // The same shape as the contract fixture, on isolated conversation A. Do
    // not answer the approval; runtimeDispose discards the temporary store.
    const accepted = observeRuntimeFrame({ type: 'runtime_event', owner: f.runtimeOwners[0], eventSequence: ++f.runtimeSequence[0],
      event: { type: 'extension_ui_request', id: 'surface-only', method: 'confirm', title: '临时会话 · 待确认' } });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const root = document.querySelector('#surfaceRuntimeA'), row = root.querySelector('.rtc-approval'), button = row?.querySelector('button:not(:disabled)');
    if (!button) return { accepted, buttonHit: false };
    const b = button.getBoundingClientRect(), hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return { accepted, buttonHit: Boolean(hit && button.contains(hit)), scrollEnd: root.querySelector('.rtc-output').getBoundingClientRect().bottom,
      approvalTop: row.getBoundingClientRect().top, approvalEnd: row.getBoundingClientRect().bottom, fieldTop: root.querySelector('.rtc-composer').getBoundingClientRect().top };
  },
  async storageFailure() {
    const {createSurfacePreferences}=await import('/surface-preferences.js');
    const {readSidebarWidthPreference}=await import('/ui/sidebar-layout.js');
    const root=document.createElement('div');let refuse=false;
    const store={getItem(){throw Error('fixture_storage_read_refused')},setItem(){if(refuse)throw Error('fixture_storage_write_refused')}};
    const owner=createSurfacePreferences({storage:store,root,eventTarget:null});
    const initial=owner.snapshot();owner.setOpacity(60);refuse=true;const failed=owner.setOpacity(40);
    const result={initial,failed,paint:root.dataset.surfaceOpacity,sidebar:readSidebarWidthPreference(store)};owner.dispose();return result;
  },
  backdrop(enabled) {
    document.querySelector('#surfaceFixtureBackdrop')?.remove();
    if(!enabled)return;
    const menu=document.querySelector('#actionMenu'),node=document.createElement('div');node.id='surfaceFixtureBackdrop';
    node.style.cssText='position:fixed;inset:0;pointer-events:none;';
    node.style.zIndex=String(Number(getComputedStyle(menu).zIndex)-1);
    const dark=document.documentElement.dataset.theme==='dark';
    node.style.background=dark?'white':'black';
    if(enabled==='pattern') node.style.backgroundImage=dark?'repeating-linear-gradient(125deg,#ffffff 0 22px,#adadad 22px 44px)':'repeating-linear-gradient(125deg,#000000 0 22px,#525252 22px 44px)';
    document.body.append(node);
  },
  contrastTargets() {
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d',{willReadFrequently:true});
    return [...document.querySelectorAll('#actionMenu [role="menuitem"]:not([disabled])')].map(node=>{
      const r=node.getBoundingClientRect(),c=getComputedStyle(node);ctx.clearRect(0,0,1,1);ctx.fillStyle=c.color;ctx.fillRect(0,0,1,1);
      return {x:r.right-9,y:r.y+r.height/2,ink:[...ctx.getImageData(0,0,1,1).data],opacity:c.opacity,danger:node.classList.contains('danger'),hover:node.matches(':hover'),focus:node.matches(':focus-visible'),active:node.matches(':active')};
    });
  },
  statusApi(action, data) {
    const f = window.sidebarSurfaceFixture;
    if (action === 'start') {
      if (f.statusApi) throw Error('status_fixture_already_active');
      const status = f.statusApi = { data, calls: [], environmentError: false, sequence: 0, job: null };
      status.respond = (route, method) => {
        let value, code = 200, expected = true;
        if ((route === '/api/environment' && method === 'GET') || (route === '/api/environment/recheck' && method === 'POST')) {
          value = status.environmentError ? { ok: false, error: '无法读取环境状态，请重试。（离线夹具）' } : { ok: true, environment: status.data.environment };
        } else if (route === '/api/environment/job' && method === 'GET') value = { ok: true, job: status.job };
        else if (route === '/api/provider-management' && method === 'GET') value = status.data.management;
        else if (route === '/api/providers' && method === 'GET') value = { ok: true, providers: {}, keyStates: {}, path: '' };
        else if (route === '/api/provider-management/services/surface-enabled-api/cache' && method === 'GET') value = { ok: true, serviceId: 'surface-enabled-api', sourceKind: 'none', cachedModels: [] };
        else if (route === '/api/provider-management/drafts' && method === 'POST') {
          code = 400; value = { ok: false, code: 'invalid_request', message: '离线夹具拒绝草稿请求；配置没有写入。', retryable: false };
        } else {
          expected = false; code = 422; value = { ok: false, code: 'unsupported', error: 'offline_status_fixture_refused', message: '离线状态夹具不执行这项操作。' };
        }
        status.calls.push({ route, method, expected, responseStatus: code, intercepted: true });
        return { value, code };
      };
    }
    const status = f.statusApi;
    if (!status) throw Error('status_fixture_not_active');
    const summary = { calls: status.calls, active: true, localOnly: true,
      note: 'Public API snapshots only; guarded routes never fall through to the harness/backend. No install/commit/auth/discovery is allowed.' };
    if (action === 'stop') { delete f.statusApi; summary.active = false; }
    else if (!['start', 'inspect'].includes(action)) throw Error('invalid_status_fixture_action');
    return summary;
  },
  async environmentScene(scene) {
    const f = window.sidebarSurfaceFixture, status = f.statusApi;
    if (!status) throw Error('status_fixture_not_active');
    const environment = await import('/environment-setup.js');
    if (scene === 'check' || scene === 'close') {
      (await import('/ui/modal.js')).closeModal();
      status.environmentError = false;
      status.job = { ...status.data.job, id: 'surface-cancelled-' + (++status.sequence), state: 'cancelled', phase: 'cancelled', current: null, errorCode: 'cancelled', error: '已取消安装。已完成的组件会保留。' };
      // Deliver the closed-view terminal snapshot through the real SSE observer;
      // opening it uses the production refresh path and clears the old job UI.
      environment.observeEnvironmentEvent({ type: 'environment_job', job: status.job });
      if (scene === 'check') environment.openEnvironmentSettings();
    } else if (scene === 'error') status.environmentError = true;
    else if (scene === 'install') {
      status.job = { ...status.data.job, id: 'surface-running-' + (++status.sequence) };
      environment.observeEnvironmentEvent({ type: 'environment_job', job: status.job });
    } else throw Error('invalid_environment_scene');
    return { scene, snapshotOnly: true, environmentError: status.environmentError, jobState: status.job?.state };
  },
  statusBackdrop(surfaceSelector) {
    document.querySelector('#surfaceStatusBackdrop')?.remove();
    const f = window.sidebarSurfaceFixture;
    f.statusBackdrop = null;
    if (!surfaceSelector) return null;
    const surface = document.querySelector(surfaceSelector);
    if (!surface) throw Error('missing_status_backdrop_owner');
    const modal = surface.closest('.modal'), anchor = modal || surface;
    const z = Number(getComputedStyle(anchor).zIndex);
    if (!Number.isFinite(z) || z < 1) throw Error('status_backdrop_owner_has_no_stack');
    const node = document.createElement('div'), dark = document.documentElement.dataset.theme === 'dark';
    node.id = 'surfaceStatusBackdrop';
    node.style.cssText = 'position:fixed;inset:0;pointer-events:none;';
    node.style.zIndex = String(z - 1);
    node.style.background = dark ? 'white' : 'black';
    node.style.backgroundImage = dark ? 'repeating-linear-gradient(125deg,#ffffff 0 22px,#adadad 22px 44px)' : 'repeating-linear-gradient(125deg,#000000 0 22px,#525252 22px 44px)';
    anchor.before(node);
    f.statusBackdrop = { surfaceSelector, stackAnchor: modal ? '#' + modal.id : surfaceSelector, parent: node.parentElement.id || node.parentElement.className,
      zIndex: z - 1, anchorZIndex: z, pattern: node.style.backgroundImage, includesRealModalScrim: Boolean(modal),
      method: modal ? 'fixture texture below real Modal scrim, then real glass card, then real tile/status tint' : 'fixture texture below real independent opaque Provider row menu; not treated as glass' };
    return f.statusBackdrop;
  },
  statusTargets(specs) {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = value => { context.clearRect(0, 0, 1, 1); context.fillStyle = value; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data]; };
    const rect = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }; };
    const describe = node => {
      const c = getComputedStyle(node);
      return { node: node.id ? '#' + node.id : node.tagName.toLowerCase() + '.' + [...node.classList].join('.'),
        background: c.backgroundColor, backgroundRgba: rgba(c.backgroundColor), image: c.backgroundImage, filter: c.backdropFilter,
        opacity: c.opacity, material: node.dataset.material || null };
    };
    const modal = document.querySelector('#modal:not([hidden])');
    const veil = modal && getComputedStyle(modal, '::before');
    const scrim = veil && veil.content !== 'none' && veil.content !== 'normal' ? {
      backgroundRgba: rgba(veil.backgroundColor), filter: veil.backdropFilter,
      hitTest: veil.pointerEvents, theme: document.documentElement.dataset.theme
    } : null;
    return specs.map(spec => {
      const node = document.querySelector(spec.selector), owner = document.querySelector(spec.sampleOwner), surface = document.querySelector(spec.surfaceOwner);
      if (!node || !owner || !surface) throw Error('missing_status_target:' + spec.id);
      const r = rect(node), o = rect(owner), c = getComputedStyle(node), s = describe(surface);
      const x = spec.edge === 'left' ? o.x + 5 : o.right - (spec.edge === 'badge' ? 3 : 5), y = r.y + r.height / 2;
      const layers = []; for (let current = node; current; current = current.parentElement) layers.push(describe(current));
      const walker = document.createTreeWalker(owner, NodeFilter.SHOW_TEXT); let text, sampleOverText = false;
      while ((text = walker.nextNode())) {
        if (!text.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(text);
        if ([...range.getClientRects()].some(t => x >= t.left - .5 && x <= t.right + .5 && y >= t.top - .5 && y <= t.bottom + .5)) sampleOverText = true;
      }
      const sampleHit = document.elementFromPoint(x, y), centerHit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      const ink = rgba(c.color), tokenInk = rgba(getComputedStyle(document.documentElement).getPropertyValue(spec.token).trim());
      const row = node.closest('.pm-service-row');
      return { ...spec, x, y, rect: r, ownerRect: o, sampleOwnerPaint: describe(owner), surfaceOwnerPaint: s, layers, scrim,
        sampleInsideOwner: x > o.x + 1 && x < o.right - 1 && y > o.y + 1 && y < o.bottom - 1,
        sampleOverText, sampleHitOwner: Boolean(sampleHit && (sampleHit === owner || owner.contains(sampleHit))),
        visible: Boolean(centerHit && (centerHit === node || node.contains(centerHit))),
        inside: r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && !node.closest('[hidden]'),
        ink, tokenInk, tokenMatches: ink.every((value, i) => Math.abs(value - tokenInk[i]) <= 1),
        effectiveOpacity: layers.reduce((alpha, layer) => alpha * Number(layer.opacity), 1),
        // Only the production banner message/reason's own .9 is composited.
        // An opacity-bearing ancestor, notably the historical disabled row,
        // must not be mistaken for an opaque foreground on the sampled pixel.
        opacityQualified: layers.every((layer, i) => layer.opacity === '1' || (i === 0 && ['provider-page-error-reason', 'provider-error-banner-message'].includes(spec.id) && layer.opacity === '0.9' && layer.backgroundRgba[3] === 0)),
        state: { hover: node.matches(':hover'), active: node.matches(':active'), focusVisible: node.matches(':focus-visible'), disabled: Boolean(node.disabled) },
        service: row ? { enabled: !row.classList.contains('is-disabled'), readOnly: row.classList.contains('is-readonly'), id: row.dataset.serviceId } : null,
        backdrop: window.sidebarSurfaceFixture.statusBackdrop || null };
    });
  },
  async runtimeSetup() {
    const state=await import('/runtime-state.js'),{createRuntimeConversation}=await import('/runtime-conversation.js'),{createRuntimeModels}=await import('/runtime-models.js');
    const surfaces=await import('/ui/workspace-surface.js'),f=window.sidebarSurfaceFixture;
    const host=document.querySelector('#runtimeView');f.previousRuntimeChildren=[...host.children].map(node=>({node,hidden:node.hidden}));f.previousRuntimeChildren.forEach(({node})=>node.hidden=true);
    const owner=i=>({backendInstance:'sidebar-surface-fixture',projectId:'fixture-project',repoId:'fixture-repo',workspaceId:'fixture-workspace-'+i,workspaceEpoch:'one',conversationId:'surface-runtime-'+i,runtimeId:'fixture-runtime-'+i,runtimeGeneration:'one',sessionId:'fixture-session-'+i});
    f.runtimeOwners=[owner('a'),owner('b')];
    f.runtimeItems=f.runtimeOwners.map((o,i)=>({conversationId:o.conversationId,nativeSessionId:o.sessionId,title:i?'后台 Runtime B':'长线程 Runtime A',workspace:{cwd:i?f.paths.b:f.paths.a,projectId:o.projectId,repoId:o.repoId,workspaceId:o.workspaceId,workspaceEpoch:o.workspaceEpoch},owner:o,lifecycle:'ready',activity:i?'idle':'running',revision:1}));
    state.seedRuntimeSnapshot({backendInstance:'sidebar-surface-fixture',items:f.runtimeItems});
    f.runtimeSequence=[0,0];
    const emit=(i,event)=>state.observeRuntimeFrame({type:'runtime_event',owner:f.runtimeOwners[i],eventSequence:++f.runtimeSequence[i],event});
    // Native Pi messages are nested under event.message, never role/content at frame top level.
    for(let n=0;n<35;n++) {
      emit(0,{type:'agent_start'});
      emit(0,{type:'message_start',message:{role:'user',content:[{type:'text',text:'Runtime 长线程任务 '+n}]}});
      emit(0,{type:'message_start',message:{role:'assistant',content:[]}});
      emit(0,{type:'message_end',message:{role:'assistant',content:[{type:'text',text:'### Runtime answer '+n+'\n\n独立会话应保留草稿、owner 与滚动位置。\n\n- Long thread fixture\n- No network model calls'}],stopReason:'stop'}});
      emit(0,{type:'agent_settled'});
    }
    f.runtimeModels=createRuntimeModels({request:async packet=>({ok:true,data:packet.command.type==='get_state'?{model:{id:'fixture',provider:'offline',name:'Offline Fixture Model',reasoning:true},thinkingLevel:'low'}:packet.command.type==='get_available_models'?{models:[{id:'fixture',provider:'offline',name:'Offline Fixture Model',reasoning:true}]}:{levels:['off','low','medium','high']}})});
    // Visibility belongs to the mount slot, not the component root: draw()
    // legitimately owns its root.hidden and must not be patched by the fixture.
    f.runtimeHosts=f.runtimeOwners.map((o,i)=>{const slot=document.createElement('div');slot.style.height='100%';slot.id='surfaceRuntimeHost'+(i?'B':'A');slot.hidden=!!i;host.append(slot);return slot;});
    f.runtimeViews=f.runtimeOwners.map((o,i)=>{const view=createRuntimeConversation({host:f.runtimeHosts[i],models:f.runtimeModels});view.element.id='surfaceRuntime'+(i?'B':'A');view.show(o.conversationId);return view;});
    surfaces.showRuntimeConversation();
    f.runtimeRefs=f.runtimeViews.map(v=>({root:v.element,input:v.element.querySelector('textarea'),output:v.element.querySelector('.rtc-output'),record:state.runtimeStore.get(v.conversationId),owner:JSON.stringify(state.runtimeStore.get(v.conversationId)?.owner)}));
    const output=f.runtimeRefs[0].output;output.scrollTop=Math.floor(output.scrollHeight/3);f.runtimeScroll=output.scrollTop;
    emit(0,{type:'agent_start'});emit(0,{type:'message_start',message:{role:'assistant',content:[]}});
    f.runtimeStream=setInterval(()=>{emit(0,{type:'message_update',assistantMessageEvent:{type:'text_delta',contentIndex:0,delta:' live streaming · 保持连续 '}});},65);
    return {views:f.runtimeViews.length,messages:70,outputHeight:output.scrollHeight};
  },
  async runtimeState() {
    const f=window.sidebarSurfaceFixture,{runtimeStore}=await import('/runtime-state.js'),{captureReadingPosition}=await import('/reading-position.js');
    return f.runtimeViews.map((view,i)=>{const ref=f.runtimeRefs[i],r=runtimeStore.get(view.conversationId),out=view.element.querySelector('.rtc-output');return {rootSame:ref.root===view.element,inputSame:ref.input===view.element.querySelector('textarea'),outputSame:ref.output===out,recordSame:ref.record===r,ownerSame:ref.owner===JSON.stringify(r?.owner),draft:ref.input.value,storeDraft:r?.draft,scrollTop:out.scrollTop,scrollHeight:out.scrollHeight,cursor:r?.cursor,timeline:r?.timeline.length,reading:captureReadingPosition(out,out)};});
  },
  async runtimeSwitch(index) {
    const f=window.sidebarSurfaceFixture;f.runtimeHosts.forEach((host,i)=>host.hidden=i!==index);
    (await import('/ui/workspace-surface.js')).showRuntimeConversation();
  },
  async runtimeDispose() {
    const f=window.sidebarSurfaceFixture;clearInterval(f.runtimeStream);f.runtimeViews.forEach(view=>view.dispose());f.runtimeModels.dispose();f.runtimeItems=[];
    f.previousRuntimeChildren.forEach(({node,hidden})=>node.hidden=hidden);
    (await import('/runtime-state.js')).seedRuntimeSnapshot({backendInstance:'sidebar-surface-fixture',items:[]});
    (await import('/ui/workspace-surface.js')).showChat();
  },
  async classicReading() {
    const {captureReadingPosition}=await import('/reading-position.js');
    return captureReadingPosition(document.querySelector('#stream'),document.querySelector('.thread'));
  },
  perf(start) {
    const f=window.sidebarSurfaceFixture;
    if(start) {
      const p=f.perf={start:performance.now(),frames:[],longtasks:[],active:true};let last;
      const tick=time=>{if(!p.active)return;if(last!==undefined)p.frames.push(time-last);last=time;requestAnimationFrame(tick);};requestAnimationFrame(tick);
      try{p.observer=new PerformanceObserver(list=>p.longtasks.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration}))));p.observer.observe({type:'longtask',buffered:false});}catch{p.longtaskUnsupported=true;}
      return;
    }
    const p=f.perf;p.active=false;p.observer?.disconnect();const frames=p.frames.toSorted((a,b)=>a-b);
    return {elapsed:performance.now()-p.start,rafCount:frames.length,median:frames[Math.floor(frames.length*.5)]??null,p95:frames[Math.floor(frames.length*.95)]??null,max:frames.at(-1)??null,framesOver50:frames.filter(n=>n>50).length,longtasks:p.longtasks,longtaskUnsupported:!!p.longtaskUnsupported,note:'Measured observation only; no invented performance budget. CDP/capture overhead is included.'};
  },
  metrics(selectors) {
    const rect = node => {
      if (!node || !node.getClientRects().length) return null;
      const r = node.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const rgba = value => { context.clearRect(0, 0, 1, 1); context.fillStyle = value; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data].map((n, i) => i === 3 ? n / 255 : n); };
    const composite = (front, back) => { const a = front[3] + back[3] * (1 - front[3]); return a ? [0, 1, 2].map(i => (front[i] * front[3] + back[i] * back[3] * (1 - front[3])) / a).concat(a) : [0, 0, 0, 0]; };
    const luminance = color => color.slice(0, 3).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4).reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0);
    const nodes = {};
    for (const [name, selector] of Object.entries(selectors)) {
      const node = document.querySelector(selector), r = rect(node);
      if (!r) { nodes[name] = null; continue; }
      const css = getComputedStyle(node), layers = []; let current = node;
      while (current) { const style = getComputedStyle(current); layers.unshift({ bg: rgba(style.backgroundColor), image: style.backgroundImage, blur: style.backdropFilter, opacity: style.opacity }); current = current.parentElement; }
      let background = [255, 255, 255, 1];
      for (const layer of layers) background = composite(layer.bg, background);
      const ink = composite(rgba(css.color), background), a = luminance(ink), b = luminance(background);
      nodes[name] = { selector, ...r, inside: r.x >= -.5 && r.y >= -.5 && r.right <= innerWidth + .5 && r.bottom <= innerHeight + .5,
        background: css.backgroundColor, backgroundRgba: rgba(css.backgroundColor), backgroundImage: css.backgroundImage, color: css.color,
        state: { hover: node.matches(':hover'), active: node.matches(':active'), focus: node.matches(':focus'), focusVisible: node.matches(':focus-visible') },
        outline: { color: css.outlineColor, width: css.outlineWidth, style: css.outlineStyle, offset: css.outlineOffset },
        borderColor: css.borderColor, borderWidth: css.borderWidth, radius: css.borderRadius,
        backdropFilter: css.backdropFilter, boxShadow: css.boxShadow, opacity: css.opacity,
        fontSize: css.fontSize, lineHeight: css.lineHeight, overflowX: css.overflowX, overflowY: css.overflowY,
        appRegion: css.webkitAppRegion, disabled: Boolean(node.disabled),
        contrast: { ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05), background, ink,
          method: 'ancestor-solid-colors-composited; supplemental only, not a backdrop/pixel AA claim',
          hasImageOrBackdropOrOpacity: layers.some(layer => layer.image !== 'none' || layer.blur !== 'none' || layer.opacity !== '1') } };
    }
    const root = getComputedStyle(document.documentElement);
    return { viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, scrollWidth: document.documentElement.scrollWidth },
      theme: document.documentElement.dataset.theme, preference: document.documentElement.dataset.themePreference,
      surfaceOpacity: document.documentElement.dataset.surfaceOpacity || null,
      tokens: Object.fromEntries(['--ds-bg-under', '--ds-bg-sidebar', '--ds-bg-primary', '--ds-bg-elevated-opaque', '--ds-bg-composer', '--ds-sidebar-width', '--ds-glass-opacity', '--font-scale'].map(name => [name, root.getPropertyValue(name).trim()])),
      active: { id: document.activeElement?.id, tag: document.activeElement?.tagName, className: String(document.activeElement?.className || '') },
      fixtureLanguage: window.sidebarSurfaceFixture?.language || null,
      css: [...document.styleSheets].map(sheet => sheet.href).filter(Boolean).map(value => new URL(value).pathname), nodes };
  },
};
function validate() {
  for (const fn of Object.values(renderer)) new (require('node:vm').Script)('(' + fn.toString().replace(/^(async\s+)?\w+\(/, '$1function(') + ')');
  return Object.keys(renderer).length;
}
module.exports = { renderer, validate, STATUS_AA_THRESHOLD, STATUS_CASES, STATUS_TARGETS, statusFixtureData, sampleStatusPixel };
