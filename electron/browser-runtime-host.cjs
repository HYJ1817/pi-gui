'use strict';

const http = require('node:http');
const { randomUUID, timingSafeEqual } = require('node:crypto');
const { createBrowserAgent } = require('./browser-agent.cjs');
const { createBrowserAgentBridge } = require('./browser-agent-bridge.cjs');
const { createRuntimeBrowserTabs } = require('./browser-runtime-tabs.cjs');

const FIELDS = ['backendInstance','runtimeId','runtimeGeneration','projectId','workspaceId','workspaceEpoch','conversationId'];
const OPTIONAL = ['sessionId'];
const logicalSession = scope => JSON.stringify(FIELDS.filter(field =>
  field !== 'runtimeGeneration' && field !== 'runtimeId').map(field => scope[field]));
function equal(a, b) {
  return typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b)
    && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
function scopeKey(scope) {
  if (!scope || Array.isArray(scope) || typeof scope !== 'object'
    || Object.keys(scope).some(key => !FIELDS.includes(key) && !OPTIONAL.includes(key))) throw Error('invalid_scope');
  if (FIELDS.some(key => typeof scope[key] !== 'string' || scope[key].length < 1 || scope[key].length > 128)) throw Error('invalid_scope');
  if (scope.sessionId != null && (typeof scope.sessionId !== 'string' || scope.sessionId.length > 128)) throw Error('invalid_scope');
  return JSON.stringify(FIELDS.map(key => scope[key]));
}

function createRuntimeBrowserHost({ origin, getWindow, ipcMain, extensionPath,
  createController = options => require('./browser-view.cjs').createBrowserController(options),
  createAgent = createBrowserAgent, createBridge = createBrowserAgentBridge, onFocus = () => {}, logEvent,
  prepareSession = async () => {}, access, profiles, boundary, authorize, strictSender = false, captureTimeoutMs = 5000 }) {
  const token = randomUUID();
  const records = new Map();
  const retired = new Set();
  const sessionDenials = new Set();
  const sessions = new Map();
  const lanes = new Map();
  const captures = new WeakMap();
  let focused = null, server = null, url = '', disposed = false, stopPromise, releaseGateway;
  let foreground = new AbortController();
  let preview = null;

  const warn = (operation, code) => { try { logEvent?.('runtime.browser_failed', { operation, code }); } catch {} };
  function send(channel, value) {
    const window = getWindow();
    if (window && !window.isDestroyed()) {
      try { window.webContents.send(`pi-gui:runtime-browser-${channel}`, value); } catch {}
    }
  }
  function profileList() {
    const value = profiles.list();
    return { ...value, profiles: value.profiles.map(profile => ({ ...profile, inUse: profiles.inUse?.(profile.id) === true })) };
  }
  const publishProfiles = () => { if (profiles) send('profiles', profileList()); };
  function allowed(event, requireOrigin = false) {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return false;
    if (!strictSender && !requireOrigin) return true;
    try { return new URL(event.senderFrame.url).origin === origin; } catch { return false; }
  }
  function lookup(scope) {
    const record = records.get(scopeKey(scope));
    if (!record || record.retiring) throw Error('stale_runtime');
    return record;
  }
  const project = r => {
    const state = r.tabs.status();
    return { ...state, available: state.available && r.bridge.isSessionActive() };
  };
  const sessionOverride = r => sessionDenials.has(logicalSession(r.scope)) ? false : r.override ?? null;
  const accessState = r => ({ ...access?.read(r.scope.projectId), session: sessionOverride(r), effective: r.tabs.status().enabled });
  const configured = r => sessionOverride(r) ?? access?.enabled(r.scope.projectId) ?? false;
  function syncAccess(r) {
    const enabled = r.bridge.isSessionActive() && configured(r);
    if (!enabled && r.tabs.status().enabled) r.bridge.invalidate();
    return r.tabs.setEnabled(enabled);
  }
  function publishAccess(r) {
    send('agent-state', { scope: r.scope, state: { ...project(r), access: accessState(r) } });
  }

  function saveAccess(level, projectId, enabled) {
    const saved = access?.save(level, projectId, enabled);
    if (!saved?.ok) return saved || { ok: false, code: 'settings_unavailable' };
    for (const target of records.values()) {
      if (target.retiring || (level === 'project' && projectId !== target.scope.projectId)) continue;
      // Persisted denies invalidate outstanding temporary grants. Keep explicit
      // session denies, including when the project overrides the global value.
      if (enabled === false && target.override === true) target.override = null;
      syncAccess(target);
      publishAccess(target);
    }
    return saved;
  }

  function releasePreview(code) {
    const lease = preview;
    if (!lease) return;
    preview = null;
    lease.cleanup?.();
    if (lease.id) lease.tab.agent.unsubscribePreview(lease.id, code);
    lease.abort.abort();
  }

  async function subscribePreview(event, r, tab) {
    if (!tab || !tab.controller.getWebContents?.()) return { ok:false, code:'tab_not_found' };
    if (!r.tabs.status().enabled) return { ok:false, code:'agent_control_disabled' };
    releasePreview('preview_replaced');
    const lease = { record:r, tab, abort:new AbortController(), id:null };
    preview = lease;
    const current = () => preview === lease && !disposed && !r.retiring && records.get(r.key) === r
      && focused === r.key && r.tabs.status().enabled && r.tabs.getTab(tab.id) === tab && allowed(event, true);
    const invalidated = () => { if (preview === lease) releasePreview('desktop_required'); };
    const navigating = (_event, _url, _inPlace, mainFrame) => { if (mainFrame) invalidated(); };
    event.sender.on?.('destroyed', invalidated);
    event.sender.on?.('render-process-gone', invalidated);
    event.sender.on?.('did-start-navigation', navigating);
    lease.cleanup = () => {
      event.sender.removeListener?.('destroyed', invalidated);
      event.sender.removeListener?.('render-process-gone', invalidated);
      event.sender.removeListener?.('did-start-navigation', navigating);
    };
    try {
      const result = await tab.agent.subscribePreview({ scope:r.scope, tabId:tab.id, signal:lease.abort.signal, current,
        send(payload) {
          if (!payload.code && !current()) return;
          // A terminal code may refer to the old focus, but must never reach a
          // replaced shell frame. Image bytes only reach the current lease.
          try {
            if (allowed(event, true)) event.sender.send('pi-gui:runtime-browser-preview-frame', payload);
          } finally {
            if (payload.code && preview === lease) releasePreview();
          }
        },
      });
      if (!result.ok || !current()) {
        if (preview === lease) releasePreview();
        return { ok:false, code:result.ok ? 'stale_preview' : result.code };
      }
      lease.id = result.subscriptionId;
      return { ...result, scope:r.scope };
    } catch {
      if (preview === lease) releasePreview();
      return { ok:false, code:'preview_unavailable' };
    }
  }

  function focus(scope) {
    const next = scope == null ? null : lookup(scope).key;
    if (next === focused) return { ok: true };
    const previous = focused;
    releasePreview('not_focused');
    foreground.abort();
    foreground = new AbortController();
    focused = next;
    records.get(previous)?.tabs.setOccluded(true);
    records.get(next)?.tabs.setOccluded(true);
    onFocus(next !== null);
    if (next !== null) send('focus', { scope: records.get(next).scope });
    return { ok: true };
  }

  async function authorizeRuntime(r, tabId, action, details, tabSignal) {
    if (!authorize || r.isolated || focused !== r.key) return null;
    const window = getWindow();
    const signal = AbortSignal.any([foreground.signal, tabSignal]);
    const current = () => !signal.aborted && !disposed && !r.retiring && records.get(r.key) === r
      && r.bridge.isSessionActive() && focused === r.key && window && getWindow() === window
      && !window.isDestroyed();
    if (!current()) return null;
    const grant = await authorize(r.scope, tabId, action, details, signal);
    return current() && grant ? { ...grant, current } : null;
  }

  async function allocate(scope, isolated) {
    const key = scopeKey(scope);
    if (retired.has(key)) throw Error('stale_runtime');
    if (records.has(key)) return connection(records.get(key));
    const r = { key, scope: Object.freeze({ ...scope }), override: null, isolated };
    const acquireProfile = async (id, options) => {
      if (isolated && id !== undefined && id !== 'incognito') throw Object.assign(Error(), { code: 'profile_not_allowed' });
      const inUse = profiles?.inUse?.(id ?? profiles.list().defaultProfileId);
      const lease = profiles?.acquire(id ?? (isolated ? 'incognito' : undefined), options)
        ?? { id: 'temporary', partition: `pi-gui-runtime-${randomUUID()}`, release() {} };
      if (!inUse && lease.id !== 'incognito') publishProfiles();
      let sessionLease = sessions.get(lease.partition);
      if (!sessionLease) {
        sessionLease = { count: 0, ready: Promise.resolve().then(() => prepareSession(lease.partition)) };
        sessions.set(lease.partition, sessionLease);
      }
      function keep(profileLease) {
        sessionLease.count++;
        let released = false;
        return { ...profileLease, release() {
          if (released) return;
          released = true;
          profileLease.release();
          if (!profiles?.inUse?.(profileLease.id) && profileLease.id !== 'incognito') publishProfiles();
          if (--sessionLease.count === 0) {
            sessions.delete(profileLease.partition);
            void sessionLease.ready.then(dispose => dispose?.(), () => {});
          }
        }, fork() {
          if (released) throw Error('stale_runtime');
          const next = profiles?.acquire(profileLease.id, {reusePartition:profileLease.partition})
            ?? { id:profileLease.id,partition:profileLease.partition,release() {} };
          return keep(next);
        } };
      }
      const selected = keep(lease);
      try { await sessionLease.ready; }
      catch { selected.release(); throw Error('browser_unavailable'); }
      return selected;
    };
    r.tabs = createRuntimeBrowserTabs({ acquireProfile,
      onDrained: () => {
        if (r.retiring && r.bridgeStopped && records.get(r.key) === r) records.delete(r.key);
      },
      listProfiles: isolated ? () => ({defaultProfileId:'incognito',profiles:[{id:'incognito',name:'Incognito',temporary:true}]})
        : () => profiles?.list(),
      visible: () => focused === r.key,
      onAgentOpen: tabId => {
        if (!r.isolated) send('open', { scope: r.scope, tabId });
      },
      createController: options => createController({ origin, getWindow, ipcMain, runtime: true, boundary, ...options }),
      createAgent: options => createAgent({ origin, runtime: true, boundary, ...options }),
      authorize: (...args) => authorizeRuntime(r, ...args),
      onState: (state, tabs, notice) => {
        if (notice) return send('notice', { scope: r.scope, state: notice });
        if (!r.bridge) return;
        if (preview?.record === r && (!r.tabs.status().enabled || r.tabs.getTab(preview.tab.id) !== preview.tab)) releasePreview('stale_preview');
        send('state', { scope: r.scope, state });
        send('tabs', { scope: r.scope, state: tabs });
        publishAccess(r);
      },
    });
    r.bridge = createBridge({ agent: r.tabs, runtime: true, onAvailability: (_active, { starting, replacing, revoking } = {}) => {
      if ((replacing || revoking) && r.override === true) r.override = null;
      if (starting && !disposed && !r.retiring) syncAccess(r);
      publishAccess(r);
    } });
    try {
      await r.bridge.start();
      r.releaseEndpoint = boundary?.reserve(r.bridge.connection().url);
      if (disposed) throw Error('browser_unavailable');
      records.set(key, r);
      return connection(r);
    } catch {
      await r.bridge.stop().catch(() => {});
      await r.tabs.dispose();
      r.releaseEndpoint?.();
      warn('allocate', 'browser_unavailable');
      throw Error('browser_unavailable');
    }
  }
  const connection = r => ({ ok: true, connection: r.bridge.connection(), extensionPath });

  async function rebind(scope, generation) {
    const record = lookup(scope);
    const next = Object.freeze({ ...record.scope, runtimeGeneration: generation });
    const key = scopeKey(next);
    if (key === record.key) return { ok: true };
    if (records.has(key) || retired.has(key)) throw Error('stale_runtime');
    if (preview?.record === record) releasePreview('stale_runtime');
    await record.bridge.endSession();
    retired.add(record.key);
    records.delete(record.key);
    if (focused === record.key) {
      foreground.abort();
      foreground = new AbortController();
      focused = key;
      record.tabs.setOccluded(true);
    }
    record.key = key;
    record.scope = next;
    records.set(key, record);
    if (focused === key) send('focus', { scope: next });
    return { ok: true };
  }

  async function disposeScope(scope) {
    const key = scopeKey(scope);
    const r = records.get(key);
    if (!r) {
      if (retired.has(key)) return { ok: true };
      throw Error('stale_runtime');
    }
    if (!r.retiring) {
      r.retiring = true;
      retired.add(key);
      if (focused === key) focus(null);
    }
    if (!r.bridgeStopped) {
      await r.bridge.stop();
      r.bridgeStopped = true;
      r.releaseEndpoint?.();
    }
    await r.tabs.dispose();
    records.delete(key);
    return { ok: true };
  }
  function inLane(key, run) {
    const task = (lanes.get(key) || Promise.resolve()).then(run);
    const settled = task.catch(() => {});
    lanes.set(key, settled);
    void settled.then(() => { if (lanes.get(key) === settled) lanes.delete(key); });
    return task;
  }
  const reply = (res, status, data) => {
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    }
  };
  async function route(req, res) {
    if (req.method !== 'POST' || req.url !== '/action' || req.headers.origin
      || !equal(req.headers['x-pi-runtime-browser-token'], token)) return reply(res, 403, { ok:false, code:'unauthorized' });
    let body;
    try {
      let bytes = 0;
      const chunks = [];
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 16384) throw Error('invalid_request');
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks));
    } catch { return reply(res, 400, { ok:false, code:'invalid_request' }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(k => !['action','scope','requestId','isolated','generation'].includes(k))
      || !['allocate','focus','dispose','rebind'].includes(body.action)) return reply(res, 400, { ok:false, code:'invalid_request' });
    try {
      if (disposed) throw Error('browser_unavailable');
      if (body.action === 'focus') return reply(res, 200, focus(body.scope));
      scopeKey(body.scope);
      const result = await inLane(logicalSession(body.scope), () => {
        if (body.action === 'allocate') return allocate(body.scope, body.isolated === true);
        if (body.action === 'rebind') return rebind(body.scope, body.generation);
        return disposeScope(body.scope);
      });
      return reply(res, 200, result);
    } catch (err) {
      return reply(res, 409, { ok: false, code: ['invalid_scope','stale_runtime','browser_cleanup_failed'].includes(err.message) ? err.message : 'browser_unavailable' });
    }
  }

  async function browserAction(action, r, body) {
    const tabs = r.tabs;
    const current = tabs.getTab(body?.tabId);
    if (action === 'status') return { ok: true, ...project(r), ...tabs.snapshot(), access: accessState(r),
      opened: Boolean(current?.controller.getWebContents?.()), browserState: tabs.viewState() };
    if (action === 'access') return { ok: true, ...accessState(r) };
    if (action === 'enable' || action === 'set-access') {
      const level = action === 'enable' ? 'session' : body.level;
      if (body.enabled !== true && body.enabled !== false && (action === 'enable' || body.enabled !== null)) return { ok: false, code: 'invalid_request' };
      if (level === 'session') {
        if (body.enabled && !project(r).available) return { ok:false, code:'cdp_unavailable' };
        const identity = logicalSession(r.scope);
        if (body.enabled === false) sessionDenials.add(identity);
        else sessionDenials.delete(identity);
        r.override = body.enabled === true ? true : null;
        syncAccess(r);
        publishAccess(r);
        if (action === 'enable' && body.enabled === true && current?.control === 'user') tabs.setControl(current.id, 'idle');
      } else {
        const saved = saveAccess(level, r.scope.projectId, body.enabled);
        if (!saved.ok) return saved;
      }
      return { ok: true, ...project(r), access: accessState(r) };
    }
    if (action === 'recording-frame') {
      const frame = Number.isInteger(body.index) && current?.agent.recordingFrame?.(body.index);
      return frame ? { ok: true, tabId: current.id, mimeType: 'image/jpeg', ...frame } : { ok: false, code: 'frame_not_found' };
    }
    if (action === 'capture') {
      const wc = current?.controller.getWebContents?.();
      if (!wc || wc.isDestroyed?.()) return { ok: false, code: 'tab_not_found' };
      if (captures.has(wc)) return { ok:false, code:'busy' };
      const generation = current.controller.getDocumentGeneration?.();
      const signal = AbortSignal.any([foreground.signal, current.lifetime.signal]);
      let timer, abort;
      const work = Promise.resolve().then(() => wc.capturePage(undefined, {stayHidden:true,stayAwake:true}));
      captures.set(wc, work);
      const settled = () => { if (captures.get(wc) === work) captures.delete(wc); };
      void work.then(settled, settled);
      let image;
      try {
        image = await Promise.race([work, new Promise((_, reject) => {
          abort = () => reject(Error('cancelled'));
          signal.addEventListener('abort', abort, {once:true});
          if (signal.aborted) abort();
          timer = setTimeout(() => reject(Error('timeout')), captureTimeoutMs);
        })]);
      } catch (error) { return {ok:false, code:error.message === 'timeout' ? 'timeout' : 'cancelled'}; }
      finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
      if (signal.aborted || disposed || r.retiring || records.get(r.key) !== r || focused !== r.key
        || tabs.getTab(current.id) !== current || generation !== current.controller.getDocumentGeneration?.()) return { ok: false, code: 'stale_browser_generation' };
      const png = image.toPNG();
      if (!png.length || png.length > 4 * 1024 * 1024) return { ok: false, code: 'screenshot_too_large' };
      return { ok: true, tabId: current.id, mimeType: 'image/png', data: png.toString('base64') };
    }
    if (action === 'control') {
      if (body.control !== 'user' && body.control !== 'idle') return { ok: false, code: 'invalid_request' };
      return tabs.setControl(body.tabId, body.control);
    }
    if (action === 'create-tab') return tabs.create({ profileId: body.profileId, activate: body.activate !== false });
    if (action === 'select-tab') return tabs.select(body.tabId);
    if (action === 'close-tab') return tabs.close(body.tabId);
    if (action === 'open') return current ? current.controller.open() : tabs.create();
    if (action === 'navigate') return current ? tabs.navigate(current, body.url) : { ok: false, code: 'tab_not_found' };
    if (action === 'external') return current?.controller.openCurrentExternal() ?? { ok: false, code: 'tab_not_found' };
    if (action === 'command') {
      if (body.command === 'close') return current ? tabs.close(current.id) : { ok: true };
      if (!['back','forward','reload','stop'].includes(body.command)) return { ok: false, code: 'invalid_request' };
      const state = current && tabs.tabState(current);
      if (body.command === 'reload' && state?.error && state.url) return tabs.navigate(current, state.url);
      return current ? current.controller.command(body.command) : { ok: false, code: 'tab_not_found' };
    }
    if (action === 'bounds' || action === 'occluded') {
      if (!Number.isSafeInteger(body.presentationRevision) || body.presentationRevision <= 0) {
        return { ok: false, code: 'stale_presentation' };
      }
      return action === 'bounds'
        ? tabs.setBounds(body.rect, body.presentationRevision)
        : tabs.setOccluded(body.occluded === true, body.presentationRevision);
    }
    return { ok: true };
  }
  for (const action of ['subscribe-preview','unsubscribe-preview','ack-preview']) {
    ipcMain.handle(`pi-gui:runtime-browser-${action}`, async (event, body) => {
      if (!allowed(event, true)) return { ok:false, code:'desktop_required' };
      if (disposed) return { ok:false, code:'stale_runtime' };
      try {
        const r = lookup(body?.scope);
        if (focused !== r.key) return { ok:false, code:'not_focused' };
        if (action === 'subscribe-preview') {
          if (typeof body.tabId !== 'string' || !body.tabId.length) return { ok:false, code:'invalid_request' };
          return await subscribePreview(event, r, r.tabs.getTab(body.tabId));
        }
        if (!preview || preview.record !== r || typeof body.subscriptionId !== 'string' || body.subscriptionId !== preview.id) return { ok:false, code:'stale_preview' };
        if (action === 'ack-preview') return preview.tab.agent.ackPreview(preview.id, body.sequence);
        releasePreview();
        return { ok:true };
      } catch { return { ok:false, code:'stale_runtime' }; }
    });
  }
  const focusedOnly = new Set(['open','navigate','command','external','bounds','occluded','create-tab','select-tab','close-tab','control']);
  for (const action of ['status','enable','open','navigate','command','external','bounds','occluded','access','set-access','create-tab','select-tab','close-tab','control','capture','recording-frame']) {
    ipcMain.handle(`pi-gui:runtime-browser-${action}`, async (event, body) => {
      if (!allowed(event)) return { ok: false, code: 'desktop_required' };
      if (disposed) return { ok: false, code: 'stale_runtime' };
      try {
        if (body?.scope == null && (action === 'access' || action === 'set-access')) {
          const { projectId, level, enabled } = body || {};
          if (action === 'set-access') {
            const saved = saveAccess(level, projectId, enabled);
            if (!saved.ok) return saved;
          }
          return { ok: true, ...access?.read(projectId), session: null, effective: null };
        }
        const r = lookup(body?.scope);
        if (focusedOnly.has(action) && r.key !== focused) return { ok: false, code: 'not_focused' };
        return await browserAction(action, r, body);
      } catch {
        warn(action, 'ipc_failed');
        return { ok: false, code: 'stale_runtime' };
      }
    });
  }
  ipcMain.handle('pi-gui:runtime-browser-preferences', (event, patch) => {
    if (!allowed(event) || disposed) return { ok: false, code: 'desktop_required' };
    if (!access?.read().available) return { ok: false, code: 'settings_unavailable' };
    if (patch) {
      const result = access.savePreference(patch.key, patch.value);
      if (!result.ok) return result;
    }
    const preferences = { ok: true, ...access.preferences() };
    if (patch) send('preferences', preferences);
    return preferences;
  });
  const profileActions = new Set(['list','create','rename','selectDefault','clear','remove']);
  ipcMain.handle('pi-gui:runtime-browser-profile', async (event, body) => {
    if (!allowed(event) || disposed) return { ok: false, code: 'desktop_required' };
    if (!profiles || !profileActions.has(body?.action)) return { ok: false, code: 'invalid_request' };
    try {
      const { action, id, name, temporary } = body;
      const value = action === 'list' ? profileList() : action === 'create' ? profiles.create(name, { temporary })
        : action === 'rename' ? profiles.rename(id, name) : await profiles[action](id);
      if (action !== 'list') publishProfiles();
      return { ok: true, value };
    } catch (err) { return { ok: false, code: err.code || 'profile_unavailable' }; }
  });

  return {
    async start() {
      if (server) return;
      server = http.createServer((req, res) => { route(req, res).catch(() => reply(res, 500, { ok: false, code: 'browser_unavailable' })); });
      server.requestTimeout = 5000;
      server.headersTimeout = 5000;
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      url = `http://127.0.0.1:${server.address().port}`;
      releaseGateway = boundary?.reserve(url);
    },
    environment: () => ({ PI_GUI_RUNTIME_BROWSER_URL: url, PI_GUI_RUNTIME_BROWSER_TOKEN: token }),
    isLegacyVisible: () => focused === null && !disposed,
    async prepareUpdate() { await Promise.all([...records.values()].map(r => r.bridge.invalidate(true))); },
    stop() {
      if (stopPromise) return stopPromise;
      disposed = true;
      releasePreview('stale_runtime');
      foreground.abort();
      stopPromise = (async () => {
        await Promise.all(lanes.values());
        const results = await Promise.allSettled([...records.values()].map(r => disposeScope(r.scope)));
        if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); server = null; }
        releaseGateway?.();
        releaseGateway = null;
        url = '';
        if (results.some(r => r.status === 'rejected')) throw Error('browser_cleanup_failed');
      })().catch(error => { stopPromise = null; throw error; });
      return stopPromise;
    },
    syncBounds() { records.get(focused)?.tabs.syncBounds(); },
    partitions: () => [...sessions.keys()],
    statuses: () => [...records.values()].map(r => r.tabs.status()),
    records,
  };
}

module.exports = { createRuntimeBrowserHost, scopeKey };
