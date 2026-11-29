/* Browser-only host. Production public/ESM/CSS is served unchanged by the
 * existing offline visual harness. Auth/management/providers enter the actual
 * production router/controller/worker/store in provider-auth-rebuild-world.
 * Remaining app APIs are explicitly simulated. No real OAuth/Pi/model/desktop.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { createWorld, until, ROOT } = require('./provider-auth-rebuild-world.cjs');

function childEnvironment(world) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT)$/iu.test(key)) env[key] = value;
  }
  // Windows known-folder resolution must agree with the isolated USERPROFILE.
  // Arbitrary sibling AppData roots make Chrome fail default-profile detection
  // before CDP starts, despite an explicit fresh --user-data-dir.
  for (const name of ['home', 'home/AppData/Roaming', 'home/AppData/Local', 'tmp', 'uploads', 'profile']) {
    fs.mkdirSync(path.join(world, name), { recursive: true });
  }
  return { ...env, HOME: path.join(world, 'home'), USERPROFILE: path.join(world, 'home'),
    APPDATA: path.join(world, 'home/AppData/Roaming'), LOCALAPPDATA: path.join(world, 'home/AppData/Local'),
    TEMP: path.join(world, 'tmp'), TMP: path.join(world, 'tmp'), TMPDIR: path.join(world, 'tmp'),
    HARNESS_PORT: '0', VISUAL_UPLOAD_DIR: path.join(world, 'uploads'), VISUAL_PUBLIC_ROOT: path.join(ROOT, 'public') };
}

async function createBrowserWorld(options = {}) {
  let upstream = null, child = null, exited = false, spawnCode = null;
  const simulated = new Set(), blockedDiscovery = [];
  const proxyRequests = new Set();
  function handleOther(req, res) {
    const pathname = new URL(req.url, 'http://fixture').pathname;
    if (pathname === '/api/providers/models') {
      blockedDiscovery.push({ method: req.method, route: pathname });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end('{"ok":false,"code":"unsupported","error":"Offline fixture: legacy remote discovery is disabled"}');
      return;
    }
    if (!upstream) { res.writeHead(503); res.end('offline visual host not ready'); return; }
    if (pathname.startsWith('/api/')) simulated.add(pathname);
    const proxy = http.request({ host: '127.0.0.1', port: upstream.port, path: req.url, method: req.method,
      headers: { ...req.headers, host: upstream.host } }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
      reply.once('end', () => proxyRequests.delete(proxy));
    });
    proxyRequests.add(proxy);
    proxy.once('error', () => {
      proxyRequests.delete(proxy);
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
      if (!res.writableEnded) res.end('{"ok":false,"code":"offline_boot_proxy_failed"}');
    });
    res.once('close', () => { proxyRequests.delete(proxy); proxy.destroy(); });
    req.pipe(proxy);
  }
  // Tokenless is deliberate fixture configuration, not an authentication bypass
  // in product code. Real token/Host/Origin behavior is proved in integration.
  const auth = await createWorld({ ...options, token: null, keepWorld: true, handleOther });
  const env = childEnvironment(auth.world);
  async function close() {
    auth.controller.dispose();
    for (const proxy of proxyRequests) proxy.destroy();
    proxyRequests.clear();
    await auth.close({ preserve: true });
    if (child && !exited) {
      child.kill();
      await until(() => exited, 'owned visual-host process exit', 10_000);
    }
  }
  try {
    child = spawn(process.execPath, [path.join(ROOT, 'tests/visual-harness.cjs')], {
      cwd: ROOT, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let line = '';
    child.stdout.on('data', chunk => {
      line = (line + chunk.toString('utf8')).slice(-2048);
      const match = /http:\/\/127\.0\.0\.1:(\d+)\//u.exec(line);
      if (match) upstream = new URL(match[0]);
    });
    // Never copy potentially response-controlled stderr/stdout into evidence.
    child.stderr.resume();
    child.once('error', error => { spawnCode = error.code || 'spawn_failed'; exited = true; });
    child.once('exit', () => { exited = true; });
    await until(() => {
      if (spawnCode || exited) throw Object.assign(Error('offline visual host unavailable'), { code: spawnCode || 'visual_host_exited' });
      return upstream !== null;
    }, 'offline visual host loopback URL', 15_000);
    return { ...auth, close, env, profile: path.join(auth.world, 'profile'),
      simulatedRoutes: () => [...simulated].sort(), blockedDiscovery,
      boundary: 'production auth/management/provider APIs + TEMP public SDK; simulated unrelated boot APIs; unchanged production frontend/CSS',
    };
  } catch (error) { await close(); throw error; }
}
module.exports = { createBrowserWorld, childEnvironment };
