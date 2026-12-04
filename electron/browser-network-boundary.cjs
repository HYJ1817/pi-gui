'use strict';

// Block application ports at the network boundary, including DNS aliases,
// subresources, redirects and WebSockets. These are private service ports.
function createBrowserNetworkBoundary(origin) {
  const installed = new WeakSet();
  const ports = new Map();
  function portOf(raw) {
    try {
      const url = new URL(raw);
      if (['http:', 'ws:'].includes(url.protocol)) return url.port || '80';
      if (['https:', 'wss:'].includes(url.protocol)) return url.port || '443';
    } catch {}
    return null;
  }
  function reserve(url) {
    const port = portOf(url);
    if (!port) throw Error('invalid_browser_service_endpoint');
    ports.set(port, (ports.get(port) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = ports.get(port);
      if (count > 1) ports.set(port, count - 1);
      else ports.delete(port);
    };
  }
  if (origin) reserve(origin);
  const blocked = url => ports.has(portOf(url));
  return { reserve, blocked, install(session) {
    if (installed.has(session)) return;
    session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: blocked(details.url) }));
    installed.add(session);
  } };
}

module.exports = { createBrowserNetworkBoundary };
