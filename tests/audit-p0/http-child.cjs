'use strict';
// Crash target only. The probe parent and its independent listener survive.
const http = require('node:http');
const { fixture } = require('./support.cjs');
let server = null;

(async () => {
  const id = process.argv[2];
  if (!['F-06', 'F-07'].includes(id)) throw Error('invalid finding');
  const temp = fixture('http-target');
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PI_CODING_AGENT_DIR', 'PI_GUI_DATA']) {
    process.env[name] = temp.mkdir(name.toLowerCase());
  }
  const [{ createRouter }, { createSessions }, { createAuth }] = await Promise.all([
    import('../../server/router.js'), import('../../server/sessions.js'), import('../../server/auth.js'),
  ]);
  const token = require('node:crypto').randomBytes(32).toString('hex');
  const cwd = temp.mkdir('project');
  const runtime = { getCurrentCwd: () => cwd };
  const sessions = createSessions({ runtime, env: process.env, homeDir: process.env.HOME, dataDir: process.env.PI_GUI_DATA });
  let route;
  server = http.createServer((req, res) => route(req, res));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  route = createRouter({ auth: createAuth({ token, port, appId: 'audit-fixture', protocol: 1, version: 'fixture' }), sessions });
  // A monitor observes fatal exceptions without replacing Node's exit behavior.
  process.on('uncaughtExceptionMonitor', error => {
    const stack = String(error?.stack || '');
    process.send?.({ type: 'fatal-observation', invalidUrl: error?.code === 'ERR_INVALID_URL',
      typeError: error instanceof TypeError, routerFrame: /[\\/]server[\\/]router\.js:\d+/.test(stack),
      sessionsFrame: /[\\/]server[\\/]sessions\.js:\d+/.test(stack) });
  });
  process.send({ type: 'ready', port, token });
  process.on('message', message => {
    if (message?.type === 'stop') { server.closeAllConnections(); server.close(() => process.disconnect()); }
  });
})().catch(() => {
  process.exitCode = 2;
  const disconnect = () => { if (process.connected) process.disconnect(); };
  if (server) { server.closeAllConnections(); server.close(disconnect); }
  else disconnect();
});
