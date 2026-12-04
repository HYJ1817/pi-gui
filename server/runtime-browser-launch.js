import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createGuiBrowserLaunch } from './gui-browser-launch.js';

export function createRuntimeBrowserGateway({ env = process.env } = {}) {
  const url = env.PI_GUI_RUNTIME_BROWSER_URL, token = env.PI_GUI_RUNTIME_BROWSER_TOKEN;
  const liveScopes = new Set();
  const keyOf = scope => JSON.stringify(Object.entries(scope).filter(([name]) => name !== 'sessionId').sort());
  function action(action, scope, isolated = false) {
    if (!url || !token) return Promise.resolve({ ok: true, unavailable: true });
    return send(action, scope, isolated);
  }
  function send(action, scope, isolated) {
    return new Promise((resolve, reject) => {
      const target = new URL(url);
      if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1') return reject(Error('browser_unavailable'));
      const req = http.request(new URL('/action', target), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pi-Runtime-Browser-Token': token } }, res => {
        let raw = ''; res.on('data', chunk => { raw += chunk; if (raw.length > 16384) req.destroy(); });
        res.on('end', () => { try { const result = JSON.parse(raw); if (!result.ok) return reject(Error('browser_unavailable')); resolve(result); } catch { reject(Error('browser_unavailable')); } });
      });
      req.on('error', () => reject(Error('browser_unavailable'))); req.setTimeout(5000, () => req.destroy());
      req.end(JSON.stringify({ action, scope, requestId: randomUUID(), ...(isolated ? { isolated } : {}) }));
    });
  }
  return { focus: scope => action('focus', scope && liveScopes.has(keyOf(scope)) ? scope : null),
    async allocate(launch, owner, { isolated = false } = {}) {
      if (!url || !token) return null;
      // repoId is a backend registry dimension, not a Browser scope dimension.
      const { repoId, ...scope } = owner;
      const result = await action('allocate', scope, isolated);
      const adapter = createGuiBrowserLaunch({ launch, runtime: true, env: { PI_GUI_BROWSER_BRIDGE_URL: result.connection.url,
        PI_GUI_BROWSER_BRIDGE_TOKEN: result.connection.token, PI_GUI_BROWSER_EXTENSION: result.extensionPath } });
      const key = keyOf(scope);
      liveScopes.add(key);
      return { ...adapter, extensionPath: adapter.available() ? result.extensionPath : null, async dispose() {
        const disposed = await action('dispose', scope);
        liveScopes.delete(key);
        return disposed;
      } };
    },
  };
}
