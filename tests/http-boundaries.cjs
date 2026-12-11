const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');

async function child() {
  const root = process.argv[3];
  const [{ createRouter }, { createSessions }, { createAuth }, utils,
    { createFiles }, { createTerminal }, { createWorktrees }, { createLogService }, { createUploads }] = await Promise.all([
    import('../server/router.js'), import('../server/sessions.js'), import('../server/auth.js'), import('../server/http-utils.js'),
    import('../server/files.js'), import('../server/terminal.js'), import('../server/worktrees.js'), import('../server/logging.js'), import('../server/uploads.js'),
  ]);
  const sessions = createSessions({ runtime: { getCurrentCwd: () => root },
    env: { HOME: root, PI_CODING_AGENT_DIR: path.join(root, 'agent') }, dataDir: path.join(root, 'data') });
  const files = createFiles({grants:{}}), terminal = createTerminal({spawnPty() { throw Error('must not launch'); }});
  const worktrees = createWorktrees({dataDir:path.join(root,'worktrees-data'),getProjects:() => []});
  const logging = createLogService({dir:path.join(root,'logs')});
  const uploads = createUploads({dataDir:root});
  let route;
  const server = http.createServer(utils.createHttpListener((req, res) => route(req, res)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  route = createRouter({
    auth: createAuth({ token: 'fixture-http-token', port, appId: 'pi-gui', protocol: 1, version: 'fixture' }),
    sessions,
    files, terminal, worktrees, logging, uploads, currentUploadConversation:() => false,
    rpc: { getState: () => ({ ok: true }), send: async () => {}, restart() {} },
    sse: { subscribe(req, res) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end('data: {}\n\n'); } },
    diagnostics: { async handle(req, res, url) {
      const fault = url.searchParams.get('fault');
      if (fault === 'sync') throw Error('PRIVATE_SENTINEL C:/internal');
      await Promise.resolve();
      if (fault === 'async') throw Error('PRIVATE_SENTINEL C:/internal');
      if (fault === 'started') { res.writeHead(200); res.write('started'); throw Error('PRIVATE_SENTINEL'); }
      if (fault === 'ended') { utils.json(res, 200, { ok: true }); throw Error('PRIVATE_SENTINEL'); }
      if (fault === 'body') return utils.json(res, 200, await utils.readJsonObject(req, 64));
      if (fault === 'raw') return utils.json(res, 200, { bytes: (await utils.readRawBody(req, 64)).length });
      return utils.json(res, 200, { ok: true });
    } },
    updateCheck: { handle() { throw Error('PRIVATE_SENTINEL'); } },
  });
  process.on('message', message => {
    if (message === 'stop') {
      worktrees.dispose(); logging.dispose();
      server.closeAllConnections(); server.close(() => process.disconnect());
    }
  });
  process.send({ port });
}

function request(port, target, { body, headers = {}, method = body === undefined ? 'GET' : 'POST' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method, agent: false,
      headers: { Authorization: 'Bearer fixture-http-token', ...headers } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.once('error', reject);
      res.once('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString(), headers: res.headers }));
    });
    req.once('error', reject);
    req.setTimeout(5000, () => req.destroy(Error('request timeout')));
    req.end(body);
  });
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-http-boundaries-'));
  const worker = fork(__filename, ['--child', root], { windowsHide: true,
    execArgv: ['--unhandled-rejections=strict'], env: { ...process.env, PI_GUI_MAX_COMMAND_BYTES: '1024' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '', checks = 0;
  worker.stdout.on('data', chunk => { output += chunk; });
  worker.stderr.on('data', chunk => { output += chunk; });
  const exit = once(worker, 'exit');
  const check = (actual, expected) => { assert.equal(actual, expected); checks++; };
  try {
    const ready = await Promise.race([once(worker, 'message'), exit.then(() => { throw Error('fixture exited ' + output); })]);
    const port = ready[0].port;
    async function healthy() { check((await request(port, '/api/health')).status, 200); check(worker.exitCode, null); }
    for (const host of ['[', 'bad:port', 'user@localhost', 'localhost/path']) {
      const result = await request(port, '/api/status', { headers: { Host: host } });
      check(result.status, 400); check(result.text.includes(host), false); await healthy();
    }
    for (const target of ['/bad%zz', '/bad%ff', 'http://[/api/status']) {
      check((await request(port, target)).status, 400); await healthy();
    }
    for (const endpoint of ['switch', 'delete', 'archive', 'name']) {
      for (const body of ['null', '[]', '1', 'true', '"text"', '{']) {
        check((await request(port, '/api/sessions/' + endpoint, { body })).status, 400); await healthy();
      }
    }
    for (const body of ['null', '[]', '1', 'true', '"text"']) {
      check((await request(port, '/api/command', { body })).status, 400); await healthy();
    }
    check((await request(port, '/api/command', { body: '{"type":"get_state"}' })).status, 200);
    check((await request(port, '/api/diagnostics?fault=body', { body: '{}' })).text, '{}');
    check((await request(port, '/api/diagnostics?fault=body', { body: '' })).text, '{}');
    check((await request(port, '/api/diagnostics?fault=raw', { body: Buffer.from([0, 1, 255]) })).status, 200);
    for (const target of ['/api/command', '/api/sessions/name', '/api/sessions/project-delete', '/api/diagnostics?fault=body']) {
      check((await request(port, target, { body: ' '.repeat(target.includes('sessions') ? 2 * 1024 * 1024 + 1 : 2049) })).status, 413);
      await healthy();
    }
    for (const target of ['/api/files/open-target', '/api/files/grants/revoke', '/api/terminal', '/api/worktrees',
      '/api/logs/settings', '/api/logs/clear', '/api/logs/export/preview', '/api/logs/export', '/api/logs/events', '/api/upload/rehydrate']) {
      check((await request(port, target, {body:' '.repeat(1024 * 1024 + 1)})).status,413);
      await healthy();
    }
    for (const target of ['/api/files/open-target','/api/terminal','/api/worktrees','/api/logs/export/preview','/api/upload/rehydrate']) {
      for (const body of ['null','[]','1','true','"text"']) {
        check((await request(port,target,{body})).status,400);
        await healthy();
      }
    }
    for (const target of ['/api/update', '/api/diagnostics?fault=sync', '/api/diagnostics?fault=async']) {
      const result = await request(port, target);
      check(result.status, 500); check(JSON.parse(result.text).code, 'internal_error');
      check(result.text.includes('PRIVATE_SENTINEL'), false); await healthy();
    }
    await assert.rejects(request(port, '/api/diagnostics?fault=started')); checks++; await healthy();
    check((await request(port, '/api/diagnostics?fault=ended')).status, 200); await healthy();
    check((await request(port, '/')).status, 200);
    check((await request(port, '/api/events')).headers['content-type'], 'text/event-stream');
    check((await request(port, '/api/status', { headers: { Authorization: '' } })).status, 401);
    check((await request(port, '/api/status', { headers: { Origin: 'https://other.invalid' } })).status, 403);
    check(output.includes('PRIVATE_SENTINEL'), false);
    console.log(`HTTP boundaries: ${checks}/${checks}`);
  } finally {
    if (worker.connected) worker.send('stop');
    const timer = setTimeout(() => worker.kill(), 3000);
    await exit;
    clearTimeout(timer);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

(process.argv[2] === '--child' ? child() : main()).catch(error => { console.error(error); process.exitCode = 1; });
