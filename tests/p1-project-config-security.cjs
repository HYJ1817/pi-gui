const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

(async () => {
  if (process.platform !== 'win32') {
    console.log('p1-project-config-security: Windows filesystem required; no Windows qualification on this platform');
    return;
  }
  const secure = await import('../lib/secure-files.js');
  const { createProjectConfig, configPath, projectDir, instructionsPath, normalizeConfig, LIMITS } = await import('../server/project-config.js');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-p1-project-config-'));
  let passed = 0, failed = 0;
  const check = (name, fn) => {
    try { fn(); passed++; console.log(`ok ${name}`); }
    catch (error) { failed++; console.error(`not ok ${name}: ${error.stack || error}`); }
  };
  const checkAsync = async (name, fn) => {
    try { await fn(); passed++; console.log(`ok ${name}`); }
    catch (error) { failed++; console.error(`not ok ${name}: ${error.stack || error}`); }
  };
  const mk = cwd => createProjectConfig({ runtime: { getCurrentCwd: () => cwd }, env: {} });
  const config = instructions => ({ instructions, thinking: null, model: null, ignore: [], commands: [], fallback: { enabled: false, chain: [] } });
  const bytesAndIdentity = file => ({ bytes: fs.readFileSync(file), identity: secure.captureSync(path.dirname(file), path.basename(file)).target.identity });
  const unchanged = (before, file) => {
    const after = bytesAndIdentity(file);
    assert.deepEqual(after.bytes, before.bytes);
    assert.equal(after.identity, before.identity);
  };
  const readRevision = async handle => {
    let revision;
    await handle({ method: 'GET', headers: {} }, { writeHead() {}, end(body) { revision = JSON.parse(body).revision; } });
    return revision;
  };
  const scopedPut = async (cwd, payload) => {
    const store = createProjectConfig({ runtime: { getCurrentCwd: () => cwd }, env: {},
      withScopedProject: async (_req, action) => action({ cwd, scope: { conversationId: 'fixture' } }) });
    const req = { method: 'PUT', headers: {}, on(event, fn) { this.listeners ||= {}; this.listeners[event] = fn; } };
    const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
    payload = { expectedRevision: await readRevision(store.handleScoped), ...payload };
    const pending = store.handleScoped(req, res);
    req.listeners.data(Buffer.from(JSON.stringify(payload))); req.listeners.end(); await pending;
    return res;
  };
  const classicPut = async (cwd, payload) => {
    const req = { method: 'PUT', headers: {}, on(event, fn) { this.listeners ||= {}; this.listeners[event] = fn; } };
    const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
    const store = mk(cwd);
    payload = { expectedRevision: await readRevision(store.handle), ...payload };
    const pending = store.handle(req, res);
    req.listeners.data(Buffer.from(JSON.stringify(payload))); req.listeners.end(); await pending;
    return res;
  };
  try {
    for (const [name, save] of [['Classic', classicPut], ['Runtime', scopedPut]]) {
      await checkAsync(name + ' preserves an external edit at the final config write and reports a form conflict', async () => {
        const { Socket } = require('node:net');
        const cwd = path.join(temp, 'last-write-' + name);
        fs.mkdirSync(projectDir(cwd), { recursive: true });
        const file = configPath(cwd), generated = instructionsPath(cwd);
        fs.writeFileSync(file, JSON.stringify(config('A'))); fs.writeFileSync(generated, 'before');
        const external = JSON.stringify(config('B'));
        const original = Socket.prototype.write;
        let updates = 0;
        Socket.prototype.write = function (chunk, ...args) {
          let request;
          try { request = JSON.parse(String(chunk)).request; } catch {}
          if (request?.op === 'write' && request.path === '.pi-gui/config.json') {
            fs.writeFileSync(file, external); updates++;
          }
          return original.call(this, chunk, ...args);
        };
        try {
          const r = await save(cwd, { thinking: 'high' });
          assert.equal(updates, 1); assert.equal(fs.readFileSync(file, 'utf8'), external);
          assert.equal(fs.readFileSync(generated, 'utf8'), 'before');
          assert.equal(r.status, 409); assert.equal(r.body.code, 'project_config_changed');
        } finally { Socket.prototype.write = original; }
      });
    }
    for (const transition of ['A-B', 'A-B-A', 'same-cwd-session', 'same-cwd-bridge', 'body-await']) {
      await checkAsync(`Classic async save rejects ${transition} ownership changes without writing or restarting`, async () => {
        const { Socket } = require('node:net');
        const { createRouter } = await import('../server/router.js');
        const project = path.join(temp, `classic-owner-${transition}`), other = project + '-other';
        fs.mkdirSync(project);fs.mkdirSync(other);fs.mkdirSync(projectDir(project));
        const file = configPath(project);fs.writeFileSync(file, JSON.stringify({ version: 1, thinking: 'low' }));
        const before = bytesAndIdentity(file);
        let cwd = project, generation = 1, session = 1, bridgeRun = 1, changed = false, restarts = 0;
        const runtime = { getCurrentCwd: () => cwd, getWorkspaceGeneration: () => generation };
        const owner = () => ({ workspaceEpoch: generation, sessionId: session, bridgeRun });
        const admitted = owner(), store = createProjectConfig({ runtime, env: {}, getClassicScope: owner, restartPi: () => { restarts++; } });
        const expectedRevision = await readRevision(store.handle);
        const router = createRouter({ auth: { denyRequest: () => null }, projectConfig: store, requireLegacyScope: () => true, legacyScope: owner });
        const change = () => {
          changed = true;
          if (transition === 'A-B') { cwd = other;generation++; }
          else if (transition === 'A-B-A' || transition === 'body-await') { cwd = other;generation++;cwd = project;generation++; }
          else if (transition === 'same-cwd-session') session++;
          else bridgeRun++;
        };
        const original = Socket.prototype.write;
        Socket.prototype.write = function(chunk, ...args) {
          if (!changed && transition !== 'body-await') {
            try { const frame = JSON.parse(String(chunk));if (frame.request?.op === 'read' && frame.request.path === '.pi-gui/config.json') change(); } catch {}
          }
          return original.call(this, chunk, ...args);
        };
        try {
          const req = { method: 'PUT', url: '/api/project-config', headers: { host: '127.0.0.1', 'x-pi-gui-owner': JSON.stringify(admitted) },
            on(event, listener) { this.listeners ||= {};this.listeners[event] = listener; } };
          const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
          const pending = router(req, res);
          if (transition === 'body-await') change();
          req.listeners.data(Buffer.from(JSON.stringify({ __expectedCwd: project, expectedRevision, thinking: 'high' })));req.listeners.end();
          await pending;
          assert.equal(changed, true);assert.equal(res.status, 409);assert.equal(res.body.ok, false);assert.equal(restarts, 0);
          unchanged(before, file);
        } finally { Socket.prototype.write = original; }
      });
    }
    {
      const project = path.join(temp, 'missing-config-parent'); fs.mkdirSync(project);
      const pc = mk(project), authorized = pc.readAuthorized();
      fs.mkdirSync(projectDir(project)); const file = configPath(project); fs.writeFileSync(file, 'new unauthorized sentinel');
      const before = bytesAndIdentity(file);
      check('missing .pi-gui authorization cannot overwrite a later config object', () => {
        assert.throws(() => pc.write(config('MUST-NOT-OVERWRITE'), authorized.auth)); unchanged(before, file);
      });
    }
    {
      const project = path.join(temp, 'missing-config-file'); fs.mkdirSync(project); fs.mkdirSync(projectDir(project));
      const pc = mk(project), authorized = pc.readAuthorized(), file = configPath(project);
      fs.writeFileSync(file, 'new unauthorized sentinel'); const before = bytesAndIdentity(file);
      check('missing config authorization cannot overwrite a later same-name object', () => {
        assert.throws(() => pc.write(config('MUST-NOT-OVERWRITE'), authorized.auth)); unchanged(before, file);
      });
    }
    await checkAsync('async missing parent authorization stays create-only after a later config appears', async () => {
      const project = path.join(temp, 'async-missing-parent'); fs.mkdirSync(project);
      const pc = mk(project), authorized = await pc.readAuthorizedAsync();
      assert.equal(authorized.auth.witness.target.type, 'missing');
      fs.mkdirSync(projectDir(project)); const file = configPath(project);
      fs.writeFileSync(file, 'async unauthorized sentinel'); const before = bytesAndIdentity(file);
      await assert.rejects(pc.writeAsync(config('ATTACK'), authorized.auth), error => /^secure_files_/.test(error.code));
      unchanged(before, file);
    });
    await checkAsync('async final writer refuses a same-name file created at dispatch', async () => {
      const project = path.join(temp, 'async-late-file'); fs.mkdirSync(project); fs.mkdirSync(projectDir(project));
      const pc = mk(project), authorized = await pc.readAuthorizedAsync(), file = configPath(project);
      let dispatched = 0;
      await assert.rejects(pc.writeAsync(config('ATTACK'), authorized.auth, { beforeDispatch() {
        if (++dispatched === 2) fs.writeFileSync(file, 'late writer sentinel');
      } }), error => /^secure_files_/.test(error.code));
      assert.equal(dispatched, 2); assert.equal(fs.readFileSync(file, 'utf8'), 'late writer sentinel');
    });
    await checkAsync('async root replacement remains outside the original config authorization', async () => {
      const project = path.join(temp, 'async-root-swap'); fs.mkdirSync(project); const pc = mk(project);
      await pc.writeAsync(config('ORIGINAL')); const authorized = await pc.readAuthorizedAsync();
      fs.renameSync(project, project + '-original'); fs.mkdirSync(project); fs.mkdirSync(projectDir(project));
      const file = configPath(project); fs.writeFileSync(file, 'replacement root sentinel'); const before = bytesAndIdentity(file);
      await assert.rejects(pc.writeAsync(config('ATTACK'), authorized.auth), error => /^secure_files_/.test(error.code));
      unchanged(before, file);
    });
    await checkAsync('async writer rechecks revoked owner at dispatch without publishing config or parents', async () => {
      const project = path.join(temp, 'async-owner-revoked'); fs.mkdirSync(project); const pc = mk(project);
      const authorized = await pc.readAuthorizedAsync(); let checks = 0;
      await assert.rejects(pc.writeAsync(config('ATTACK'), authorized.auth, { beforeDispatch() {
        checks++; throw Object.assign(Error('stale_runtime'), { code: 'stale_runtime' });
      } }), { code: 'stale_runtime' });
      assert.equal(checks, 1); assert.equal(fs.existsSync(projectDir(project)), false);
    });
    {
      const project = path.join(temp, 'large-legal-config'); fs.mkdirSync(project); fs.mkdirSync(projectDir(project));
      const wide = '\u4e2d', escaped = '\u0001';
      const { config: legal, warnings } = normalizeConfig({ instructions: wide.repeat(LIMITS.instructions), thinking: 'high',
        ignore: Array.from({ length: LIMITS.ignore }, (_, i) => String(i) + wide.repeat(LIMITS.ignoreItem - String(i).length)),
        commands: Array.from({ length: LIMITS.commands }, (_, i) => ({ name: String(i) + wide.repeat(LIMITS.commandName - String(i).length), command: wide.repeat(LIMITS.commandText) })),
        fallback: { enabled: true, chain: Array.from({ length: 20 }, (_, i) => ({ provider: String(i) + wide.repeat(297), id: wide.repeat(300) })) } });
      const file = configPath(project); fs.writeFileSync(file, JSON.stringify(legal, null, 2) + '\n');
      check('full supported CJK config is read without silent truncation', () => {
        assert.deepEqual(warnings, []); assert.ok(fs.statSync(file).size > 294912);
        const read = mk(project).read(); assert.deepEqual(read.warnings, []); assert.deepEqual(read.config, legal);
      });
      await checkAsync('Runtime partial save preserves every large legal config field', async () => {
        const response = await scopedPut(project, { thinking: 'low' });
        assert.equal(response.status, 200); assert.equal(response.body.ok, true); assert.deepEqual(response.body.warnings, []);
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...legal, thinking: 'low' });
      });
      await checkAsync('Classic partial save preserves every large legal config field', async () => {
        const response = await classicPut(project, { thinking: 'medium' });
        assert.equal(response.status, 200); assert.equal(response.body.ok, true);
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...legal, thinking: 'medium' });
      });
      const escapedConfig = normalizeConfig({ ...legal, instructions: escaped.repeat(LIMITS.instructions),
        ignore: legal.ignore.map((_, i) => String(i) + escaped.repeat(LIMITS.ignoreItem - String(i).length)),
        commands: legal.commands.map((_, i) => ({ name: String(i) + escaped.repeat(LIMITS.commandName - String(i).length), command: escaped.repeat(LIMITS.commandText) })) }).config;
      fs.writeFileSync(file, JSON.stringify(escapedConfig, null, 2) + '\n');
      check('maximum JSON escaping within supported fields remains readable', () => {
        assert.ok(fs.statSync(file).size > 700000); const read = mk(project).read();
        assert.deepEqual(read.warnings, []); assert.deepEqual(read.config, escapedConfig);
      });
    }
    {
      const project = path.join(temp, 'over-budget-config'); fs.mkdirSync(project); fs.mkdirSync(projectDir(project));
      const file = configPath(project); fs.writeFileSync(file, JSON.stringify({ instructions: 'KEEP', padding: 'x'.repeat(2 * 1024 * 1024) }));
      const before = bytesAndIdentity(file);
      check('over-budget config is an explicit read failure rather than a parsed prefix', () => {
        const detail = mk(project).readAuthorized(); assert.equal(detail.securityFailure, true); assert.ok(detail.public.warnings.length > 0);
      });
      await checkAsync('Runtime partial save refuses an incomplete config read and preserves original object', async () => {
        const response = await scopedPut(project, { thinking: 'low' });
        assert.equal(response.status, 500); assert.equal(response.body.ok, false); unchanged(before, file);
      });
      await checkAsync('Classic partial save refuses an incomplete config read and preserves original object', async () => {
        const response = await classicPut(project, { thinking: 'low' });
        assert.equal(response.status, 500); assert.equal(response.body.ok, false); unchanged(before, file);
      });
    }
    {
      const project = path.join(temp, 'junction-project'), outside = path.join(temp, 'junction-outside');
      fs.mkdirSync(project); fs.mkdirSync(outside);
      const sentinel = path.join(outside, 'config.json'); fs.writeFileSync(sentinel, '{"instructions":"OUTSIDE"}');
      const before = bytesAndIdentity(sentinel);
      fs.symlinkSync(outside, projectDir(project), 'junction');
      const pc = mk(project);
      const read = pc.read();
      check('Classic read rejects .pi-gui junction without reading outside config', () => {
        assert.equal(read.exists, false); assert.ok(read.warnings.length > 0); unchanged(before, sentinel);
      });
      check('Classic write rejects .pi-gui junction and preserves outside sentinel', () => {
        assert.throws(() => pc.write(config('MUST-NOT-WRITE'))); unchanged(before, sentinel);
      });
      const generated = path.join(outside, 'instructions.generated.md'); fs.writeFileSync(generated, 'outside generated sentinel');
      const generatedBefore = bytesAndIdentity(generated);
      check('Classic generated instruction update rejects junction destination', () => {
        assert.equal(pc.syncInstructionsFile().ok, false); unchanged(before, sentinel); unchanged(generatedBefore, generated);
      });
      const scoped = createProjectConfig({ runtime: { getCurrentCwd: () => project }, env: {},
        withScopedProject: async (_req, action) => action({ cwd: project, scope: { conversationId: 'fixture' } }) });
      const res = { writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
      const req = { method: 'PUT', headers: {}, on(event, fn) { this.listeners ||= {}; this.listeners[event] = fn; } };
      const pending = scoped.handleScoped(req, res);
      req.listeners.data(Buffer.from(JSON.stringify({ instructions: 'RUNTIME-OUTSIDE' })));
      req.listeners.end();
      await pending;
      check('Runtime scoped PUT independently refuses junction destination', () => {
        assert.equal(res.status, 500); assert.equal(JSON.parse(res.body).ok, false); unchanged(before, sentinel);
      });
      fs.writeFileSync(sentinel, JSON.stringify(config(''))); const emptyBefore = bytesAndIdentity(sentinel);
      check('Classic generated instruction clear rejects junction destination', () => {
        assert.equal(pc.syncInstructionsFile().ok, false); unchanged(emptyBefore, sentinel); unchanged(generatedBefore, generated);
      });
      fs.unlinkSync(projectDir(project));
    }
    {
      const project = path.join(temp, 'root-replaced'); fs.mkdirSync(project);
      const pc = mk(project); pc.write(config('ORIGINAL'));
      const authorized = pc.readAuthorized();
      const replacement = project + '-old'; fs.renameSync(project, replacement); fs.mkdirSync(project); fs.mkdirSync(projectDir(project));
      const target = configPath(project); fs.writeFileSync(target, 'replacement sentinel'); const before = bytesAndIdentity(target);
      check('whole project root replacement invalidates previously authorized write', () => {
        assert.throws(() => pc.write(config('ATTACK'), authorized.auth)); unchanged(before, target);
      });
    }
    {
      const project = path.join(temp, 'parent-replaced'), outside = path.join(temp, 'parent-outside');
      fs.mkdirSync(project); fs.mkdirSync(outside); const pc = mk(project); pc.write(config('ORIGINAL'));
      const authorized = pc.readAuthorized(); fs.renameSync(projectDir(project), projectDir(project) + '-old');
      fs.symlinkSync(outside, projectDir(project), 'junction'); const target = path.join(outside, 'config.json');
      fs.writeFileSync(target, 'outside sentinel'); const before = bytesAndIdentity(target);
      check('configuration parent replacement after read invalidates old target witness', () => {
        assert.throws(() => pc.write(config('ATTACK'), authorized.auth)); unchanged(before, target);
      });
    }
    {
      const project = path.join(temp, 'file-replaced'); fs.mkdirSync(project); const pc = mk(project); pc.write(config('ORIGINAL'));
      const authorized = pc.readAuthorized(), file = configPath(project), previous = file + '.old';
      fs.renameSync(file, previous); fs.writeFileSync(file, 'same-name replacement'); const before = fs.readFileSync(file);
      check('same-name config replacement after authorization refuses write', () => {
        assert.throws(() => pc.write(config('ATTACK'), authorized.auth)); assert.deepEqual(fs.readFileSync(file), before);
      });
    }
    {
      const project = path.join(temp, 'instructions-project'), privateRoot = path.join(temp, 'runtime-private');
      fs.mkdirSync(project); fs.mkdirSync(privateRoot); const privateFile = path.join(privateRoot, 'prompt.md');
      const missingRoot = createProjectConfig({ runtime: { getCurrentCwd: () => project }, env: {}, instructionsFile: privateFile });
      missingRoot.write(config('private prompt'));
      check('custom instructions path without explicit instructionsRoot fails closed', () => {
        const result = missingRoot.syncInstructionsFile(); assert.equal(result.ok, false); assert.equal(fs.existsSync(privateFile), false);
        assert.ok(!missingRoot.launchArgs().args.includes('--append-system-prompt'));
      });
      const authorized = createProjectConfig({ runtime: { getCurrentCwd: () => project }, env: {}, instructionsFile: privateFile, instructionsRoot: privateRoot });
      authorized.write(config('private prompt'));
      check('explicit private instructionsRoot authorizes generated file publication', () => {
        assert.equal(authorized.syncInstructionsFile().ok, true); assert.equal(fs.readFileSync(privateFile, 'utf8'), 'private prompt');
        assert.ok(authorized.launchArgs().args.includes(privateFile));
      });
      authorized.write(config(''));
      check('explicit private instructionsRoot authorizes generated file clearing', () => {
        assert.equal(authorized.syncInstructionsFile().ok, true); assert.equal(fs.existsSync(privateFile), false);
      });
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
  console.log(`p1-project-config-security: ${passed}/${passed + failed}, ${failed} failed`);
  if (failed) process.exitCode = 1;
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
