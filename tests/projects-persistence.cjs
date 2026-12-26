'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { spawn } = require('node:child_process');
const childProcess = require('node:child_process');
const { once } = require('node:events');
const { syncBuiltinESMExports } = require('node:module');
const { fileAcl } = require('./fixtures/windows-file-acl.cjs');

const isWin = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-projects-persistence-'));
const fault = code => Object.assign(new Error(code), { code });
const request = async (service, method, suffix = '', payload) => {
  const req = Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]);
  req.method = method;
  const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
  await service.handle(req, res, new URL('http://fixture/api/projects' + suffix));
  return res;
};

async function main() {
  const { createProjects, resolveInitialCwd } = await import('../server/projects.js');
  const { nativeBootstrap } = await import('../lib/secure-files-transport.js');
  function fixture(name, seed = true) {
    const dir = fs.mkdtempSync(path.join(root, name + '-'));
    const [a, b, c] = ['a', 'b', 'c'].map(part => {
      const project = path.join(dir, part);
      fs.mkdirSync(project);
      return project;
    });
    const file = path.join(dir, 'projects.json');
    const old = Buffer.from(JSON.stringify({ active: a, items: [{ path: a, name: 'first' }] }));
    if (seed) fs.writeFileSync(file, old);
    const make = (initial = a, options = {}) => {
      let cwd = initial, restarts = 0, generation = 0, shuttingDown = false;
      const runtime = { getCurrentCwd: () => cwd, setCurrentCwd: value => { if (value !== cwd) generation++; cwd = value; },
        getWorkspaceGeneration: () => generation, isShuttingDown: () => shuttingDown };
      return Object.assign(createProjects({ projectsFile: file, isWin, runtime, restartPi: () => { restarts++; }, ...options }),
        { current: () => cwd, restarts: () => restarts, setCurrent: runtime.setCurrentCwd,
          setShuttingDown: value => { shuttingDown = value; } });
    };
    return { a, b, c, dir, file, old, make };
  }

  async function unchanged(f, service) {
    const bytes = fs.readFileSync(f.file);
    assert.ok(bytes.equals(f.old), `old manifest bytes (expected ${f.old.length}, saw ${bytes.length})`);
    const expected = JSON.parse(f.old).items;
    assert.deepEqual(service.read().items, expected, 'live project list');
    const cwd = resolveInitialCwd(f.file, {});
    assert.equal(cwd, f.a, 'cold startup cwd');
    const restarted = await request(f.make(cwd), 'GET');
    assert.equal(restarted.status, 200);
    assert.deepEqual(restarted.body.items.map(({ path, name }) => ({ path, name })), expected, 'cold startup project list');
  }

  const scenarios = [
    ['ENOSPC', 'write'], ['ENOSPC', 'partial'], ['EIO', 'write'],
    ['EIO', 'sync'], ['EIO', 'replace'], ['EBUSY', 'replace'], ['EIO', 'cleanup'],
  ];
  let passed = 0, failed = 0;
  async function check(name, run) {
    try { await run(); passed++; console.log('  ok  ' + name); }
    catch (error) { failed++; console.error(' FAIL ' + name + ': ' + error.message); }
  }

  await check('GET provides the Skills project key without changing the manifest', async () => {
    const f = fixture('skills');
    const listing = await request(f.make(), 'GET');
    const key = isWin ? f.a.toLowerCase() : f.a;
    assert.equal(listing.body.items[0].skillsProjectId, require('node:crypto').createHash('sha1').update(key).digest('hex').slice(0, 16));
    assert.deepEqual(fs.readFileSync(f.file), f.old);
  });

  // BUG-V100-23: the renderer can remove a project other than Classic's cwd.
  // Exercise the production lifetime owners without starting Pi or a shell.
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createOrdinarySessions } = await import('../server/ordinary-sessions.js');
  const { createManagedProcesses } = await import('../server/managed-processes.js');
  const { createTerminal } = await import('../server/terminal.js');
  const { EventEmitter } = require('node:events');
  const remove = (service, target) => request(service, 'DELETE', '?path=' + encodeURIComponent(target));
  const idle = {
    registry: { usesWorkspace: () => false }, terminal: { usesWorkspace: () => false },
    manager: { usesWorkspace: () => false }, scheduler: { busy: () => false },
    rpc: { getState: () => ({ state: 'ready', piRunning: true }), updateBusy: () => false },
  };
  async function blocked(f, service, target, pattern) {
    const before = fs.readFileSync(f.file), cwd = service.current();
    const result = await remove(service, target);
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'workspace-busy');
    assert.equal(result.body.ok, false);
    assert.match(result.body.error, pattern);
    assert.deepEqual(fs.readFileSync(f.file), before);
    assert.equal(service.current(), cwd);
    assert.equal(service.restarts(), 0);
  }

  await check('background Runtime stays controllable until explicit close confirms cleanup', async () => {
    const f = fixture('background');
    const service = f.make(f.b, { removalResources: () => ({ ...idle, registry }) });
    service.write({ active: f.b, items: [f.a, f.b, f.c].map(path => ({ path })) });
    const ordinary = createOrdinarySessions({ getProjects: () => service.read().items, resolveRoot: async cwd => cwd });
    let confirm = false, disposals = 0, release, signal;
    const started = new Promise(resolve => { signal = resolve; });
    const waiting = new Promise(resolve => { release = resolve; });
    const registry = createRuntimeRegistry({
      dataDir: path.join(f.dir, 'registry'), validateWorkspace: ordinary.validate,
      sharedAdmission: async () => () => true,
      factory: async (context, emit) => ({
        async start() { signal(); await waiting; emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
        request: async () => ({ sessionId: context.sessionId }), getState: () => ({ state: 'ready' }), send() {},
        async dispose() { disposals++; }, cleanupConfirmed: () => confirm,
      }),
    });
    const opening = registry.openProjectSession({ workspace: await ordinary.workspaceFor(f.a), sessionId: 'native-a' });
    try {
      await Promise.race([started, opening]);
      await blocked(f, service, f.a, /会话/);
      release();
      const { conversationId } = await opening;
      await new Promise(resolve => setImmediate(resolve));
      const owner = registry.getOwner(conversationId);
      await registry.command(owner, { type: 'prompt', message: 'fixture' });
      await blocked(f, service, f.a, /会话/);
      assert.equal((await remove(service, f.c)).body.closedWorkspace, false);
      assert.deepEqual(registry.getOwner(conversationId), owner);
      assert.equal(registry.runningCount(), 1);
      assert.equal(disposals, 0);
      await assert.rejects(registry.close(owner), error => error.code === 'cleanup_pending');
      await blocked(f, service, f.a, /会话/);
      confirm = true;
      await registry.close(registry.getOwner(conversationId));
      assert.equal((await remove(service, f.a)).body.count, 1);
      assert.deepEqual(service.read().items, [{ path: f.b }]);
      assert.equal(service.restarts(), 0);
    } finally { release(); confirm = true; await opening.catch(() => {}); await registry.dispose(); }
  });

  await check('a late Runtime admission cannot acquire a removed project or call its factory', async () => {
    const f = fixture('admission'), service = f.make(f.b);
    const ordinary = createOrdinarySessions({ getProjects: () => service.read().items, resolveRoot: async cwd => cwd });
    const workspace = await ordinary.workspaceFor(f.a);
    let calls = 0, spawns = 0;
    const registry = createRuntimeRegistry({ dataDir: path.join(f.dir, 'registry'),
      validateWorkspace: async w => {
        await ordinary.validate(w);
        if (++calls === 2) assert.equal((await remove(service, f.a)).body.count, 1);
      },
      sharedAdmission: async () => () => true,
      factory: async () => { spawns++; throw Error('unexpected launch'); },
    });
    try {
      await assert.rejects(registry.openProjectSession({ workspace, sessionId: 'native-late' }),
        error => error.code === 'unknown_project');
      assert.equal(calls, 2);
      assert.equal(spawns, 0);
      assert.equal(registry.liveCount(), 0);
    } finally { await registry.dispose(); }
  });

  await check('recheck worktree parent ownership after preparation and protect Classic Stop, RPC and writers', async () => {
    const f = fixture('worktree'), parent = cwd => cwd === f.c ? f.a : null;
    let probes = 0;
    const registry = { usesWorkspace: owns => ++probes === 2 && owns(f.c) };
    const service = f.make(f.b, { getWorkspaceProject: parent, removalResources: () => ({ ...idle, registry }) });
    await blocked(f, service, f.a, /会话/);
    assert.equal(probes, 2);
    for (const override of [
      { rpc: { ...idle.rpc, getState: () => ({ state: 'ready', stop: { pending: true } }) } },
      { rpc: { ...idle.rpc, updateBusy: () => true } },
      { scheduler: { busy: () => true } },
    ]) {
      const classic = f.make(f.c, { getWorkspaceProject: parent, removalResources: () => ({ ...idle, ...override }) });
      await blocked(f, classic, f.a, /任务/);
    }
  });

  await check('explicit main activation changes Classic cwd even when the same project row is active', async () => {
    const f = fixture('worktree-main');
    let live = true;
    const service = f.make(f.c, { getWorkspaceProject: cwd => cwd === f.c ? f.a : null, hasLiveSessions: () => live });
    service.write({ active: f.c, items: [{ path: f.a, name: 'first' }] });
    const listing = await request(service, 'GET');
    assert.equal(listing.body.active, f.a);
    assert.equal(listing.body.cwd, f.c);
    const activateMain = () => request(service, 'POST', '/activate', { path: f.a });
    const denied = await activateMain();
    assert.equal(denied.status, 409);
    assert.equal(denied.body.code, 'active_sessions');
    assert.equal(service.current(), f.c);
    assert.equal(resolveInitialCwd(f.file, {}), f.c);
    assert.equal(service.restarts(), 0);
    live = false;
    const result = await activateMain();
    assert.equal(result.status, 200);
    assert.equal(result.body.cwd, f.a);
    assert.equal(service.current(), f.a);
    assert.equal((await request(service, 'GET')).body.cwd, f.a);
    assert.equal(resolveInitialCwd(f.file, {}), f.a);
    assert.deepEqual(service.read().items, [{ path: f.a, name: 'first' }]);
    assert.equal(service.restarts(), 1);
  });

  await check('managed work retains its original project until the owned handle closes', async () => {
    const f = fixture('managed'), handle = new EventEmitter();
    let owner = f.a, stops = 0;
    handle.stop = async () => { stops++; };
    const manager = createManagedProcesses({ context: () => ({ cwd: owner }), launch: () => handle });
    const service = f.make(f.b, { removalResources: () => ({ ...idle, manager }) });
    try {
      const { generation } = manager.snapshot();
      manager.enable(true, generation);
      await manager.action('start', { command: 'node', args: [] }, generation);
      owner = f.b;
      await blocked(f, service, f.a, /进程/);
      assert.equal(stops, 0, 'removal is never an implicit stop');
      await assert.rejects(manager.invalidate(), error => error.code === 'stop_unconfirmed');
      await blocked(f, service, f.a, /进程/);
      handle.emit('close');
      assert.equal((await remove(service, f.a)).status, 200);
    } finally { handle.emit('close'); await manager.dispose(); }
  });

  await check('open project terminals block removal; a stale terminal open never spawns', async () => {
    const f = fixture('terminal');
    let finish, launches = 0;
    const terminal = createTerminal({
      scopeForRequest: async () => ({ root: f.a, scopeId: 'test', generation: '1' }),
      canOpen: scope => service.read().items.some(item => item.path === scope.root),
      spawnPty() {
        launches++;
        return { onData() {}, onExit(cb) { finish = cb; }, write() {}, resize() {} };
      },
    });
    const service = f.make(f.b, { removalResources: () => ({ ...idle, terminal }) });
    async function create() {
      const req = Readable.from([Buffer.from(JSON.stringify({ action: 'create' }))]);
      req.method = 'POST';
      const res = { writeHead(code) { this.code = code; }, end() {} };
      await terminal.handle(req, res, new URL('http://fixture/api/terminal'));
      return res.code;
    }
    try {
      assert.equal(await create(), 200);
      await blocked(f, service, f.a, /终端/);
      finish({ exitCode: 0 });
      assert.equal((await remove(service, f.a)).status, 200);
      assert.equal(await create(), 409);
      assert.equal(launches, 1);
    } finally { finish?.({ exitCode: 0 }); await terminal.dispose(); }
  });

  for (const [code, stage] of scenarios) {
    await check(`${code} ${stage} preserves bytes, live list and cold-start list`, async () => {
      const f = fixture(stage), service = f.make();
      const write = fs.writeFileSync, sync = fs.fsyncSync, rename = fs.renameSync, unlink = fs.unlinkSync;
      const open = fs.openSync, launch = childProcess.spawnSync, files = new Set();
      let injected = 0, cleanup = 0;
      const staged = file => typeof file === 'string' && file.startsWith(f.file + '.tmp-');
      try {
        if (isWin) {
          const statuses = { ENOSPC: '0x70', EIO: '0x45d', EBUSY: '0xc0000043' };
          const failure = `if(bytes.Length>0)Refuse("secure_files_refused","fixture_${stage}",${statuses[code]});`;
          const marker = stage === 'sync' ? 'Win(FlushFileBuffers(file),"mutate_flush");'
            : stage === 'replace' || stage === 'cleanup' ? '/* SECURE_FILES_STAGE_BEFORE_RENAME */'
              : '/* SECURE_FILES_STAGE_BEFORE_WRITE */';
          const partial = 'uint written;Win(WriteFile(stage,new byte[]{123,34,97},3,out written,IntPtr.Zero),"fixture_partial");';
          childProcess.spawnSync = function (command, args, options) {
            const lines = String(options?.input).split('\n');
            let operation;
            try { operation = JSON.parse(lines[1]); } catch { /* unrelated process */ }
            if (operation?.op !== 'write' || operation.root !== f.dir || operation.path !== 'projects.json') {
              return launch.call(this, command, args, options);
            }
            assert.equal(operation.staged, true, 'fault injection targets the staged publication request');
            let source = Buffer.from(lines[0], 'base64').toString('utf8');
            assert.ok(source.includes(marker), 'the native test gate must exist');
            source = source.replace(marker, (stage === 'partial' ? partial : '') + failure + marker);
            if (stage === 'cleanup') {
              const rollback = 'try{RollbackTransaction(tx);}catch{}';
              assert.ok(source.includes(rollback));
              // A failed explicit rollback leaves cleanup to closing the transaction.
              source = source.replace(rollback, '/* fixture: explicit rollback unavailable */');
            }
            injected++;
            const script = Buffer.from(source), nextArgs = [...args];
            nextArgs[nextArgs.indexOf('-EncodedCommand') + 1] = nativeBootstrap(script);
            lines[0] = script.toString('base64');
            return launch.call(this, command, nextArgs, { ...options, input: lines.join('\n') });
          };
          syncBuiltinESMExports();
        }
        fs.openSync = (file, ...args) => {
          const fd = open(file, ...args);
          if (staged(file)) files.add(fd);
          return fd;
        };
        fs.writeFileSync = (file, value, ...args) => {
          if (file === f.file || staged(file) || files.has(file)) {
            if (file === f.file || stage === 'write' || stage === 'partial' || stage === 'cleanup') {
              if (stage === 'partial') write(file, Buffer.from(value).subarray(0, 9), ...args);
              if (file === f.file && stage === 'write') write(file, '', ...args);
              injected++;
              throw fault(code);
            }
          }
          return write(file, value, ...args);
        };
        fs.fsyncSync = fd => {
          if (files.has(fd) && stage === 'sync') { injected++; throw fault(code); }
          return sync(fd);
        };
        fs.renameSync = (source, destination) => {
          if (destination === f.file && stage === 'replace') { injected++; throw fault(code); }
          return rename(source, destination);
        };
        fs.unlinkSync = file => {
          if (staged(file) && stage === 'cleanup') { cleanup++; throw fault('EPERM'); }
          return unlink(file);
        };
        const response = await request(service, 'POST', '/activate', { path: f.b });
        // Run the preservation checks even if the old endpoint omits the structured error.
        await unchanged(f, service);
        assert.equal(response.status, 500);
        assert.equal(response.body.code, 'projects_write_failed');
        assert.equal(response.body.reason, code);
        assert.equal(injected, 1, 'exactly one publication receives the selected real I/O fault');
        assert.equal(cleanup, !isWin && stage === 'cleanup' ? 1 : 0);
        assert.equal(fs.readdirSync(f.dir).filter(stagedName => staged(path.join(f.dir, stagedName))).length,
          !isWin && stage === 'cleanup' ? 1 : 0);
        assert.equal(service.current(), f.a);
        assert.equal(service.restarts(), 0);
      } finally {
        Object.assign(fs, { openSync: open, writeFileSync: write, fsyncSync: sync, renameSync: rename, unlinkSync: unlink });
        childProcess.spawnSync = launch;
        syncBuiltinESMExports();
      }
    });
  }

  if (isWin) {
    const secure = await import('../lib/secure-files.js');
    // Pause only after a real native capture has returned its object proof. This
    // gives each race a deterministic asynchronous boundary; the final staged
    // writer still runs against the real TEMP object and its captured witness.
    function heldCapture() {
      let entered, release, calls = 0, active = 0, maxActive = 0;
      const captured = new Promise(resolve => { entered = resolve; });
      const hold = new Promise(resolve => { release = resolve; });
      return { captured, release, calls: () => calls, maxActive: () => maxActive,
        captureManifest: async (...args) => {
          const first = ++calls === 1;
          maxActive = Math.max(maxActive, ++active);
          try {
            const expected = await secure.capture(...args);
            if (first) { entered(); await hold; }
            return expected;
          } finally { active--; }
        } };
    }
    async function atCapture(gate, pending) {
      const state = await Promise.race([gate.captured.then(() => 'captured'), pending.then(() => 'settled')]);
      assert.equal(state, 'captured', 'the mutation must await its asynchronous native capture');
    }
    function unchangedRuntime(f, service, cwd = f.a) {
      assert.deepEqual(fs.readFileSync(f.file), f.old, 'rejected preparation preserves all manifest bytes');
      assert.equal(service.current(), cwd, 'rejected preparation does not change the live owner');
      assert.equal(service.restarts(), 0, 'rejected preparation does not restart the bridge');
    }

    await check('native preparation yields to timers and listing without publishing ready or changing cwd', async () => {
      const f = fixture('async-prepare'), gate = heldCapture(), service = f.make(f.a, gate);
      const pending = request(service, 'POST', '/activate', { path: f.b });
      try {
        await atCapture(gate, pending);
        let ticked = false;
        await new Promise(resolve => setTimeout(() => { ticked = true; resolve(); }, 0));
        const listing = await request(service, 'GET');
        assert.equal(ticked, true);
        assert.equal(listing.status, 200);
        assert.equal(listing.body.cwd, f.a);
        assert.deepEqual(listing.body.items.map(item => item.path), [f.a]);
        unchangedRuntime(f, service);
        gate.release();
        assert.equal((await pending).status, 200);
        assert.equal(service.current(), f.b);
        assert.equal(service.restarts(), 1);
        assert.equal(resolveInitialCwd(f.file, {}), f.b);
        assert.equal(gate.calls(), 1, 'one capture prepares one committed mutation');
      } finally { gate.release(); await pending; }
    });

    await check('overlapping native preparation serializes read-modify-publish and retains every committed update', async () => {
      const f = fixture('async-overlap'), gate = heldCapture(), service = f.make(f.a, gate);
      const pending = [request(service, 'POST', '/activate', { path: f.c })];
      try {
        await atCapture(gate, pending[0]);
        pending.push(request(service, 'POST', '', { path: f.b }));
        pending.push(request(service, 'DELETE', '?path=' + encodeURIComponent(f.a)));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(gate.calls(), 1, 'queued mutations must not read/prepare the same old snapshot');
        unchangedRuntime(f, service);
        gate.release();
        assert.deepEqual((await Promise.all(pending)).map(response => response.status), [200, 200, 200]);
        assert.equal(gate.calls(), 3);
        assert.equal(gate.maxActive(), 1, 'one instance owns only one preparing mutation');
        assert.deepEqual(service.read().items.map(item => item.path), [f.c, f.b]);
        assert.deepEqual(f.make().read().items.map(item => item.path), [f.c, f.b]);
        assert.equal(service.current(), f.c);
        assert.equal(service.restarts(), 1);
        assert.equal(resolveInitialCwd(f.file, {}), f.c);
      } finally { gate.release(); await Promise.all(pending); }
    });

    await check('synchronous compatibility write cannot overtake an in-flight asynchronous mutation', async () => {
      const f = fixture('sync-overlap'), gate = heldCapture(), service = f.make(f.a, gate);
      const pending = request(service, 'POST', '/activate', { path: f.b });
      try {
        await atCapture(gate, pending);
        assert.throws(() => service.write({ active: f.c, items: [{ path: f.c }] }),
          error => error.code === 'projects_write_conflict');
        unchangedRuntime(f, service);
        gate.release();
        assert.equal((await pending).status, 200);
        assert.deepEqual(service.read().items.map(item => item.path), [f.a, f.b]);
      } finally { gate.release(); await pending; }
    });

    await check('a failed preparation releases the mutation queue for a fresh retry', async () => {
      const f = fixture('capture-recovery');
      let calls = 0;
      const service = f.make(f.a, { captureManifest: async (...args) => {
        if (++calls === 1) throw fault('secure_files_native_unavailable');
        return secure.capture(...args);
      } });
      assert.equal((await request(service, 'POST', '', { path: f.b })).body.code, 'projects_write_failed');
      unchangedRuntime(f, service);
      assert.equal((await request(service, 'POST', '', { path: f.c })).status, 200);
      assert.equal(calls, 2);
      assert.deepEqual(service.read().items.map(item => item.path), [f.a, f.c]);
    });

    for (const action of ['activate', 'remove-current']) {
      await check(`idle session admitted during native preparation rejects ${action} before publication`, async () => {
        const f = fixture('late-session-' + action), gate = heldCapture();
        let live = false;
        const service = f.make(f.a, { ...gate, hasLiveSessions: () => live });
        const pending = action === 'activate' ? request(service, 'POST', '/activate', { path: f.b }) : remove(service, f.a);
        try {
          await atCapture(gate, pending);
          live = true;
          gate.release();
          const response = await pending;
          assert.equal(response.status, 409);
          assert.equal(response.body.code, action === 'activate' ? 'active_sessions' : 'workspace-busy');
          assert.match(response.body.error, /独立会话/);
          unchangedRuntime(f, service);
        } finally { gate.release(); await pending; }
      });

      await check(`busy work admitted during native preparation rejects ${action} before publication`, async () => {
        const f = fixture('late-busy-' + action), gate = heldCapture();
        let busy = null;
        const service = f.make(f.a, { ...gate, beforeActivate: () => busy });
        const pending = action === 'activate' ? request(service, 'POST', '/activate', { path: f.b })
          : request(service, 'DELETE', '?path=' + encodeURIComponent(f.a));
        try {
          await atCapture(gate, pending);
          busy = 'fixture work acquired the current owner';
          gate.release();
          const response = await pending;
          assert.equal(response.status, 409);
          assert.equal(response.body.code, action === 'activate' ? 'plan-running' : 'workspace-busy');
          unchangedRuntime(f, service);
        } finally { gate.release(); await pending; }
      });
    }

    for (const change of ['cwd', 'generation-ABA', 'shutdown']) {
      await check(`${change} during native preparation invalidates activation without publication`, async () => {
        const f = fixture('late-owner-' + change), gate = heldCapture(), service = f.make(f.a, gate);
        const pending = request(service, 'POST', '/activate', { path: f.b });
        try {
          await atCapture(gate, pending);
          if (change === 'shutdown') service.setShuttingDown(true);
          else { service.setCurrent(f.c); if (change === 'generation-ABA') service.setCurrent(f.a); }
          const owner = service.current();
          gate.release();
          const response = await pending;
          assert.equal(response.status, 409);
          assert.equal(response.body.code, 'stale_workspace');
          unchangedRuntime(f, service, owner);
        } finally { gate.release(); await pending; }
      });
    }

    await check('a target directory removed during native preparation cannot become the confirmed workspace', async () => {
      const f = fixture('late-directory'), gate = heldCapture(), service = f.make(f.a, gate);
      const pending = request(service, 'POST', '/activate', { path: f.b });
      try {
        await atCapture(gate, pending);
        fs.rmdirSync(f.b);
        gate.release();
        const response = await pending;
        assert.equal(response.status, 400);
        assert.equal(response.body.code, 'directory-unavailable');
        unchangedRuntime(f, service);
      } finally { gate.release(); await pending; }
    });

    await check('same-length manifest rewrite during preparation preserves the external writer and rejects stale publication', async () => {
      const f = fixture('late-content'), gate = heldCapture(), service = f.make(f.a, gate);
      const pending = request(service, 'POST', '/activate', { path: f.b });
      try {
        await atCapture(gate, pending);
        const prior = fs.statSync(f.file), changed = Buffer.from(f.old.toString().replace('first', 'other'));
        assert.equal(changed.length, f.old.length);
        fs.writeFileSync(f.file, changed);
        fs.utimesSync(f.file, prior.atime, prior.mtime);
        gate.release();
        const response = await pending;
        assert.equal(response.status, 409);
        assert.equal(response.body.code, 'projects_write_conflict');
        assert.deepEqual(fs.readFileSync(f.file), changed);
        assert.equal(service.current(), f.a);
        assert.equal(service.restarts(), 0);
      } finally { gate.release(); await pending; }
    });

    await check('replaced manifest root during preparation never receives a publication authorized for the original root', async () => {
      const f = fixture('late-root'), gate = heldCapture(), service = f.make(f.a, gate);
      const pending = request(service, 'POST', '/activate', { path: f.b });
      try {
        await atCapture(gate, pending);
        const original = f.dir + '-original';
        fs.renameSync(f.dir, original);
        fs.mkdirSync(f.dir);
        for (const folder of [f.a, f.b, f.c]) fs.mkdirSync(folder);
        const sentinel = Buffer.from('{"active":"","items":[]}\n');
        fs.writeFileSync(f.file, sentinel);
        gate.release();
        const response = await pending;
        assert.equal(response.status, 409);
        assert.equal(response.body.code, 'projects_write_conflict');
        assert.deepEqual(fs.readFileSync(f.file), sentinel);
        assert.deepEqual(fs.readFileSync(path.join(original, 'projects.json')), f.old);
        assert.equal(service.current(), f.a);
        assert.equal(service.restarts(), 0);
      } finally { gate.release(); await pending; }
    });

    await check('native manifest publication still replaces the file atomically after asynchronous capture', async () => {
      const f = fixture('staged-identity'), service = f.make();
      const before = fs.statSync(f.file, { bigint: true });
      assert.equal((await request(service, 'POST', '/activate', { path: f.b })).status, 200);
      const after = fs.statSync(f.file, { bigint: true });
      assert.equal(after.dev, before.dev);
      assert.notEqual(after.ino, before.ino, 'the P2 staged writer replaces the leaf rather than rewriting its identity');
      assert.equal(JSON.parse(fs.readFileSync(f.file)).active, f.b);
      assert.equal(service.current(), f.b);
      assert.equal(service.restarts(), 1);
    });

    await check('lost staged publication response stays unknown without replay, cwd change or restart', async () => {
      const f = fixture('unknown-publication'), service = f.make(), launch = childProcess.spawnSync;
      let writes = 0;
      try {
        childProcess.spawnSync = function (command, args, options) {
          let operation;
          try { operation = JSON.parse(String(options?.input).split('\n')[1]); } catch { /* unrelated process */ }
          const result = launch.call(this, command, args, options);
          if (operation?.root === f.dir && operation.path === 'projects.json' && operation.op === 'write') {
            writes++;
            assert.equal(operation.staged, true, 'uncertain recovery must retain staged publication semantics');
            assert.equal(result.status, 0, result.stderr);
            assert.equal(JSON.parse(result.stdout.trim()).ok, true, 'the real native publication must have committed');
            // Lose only the reply from a completed real native writer. Recovery
            // may observe current bytes, but must not turn observation into ready.
            return { ...result, status: 17, stdout: '', stderr: '' };
          }
          return result;
        };
        syncBuiltinESMExports();
        const response = await request(service, 'POST', '/activate', { path: f.b });
        assert.equal(response.status, 500);
        assert.equal(response.body.code, 'projects_commit_unknown');
        assert.equal(writes, 1, 'unknown publication is never replayed');
        assert.equal(JSON.parse(fs.readFileSync(f.file)).active, f.b, 'disk may contain the intended state despite an unknown result');
        assert.equal(service.current(), f.a, 'unconfirmed publication cannot change the live owner');
        assert.equal(service.restarts(), 0);
      } finally { childProcess.spawnSync = launch; syncBuiltinESMExports(); }
    });

    const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    await check('real Windows sharing denial preserves manifest and retries after release', async () => {
      const f = fixture('sharing'), service = f.make();
      const script = '[Console]::WriteLine("ready"); $null = [Console]::ReadLine()';
      const lock = `$ErrorActionPreference = "Stop"; $handle = [IO.File]::Open($env:P2_PROJECT_FIXTURE,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read); try { ${script} } finally { $handle.Dispose() }`;
      const child = spawn(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(lock, 'utf16le').toString('base64')],
        { windowsHide: true, env: { ...process.env, P2_PROJECT_FIXTURE: f.file }, stdio: ['pipe', 'pipe', 'pipe'] });
      const exit = once(child, 'exit');
      try {
        const ready = await Promise.race([once(child.stdout, 'data'), exit]);
        assert.match(String(ready[0]), /ready/);
        const response = await request(service, 'POST', '/activate', { path: f.b });
        assert.equal(response.body.code, 'projects_write_failed');
        assert.equal(response.body.reason, 'EBUSY');
        await unchanged(f, service);
      } finally {
        child.stdin.end('\n');
        await exit;
      }
      assert.equal((await request(service, 'POST', '/activate', { path: f.b })).status, 200);
      assert.equal(resolveInitialCwd(f.file, {}), f.b);
    });
    await check('atomic replacement preserves a protected Windows DACL', async () => {
      const f = fixture('acl');
      const inherited = fileAcl(f.file);
      assert.equal((await request(f.make(), 'POST', '', { path: f.b })).status, 200);
      assert.ok(fileAcl(f.file) === inherited, 'inherited ACL owner, group, protection and access rules must be preserved');
      const before = fileAcl(f.file, { protect: true });
      assert.equal((await request(f.make(), 'POST', '', { path: f.c })).status, 200);
      assert.ok(fileAcl(f.file) === before, 'protected ACL owner, group, protection and access rules must be preserved');
    });
    await check('independent Windows writers with the same snapshot cannot both commit', async () => {
      const { captureSync } = await import('../lib/secure-files.js');
      const f = fixture('two-writers');
      const expected = captureSync(f.dir, 'projects.json');
      const worker = `
        import fs from 'node:fs';
        import { writeSync } from './lib/secure-files.js';
        const { dir, data, expected } = JSON.parse(fs.readFileSync(0, 'utf8'));
        try {
          writeSync(dir, 'projects.json', Buffer.from(JSON.stringify(data)), { expected, rootWitness: expected, staged: true });
          console.log('committed');
        } catch (error) { console.log(error.code); }
      `;
      async function run(project) {
        const child = spawn(process.execPath, ['--input-type=module', '-e', worker], {
          cwd: path.resolve(__dirname, '..'), windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
        });
        let output = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        child.stdin.end(JSON.stringify({ dir: f.dir, expected,
          data: { active: f.a, items: [...JSON.parse(f.old).items, { path: project }] } }));
        const [exit] = await once(child, 'close');
        assert.equal(exit, 0);
        return output.trim();
      }
      const results = await Promise.all([run(f.b), run(f.c)]);
      assert.equal(results.filter(result => result === 'committed').length, 1, results.join(', '));
      const winner = results[0] === 'committed' ? f.b : f.c;
      const loser = winner === f.b ? f.c : f.b;
      assert.deepEqual(f.make().read().items.map(item => item.path), [f.a, winner]);
      assert.equal((await request(f.make(), 'POST', '', { path: loser })).status, 200);
      assert.deepEqual(f.make().read().items.map(item => item.path), [f.a, winner, loser]);
    });
  }

  await check('unavailable and corrupt manifests reject listing and every mutation', async () => {
    for (const [name, data] of [['syntax', () => '{'], ['shape', f => JSON.stringify({ active: f.a, items: [null] })], ['io', () => null]]) {
      const f = fixture(name), service = f.make();
      const bytes = data(f);
      if (bytes !== null) fs.writeFileSync(f.file, bytes);
      const open = fs.openSync;
      try {
        if (name === 'io') fs.openSync = (file, ...args) => {
          if (file === f.file) throw fault('EIO');
          return open(file, ...args);
        };
        for (const [method, suffix] of [['GET', ''], ['POST', ''], ['POST', '/activate'], ['DELETE', '?path=' + encodeURIComponent(f.a)]]) {
          const response = await request(service, method, suffix, { path: f.b });
          assert.equal(response.status, 500, method + suffix);
          assert.equal(response.body.code, name === 'io' ? 'projects_read_failed' : 'projects_corrupt');
          assert.equal(response.body.items, undefined);
          const fd = open(f.file, 'r');
          try { assert.deepEqual(fs.readFileSync(fd), bytes === null ? f.old : Buffer.from(bytes)); }
          finally { fs.closeSync(fd); }
          assert.equal(service.restarts(), 0);
        }
        assert.equal(resolveInitialCwd(f.file, {}), null);
      } finally { fs.openSync = open; }
    }
  });

  await check('missing and valid empty project lists both support first add', async () => {
    for (const exists of [false, true]) {
      const f = fixture('empty', false), service = f.make(null);
      if (exists) fs.writeFileSync(f.file, '{"items":[]}');
      assert.deepEqual((await request(service, 'GET')).body.items, []);
      assert.equal((await request(service, 'POST', '', { path: f.b })).status, 200);
      assert.deepEqual(f.make(null).read().items.map(item => item.path), [f.b]);
    }
  });

  await check('overlapping add, delete and activation retain every committed update', async () => {
    const f = fixture('overlap');
    let release, entered;
    const pending = new Promise(resolve => { release = resolve; });
    const waiting = new Promise(resolve => { entered = resolve; });
    const service = f.make(f.a, { withActivation: async (cwd, action) => {
      if (cwd === f.c) { entered(); await pending; }
      return action();
    } });
    const activation = request(service, 'POST', '/activate', { path: f.c });
    await waiting;
    const addAndDelete = await Promise.all([
      request(service, 'POST', '', { path: f.b }),
      request(service, 'DELETE', '?path=' + encodeURIComponent(f.a)),
    ]);
    release();
    assert.equal((await activation).status, 200);
    assert.deepEqual(addAndDelete.map(response => response.status), [200, 200]);
    assert.deepEqual(service.read().items.map(item => item.path), [f.b, f.c]);
    assert.deepEqual(f.make().read().items.map(item => item.path), [f.b, f.c]);
    assert.equal(resolveInitialCwd(f.file, {}), f.c);
  });
  console.log(`${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(async () => {
    const { closeNativeFiles } = await import('../lib/secure-files.js');
    await closeNativeFiles();
    fs.rmSync(root, { recursive: true, force: true });
  });
