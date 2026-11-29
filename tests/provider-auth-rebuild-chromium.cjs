/* Offline, opt-in real Chromium evidence. Never run by canonical npm test.
 * Production frontend + actual CSS + production provider HTTP/controller/worker;
 * TEMP public SDK and unrelated boot APIs are declared doubles. No Electron,
 * genuine OAuth, real Pi/model, supplier network, or no-sandbox fallback.
 * --check-driver is static only. --run must wait for the owners' source freeze.
 * --collect-layout accumulates every layout failure for coverage, never a pass;
 * all behavior/security/cleanup failures remain hard failures in either mode.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createBrowserWorld } = require('./fixtures/provider-auth-rebuild-browser-world.cjs');
const { BROWSERS, boundaryScript, inputEvidenceScript, launchChromium } = require('./fixtures/provider-auth-rebuild-cdp.cjs');
const { measureLayout } = require('./fixtures/provider-auth-rebuild-measure.cjs');
const { sourceIdentity } = require('./fixtures/provider-auth-rebuild-evidence.cjs');
const { BASE_PROVIDERS, ROOT, SECRET, until } = require('./fixtures/provider-auth-rebuild-world.cjs');
const MATRIX = Object.freeze([
  { id: 'wide-dark-zh', width: 1320, height: 820, theme: 'dark', locale: 'zh-CN', fontScale: 100 },
  { id: 'wide-light-zh', width: 1320, height: 820, theme: 'light', locale: 'zh-CN', fontScale: 100 },
  { id: 'narrow-dark-zh', width: 700, height: 600, theme: 'dark', locale: 'zh-CN', fontScale: 100 },
  { id: 'narrow-light-zh', width: 700, height: 600, theme: 'light', locale: 'zh-CN', fontScale: 100 },
  { id: 'narrow-dark-en', width: 700, height: 600, theme: 'dark', locale: 'en', fontScale: 100 },
  { id: 'narrow-light-en', width: 700, height: 600, theme: 'light', locale: 'en', fontScale: 100 },
  { id: 'narrow-dark-en-large', width: 700, height: 600, theme: 'dark', locale: 'en', fontScale: 150 },
  { id: 'narrow-light-en-large', width: 700, height: 600, theme: 'light', locale: 'en', fontScale: 150 },
]);
const SURFACES = Object.freeze(['settings', 'page-empty', 'chooser', 'chooser-empty', 'chooser-hover', 'chooser-pressed',
  'browser', 'browser-keyboard', 'account', 'account-saving', 'manual-disabled', 'manual', 'method', 'method-responding',
  'device', 'ordinary-oauth', 'unknown-oauth', 'unconfirmed', 'freshness-unconfirmed', 'account-unknown',
  'logout-confirm', 'account-logging-out', 'account-logout-failed',
  'account-scrolled', 'account-unknown-scrolled', 'account-logout-failed-scrolled',
  'account-model-list', 'account-model-list-scrolled',
  'account-signed-out', 'api-key', 'mixed-provider-api-key', 'legacy-entry']);
const CASE_STEPS = Object.freeze(['chooser-real-keys-single-callback', 'real-settings-navigation',
  'chooser-empty-hover-and-pressed', 'browser-auto-once-manual-once-and-clipboard-boundary',
  'native-account-metadata-only-loading-and-idle-receipt', 'account-long-model-list-layout-fixture', 'account-relogin-target-and-disabled-manual-submit',
  'dynamic-service-keyboard-select-device-and-prompt-loading', 'ordinary-and-unknown-runtime-oauth-not-subscription-guesses',
  'uncommitted-native-result-is-error-with-retry-not-success',
  'committed-native-write-with-unfresh-read-and-independent-inspector-unknown',
  'logout-confirm-cancel-failure-and-provider-local-success', 'api-key-configuration-and-legacy-route-stay-distinct',
  'boundary-and-resource-cleanup-evidence']);
const LONG_NAME = 'Long local subscription account / 本机订阅账户与很长的显示名称 — layout fixture';
const LATE_PROVIDER = 'uncommitted-subscription';
const j = JSON.stringify;
const safeCode = error => /^[a-z][a-z0-9_]{0,79}$/u.test(error?.code || '') ? error.code : 'driver_step_failed';
const closedError = code => Object.assign(Error(code), { code });
function safeFailureDetails(error) {
  // No error message, arbitrary filename, syscall arguments, URL or payload.
  const nativeCodes = ['EPERM', 'EACCES', 'EBUSY', 'ENOENT', 'EEXIST', 'ENOSPC', 'EIO', 'EMFILE'];
  const frames = [...String(error?.stack || '').matchAll(/(?:tests[\\/](?:fixtures[\\/])?)(provider-auth-rebuild-[a-z-]+\.cjs):(\d+):(\d+)/gu)]
    .map(match => ({ file: match[1], line: Number(match[2]), column: Number(match[3]) }));
  return { nativeCode: nativeCodes.includes(error?.code) ? error.code : null,
    errorKind: ['Error', 'TypeError', 'SyntaxError', 'RangeError'].includes(error?.name) ? error.name : 'other',
    qaFrames: frames };
}
const safeFlowIdentity = flow => flow && typeof flow === 'object' ? {
  id: typeof flow.id === 'string' && /^[a-f0-9-]{1,64}$/u.test(flow.id) ? flow.id : null,
  providerId: typeof flow.providerId === 'string' && /^[a-z0-9-]{1,200}$/u.test(flow.providerId) ? flow.providerId : null,
  operation: ['login', 'logout'].includes(flow.operation) ? flow.operation : null,
  state: ['starting', 'waiting-browser', 'waiting-device-code', 'waiting-input', 'verifying', 'success', 'failed', 'cancelled'].includes(flow.state) ? flow.state : null,
  generation: Number.isSafeInteger(flow.generation) ? flow.generation : null,
  revision: Number.isSafeInteger(flow.revision) ? flow.revision : null,
} : null;
function authReadObservation(snapshot, providerId) {
  const target = snapshot?.providers?.find(item => item.providerId === providerId);
  return {
    readbackFreshPresent: Object.hasOwn(snapshot || {}, 'readbackFresh'),
    readbackFreshType: typeof snapshot?.readbackFresh,
    readbackFresh: typeof snapshot?.readbackFresh === 'boolean' ? snapshot.readbackFresh : null,
    capabilitySdkAvailable: typeof snapshot?.capability?.sdkAvailable === 'boolean' ? snapshot.capability.sdkAvailable : null,
    flow: safeFlowIdentity(snapshot?.flow),
    targetProviderId: providerId,
    targetCredentialStored: typeof target?.credentialStored === 'boolean' ? target.credentialStored : null,
  };
}

function recordLayoutCheck(result, capture, collectLayout) {
  const passed = capture.issues.length === 0;
  result.layoutChecks.push({ id: `${capture.id}:layout`, capture: capture.id, file: capture.file,
    passed, issues: capture.issues });
  if (!passed) {
    result.layoutFindings.push({ capture: capture.id, file: capture.file, issues: capture.issues,
      state: 'failed', code: 'layout_check_failed' });
    if (!collectLayout) throw closedError('layout_check_failed');
  }
}

function checkDriver() {
  const sourceBefore = sourceIdentity();
  let checks = 0;
  const check = value => { checks++; if (!value) throw closedError('driver_static_check_failed'); };
  new vm.Script(boundaryScript); checks++;
  new vm.Script(inputEvidenceScript); checks++;
  new vm.Script(`(${measureLayout.toString()})`); checks++;
  check(new Set(MATRIX.map(item => item.id)).size === MATRIX.length);
  check(MATRIX.some(item => item.width === 1320 && item.theme === 'dark'));
  check(MATRIX.some(item => item.width === 1320 && item.theme === 'light'));
  for (const locale of ['zh-CN', 'en']) for (const theme of ['dark', 'light']) {
    check(MATRIX.some(item => item.width === 700 && item.locale === locale && item.theme === theme));
  }
  check(MATRIX.some(item => item.fontScale === 150));
  check(SURFACES.length === new Set(SURFACES).size);
  check(CASE_STEPS.length === new Set(CASE_STEPS).size);
  for (const collectLayout of [false, true]) for (const hasIssue of [false, true]) {
    const observed = { layoutChecks: [], layoutFindings: [] };
    let thrown = null;
    const issues = hasIssue ? [{ type: 'sample-text-contrast', measured: 4.423, minimum: 4.5, sample: 0 }] : [];
    try { recordLayoutCheck(observed, { id: 'static-fixture', file: 'static-fixture.png', issues }, collectLayout); }
    catch (error) { thrown = error.code; }
    check(thrown === (hasIssue && !collectLayout ? 'layout_check_failed' : null));
    check(observed.layoutChecks.length === 1 && observed.layoutChecks[0].passed === !hasIssue);
    check(observed.layoutFindings.length === Number(hasIssue));
    if (hasIssue) check(observed.layoutFindings[0].state === 'failed' && observed.layoutFindings[0].issues === issues);
  }
  const privateError = Object.assign(Error(SECRET), { code: 'EPERM' });
  privateError.stack = `Error: ${SECRET}\n at C:\\fixture\\tests\\fixtures\\provider-auth-rebuild-world.cjs:30:6\n at ${SECRET}`;
  const privateDetails = safeFailureDetails(privateError);
  check(privateDetails.nativeCode === 'EPERM');
  check(privateDetails.qaFrames.length === 1 && privateDetails.qaFrames[0].line === 30);
  check(!j(privateDetails).includes(SECRET));
  check(safeFailureDetails({ code: SECRET, name: SECRET, stack: SECRET }).nativeCode === null);
  check(safeFailureDetails({ code: SECRET, name: SECRET, stack: SECRET }).errorKind === 'other');
  check(BROWSERS.length > 0);
  for (const file of ['public/providers.js', 'public/provider-management/dialog.js', 'public/provider-management/oauth-account-dialog.js',
    'public/provider-management/oauth-login.js', 'public/provider-auth-copy.js', 'public/theme.js', 'public/fonts.js', 'tests/visual-harness.cjs']) {
    check(fs.existsSync(path.join(ROOT, file)));
  }
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
  check(scripts['test:provider-auth-rebuild:chromium'] === 'node tests/provider-auth-rebuild-chromium.cjs --run');
  const sourceAfter = sourceIdentity();
  const report = { kind: 'static-driver-check-only', checks, matrixCases: MATRIX.length,
    plannedSurfacesPerCase: SURFACES.length, chromiumStarted: false, guiAcceptance: 'not-run',
    sourceBefore, sourceAfter, sourceStable: sourceBefore.head === sourceAfter.head && sourceBefore.digest === sourceAfter.digest };
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-auth-rebuild-driver-check-'));
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ...report, sourceBefore: sourceBefore.digest, sourceAfter: sourceAfter.digest, evidence: output }));
}

async function runCase(config, { promptProbe = null, chooserProbe = false, focusProbe = false, collectLayout = false } = {}) {
  const plannedSteps = focusProbe ? ['oauth-keyboard-focus-bounds'] : promptProbe ? ['account-relogin-target-and-disabled-manual-submit']
    : chooserProbe ? ['chooser-real-keys-single-callback'] : CASE_STEPS;
  const result = { ...config, state: 'running', collectLayout, steps: [], checks: [], captures: [],
    layoutChecks: [], layoutFindings: [], observations: [], plannedSteps };
  let host, browser;
  const started = performance.now();
  const elapsedMs = () => Math.round((performance.now() - started) * 1000) / 1000;
  const bootResources = [], bootEvents = [], bootRequestIds = new Map();
  const providerGetTimings = [], providerGetRequestIds = new Map();
  let bootResourceDrops = 0;
  function safeStaticPath(rawUrl, origin) {
    try {
      const url = new URL(rawUrl);
      if (url.origin !== origin || url.pathname.startsWith('/api/') || url.pathname === '/api') return null;
      if (!/^\/[A-Za-z0-9._/-]{0,180}$/u.test(url.pathname) || url.pathname.includes('..') || url.pathname.includes('//')) return null;
      return url.pathname;
    } catch { return null; }
  }
  function bootDocumentObservation() {
    return `( () => { const probe = window.__providerAuthRebuildBootProbe; return {
      readyState: document.readyState,
      documentElementPresent: Boolean(document.documentElement),
      domContentLoaded: probe?.domContentLoaded === true,
      domContentLoadedAtMs: Number.isFinite(probe?.domContentLoadedAtMs) ? Math.round(probe.domContentLoadedAtMs * 1000) / 1000 : null,
      appModuleLoaded: probe?.appModuleLoaded === true,
      appModuleAtMs: Number.isFinite(probe?.appModuleAtMs) ? Math.round(probe.appModuleAtMs * 1000) / 1000 : null,
      appModuleError: probe?.appModuleError === true,
      scriptCount: document.scripts.length,
      appScriptElementPresent: [...document.scripts].some(node => { try { return new URL(node.src, location.href).origin === location.origin && new URL(node.src, location.href).pathname === '/app.js'; } catch { return false; } }),
    }; })()`;
  }
  let step = 'create-isolated-world';
  const check = (id, value) => {
    result.checks.push({ id, passed: Boolean(value) });
    if (!value) throw closedError('behavior_check_failed');
  };
  async function at(name, action) {
    step = name;
    await action();
    result.steps.push(name);
  }
  try {
    host = await createBrowserWorld({ credentials: { deepseek: { type: 'api_key', key: SECRET },
      ...(promptProbe ? { openai: { type: 'oauth', access: SECRET, refresh: SECRET, expires: Date.now() + 3_600_000 } } : {}) }, timeoutMs: 60_000,
      control: { scenario: 'browser', duplicateNotify: true, providers: BASE_PROVIDERS.map(provider => provider.id === 'extension-subscription'
        ? { ...provider, name: 'Dynamic subscription with a very long service name / 动态订阅与长供应商名称' } : provider)
        .concat({ id: LATE_PROVIDER, name: 'Readback confirmation / 结果回读', oauth: true }) } });
    const otherCredential = j(host.readCredentials().deepseek);
    const captures = path.join(host.world, 'evidence'); fs.mkdirSync(captures);
    browser = await launchChromium(host);
    const b = browser;
    const bootOrigin = host.baseUrl;
    b.cdp.on('Network.requestWillBeSent', event => {
      if (event.request?.method !== 'GET') return;
      try {
        const url = new URL(event.request.url);
        if (url.origin === bootOrigin && ['/api/provider-auth', '/api/provider-management'].includes(url.pathname)) {
          const record = { route: url.pathname, requestAtMs: elapsedMs(), responseStatus: null, responseAtMs: null, completedAtMs: null, outcome: 'pending' };
          providerGetTimings.push(record); providerGetRequestIds.set(event.requestId, record);
        }
      } catch {}
      const resourcePath = safeStaticPath(event.request.url, bootOrigin);
      if (resourcePath === null) return;
      if (bootResources.length >= 300) { bootResourceDrops++; return; }
      const record = { path: resourcePath, type: typeof event.type === 'string' ? event.type : 'unknown',
        requestAtMs: elapsedMs(), responseStatus: null, responseAtMs: null, completedAtMs: null, outcome: 'pending' };
      bootResources.push(record); bootRequestIds.set(event.requestId, record);
    });
    b.cdp.on('Network.responseReceived', event => {
      const providerGet = providerGetRequestIds.get(event.requestId);
      if (providerGet) { providerGet.responseStatus = Number.isInteger(event.response?.status) ? event.response.status : null; providerGet.responseAtMs = elapsedMs(); }
      const record = bootRequestIds.get(event.requestId);
      if (!record) return;
      record.type = typeof event.type === 'string' ? event.type : record.type;
      record.responseStatus = Number.isInteger(event.response?.status) ? event.response.status : null;
      record.responseAtMs = elapsedMs();
    });
    b.cdp.on('Network.loadingFinished', event => {
      const providerGet = providerGetRequestIds.get(event.requestId);
      if (providerGet) { providerGet.completedAtMs = elapsedMs(); providerGet.outcome = 'complete'; providerGetRequestIds.delete(event.requestId); }
      const record = bootRequestIds.get(event.requestId);
      if (!record) return;
      record.completedAtMs = elapsedMs(); record.outcome = 'complete'; bootRequestIds.delete(event.requestId);
    });
    b.cdp.on('Network.loadingFailed', event => {
      const providerGet = providerGetRequestIds.get(event.requestId);
      if (providerGet) { providerGet.completedAtMs = elapsedMs(); providerGet.outcome = 'failed'; providerGetRequestIds.delete(event.requestId); }
      const record = bootRequestIds.get(event.requestId);
      if (!record) return;
      record.completedAtMs = elapsedMs(); record.outcome = 'failed'; bootRequestIds.delete(event.requestId);
    });
    b.cdp.on('Page.domContentEventFired', () => bootEvents.push({ event: 'dom-content-loaded', atMs: elapsedMs() }));
    b.cdp.on('Page.loadEventFired', () => bootEvents.push({ event: 'window-load', atMs: elapsedMs() }));
    const version = await b.cdp.send('Browser.getVersion');
    result.browser = { executable: b.executable, product: version.product, protocolVersion: version.protocolVersion };
    await b.cdp.send('Emulation.setDeviceMetricsOverride', { width: config.width, height: config.height, deviceScaleFactor: 1, mobile: false });
    await b.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const probe = { domContentLoaded: document.readyState === 'interactive' || document.readyState === 'complete',
        domContentLoadedAtMs: null, appModuleLoaded: false, appModuleAtMs: null, appModuleError: false };
      Object.defineProperty(window, '__providerAuthRebuildBootProbe', { value: probe });
      document.addEventListener('DOMContentLoaded', () => { probe.domContentLoaded = true; probe.domContentLoadedAtMs = performance.now(); }, { once: true });
      document.addEventListener('load', event => {
        const node = event.target;
        if (node?.tagName !== 'SCRIPT') return;
        try { const url = new URL(node.src, location.href); if (url.origin === location.origin && url.pathname === '/app.js') {
          probe.appModuleLoaded = true; probe.appModuleAtMs = performance.now();
        } } catch {}
      }, true);
      document.addEventListener('error', event => {
        const node = event.target;
        if (node?.tagName !== 'SCRIPT') return;
        try { const url = new URL(node.src, location.href); if (url.origin === location.origin && url.pathname === '/app.js') probe.appModuleError = true; } catch {}
      }, true);
    })();` });
    await b.cdp.send('Page.navigate', { url: host.baseUrl + '/' });
    await b.wait(`import('/state.js').then(m => m.S.bridgeState === 'ready')`, 'production application boot ready');
    await b.evaluate(`import('/theme.js').then(m => m.setThemePreference(${j(config.theme)}))`);
    // Both are public presentation APIs, not hand-painted CSS/DOM business state.
    await b.evaluate(`import('/fonts.js').then(m => m.applyFontScale(${config.fontScale}))`);
    const translator = `const { createProviderAuthTranslator } = await import('/provider-auth-copy.js'); const t = createProviderAuthTranslator(${j(config.locale)});`;
    const visible = selector => `(() => { const n = document.querySelector(${j(selector)}); return Boolean(n && !n.hidden && n.getBoundingClientRect().width && n.getBoundingClientRect().height); })()`;
    async function capture(id, selector, extra = {}) {
      const metrics = await b.evaluate(`(${measureLayout.toString()})(${j(selector)})`);
      check(`${id}:root-exists`, metrics?.found);
      const file = path.join(captures, id + '.png');
      await b.screenshot(file);
      result.captures.push({ id, file, ...extra, metrics });
      const issues = [];
      if (metrics.documentHorizontalOverflow) issues.push('document-horizontal-overflow');
      if (metrics.rootHorizontalOverflow) issues.push('surface-horizontal-overflow');
      if (metrics.rect.x < -1 || metrics.rect.y < -1 || metrics.rect.x + metrics.rect.width > metrics.viewport.width + 1
        || metrics.rect.y + metrics.rect.height > metrics.viewport.height + 1) issues.push('surface-outside-viewport');
      for (let index = 0; index < metrics.samples.length; index++) {
        const sample = metrics.samples[index];
        if (!sample.disabled && sample.contrastQualified && sample.contrast < sample.minimum) {
          issues.push({ type: 'sample-text-contrast', sample: index, measured: sample.contrast, minimum: sample.minimum });
        }
      }
      recordLayoutCheck(result, { id, file, issues }, collectLayout);
      check(`${id}:actual-theme`, metrics.theme === config.theme);
      check(`${id}:actual-css-viewport`, metrics.viewport.width === config.width && metrics.viewport.height === config.height);
      check(`${id}:actual-font-scale`, Math.abs(metrics.fontScale - config.fontScale / 100) < 0.001);
      check(`${id}:provider-stylesheet-loaded`, metrics.stylesheets.includes('/provider-management.css'));
      if (selector === '.pm-oauth-dialog') check(`${id}:oauth-stylesheet-loaded`, metrics.stylesheets.includes('/provider-management/oauth-login.css'));
    }
    async function page() {
      if (config.locale === 'zh-CN') {
        // Settings mode replaces the original bottom trigger with its sidebar;
        // re-enter through the still-visible real provider destination.
        if (!await b.evaluate(visible('#navProviders'))) await b.click('#navGlobalMore');
        await b.wait(visible('#navProviders'), 'settings provider destination');
        await b.click('#navProviders');
      } else {
        // There is no application language switch. English uses the actual
        // exported builder/translator; it is explicitly a layout fixture entry.
        await b.evaluate(`(async () => { ${translator} const m = await import('/providers.js'); m.openProvidersPanel({ t }); })()`);
      }
      await b.wait(visible('.pm-settings-page'), 'provider-management page');
      await b.wait(`Boolean(document.querySelector('.pm-settings-page .pm-service-row, .pm-settings-page .prov-empty-card'))`, 'rendered provider page readback');
    }
    async function chooser() {
      if (config.locale === 'zh-CN') await b.click('.pm-settings-page .prov-btn-main');
      else await b.evaluate(`(async () => { ${translator} const api = await import('/api.js'); const m = await import('/provider-management/dialog.js');
        m.openProviderDialog({ snapshot: await api.fetchProviderManagement(), mode: 'create', t }); })()`);
      await b.wait(visible('.pm-chooser'), 'real service chooser');
    }
    async function choose(providerId, keyboard = false) {
      const snapshot = (await host.request('/api/provider-management')).body;
      const item = snapshot.catalog.find(value => value.authMode === 'oauth' && value.providerId === providerId);
      check('catalog-identity-present', Boolean(item));
      const selector = `.pm-service-tile[data-service-id=${j(item.id)}]`;
      const nativeLoginsBefore = host.sdkEvents().filter(event => event.kind === 'login').length;
      const loginRequestsBefore = b.authRequests.filter(event => event.route === '/api/provider-auth/login').length;
      if (keyboard) {
        await b.fill('.pm-chooser-search', providerId);
        await b.key('ArrowDown');
        check('chooser-arrow-focuses-exact-provider', await b.evaluate(`document.activeElement?.dataset.serviceId === ${j(item.id)}`));
        await b.key(providerId === 'extension-subscription' ? 'Space' : 'Enter');
      } else await b.click(selector);
      await b.wait(visible('.pm-oauth-dialog'), 'targeted OAuth modal');
      await until(() => host.sdkEvents().filter(event => event.kind === 'login').length > nativeLoginsBefore, 'one native login after chooser activation');
      const nativeLoginDelta = host.sdkEvents().filter(event => event.kind === 'login').length - nativeLoginsBefore;
      const loginRequestDelta = b.authRequests.filter(event => event.route === '/api/provider-auth/login').length - loginRequestsBefore;
      result.observations.push({ phase: 'chooser-production-activation', atMs: elapsedMs(), providerId,
        input: keyboard ? providerId === 'extension-subscription' ? 'Space' : 'Enter' : 'pointer', nativeLoginDelta, loginRequestDelta,
        flow: safeFlowIdentity(host.controller.snapshot().flow) });
      check('chooser-one-production-login-request', loginRequestDelta === 1);
      check('chooser-one-production-native-login', nativeLoginDelta === 1);
      check('no-global-auth-catalog', !await b.evaluate(`Boolean(document.querySelector('.provider-auth'))`));
      check('no-raw-key-field', !await b.evaluate(`Boolean(document.querySelector('#modalCard input[type="password"]'))`));
    }
    async function keyboardTrap(selector) {
      const count = await b.evaluate(`(() => { const root = document.querySelector(${j(selector)}); return [...root.querySelectorAll('button, input, a[href], select, textarea, [tabindex="0"]')]
        .filter(n => !n.disabled && !n.closest('[hidden]') && n.getBoundingClientRect().width && n.getBoundingClientRect().height).length; })()`);
      check('modal-has-keyboard-targets', count > 0);
      for (const reverse of [false, true]) for (let index = 0; index <= count; index++) {
        await b.key('Tab', reverse);
        check(reverse ? 'reverse-tab-trapped' : 'forward-tab-trapped', await b.evaluate(`document.querySelector(${j(selector)}).contains(document.activeElement)`));
        if (selector === '.pm-oauth-dialog') {
          const focus = await b.evaluate(`(() => {
            const n = document.activeElement, body = n.closest('.pm-oauth-body');
            if (!body || !n.matches(':focus-visible')) return { applicable: false };
            const s = getComputedStyle(n), extent = parseFloat(s.outlineWidth) + Math.max(0, parseFloat(s.outlineOffset));
            if (s.outlineStyle === 'none' || !extent) return { applicable: false };
            const r = n.getBoundingClientRect(), p = body.getBoundingClientRect();
            const left = p.left + body.clientLeft, top = p.top + body.clientTop;
            return { applicable: true, extent, fits: r.left - extent >= left - .5 && r.right + extent <= left + body.clientWidth + .5
              && r.top - extent >= top - .5 && r.bottom + extent <= top + body.clientHeight + .5 };
          })()`);
          result.observations.push({ phase: 'oauth-keyboard-outline', reverse, ...focus });
          check('oauth-keyboard-outline-fits-scrollport', !focus.applicable || focus.fits);
        }
      }
    }
    async function waitSuccess(providerId = 'openai') {
      await b.wait(`!document.querySelector('.pm-oauth-dialog')`, 'fresh native readback closes login');
      const drained = await host.settled();
      const workerDrained = !host.controller.inFlight();
      result.observations.push({ phase: 'worker-drained-snapshot', atMs: elapsedMs(), workerDrained,
        auth: authReadObservation(drained, providerId), nativeTargetSlotPresent: Object.hasOwn(host.readCredentials(), providerId) });
      const endedReadStartedAtMs = elapsedMs();
      const ended = await host.controller.read();
      const endedReadCompletedAtMs = elapsedMs();
      result.observations.push({ phase: 'production-owner-read', requestAtMs: endedReadStartedAtMs, completedAtMs: endedReadCompletedAtMs,
        auth: authReadObservation(ended, providerId), nativeTargetSlotPresent: Object.hasOwn(host.readCredentials(), providerId) });
      const httpReadStartedAtMs = elapsedMs();
      const httpResponse = await host.request('/api/provider-auth');
      const httpReadCompletedAtMs = elapsedMs();
      const fresh = httpResponse.body;
      result.observations.push({ phase: 'independent-production-http-get', route: '/api/provider-auth', requestAtMs: httpReadStartedAtMs,
        completedAtMs: httpReadCompletedAtMs, status: httpResponse.status, auth: authReadObservation(fresh, providerId),
        nativeTargetSlotPresent: Object.hasOwn(host.readCredentials(), providerId) });
      const flows = [drained.flow, ended.flow, fresh.flow];
      const identitiesMatch = flows.every(flow => flow?.id === drained.flow?.id && flow?.providerId === providerId
        && flow?.operation === 'login' && flow?.generation === drained.flow?.generation);
      const revisionsMonotonic = flows.every((flow, index) => Number.isSafeInteger(flow?.revision)
        && (index === 0 || flow.revision >= flows[index - 1].revision));
      check('backend-login-worker-drained-success', workerDrained && drained.flow?.state === 'success');
      check('backend-login-success', ended.flow?.state === 'success' && fresh.flow?.state === 'success');
      check('backend-login-freshness-explicit', ended.readbackFresh === true && fresh.readbackFresh === true);
      check('backend-login-matching-identity', identitiesMatch);
      check('backend-login-revision-nonregression', revisionsMonotonic);
      check('backend-login-target-native-slot-present', drained.providers.find(item => item.providerId === providerId)?.credentialStored === true
        && ended.providers.find(item => item.providerId === providerId)?.credentialStored === true
        && fresh.providers.find(item => item.providerId === providerId)?.credentialStored === true
        && Object.hasOwn(host.readCredentials(), providerId));
      check('backend-login-http-get-success', Number.isInteger(httpResponse.status) && httpResponse.status >= 200 && httpResponse.status < 300);
    }
    async function account() { await page(); await b.click('.pm-service-row[data-service-id="openai"]'); await b.wait(visible('.pm-account-dialog'), 'native account editor'); }
    async function accountScrollProof(id) {
      const geometry = `(() => {
        const body = document.querySelector('.pm-account-body');
        const footer = document.querySelector('.pm-account-actions');
        const head = document.querySelector('.pm-account-head');
        const r = body.getBoundingClientRect(), f = footer.getBoundingClientRect();
        const fullyVisible = node => { const b = node.getBoundingClientRect(); return !b.width || !b.height ||
          (b.top >= r.top - 1 && b.bottom <= r.bottom + 1 && b.left >= r.left - 1 && b.right <= r.right + 1); };
        return { scrollTop: body.scrollTop, clientHeight: body.clientHeight, scrollHeight: body.scrollHeight,
          // The body contains an independently scrollable model list. Wheel on
          // the body's own padding, not the nested list's hit target.
          center: { x: r.x + 8, y: r.y + r.height / 2 },
          footerVisible: f.top >= 0 && f.bottom <= innerHeight && f.top >= r.bottom - 1,
          headerVisible: !head || head.getBoundingClientRect().top >= 0,
          toolsVisible: [...body.querySelectorAll('.pm-account-tools button')].every(fullyVisible),
          statusVisible: [...body.querySelectorAll('.pm-account-status:not([hidden])')].every(fullyVisible) };
      })()`;
      const before = await b.evaluate(geometry);
      await b.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...before.center, deltaX: 0, deltaY: 10000 });
      await b.wait(`(() => { const n = document.querySelector('.pm-account-body'); return n.scrollHeight - n.clientHeight - n.scrollTop <= 1; })()`, 'account body reaches bottom by real wheel');
      const after = await b.evaluate(geometry);
      result.observations.push({ phase: id, before, after, input: 'trusted CDP mouseWheel' });
      check(`${id}:body-has-visible-height`, after.clientHeight > 0);
      check(`${id}:real-internal-scroll`, before.scrollHeight <= before.clientHeight + 1 || after.scrollTop > 0);
      check(`${id}:fixed-header-and-footer-reachable`, after.headerVisible && after.footerVisible);
      check(`${id}:all-account-tools-reachable`, after.toolsVisible);
      check(`${id}:necessary-status-reachable`, after.statusVisible);
      await capture(id, '.pm-account-dialog');
    }
    async function confirmLogout() {
      await b.click('[data-account-action="logout"]'); await b.wait(visible('#confirmCard'), 'provider-local logout confirmation');
    }

    if (focusProbe) {
      await at('oauth-keyboard-focus-bounds', async () => {
        host.patchControl({ release: false });
        await b.evaluate(`(async () => { ${translator} const { openProviderOAuthLogin } = await import('/provider-management/oauth-login.js');
          openProviderOAuthLogin({ providerId: 'openai', providerName: 'ChatGPT', t }); })()`);
        await b.wait(visible('.pm-oauth-url button'), 'actual safe copy-link action');
        await b.click('.pm-oauth-url button'); await b.key('Tab', true); await b.key('Tab');
        check('copy-link-has-real-keyboard-focus', await b.evaluate(`document.activeElement === document.querySelector('.pm-oauth-url button') && document.activeElement.matches(':focus-visible')`));
        await keyboardTrap('.pm-oauth-dialog');
        await capture('browser-focus', '.pm-oauth-dialog');
        await b.key('Escape'); await b.wait(`!document.querySelector('.pm-oauth-dialog')`, 'focus probe cancels and closes');
        await b.drainNetwork();
        check('focus-probe-no-native-store', host.sdkEvents().every(event => event.kind !== 'stored'));
        check('focus-probe-no-target-credential', !Object.hasOwn(host.readCredentials(), 'openai'));
        check('focus-probe-no-page-exception-or-sentinel', !b.consoleStructure.some(item => item.type === 'exception' || item.hasSentinel));
        check('focus-probe-no-external-network', b.blocked.length === 0);
      });
      result.state = 'passed-with-manual-visual-review-pending';
      return result;
    }

    // Keep onPick observable independently of session single-flight. This public
    // builder fixture intentionally retains the chooser after each callback;
    // production navigation is exercised separately by choose() below.
    if (!promptProbe) await at('chooser-real-keys-single-callback', async () => {
      // Bridge ready precedes asynchronous boot rendering and font/layout work.
      // Take the baseline only after the real composer has settled, not halfway
      // through its initial layout transition.
      await b.wait(`(() => { const rect = JSON.stringify(document.querySelector('#composerBox').getBoundingClientRect().toJSON());
        const p = window.__providerAuthComposerGeometry;
        if (!p || p.rect !== rect) { window.__providerAuthComposerGeometry = { rect, since: performance.now() }; return false; }
        return performance.now() - p.since >= 300; })()`, 'initial Composer geometry settles');
      const composerBefore = await b.evaluate(`document.querySelector('#composerBox').getBoundingClientRect().toJSON()`);
      check('composer-stability-probe-is-visible', composerBefore.width > 0 && composerBefore.height > 0);
      await b.evaluate(`(async () => {
        ${translator}
        const { renderServiceChooser } = await import('/provider-management/service-chooser.js');
        const { fetchProviderManagement } = await import('/api.js');
        const { openModal } = await import('/ui/modal.js');
        const snapshot = await fetchProviderManagement();
        window.__providerAuthRebuildChooserPicks = 0;
        openModal(card => { const chooser = renderServiceChooser({ snapshot, t,
          onPick: () => { window.__providerAuthRebuildChooserPicks++; } });
          card.classList.add('pm-dialog-card'); card.append(chooser.node); chooser.focusSearch(); });
      })()`);
      const composerAfter = await b.evaluate(`document.querySelector('#composerBox').getBoundingClientRect().toJSON()`);
      result.observations.push({ phase: 'auth-modal-composer-stability', before: composerBefore, after: composerAfter });
      check('auth-modal-does-not-move-composer', ['x', 'y', 'width', 'height'].every(key => Math.abs(composerBefore[key] - composerAfter[key]) < 0.5));
      result.chooserActivations = [];
      for (const key of ['Enter', 'Space']) {
        await b.fill('.pm-chooser-search', 'openai'); await b.key('ArrowDown');
        const before = await b.evaluate('window.__providerAuthRebuildChooserPicks');
        const eventsBefore = await b.evaluate('window.__providerAuthRebuildInputEvidence.events.length');
        await b.key(key);
        const after = await b.evaluate('window.__providerAuthRebuildChooserPicks');
        const events = await b.evaluate(`window.__providerAuthRebuildInputEvidence.events.slice(${eventsBefore})`);
        result.chooserActivations.push({ key, callbackDelta: after - before, events });
        check(`chooser-${key}-one-trusted-keydown`, events.filter(event => event.type === 'keydown' && event.key === key && event.isTrusted).length === 1);
        check(`chooser-${key}-one-onPick`, after - before === 1);
      }
      if (chooserProbe) await capture('chooser-key-probe', '.pm-dialog-card');
      await b.key('Escape'); await b.wait(`document.querySelector('#modal').hidden`, 'chooser probe closes by Escape');
      check('chooser-observer-does-not-start-native-login', host.sdkEvents().filter(event => event.kind === 'login').length === 0);
    });
    if (chooserProbe) {
      result.state = result.layoutFindings.length ? 'layout-findings' : 'passed-with-manual-visual-review-pending';
      return result;
    }
    if (!promptProbe) {
    await at('real-settings-navigation', async () => {
      await b.click('#navGlobalMore'); await b.wait(visible('#globalMoreMenu'), 'global settings');
      await b.key('ArrowDown'); await b.key('ArrowUp');
      await capture('settings', '.settings-surface', { languageScope: 'application-default-zh' });
      check('legacy-settings-destination-resolves', await b.evaluate(`import('/ui/settings-surface.js').then(m => m.resolveSettingsDestination('navProviderAuth') === 'navProviders')`));
      await page(); await capture('page-empty', '.pm-settings-page');
    });
    await at('chooser-empty-hover-and-pressed', async () => {
      await chooser(); await capture('chooser', '.pm-dialog-card');
      await b.fill('.pm-chooser-search', 'fixture-no-service-matches-this-query');
      await b.wait(visible('.pm-chooser-empty'), 'genuine chooser filter empty state'); await capture('chooser-empty', '.pm-dialog-card');
      await b.fill('.pm-chooser-search', 'ChatGPT');
      const item = (await host.request('/api/provider-management')).body.catalog.find(value => value.category === 'subscription' && value.providerId === 'openai');
      check('chatgpt-runtime-catalog-present', Boolean(item));
      const target = `.pm-service-tile[data-service-id=${j(item.id)}]`;
      await b.hover(target); await capture('chooser-hover', '.pm-dialog-card');
      const position = await b.press(target); await capture('chooser-pressed', '.pm-dialog-card'); await b.release(position);
    });
    await at('browser-auto-once-manual-once-and-clipboard-boundary', async () => {
      await b.wait(`document.querySelector('.pm-oauth-status')?.dataset.state === 'waiting-browser'`, 'backend browser notification');
      await b.wait(`window.__providerAuthRebuildBoundary.opens.length === 1`, 'one automatic intercepted open');
      await capture('browser', '.pm-oauth-dialog');
      await b.click('.pm-oauth-url a'); await b.click('.pm-oauth-url button');
      const boundary = await b.evaluate('window.__providerAuthRebuildBoundary');
      check('browser-open-count-two', boundary.opens.length === 2);
      check('automatic-and-manual-distinct', boundary.opens[0].source === 'automatic' && boundary.opens[1].source === 'manual');
      check('only-fake-authorization-targets', boundary.opens.every(value => value.allowed));
      check('clipboard-double-observed-one-copy', boundary.copies.length === 1);
      await keyboardTrap('.pm-oauth-dialog'); await capture('browser-keyboard', '.pm-oauth-dialog');
      host.patchControl({ release: true }); await waitSuccess();
      check('terminal-does-not-reopen-browser', (await b.evaluate('window.__providerAuthRebuildBoundary.opens.length')) === 2);
      check('no-provider-config-after-oauth', Object.keys(JSON.parse(fs.readFileSync(host.modelsPath, 'utf8')).providers).length === 0);
    });
    await at('native-account-metadata-only-loading-and-idle-receipt', async () => {
      await account(); await keyboardTrap('.pm-account-dialog'); await capture('account', '.pm-account-dialog');
      await accountScrollProof('account-scrolled');
      const before = j(host.readCredentials());
      await b.fill('[data-account-name]', LONG_NAME); await b.click('[data-account-enabled]');
      const gate = b.holdRequest('/api/provider-management/commit');
      try {
        await b.click('[data-account-action="save"]');
        await b.wait(visible('#confirmCard'), 'existing inherited model selection confirmation');
        check('metadata-waits-for-explicit-selection-confirmation', await b.evaluate(`document.querySelector('#ui4ConfirmTitle')?.textContent === '固定当前模型选择？' || document.querySelector('#ui4ConfirmTitle')?.textContent === 'Make the current model selection explicit?'`));
        await b.click('#confirmCard .btn.primary'); await gate.wait();
        check('metadata-saving-is-busy', await b.evaluate(`document.querySelector('.pm-account-dialog')?.getAttribute('aria-busy') === 'true'`));
        await capture('account-saving', '.pm-account-dialog', { transport: 'commit request held before real router, then released' });
      } finally { gate.release(); }
      await b.wait(`!document.querySelector('.pm-account-dialog')`, 'metadata save closes editor');
      const snapshot = (await host.request('/api/provider-management')).body;
      const service = snapshot.services.find(value => value.providerId === 'openai');
      check('native-metadata-name-saved', service?.displayName === LONG_NAME);
      check('native-metadata-disabled-saved', service?.enabled === false);
      check('native-metadata-no-configuration', service?.source === 'native-oauth' && service.connection === null && service.models.length === 0);
      check('native-metadata-keeps-credentials', j(host.readCredentials()) === before);
      // Browser HTTP replies are inspected, then reduced to closed booleans and
      // an allowlisted sync enum; no raw response is persisted in diagnostics.
      await b.drainNetwork();
      const receipt = b.responseStructure.filter(value => value.route === '/api/provider-management/commit').at(-1);
      check('metadata-file-exists', fs.existsSync(host.metadataPath));
      check('metadata-receipt-confirmed-saved', receipt?.reply?.ok && receipt.reply.saved);
      check('metadata-receipt-idle', receipt?.reply?.syncState === 'idle');
    });
    }
    if (!promptProbe) await at('account-long-model-list-layout-fixture', async () => {
      // Explicit presentation-only DTO fixture: keep current credential facts and
      // provider identity from the real GET, vary only public name/model labels.
      // This does not claim the native-only account acquired configured models.
      await b.evaluate(`(async () => {
        ${translator}
        const { fetchProviderManagement } = await import('/api.js');
        const { openProviderAccountDialog } = await import('/provider-management/oauth-account-dialog.js');
        const snapshot = await fetchProviderManagement();
        const source = snapshot.services.find(item => item.providerId === 'openai');
        const service = { ...source, displayName: ${j(LONG_NAME)}, models: Array.from({ length: 40 }, (_, n) => ({
          modelId: 'layout-model-' + n, providerId: 'openai', effectiveValues: {
            name: 'Long configured model label / 长模型名称 — ' + String(n).padStart(2, '0') + ' / ' + 'layout-only-'.repeat(6) } })) };
        const layout = { ...snapshot, services: snapshot.services.map(item => item === source ? service : item) };
        openProviderAccountDialog({ service, snapshot: layout, t, api: { fetchProviderManagement: async () => layout } });
      })()`);
      await b.wait(`document.querySelectorAll('.pm-account-models li').length === 40`, 'forty public model labels in real account builder');
      check('long-list-preserves-full-model-count', await b.evaluate(`document.querySelectorAll('.pm-account-models li').length === 40`));
      await capture('account-model-list', '.pm-account-dialog', { dataScope: 'presentation-only public name/model-list DTO fixture; credential facts unchanged' });
      const listPoint = await b.evaluate(`(() => { const list = document.querySelector('.pm-account-models');
        const r = list.getBoundingClientRect(), body = document.querySelector('.pm-account-body').getBoundingClientRect();
        const top = Math.max(r.top, body.top), bottom = Math.min(r.bottom, body.bottom);
        return { x: r.x + r.width / 2, y: (top + bottom) / 2, visible: bottom > top }; })()`);
      check('long-model-list-has-visible-scroll-target', listPoint.visible);
      await b.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: listPoint.x, y: listPoint.y, deltaX: 0, deltaY: 10000 });
      await b.wait(`(() => { const n = document.querySelector('.pm-account-models'); return n.scrollTop > 0 && n.scrollHeight - n.clientHeight - n.scrollTop <= 1; })()`, 'nested model list reaches final label by real wheel');
      check('long-model-list-final-label-reachable', await b.evaluate(`(() => {const n = document.querySelector('.pm-account-models'), last = n.lastElementChild.getBoundingClientRect(), r = n.getBoundingClientRect(); return last.bottom <= r.bottom + 1 && last.top >= r.top - 1;})()`));
      await accountScrollProof('account-model-list-scrolled');
      await keyboardTrap('.pm-account-dialog');
      await b.key('Escape'); await b.wait(`!document.querySelector('.pm-account-dialog')`, 'long model-list layout fixture closes');
    });
    await at('account-relogin-target-and-disabled-manual-submit', async () => {
      host.patchControl({ scenario: promptProbe || 'manual', release: false });
      await account(); await b.click('[data-account-action="login"]');
      await b.wait(visible('.pm-oauth-answer input'), 'account relogin manual prompt');
      check('relogin-target-provider', host.controller.snapshot().flow.providerId === 'openai');
      check('blank-manual-submit-disabled', await b.evaluate(`document.querySelector('.pm-oauth-answer button').disabled`));
      await capture('manual-disabled', '.pm-oauth-dialog');
      await b.fill('.pm-oauth-answer input', 'fixture-only-public-manual-code'); await capture('manual', '.pm-oauth-dialog');
      result.observations.push({ phase: 'before-prompt-enter', atMs: elapsedMs(), auth: authReadObservation(host.controller.snapshot(), 'openai') });
      const responsesBefore = b.authRequests.filter(item => item.route === '/api/provider-auth/respond').length;
      const inputEventsBefore = await b.evaluate('window.__providerAuthRebuildInputEvidence.events.length');
      await b.key('Enter'); await waitSuccess();
      await b.drainNetwork();
      const inputEvents = await b.evaluate(`window.__providerAuthRebuildInputEvidence.events.slice(${inputEventsBefore})`);
      check('manual-enter-one-trusted-keydown', inputEvents.filter(event => event.type === 'keydown' && event.key === 'Enter' && event.isTrusted).length === 1);
      check('manual-enter-one-trusted-native-submit', inputEvents.filter(event => event.type === 'submit' && event.isTrusted
        && event.formAssociated && event.formConnected && event.inputNonempty && event.defaultPreventedAtDocumentBubble === true).length === 1);
      check('manual-enter-exactly-one-respond', b.authRequests.filter(item => item.route === '/api/provider-auth/respond').length === responsesBefore + 1);
    });
    if (promptProbe) {
      check('probe-one-native-login-no-replay', host.sdkEvents().filter(event => event.kind === 'login').length === 1);
      check('probe-one-native-store', host.sdkEvents().filter(event => event.kind === 'stored').length === 1);
      result.providerGetTimings = providerGetTimings;
      result.state = result.layoutFindings.length ? 'layout-findings' : 'passed-with-manual-visual-review-pending';
      return result;
    }
    await at('dynamic-service-keyboard-select-device-and-prompt-loading', async () => {
      host.patchControl({ scenario: 'method', release: false }); await page(); await chooser(); await choose('extension-subscription', true);
      await b.wait(`document.querySelectorAll('.pm-oauth-choices .btn').length === 2`, 'SDK select prompt');
      await capture('method', '.pm-oauth-dialog');
      const gate = b.holdRequest('/api/provider-auth/respond');
      try {
        await b.click('.pm-oauth-choices .btn:nth-child(2)'); await gate.wait();
        check('responding-disables-current-prompt', await b.evaluate(`[...document.querySelectorAll('.pm-oauth-choices button')].every(n => n.disabled)`));
        await capture('method-responding', '.pm-oauth-dialog', { transport: 'prompt response request held, then delivered to actual controller' });
      } finally { gate.release(); }
      await b.wait(`document.querySelector('.pm-oauth-code')?.textContent === 'TEST-ONLY'`, 'SDK device-code notification');
      await b.click('.pm-oauth-device button'); await capture('device', '.pm-oauth-dialog');
      host.patchControl({ release: true }); await waitSuccess('extension-subscription');
    });
    await at('ordinary-and-unknown-runtime-oauth-not-subscription-guesses', async () => {
      for (const entry of [{ id: 'ordinary-oauth', category: 'oauth-account' }, { id: 'unknown-classification-oauth', category: 'oauth' }]) {
        host.patchControl({ scenario: 'manual', release: false }); await page(); await chooser();
        const snapshot = (await host.request('/api/provider-management')).body;
        const item = snapshot.catalog.find(value => value.providerId === entry.id && value.authMode === 'oauth');
        check('all-runtime-oauth-is-present', item?.category === entry.category);
        check('api-key-only-excluded-despite-name', !snapshot.catalog.some(value => value.providerId === 'misleading-key-only' && value.authMode === 'oauth'));
        const tile = `.pm-service-tile[data-service-id=${j(item.id)}]`;
        check('ordinary-or-unknown-tile-does-not-claim-subscription', await b.evaluate(`(() => {
          const n = document.querySelector(${j(tile)});
          return Boolean(n && !/订阅账户|subscription account/iu.test(n.textContent)); })()`));
        await choose(entry.id, true); await b.wait(visible('.pm-oauth-answer input'), 'ordinary/unknown OAuth public prompt');
        await capture(entry.category === 'oauth-account' ? 'ordinary-oauth' : 'unknown-oauth', '.pm-oauth-dialog');
        await b.fill('.pm-oauth-answer input', 'fixture-only-dynamic-oauth-code'); await b.key('Enter'); await waitSuccess(entry.id);
      }
    });
    await at('uncommitted-native-result-is-error-with-retry-not-success', async () => {
      host.patchControl({ scenario: 'no-commit', release: false }); await page(); await chooser(); await choose(LATE_PROVIDER, true);
      await b.wait(`document.querySelector('.pm-oauth-status')?.dataset.state === 'error'`, 'missing native credential is an error');
      check('uncommitted-slot-absent', !Object.hasOwn(host.readCredentials(), LATE_PROVIDER));
      await capture('unconfirmed', '.pm-oauth-dialog');
      host.patchControl({ scenario: 'manual' }); await b.click('.pm-oauth-actions button:first-child');
      await b.wait(visible('.pm-oauth-answer input'), 'retry uses fresh public prompt');
      await b.fill('.pm-oauth-answer input', 'fixture-only-retry-code'); await b.key('Enter'); await waitSuccess(LATE_PROVIDER);
    });
    await at('committed-native-write-with-unfresh-read-and-independent-inspector-unknown', async () => {
      host.patchControl({ scenario: 'manual', afterMutationRead: 'list-failure' });
      await page(); await chooser(); await choose('ordinary-oauth', true);
      await b.wait(visible('.pm-oauth-answer input'), 'real prompt before post-write read failure');
      await b.fill('.pm-oauth-answer input', 'fixture-only-unfresh-read-code'); await b.key('Enter');
      await b.wait(`document.querySelector('.pm-oauth-status')?.dataset.state === 'error'`, 'unfresh read remains an error rather than success');
      const ended = await host.settled();
      check('post-write-unfresh-is-not-success', ended.flow.state === 'failed' && ended.flow.errorCode === 'unconfirmed' && ended.readbackFresh === false);
      check('post-write-failure-is-not-a-rollback-claim', Object.hasOwn(host.readCredentials(), 'ordinary-oauth'));
      await capture('freshness-unconfirmed', '.pm-oauth-dialog', { faultBoundary: 'offline SDK list fails after its actual native-slot write' });
      host.patchControl({ listFails: false, unknown: [] });
      await b.key('Escape'); await b.wait(`!document.querySelector('.pm-oauth-dialog')`, 'unconfirmed login can be closed without replay');
      // Closing triggers an asynchronous production management read. Do not
      // replace its fixture input while that reader still has the file open.
      // This synchronizes QA fault injection only; no SDK operation is replayed.
      // The fixture replacement additionally bounds Windows sharing retries;
      // permission/non-transient errors and exhausted retries remain failures.
      const readBarrierStartedAtMs = elapsedMs();
      try { await until(() => providerGetRequestIds.size === 0, 'closed-login provider reads complete', 30_000); }
      catch (error) { error.waitLabel = 'closed-login provider reads complete'; throw error; }
      const recoveredRead = await host.controller.read();
      result.observations.push({ phase: 'fixture-control-write-read-barrier', requestAtMs: readBarrierStartedAtMs,
        completedAtMs: elapsedMs(), pendingProviderGets: providerGetRequestIds.size,
        auth: authReadObservation(recoveredRead, 'openai') });
      host.patchControl({ inspector: { openai: 'unavailable' } });
      await account();
      await b.wait(`document.querySelector('[data-account-credential]')?.dataset.accountCredential === 'unknown'`, 'independent inspector failure clears account facts');
      const unknown = (await host.request('/api/provider-management')).body;
      check('inspector-unknown-has-no-fresh-management-proof', unknown.readbackFresh === false && unknown.auth.readbackFresh === false);
      check('inspector-unknown-keeps-native-slot', Object.hasOwn(host.readCredentials(), 'openai'));
      await capture('account-unknown', '.pm-account-dialog', { faultBoundary: 'independent native inspector returns its public unknown DTO' });
      await accountScrollProof('account-unknown-scrolled');
      host.patchControl({ inspector: {} }); await b.click('[data-account-action="refresh"]');
      await b.wait(`document.querySelector('[data-account-credential]')?.dataset.accountCredential === 'stored'`, 'fresh recovery restores facts without a second login');
      await b.key('Escape'); await b.wait(`!document.querySelector('.pm-account-dialog')`, 'recovered account closes');
    });
    await at('logout-confirm-cancel-failure-and-provider-local-success', async () => {
      const modelBytes = fs.readFileSync(host.modelsPath);
      host.patchControl({ logoutFails: true }); await account();
      const logoutCount = host.sdkEvents().filter(event => event.kind === 'logout').length;
      await confirmLogout(); await capture('logout-confirm', '#confirmCard'); await b.key('Escape');
      check('confirmation-cancel-keeps-credential', Object.hasOwn(host.readCredentials(), 'openai'));
      check('confirmation-cancel-does-not-call-sdk', host.sdkEvents().filter(event => event.kind === 'logout').length === logoutCount);
      await confirmLogout();
      const gate = b.holdRequest('/api/provider-auth/logout');
      try {
        await b.click('#confirmCard .btn.danger'); await gate.wait();
        await capture('account-logging-out', '.pm-account-dialog', { transport: 'logout request held before actual worker' });
      } finally { gate.release(); }
      await b.wait(`(async () => document.querySelector('.pm-account-status')?.textContent === (await import('/provider-auth-copy.js')).createProviderAuthTranslator(${j(config.locale)})('pm.account.logoutFailed'))()`, 'real logout failure feedback');
      check('failed-logout-keeps-native-slot', Object.hasOwn(host.readCredentials(), 'openai'));
      check('logout-does-not-open-login-modal', !await b.evaluate(`Boolean(document.querySelector('.pm-oauth-dialog'))`));
      await capture('account-logout-failed', '.pm-account-dialog');
      await accountScrollProof('account-logout-failed-scrolled');
      host.patchControl({ logoutFails: false }); await confirmLogout(); await b.click('#confirmCard .btn.danger');
      await b.wait(`(async () => document.querySelector('.pm-account-status')?.textContent === (await import('/provider-auth-copy.js')).createProviderAuthTranslator(${j(config.locale)})('pm.account.logoutSuccess'))()`, 'confirmed provider-local logout');
      const drained = await host.settled(), workerDrained = !host.controller.inFlight();
      result.observations.push({ phase: 'logout-worker-drained-snapshot', atMs: elapsedMs(), workerDrained,
        auth: authReadObservation(drained, 'openai'), nativeTargetSlotPresent: Object.hasOwn(host.readCredentials(), 'openai') });
      const ownerReadStartedAtMs = elapsedMs(), ended = await host.controller.read();
      result.observations.push({ phase: 'logout-production-owner-read', requestAtMs: ownerReadStartedAtMs, completedAtMs: elapsedMs(),
        auth: authReadObservation(ended, 'openai'), nativeTargetSlotPresent: Object.hasOwn(host.readCredentials(), 'openai') });
      const authGetStartedAtMs = elapsedMs(), authResponse = await host.request('/api/provider-auth'), fresh = authResponse.body;
      result.observations.push({ phase: 'logout-independent-production-http-get', route: '/api/provider-auth',
        requestAtMs: authGetStartedAtMs, completedAtMs: elapsedMs(), status: authResponse.status,
        auth: authReadObservation(fresh, 'openai'), nativeTargetSlotPresent: Object.hasOwn(host.readCredentials(), 'openai') });
      const managementGetStartedAtMs = elapsedMs(), managementResponse = await host.request('/api/provider-management'), management = managementResponse.body;
      result.observations.push({ phase: 'logout-independent-management-http-get', route: '/api/provider-management',
        requestAtMs: managementGetStartedAtMs, completedAtMs: elapsedMs(), status: managementResponse.status,
        readbackFresh: typeof management.readbackFresh === 'boolean' ? management.readbackFresh : null,
        auth: authReadObservation(management.auth, 'openai'),
        targetServiceCount: management.services.filter(item => item.providerId === 'openai').length,
        targetServicesAllCredentialAbsent: management.services.filter(item => item.providerId === 'openai')
          .every(item => item.authentication?.credentialStored === false),
        nativeTargetSlotPresent: Object.hasOwn(host.readCredentials(), 'openai') });
      // Management deliberately projects flow:null; the auth owner/GET carry
      // flow identity, management independently confirms the same provider slot.
      const flows = [drained.flow, ended.flow, fresh.flow];
      check('logout-worker-drained-success', workerDrained && drained.flow?.state === 'success');
      check('logout-terminal-freshness-explicit', ended.readbackFresh === true && ended.flow.state === 'success'
        && ended.flow.providerId === 'openai' && ended.flow.operation === 'logout'
        && fresh.readbackFresh === true && fresh.flow.state === 'success');
      check('logout-readbacks-matching-flow', flows.every(flow => flow?.id === drained.flow?.id && flow?.providerId === 'openai'
        && flow?.operation === 'logout' && flow?.generation === drained.flow?.generation));
      check('logout-readbacks-revision-nonregression', flows.every((flow, index) => Number.isSafeInteger(flow?.revision)
        && (index === 0 || flow.revision >= flows[index - 1].revision)));
      check('logout-readbacks-target-slot-absent', [drained, ended, fresh].every(snapshot =>
        snapshot.providers.find(item => item.providerId === 'openai')?.credentialStored === false));
      check('logout-exactly-one-failed-and-one-successful-sdk-call', host.sdkEvents().filter(event => event.kind === 'logout').length === logoutCount + 2);
      check('logout-independent-http-readbacks-success', [authResponse, managementResponse].every(response => response.status === 200));
      check('logout-management-freshness-explicit', management.readbackFresh === true && management.auth.readbackFresh === true);
      check('logout-management-same-provider-absent', management.auth.providers.find(item => item.providerId === 'openai')?.credentialStored === false
        && management.services.filter(item => item.providerId === 'openai').every(item => item.authentication?.credentialStored === false));
      check('logout-target-slot-removed', !Object.hasOwn(host.readCredentials(), 'openai'));
      check('logout-keeps-other-slot', j(host.readCredentials().deepseek) === otherCredential);
      check('logout-keeps-config-bytes', fs.readFileSync(host.modelsPath).equals(modelBytes));
      // Reveal the real receipt within the account's existing scroll container;
      // no DOM, business state or CSS is fabricated for the contrast check.
      await b.evaluate(`document.querySelector('.pm-account-status.is-success')?.scrollIntoView({ block: 'center' })`);
      check('account-success-visible-status-semantics', await b.evaluate(`(async () => {
        const node = document.querySelector('.pm-account-status.is-success');
        const body = document.querySelector('.pm-account-body');
        const r = node?.getBoundingClientRect(), clip = body?.getBoundingClientRect();
        return Boolean(node && !node.hidden && node.getAttribute('role') === 'status'
          && node.textContent === (await import('/provider-auth-copy.js')).createProviderAuthTranslator(${j(config.locale)})('pm.account.logoutSuccess')
          && r.top >= clip.top && r.bottom <= clip.bottom);
      })()`));
      await capture('account-signed-out', '.pm-account-dialog');
      const success = result.captures.at(-1).metrics.samples.filter(sample => sample.classes.includes('pm-account-status'));
      check('account-success-one-regular-status-sample', success.length === 1 && success[0].role === 'status' && success[0].fontWeight === 400);
      check('account-success-normal-text-AA', success[0]?.contrastQualified && success[0].minimum === 4.5 && success[0].contrast >= 4.5);
      await b.key('Escape'); await b.wait(`!document.querySelector('.pm-account-dialog')`, 'account closes by real Escape');
      if (config.locale === 'zh-CN') {
        await b.wait(`document.activeElement?.matches('.pm-service-row, .prov-btn-main, .pm-settings-page')`, 'logical account return focus in production settings');
      } else {
        result.focusScope = 'English uses the public modal builder for layout; retained settings-page return focus is checked in the Chinese production navigation cases.';
      }
    });
    await at('api-key-configuration-and-legacy-route-stay-distinct', async () => {
      await page(); await chooser(); await b.click('.pm-service-tile[data-service-id="deepseek"]');
      await b.wait(visible('.pm-connection-fields .pm-setup-top'), 'existing preset API key form');
      check('api-key-preset-endpoint-and-reference', await b.evaluate(`document.querySelector('.pm-service-chip-detail')?.textContent === 'api.deepseek.com' && document.querySelector('.pm-env-input')?.value === '$DEEPSEEK_API_KEY'`));
      check('api-key-is-not-oauth', !await b.evaluate(`Boolean(document.querySelector('.pm-oauth-dialog'))`));
      check('ordinary-renderer-has-no-secret-key-input', !await b.evaluate(`Boolean(document.querySelector('#modalCard input[type="password"]'))`));
      await capture('api-key', '.pm-dialog-card');
      await b.evaluate(`import('/providers.js').then(m => m.openProviderAuthPanel())`);
      await b.wait(visible('.pm-settings-page'), 'compatibility auth entry opens management');
      check('legacy-entry-is-not-global-auth-list', !await b.evaluate(`Boolean(document.querySelector('.provider-auth'))`));
      await capture('legacy-entry', '.pm-settings-page', { languageScope: 'compatibility export uses product default translator' });
      await b.key('Escape'); await b.wait(`document.querySelector('#modal').hidden`, 'legacy modal page closes');
      await page(); await chooser();
      const snapshot = (await host.request('/api/provider-management')).body;
      const apiItem = snapshot.catalog.find(item => item.id === 'openai' && item.authMode !== 'oauth' && item.connection);
      check('mixed-provider-has-separate-api-key-option', Boolean(apiItem));
      const loginCount = host.sdkEvents().filter(event => event.kind === 'login').length;
      await b.click(`.pm-service-tile[data-service-id=${j(apiItem.id)}]`);
      await b.wait(visible('.pm-connection-fields .pm-setup-top'), 'mixed provider original preset API-key configuration');
      check('mixed-api-key-preset-endpoint-and-reference', await b.evaluate(`document.querySelector('.pm-service-chip-detail')?.textContent === 'api.openai.com/v1' && document.querySelector('.pm-env-input')?.value === '$OPENAI_API_KEY'`));
      check('mixed-api-key-choice-does-not-login', host.sdkEvents().filter(event => event.kind === 'login').length === loginCount);
      check('mixed-api-key-choice-is-not-oauth', !await b.evaluate(`Boolean(document.querySelector('.pm-oauth-dialog'))`));
      await capture('mixed-provider-api-key', '.pm-dialog-card');
    });
    await at('boundary-and-resource-cleanup-evidence', async () => {
      await host.settled(); await b.drainNetwork();
      check('worker-messages-no-private-sentinel', !j(host.workerMessages).includes(SECRET));
      check('sdk-diagnostics-no-private-sentinel', !j(host.sdkEvents()).includes(SECRET));
      check('renderer-console-no-private-sentinel', b.consoleStructure.every(event => !event.hasSentinel));
      check('renderer-no-uncaught-exception', !b.consoleStructure.some(event => event.type === 'exception'));
      check('http-response-scan-has-coverage', b.responseStructure.some(event => event.scanned));
      check('http-scanned-bodies-no-private-sentinel', b.responseStructure.every(event => event.scanned && !event.hasSentinel));
      check('worker-no-renderer-token-env', host.workerEnvironments.every(keys => !keys.includes('PI_GUI_TOKEN')));
      check('no-runtime-mutations', host.runtimeCalls.length === 0);
      const boundary = await b.evaluate('window.__providerAuthRebuildBoundary');
      check('all-browser-opens-remained-in-fixture', boundary.opens.every(event => event.allowed));
      result.boundaries = { ...boundary, blockedRequests: b.blocked, console: b.consoleStructure,
        providerResponses: b.responseStructure, simulatedBootRoutes: host.simulatedRoutes(), disabledLegacyDiscovery: host.blockedDiscovery };
      check('all-planned-surfaces-captured', SURFACES.every(id => result.captures.some(item => item.id === id)));
    });
    result.providerGetTimings = providerGetTimings;
    result.state = result.layoutFindings.length ? 'layout-findings' : 'passed-with-manual-visual-review-pending';
  } catch (error) {
    result.state = 'failed'; result.failure = { step, code: safeCode(error), ...safeFailureDetails(error),
      waitCondition: typeof error?.waitLabel === 'string' ? error.waitLabel : null };
    if (host) result.observations.push({ phase: 'failure-fixture-control-state', atMs: elapsedMs(),
      pendingProviderGets: providerGetRequestIds.size,
      pendingAtomicControlWrite: fs.existsSync(host.controlPath + '.next') });
    if (error?.diagnostics) result.launchDiagnostics = error.diagnostics;
    result.providerGetTimings = providerGetTimings;
    try {
      result.bootDiagnostics = { condition: result.steps.length === 0 ? 'first-step-incomplete' : 'later-step-failed',
        observedAtMs: elapsedMs(), document: await browser?.evaluate(bootDocumentObservation()) || null,
        pageEvents: bootEvents, staticResources: bootResources, staticResourceDrops: bootResourceDrops,
        console: browser?.consoleStructure || [], blockedResourceCount: browser?.blocked?.length ?? null };
    } catch { result.bootDiagnostics = { condition: 'observation-unavailable', observedAtMs: elapsedMs() }; }
  }
  finally {
    if (host) {
      result.fixtureAtomicWrites = { world: host.atomicWrites,
        sdk: host.sdkEvents().filter(event => event.kind === 'fixture-rename') };
      result.finalAuth = authReadObservation(host.controller.snapshot(), 'openai');
      result.nativeEventCounts = Object.fromEntries(['login', 'stored', 'logout', 'removed', 'callback-won']
        .map(kind => [kind, host.sdkEvents().filter(event => event.kind === kind).length]));
    }
    if (browser) {
      result.inputEvidence = await browser.evaluate('window.__providerAuthRebuildInputEvidence').catch(() => null);
      result.authRequests = browser.authRequests;
      result.chromiumCleanup = await browser.close();
      if (result.chromiumCleanup.forcedTermination || result.chromiumCleanup.cleanupUnconfirmed) result.state = 'cleanup-unconfirmed';
    }
    if (host) {
      result.boundary = host.boundary;
      try { await host.close(); } catch { result.state = 'cleanup-unconfirmed'; result.hostCleanupCode = 'fixture_host_cleanup_unconfirmed'; }
    }
    result.behaviorChecks = { executed: result.checks.length, passed: result.checks.filter(item => item.passed).length,
      failed: result.checks.filter(item => !item.passed).length };
    result.behaviorComplete = plannedSteps.every(name => result.steps.includes(name));
    result.notExecutedSteps = plannedSteps.filter(name => !result.steps.includes(name))
      .map(name => ({ name, state: name === result.failure?.step ? 'failed-incomplete' : 'not-executed' }));
    result.notCapturedSurfaces = (promptProbe || chooserProbe || focusProbe ? [] : SURFACES).filter(id => !result.captures.some(item => item.id === id));
    result.durationMs = Math.round(performance.now() - started);
  }
  return result;
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--check-driver') { checkDriver(); return; }
  const firstCaseOnly = process.argv.length === 3 && process.argv[2] === '--first-case';
  const promptProbe = process.argv.length === 3 && ['--probe-manual-enter', '--probe-text-enter'].includes(process.argv[2])
    ? (process.argv[2] === '--probe-text-enter' ? 'text' : 'manual') : null;
  const chooserProbe = process.argv.length === 3 && process.argv[2] === '--probe-chooser-keys';
  const focusProbe = process.argv.length === 3 && process.argv[2] === '--probe-browser-focus';
  const diagnosticOnly = Boolean(promptProbe || chooserProbe || focusProbe);
  const continuationFrom = process.argv.length === 5 && process.argv[2] === '--collect-layout'
    && process.argv[3] === '--from-case' ? process.argv[4] : null;
  const collectLayout = process.argv[2] === '--collect-layout' && (process.argv.length === 3 || continuationFrom !== null);
  const continuationIndex = continuationFrom === null ? 0 : MATRIX.findIndex(item => item.id === continuationFrom);
  if (continuationIndex < 0 || (!collectLayout && (process.argv.length !== 3
    || (!firstCaseOnly && !diagnosticOnly && process.argv[2] !== '--run')))) throw closedError('use_check_driver_or_explicit_run');
  // Explicit continuation does not mark omitted groups passed. Prior evidence
  // must be combined separately, with a verified production-source hash bridge.
  const selectedCases = focusProbe ? MATRIX : firstCaseOnly || diagnosticOnly ? MATRIX.slice(0, 1) : MATRIX.slice(continuationIndex);
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-auth-rebuild-chromium-results-'));
  const sourceBefore = sourceIdentity(), results = [];
  for (const config of selectedCases) {
    results.push(await runCase(config, { promptProbe, chooserProbe, focusProbe, collectLayout }));
    // Safe checkpoint: no raw SDK/HTTP/DOM/console payloads or URLs are stored.
    fs.writeFileSync(path.join(output, 'progress.json'), j({ sourceBefore, completedCases: results }));
    // Explicit collection continues ONLY failed layout evidence. Every behavior,
    // environment or cleanup failure still stops before another isolated world.
    const last = results.at(-1);
    if (last.state !== 'passed-with-manual-visual-review-pending'
      && !(collectLayout && last.state === 'layout-findings' && last.behaviorComplete)) break;
  }
  const sourceAfter = sourceIdentity();
  const sourceStable = sourceBefore.digest === sourceAfter.digest && sourceBefore.head === sourceAfter.head;
  const report = { kind: 'real-Chromium-offline-fixture-not-real-OAuth', sourceBefore, sourceAfter, sourceStable,
    platform: process.platform, node: process.version, runScope: focusProbe ? 'oauth-keyboard-focus-only' : chooserProbe ? 'chooser-keys-diagnostic-only' : promptProbe ? `${promptProbe}-enter-diagnostic-only` : firstCaseOnly ? 'first-case-only' : continuationFrom ? 'matrix-continuation' : 'full-matrix',
    mode: collectLayout ? 'collect-layout-not-acceptance' : 'strict-fail-fast', collectLayout,
    continuationFrom, selectedCaseIds: selectedCases.map(item => item.id),
    selectedBehaviorComplete: !diagnosticOnly && results.length === selectedCases.length && results.every(item => item.behaviorComplete && !item.failure
      && !item.chromiumCleanup?.forcedTermination && !item.chromiumCleanup?.cleanupUnconfirmed && !item.hostCleanupCode),
    behaviorComplete: !diagnosticOnly && results.length === MATRIX.length && results.every(item => item.behaviorComplete && !item.failure
      && !item.chromiumCleanup?.forcedTermination && !item.chromiumCleanup?.cleanupUnconfirmed && !item.hostCleanupCode),
    plannedCases: MATRIX.length, attemptedCases: results.length, fullMatrixCasesAttempted: diagnosticOnly ? 0 : results.length,
    notAttemptedCases: MATRIX.filter(item => diagnosticOnly || !results.some(value => value.id === item.id)).map(item => ({ id: item.id,
      reason: diagnosticOnly ? 'outside-targeted-diagnostic' : firstCaseOnly ? 'intentionally-outside-first-case-run'
        : !selectedCases.includes(item) ? 'outside-explicit-continuation' : 'paused-after-first-unclassified-failure' })), results,
    checks: results.reduce((total, item) => total + item.checks.length, 0),
    failedChecks: results.reduce((total, item) => total + item.checks.filter(check => !check.passed).length, 0),
    screenshots: results.reduce((total, item) => total + item.captures.length, 0),
    passedChecks: results.reduce((total, item) => total + item.behaviorChecks.passed, 0),
    plannedSurfaces: diagnosticOnly ? null : MATRIX.length * SURFACES.length,
    layoutChecks: results.reduce((total, item) => total + item.layoutChecks.length, 0),
    failedLayoutChecks: results.reduce((total, item) => total + item.layoutChecks.filter(value => !value.passed).length, 0),
    layoutIssues: results.reduce((total, item) => total + item.layoutFindings.reduce((sum, finding) => sum + finding.issues.length, 0), 0),
    limitations: ['Manual inspection of the PNGs is still required; numeric samples do not prove the entire screen meets WCAG.',
      'Complex backgrounds/group opacity and non-text contrast require separate visual qualification.',
      'English is the public translator/builder layout fixture, not a nonexistent application language switch; settings and legacy route remain product-default Chinese.',
      'Clipboard/external-open are intercepted doubles; no OS clipboard writes or supplier authorization were performed.',
      'Unrelated boot/RPC APIs are simulated. Runtime read-only identity/sync gates are verified in integration, not qualified by this browser host.',
      'No Electron/native key input/sandbox qualification, packaged build proof, real Pi/model/OAuth, or complete canonical proof.'],
    canonical: 'pending-current-PR-complete-CI', visualReview: 'pending', build: 'not-run-by-this-driver' };
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  const bad = !sourceStable || results.some(item => item.state !== 'passed-with-manual-visual-review-pending');
  console.log(`provider-auth-rebuild Chromium: ${results.length} cases, ${report.checks} checks, ${report.screenshots} PNGs; sourceStable=${sourceStable}; evidence ${output}; visual review pending`);
  if (bad) process.exitCode = 1;
}
if (require.main === module) main().catch(error => { console.error(safeCode(error)); process.exitCode = 1; });
module.exports = { MATRIX, SURFACES, checkDriver };
