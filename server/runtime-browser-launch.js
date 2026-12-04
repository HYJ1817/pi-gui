import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createGuiBrowserLaunch } from './gui-browser-launch.js';

export function createRuntimeBrowserGateway({ env = process.env } = {}) {
  const url = env.PI_GUI_RUNTIME_BROWSER_URL, token = env.PI_GUI_RUNTIME_BROWSER_TOKEN;
  const liveScopes = new Map();
  const keyOf = scope => JSON.stringify(Object.entries(scope).filter(([name]) => name !== 'sessionId').sort());
  function action(action, scope, details = {}) {
    if (!url || !token) return Promise.resolve({ ok: true, unavailable: true });
    return send(action, scope, details);
  }
  function send(action, scope, details) {
    return new Promise((resolve, reject) => {
      const target = new URL(url);
      if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1') return reject(Error('browser_unavailable'));
      const req = http.request(new URL('/action', target), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pi-Runtime-Browser-Token': token } }, res => {
        let raw = ''; res.on('data', chunk => { raw += chunk; if (raw.length > 16384) req.destroy(); });
        res.on('end', () => { try { const result = JSON.parse(raw); if (!result.ok) return reject(Error('browser_unavailable')); resolve(result); } catch { reject(Error('browser_unavailable')); } });
      });
      req.on('error', () => reject(Error('browser_unavailable'))); req.setTimeout(5000, () => req.destroy());
      req.end(JSON.stringify({ action, scope, requestId: randomUUID(), ...details }));
    });
  }
  return { async focus(scope) {
    const pending = scope && liveScopes.get(keyOf(scope));
    if (pending) {
      try { await pending; } catch { return action('focus', null); }
    }
    return action('focus', pending ? scope : null);
  },
    async allocate(launch, owner, { isolated = false } = {}) {
      if (!url || !token) return null;
      // repoId is a backend registry dimension, not a Browser scope dimension.
      const { repoId, ...allocated } = owner;
      let scope = allocated;
      const result = await action('allocate', scope, isolated ? { isolated } : {});
      const adapter = createGuiBrowserLaunch({ launch, runtime: true, env: { PI_GUI_BROWSER_BRIDGE_URL: result.connection.url,
        PI_GUI_BROWSER_BRIDGE_TOKEN: result.connection.token, PI_GUI_BROWSER_EXTENSION: result.extensionPath } });
      let binding = Promise.resolve();
      liveScopes.set(keyOf(scope), binding);
      return {
        ...adapter,
        extensionPath: adapter.available() ? result.extensionPath : null,
        async prepare(currentOwner) {
          const generation = currentOwner?.runtimeGeneration;
          if (generation) {
            const next = { ...allocated, runtimeGeneration: generation };
            binding = binding.catch(() => {}).then(async () => {
              const old = scope;
              if (generation === old.runtimeGeneration) return;
              await action('rebind', old, { generation });
              liveScopes.delete(keyOf(old));
              scope = next;
            }).catch(error => {
              liveScopes.delete(keyOf(next));
              throw error;
            });
            liveScopes.set(keyOf(next), binding);
          }
          const preparing = binding;
          try { await preparing; } catch { return null; }
          if (binding !== preparing) return null;
          return adapter.prepare();
        },
        async dispose() {
          await binding.catch(() => {});
          const disposed = await action('dispose', scope);
          liveScopes.delete(keyOf(scope));
          return disposed;
        },
      };
    },
  };
}
