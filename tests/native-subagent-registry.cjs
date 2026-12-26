const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

let checks = 0;
const tick = () => new Promise(resolve => setImmediate(resolve));
const failure = code => Object.assign(Error(code), { code });
const rejects = (action, code) => assert.rejects(action, error => error.code === code);
async function check(name, action) {
  await action();
  checks++;
  console.log('  ok  ' + name);
}
async function within(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('unrelated_registry_operation_blocked')), 5000);
    })]);
  } finally { clearTimeout(timer); }
}

(async () => {
  const { createRuntimeRegistry } = await import('../server/runtime-registry.js');
  const { createSubagentRequestId, isSubagentRequestId, SUBAGENT_EXECUTION_PROFILE_KIND } = await import('../server/runtime-subagent-reservation.js');
  const profile = taskId => ({ kind: SUBAGENT_EXECUTION_PROFILE_KIND, taskId, access: 'read', builtinTools: ['read', 'ls', 'find', 'grep'], leaf: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-subagent-registry-'));
  const instances = [];
  function assertNativeList(list, parentId) {
    assert.equal(list.ok, true);
    if (process.platform === 'win32') assert.deepEqual(list.sessions.map(row => row.sessionId), [parentId]);
    else {
      assert.equal(list.nativeHistoryIssue, 'secure_files_unsupported');
      assert.deepEqual(list.sessions, []);
    }
  }
  function fixture(name, overrides = {}) {
    const root = path.join(dir, name);
    fs.mkdirSync(root);
    const workspaces = new Map();
    for (const id of ['project-A', 'project-B', 'worktree-A', 'worktree-B']) {
      const cwd = path.join(root, id);
      fs.mkdirSync(cwd);
      workspaces.set(id, { projectId: 'project', repoId: 'repo', workspaceId: id,
        workspaceEpoch: 'epoch-' + id, cwd, root: cwd, branch: id.startsWith('project-') ? '' : id });
    }
    const children = [], events = [], validations = [], admissions = [];
    const factoryGates = new Map(), startGates = new Map();
    let blocked = null, failFactory = null, failStart = null, failCleanup = false;
    const options = {
      dataDir: path.join(root, 'metadata'),
      publish: event => events.push(event),
      beforeStart: () => blocked,
      resolveWorkspace: async args => {
        const workspace = workspaces.get(args.id);
        if (!workspace || workspace.workspaceEpoch !== args.epoch) throw failure('stale_workspace');
        return { ...workspace };
      },
      admission: async (args, action, target) => {
        admissions.push({ args: { ...args }, target });
        const workspace = workspaces.get(args.id);
        if (!workspace || workspace.workspaceEpoch !== args.epoch) throw failure('stale_workspace');
        // Match production admission: the callback receives an already-proved
        // workspace under its lifecycle lock, including the native resume check.
        await options.validateWorkspace({ ...workspace }, target?.sessionId);
        return action({ ...workspace });
      },
      validateWorkspace: async (workspace, sessionId) => {
        validations.push({ workspace: { ...workspace }, sessionId });
        const current = workspaces.get(workspace.workspaceId);
        if (!current || Object.keys(current).some(key => current[key] !== workspace[key])) throw failure('stale_workspace');
      },
      sharedAdmission: async () => () => true,
      resolveExecutionProfile: async ({ requestId }) => isSubagentRequestId(requestId) ? profile(requestId) : null,
      factory: async (context, emit) => {
        const sessionId = context.sessionId || randomUUID();
        const child = { context, emit, startCalls: 0, disposeCalls: 0, commands: [],
          async start() {
            child.startCalls++;
            if (startGates.has(context.workspace.workspaceId)) await startGates.get(context.workspace.workspaceId);
            if (failStart === context.workspace.workspaceId) throw failure('fixture_start_failed');
            emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 });
          },
          request: async () => ({ sessionId }),
          getState: () => ({ state: 'ready', stop: null }),
          send: command => child.commands.push(command),
          abortAndWait: async () => ({ ok: true }),
          async dispose() {
            child.disposeCalls++;
            if (failCleanup) throw failure('fixture_cleanup_failed');
          },
          cleanupConfirmed: () => child.disposeCalls > 0 && !failCleanup,
        };
        children.push(child);
        if (factoryGates.has(context.workspace.workspaceId)) await factoryGates.get(context.workspace.workspaceId);
        if (failFactory === context.workspace.workspaceId) throw failure('fixture_factory_failed');
        return child;
      },
      ...overrides,
    };
    let registry;
    function reopen() { registry = createRuntimeRegistry(options); instances.push(registry); return registry; }
    reopen();
    return {
      get registry() { return registry; }, options, children, events, validations, admissions, factoryGates, startGates, workspaces,
      workspace: id => ({ ...workspaces.get(id) }), reopen,
      set blocked(value) { blocked = value; },
      set failFactory(value) { failFactory = value; },
      set failStart(value) { failStart = value; },
      set failCleanup(value) { failCleanup = value; },
    };
  }
  try {
    await check('真实 Worktrees admission 内预留不重入生命周期队列，列表与关闭均能完成', async () => {
      const { createWorktrees } = await import('../server/worktrees.js');
      const { canonicalPath } = await import('../lib/safe-path.js');
      const world = path.join(canonicalPath(dir), 'real-admission');
      const repo = path.join(world, 'repo'), dataDir = path.join(world, 'data');
      fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(dataDir);
      const env = { ...process.env };
      for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
      Object.assign(env, { GIT_CONFIG_GLOBAL: path.join(world, 'no-global'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' });
      const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
        { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      git('init', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
      fs.writeFileSync(path.join(repo, 'fixture.txt'), 'fixture\n'); git('add', '.'); git('commit', '-m', 'fixture');
      const manager = createWorktrees({ dataDir, getProjects: () => [{ path: repo }], getContext: () => ({ cwd: null, generation: 1 }) });
      let registry, completed = false, redundantValidations = 0;
      try {
        const created = await manager.create({ nonce: (await manager.prepare({ project: repo })).nonce });
        const workspace = await manager.withWorkspace({ id: created.workspace.id, epoch: created.workspace.epoch }, value => value);
        registry = createRuntimeRegistry({ dataDir,
          admission: (args, action) => manager.withWorkspace(args, action),
          validateWorkspace: value => { redundantValidations++; return manager.withWorkspace({ id: value.workspaceId, epoch: value.workspaceEpoch }, () => {}); },
        });
        const reserved = await within(registry.reserveInternal({ requestId: createSubagentRequestId(), workspace }));
        completed = true;
        assert.equal(reserved.owner, null); assert.equal(reserved.item.lifecycle, 'dormant');
        assert.equal(redundantValidations, 0, 'admitted workspace is already proved while its lock is held');
        assert.equal((await within(manager.list({ project: repo }))).items.some(item => item.id === workspace.workspaceId), true);
        await within(registry.closeAll());
        assert.equal(registry.liveCount(), 0);
      } finally {
        // A pre-fix deadlock has no process/timer owner. Do not deadlock test
        // cleanup on that same queue; all Git fixture IO has already completed.
        manager.dispose();
        if (completed) await registry.dispose();
      }
    });
    await check('七个子代理预留、活动、关闭和冷启动均保留任务身份，普通扫描不重复列出原生文件', async () => {
      const { createSessions } = await import('../server/sessions.js');
      const { createSessionSearch } = await import('../server/session-search.js');
      const { readSessionText } = await import('../server/session-history.js');
      const titleObservations = [];
      const group = fixture('sidebar', { sessionTitle: { observe: value => titleObservations.push(value) } });
      const workspace = group.workspace('project-A');
      const { cwd } = workspace, agent = path.join(dir, 'sidebar-agent');
      const directory = path.join(agent, 'sessions', 'fixture');
      fs.mkdirSync(directory, { recursive: true });
      const writeSession = sessionId => {
        const timestamp = new Date().toISOString();
        const file = path.join(directory, timestamp.replace(/[:.]/g, '-') + '_' + sessionId + '.jsonl');
        const header = { type: 'session', version: 3, id: sessionId, cwd, timestamp };
        const entry = { type: 'message', id: 'abcd1234', parentId: null, timestamp,
          message: { role: 'user', content: [{ type: 'text', text: 'same-title-fixture' }] } };
        fs.writeFileSync(file, [header, entry].map(value => JSON.stringify(value)).join('\n') + '\n');
        return file;
      };
      const runtime = { getCurrentCwd: () => cwd };
      const sessions = createSessions({ runtime, env: { HOME: agent, PI_CODING_AGENT_DIR: agent }, dataDir: group.options.dataDir,
        subagentSessionIds: project => group.registry.subagentSessionIds(project) });
      const parentId = randomUUID(), parentFile = writeSession(parentId);
      const parent = await group.registry.openProjectSession({ workspace, sessionId: parentId, sessionLocator: parentFile, readOnly: true });
      const draft = await group.registry.openProjectSession({ workspace, requestId: randomUUID(), freshDraft: true, readOnly: true });
      const ids = new Set();
      for (let n = 0; n < 7; n++) {
        const requestId = createSubagentRequestId();
        const child = await group.registry.reserveInternal({ workspace, requestId });
        ids.add(child.conversationId);
        assert.equal(child.item.kind, 'subagent');
        await group.registry.launchReserved({ conversationId: child.conversationId, requestId });
        await tick();
        const adapter = group.children.at(-1), owner = group.registry.getOwner(child.conversationId);
        const file = writeSession(owner.sessionId);
        // One child already has a proved locator, six have only a bound UUID.
        if (n === 0) {
          adapter.sessionLocator = async () => file;
          adapter.emit({ type: 'agent_settled', generationResult: { outcome: 'success', hasVisibleOutput: true } });
          await tick();
          assert.deepEqual(titleObservations, [], 'binding a task history must not enqueue an ordinary AI title');
        }
      }
      const verify = async () => {
        const { items } = group.registry.snapshot();
        assert.equal(items.length, 9);
        assert.deepEqual(items.filter(item => item.kind === 'project').map(item => item.conversationId), [parent.conversationId, draft.conversationId]);
        assert.deepEqual(new Set(items.filter(item => item.kind === 'subagent').map(item => item.conversationId)), ids);
        assert.equal(items.filter(item => ids.has(item.conversationId) && !item.hasHistory).length, 6);
        assert.ok(items.every(item => !('requestId' in item) && !('sessionLocator' in item)));
        assert.deepEqual(group.registry.subagentSessionIds(cwd), new Set(items.filter(item => ids.has(item.conversationId)).map(item => item.nativeSessionId)));
        assert.equal(group.registry.subagentSessionIds(group.workspace('project-B').cwd).size, 0);
        assertNativeList(await sessions.list(), parentId);
        const reads = [];
        const search = createSessionSearch({ runtime, sessions, runtimeCandidates: () => group.registry.searchTargets(workspace.projectId),
          readRuntimeCandidate: (target, maxBytes) => {
            reads.push(target.sessionId);
            return readSessionText(target.sessionLocator, { expected: target, maxBytes });
          } });
        const result = await search.search('same-title-fixture');
        assert.deepEqual(result.results.map(row => row.sessionId), [parentId]);
        assert.deepEqual(reads, [parentId]);
      };
      await verify();
      await group.registry.closeAll();
      const frames = group.events.filter(frame => frame.item && ids.has(frame.item.conversationId));
      assert.deepEqual(new Set(frames.filter(frame => frame.type === 'runtime_closed').map(frame => frame.item.conversationId)), ids);
      assert.ok(frames.every(frame => frame.item.kind === 'subagent'));
      await verify();
      await group.registry.dispose(); group.reopen();
      await verify();
      assert.equal(fs.readdirSync(directory).length, 8);
      for (const id of ids) {
        const target = group.registry.historyTarget(id);
        assert.equal(target.restricted, true);
        await rejects(() => group.registry.openProjectSession({ workspace, sessionId: target.sessionId, readOnly: true }), 'session_unavailable');
      }
    });
    await check('损坏的 Runtime 清单不阻断普通历史的独立扫描，也不授予 Runtime 恢复权限', async () => {
      const { createSessions } = await import('../server/sessions.js');
      const group = fixture('broken-sidebar'), workspace = group.workspace('project-A');
      const { cwd } = workspace, agent = path.join(dir, 'broken-sidebar-agent');
      const directory = path.join(agent, 'sessions', 'fixture');
      fs.mkdirSync(directory, { recursive: true });
      const timestamp = new Date().toISOString(), sessionId = randomUUID();
      const file = path.join(directory, timestamp.replace(/[:.]/g, '-') + '_' + sessionId + '.jsonl');
      fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd, timestamp }) + '\n');
      await group.registry.dispose();
      fs.writeFileSync(path.join(group.options.dataDir, 'conversations.json'), '{');
      group.reopen();
      const sessions = createSessions({ runtime: { getCurrentCwd: () => cwd }, env: { HOME: agent, PI_CODING_AGENT_DIR: agent }, dataDir: group.options.dataDir,
        subagentSessionIds: project => group.registry.subagentSessionIds(project) });
      assertNativeList(await sessions.list(), sessionId);
      await rejects(() => group.registry.openProjectSession({ workspace, sessionId, readOnly: true }), 'registry_unavailable');
    });
    const f = fixture('reserve');
    await check('Registry 暴露内部 reserve/query/launch 接缝', () => {
      for (const key of ['reserveInternal', 'findByRequestId', 'launchReserved']) assert.equal(typeof f.registry[key], 'function');
    });
    const projectRequest = createSubagentRequestId(), worktreeRequest = createSubagentRequestId();
    let project, worktree;
    await check('project reserve 先持久 dormant，不调用 factory、不占租约', async () => {
      project = await f.registry.reserveInternal({ requestId: projectRequest, workspace: f.workspace('project-A') });
      assert.equal(project.ok, true);
      assert.equal(project.requestId, projectRequest);
      assert.equal(project.owner, null);
      assert.equal(project.item.lifecycle, 'dormant');
      assert.equal(f.registry.liveCount(), 0);
      assert.equal(f.registry.inUse(f.workspace('project-A').root), false);
      assert.equal(f.children.length, 0);
      const saved = JSON.parse(fs.readFileSync(path.join(f.options.dataDir, 'conversations.json')));
      assert.equal(saved.version, 1);
      assert.equal(saved.items[0].requestId, projectRequest);
      assert.equal(saved.items[0].conversationId, project.conversationId);
      assert.equal(saved.items[0].sessionId, null);
      assert.equal(saved.items[0].sessionLocator, null);
      assert.ok(f.validations.length > 0);
      assert.ok(f.admissions.length > 0);
    });
    await check('project 相同 request/workspace 回放同 conversation', async () => {
      const replay = await f.registry.reserveInternal({ requestId: projectRequest, workspace: f.workspace('project-A') });
      assert.equal(replay.conversationId, project.conversationId);
      assert.equal(f.registry.snapshot().items.length, 1);
      assert.equal(f.children.length, 0);
    });
    await check('worktree 同 request 并发 reserve 只落一条 dormant', async () => {
      const results = await Promise.all(Array.from({ length: 24 }, () => f.registry.reserveInternal({
        requestId: worktreeRequest, workspace: f.workspace('worktree-A'),
      })));
      worktree = results[0];
      assert.equal(worktree.item.kind, 'subagent');
      assert.equal(new Set(results.map(result => result.conversationId)).size, 1);
      assert.equal(f.registry.snapshot().items.length, 2);
      assert.equal(f.children.length, 0);
      assert.equal(f.registry.inUse(f.workspace('worktree-A').root), false);
    });
    await check('requestId 重用到任意不同 workspace 身份均冲突', async () => {
      const expected = f.workspace('project-A');
      for (const key of Object.keys(expected)) {
        const workspace = { ...expected, [key]: ['cwd', 'root'].includes(key) ? path.join(dir, 'other-' + key) : 'other-' + key };
        await rejects(() => f.registry.reserveInternal({ requestId: projectRequest, workspace }), 'idempotency_conflict');
      }
      await rejects(() => f.registry.reserveInternal({ requestId: projectRequest, workspace: f.workspace('project-B') }), 'idempotency_conflict');
      await rejects(() => f.registry.reserveInternal({ requestId: projectRequest, workspace: f.workspace('worktree-A') }), 'idempotency_conflict');
      assert.equal(f.registry.snapshot().items.length, 2);
      assert.equal(f.children.length, 0);
    });
    await check('内部 schema 拒绝 parent、路径/原生会话注入与坏 ID', async () => {
      const args = { requestId: createSubagentRequestId(), workspace: f.workspace('project-A') };
      for (const extra of [{ parentTaskId: randomUUID() }, { nativeSessionId: randomUUID() }, { sessionLocator: 'private' }]) {
        await rejects(() => f.registry.reserveInternal({ ...args, ...extra }), 'invalid_request');
      }
      await rejects(() => f.registry.reserveInternal({ ...args, requestId: 'bad' }), 'invalid_request');
      await rejects(() => f.registry.reserveInternal({ ...args, workspace: { ...args.workspace, extra: true } }), 'invalid_request');
      await rejects(() => f.registry.reserveInternal({ ...args, workspace: { ...args.workspace, root: 'relative' } }), 'invalid_request');
      assert.equal(f.registry.snapshot().items.length, 2);
    });
    await check('findByRequestId 缺失为 null，返回副本不泄露 record 引用', () => {
      assert.equal(f.registry.findByRequestId(randomUUID()), null);
      const handle = f.registry.findByRequestId(projectRequest);
      assert.equal(handle.conversationId, project.conversationId);
      handle.item.workspace.cwd = 'mutated';
      assert.equal(f.registry.findByRequestId(projectRequest).item.workspace.cwd, f.workspace('project-A').cwd);
      assert.throws(() => f.registry.findByRequestId('bad'), error => error.code === 'invalid_request');
      assert.equal(f.children.length, 0);
    });
    await check('task 回写缺失窗口重启后按 requestId 对账，不自动启动', async () => {
      const previousBackend = f.registry.snapshot().backendInstance;
      await f.registry.dispose();
      f.reopen();
      const reconciled = f.registry.findByRequestId(worktreeRequest);
      assert.equal(reconciled.conversationId, worktree.conversationId);
      assert.equal(reconciled.item.lifecycle, 'dormant');
      assert.equal(reconciled.owner, null);
      assert.notEqual(f.registry.snapshot().backendInstance, previousBackend);
      const replay = await f.registry.reserveInternal({ requestId: worktreeRequest, workspace: f.workspace('worktree-A') });
      assert.equal(replay.conversationId, worktree.conversationId);
      assert.equal(f.children.length, 0);
    });
    await check('显式 launch 校验 conversation/request 配对及闭集', async () => {
      await rejects(() => f.registry.launchReserved({ conversationId: worktree.conversationId, requestId: projectRequest }), 'idempotency_conflict');
      await rejects(() => f.registry.launchReserved({ conversationId: randomUUID(), requestId: projectRequest }), 'unknown_conversation');
      await rejects(() => f.registry.launchReserved({ conversationId: project.conversationId, requestId: projectRequest, workspace: f.workspace('project-B') }), 'invalid_request');
      assert.equal(f.children.length, 0);
    });
    await check('相同 request 并发 launch 只有一个 factory/start 与同一 owner', async () => {
      const args = { conversationId: worktree.conversationId, requestId: worktreeRequest };
      const results = await Promise.all(Array.from({ length: 24 }, () => f.registry.launchReserved(args)));
      await tick();
      assert.equal(f.children.length, 1);
      assert.equal(f.children[0].startCalls, 1);
      assert.equal(new Set(results.map(result => result.owner.runtimeId)).size, 1);
      assert.equal(results[0].conversationId, worktree.conversationId);
      assert.equal(f.registry.liveCount(), 1);
      const owner = f.registry.getOwner(worktree.conversationId);
      const replay = await f.registry.launchReserved(args);
      assert.deepEqual(replay.owner, owner);
      assert.equal(f.children[0].startCalls, 1);
      assert.equal(f.registry.findByRequestId(worktreeRequest).item.nativeSessionId, owner.sessionId);
      assert.equal((await f.registry.reserveInternal({ requestId: worktreeRequest, workspace: f.workspace('worktree-A') })).conversationId, worktree.conversationId);
    });
    await check('显式恢复沿 record 原生身份建立新 owner，旧 owner 不可执行', async () => {
      const oldOwner = f.registry.getOwner(worktree.conversationId);
      await f.registry.close(oldOwner);
      const resumed = await f.registry.launchReserved({ conversationId: worktree.conversationId, requestId: worktreeRequest });
      await tick();
      const current = f.registry.getOwner(resumed.conversationId);
      assert.notEqual(current.runtimeId, oldOwner.runtimeId);
      assert.equal(current.sessionId, oldOwner.sessionId);
      assert.equal(f.children.at(-1).context.sessionId, oldOwner.sessionId);
      await rejects(() => f.registry.command(oldOwner, { type: 'abort' }), 'stale_runtime');
      assert.ok(f.validations.some(value => value.sessionId === oldOwner.sessionId));
    });
    await check('普通 start 与完整 owner 形状未放宽', async () => {
      await rejects(() => f.registry.start({ id: 'worktree-B', epoch: 'epoch-worktree-B', requestId: createSubagentRequestId() }), 'invalid_request');
      await rejects(() => f.registry.command({ ...f.registry.getOwner(worktree.conversationId), requestId: worktreeRequest }, { type: 'abort' }), 'stale_runtime');
      await rejects(() => f.registry.command(null, { type: 'abort' }), 'stale_runtime');
      assert.equal(f.children.length, 2);
    });

    for (const stage of ['factory', 'start']) await check('慢 ' + stage + ' 等待不占全局 serialize，独立 child 可完成启动', async () => {
      const slow = fixture('slow-' + stage);
      const a = await slow.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: slow.workspace('worktree-A') });
      const b = await slow.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: slow.workspace('worktree-B') });
      const gate = Promise.withResolvers();
      (stage === 'factory' ? slow.factoryGates : slow.startGates).set('worktree-A', gate.promise);
      const pending = slow.registry.launchReserved({ conversationId: a.conversationId, requestId: a.requestId });
      try {
        await tick();
        const fast = await within(slow.registry.launchReserved({ conversationId: b.conversationId, requestId: b.requestId }));
        assert.ok(slow.registry.getOwner(fast.conversationId));
        assert.equal(slow.registry.liveCount(), 2);
        assert.equal(slow.children.find(child => child.context.workspace.workspaceId === 'worktree-B').startCalls, 1);
        assert.equal(slow.children.find(child => child.context.workspace.workspaceId === 'worktree-A').startCalls, stage === 'factory' ? 0 : 1);
      } finally { gate.resolve(); await pending; }
    });

    await check('shared-admission/hello 慢等待也在队列外，不阻止无关 workspace', async () => {
      const entered = Promise.withResolvers(), gate = Promise.withResolvers();
      const slow = fixture('slow-shared-admission', { sharedAdmission: async workspace => {
        if (workspace.workspaceId === 'project-A') { entered.resolve(); await gate.promise; }
        return () => true;
      } });
      const a = await slow.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: slow.workspace('project-A') });
      const b = await slow.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: slow.workspace('worktree-B') });
      const pending = slow.registry.launchReserved({ conversationId: a.conversationId, requestId: a.requestId });
      try {
        await entered.promise;
        const fast = await within(slow.registry.launchReserved({ conversationId: b.conversationId, requestId: b.requestId }));
        assert.ok(slow.registry.getOwner(fast.conversationId));
        assert.equal(slow.children.length, 1);
        assert.equal(slow.children[0].context.workspace.workspaceId, 'worktree-B');
        assert.equal(slow.registry.liveCount(), 2);
      } finally { gate.resolve(); await pending; }
      assert.equal(slow.children.length, 2);
    });
    await check('关闭等待同根启动证明的 B 不阻塞其他项目 C，也不提前释放 A', async () => {
      const { assertSharedSessionTools } = await import('../server/ordinary-sessions.js');
      const f = fixture('cancel-shared-wait', { sharedAdmission: assertSharedSessionTools });
      const reserve = name => f.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: f.workspace(name) });
      const launch = ({ requestId, conversationId }) => f.registry.launchReserved({ requestId, conversationId });
      const a = await reserve('project-A'), b = await reserve('project-A'), c = await reserve('project-B');
      const gate = Promise.withResolvers();
      f.factoryGates.set('project-A', gate.promise);
      const first = launch(a);
      await tick();
      const waiting = rejects(() => launch(b), 'stale_runtime');
      await tick();
      try {
        const closing = f.registry.close(f.registry.getOwner(b.conversationId));
        const third = await within(launch(c));
        await within(closing);
        await within(waiting);
        assert.ok(f.registry.getOwner(third.conversationId));
        assert.ok(f.registry.getOwner(a.conversationId));
        assert.equal(f.registry.getOwner(b.conversationId), null);
        assert.equal(f.registry.inUse(f.workspace('project-A').root), true);
        assert.equal(f.children[0].startCalls, 0);
      } finally { gate.resolve(); await first; await waiting; }
      await tick();
      assert.deepEqual(f.children.map(child => child.context.requestId), [a.requestId, c.requestId]);
      assert.equal(f.children[0].startCalls, 1);
    });

    await check('后端开始退出后迟到的 factory 只回收，不启动或提前释放租约', async () => {
      const f = fixture('factory-during-shutdown');
      const a = await f.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: f.workspace('project-A') });
      const gate = Promise.withResolvers();
      f.factoryGates.set('project-A', gate.promise);
      const pending = rejects(() => f.registry.launchReserved({ conversationId: a.conversationId, requestId: a.requestId }), 'stale_runtime');
      try {
        await tick();
        assert.equal(f.children.length, 1);
        await within(f.registry.prepareShutdown());
        assert.equal(f.registry.inUse(f.workspace('project-A').root), true);
      } finally { gate.resolve(); await pending; }
      assert.equal(f.children[0].startCalls, 0);
      assert.equal(f.children[0].disposeCalls, 1);
      assert.equal(f.registry.inUse(f.workspace('project-A').root), false);
    });

    await check('共享凭据失效后，只有原实例清理完成且无替代实例才可继续启动', async () => {
      const { assertSharedSessionTools } = await import('../server/ordinary-sessions.js');
      const blocked = fixture('shared-cleanup', { sharedAdmission: assertSharedSessionTools });
      const workspace = blocked.workspace('project-A');
      const launch = async () => {
        const { conversationId, requestId } = await blocked.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace });
        return blocked.registry.launchReserved({ conversationId, requestId });
      };
      const a = await launch();
      const gate = Promise.withResolvers();
      blocked.children[0].assertToolGuardReady = async () => () => blocked.children[0].context.isCurrent();
      blocked.factoryGates.set('project-A', gate.promise);
      const b = rejects(launch, 'tool_guard_unavailable');
      try {
        await tick();
        assert.equal(blocked.children.length, 2);
        blocked.failCleanup = true;
        await rejects(() => blocked.registry.close(blocked.registry.getOwner(a.conversationId)), 'cleanup_pending');
      } finally { blocked.failCleanup = false; gate.resolve(); await b; }
      assert.equal(blocked.children[1].startCalls, 0);
      assert.equal(blocked.registry.inUse(workspace.root), true);
    });

    await check('shared-admission 等待后失效的启动证明拒绝 factory，保留 reservation', async () => {
      const entered = Promise.withResolvers(), gate = Promise.withResolvers();
      let current = true;
      const stale = fixture('stale-shared-proof', { sharedAdmission: async () => {
        entered.resolve(); await gate.promise; return () => current;
      } });
      const task = await stale.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: stale.workspace('project-A') });
      const pending = rejects(() => stale.registry.launchReserved({ conversationId: task.conversationId, requestId: task.requestId }), 'tool_guard_unavailable');
      try { await entered.promise; current = false; }
      finally { gate.resolve(); await pending; }
      assert.equal(stale.children.length, 0);
      assert.equal(stale.registry.liveCount(), 0);
      assert.equal(stale.registry.inUse(stale.workspace('project-A').root), false);
      assert.equal(stale.registry.findByRequestId(task.requestId).conversationId, task.conversationId);
    });

    await check('factory 准备期间共享启动证明撤销，启动前重验并回收该 adapter', async () => {
      let current = true;
      const stale = fixture('stale-proof-after-factory', { sharedAdmission: async () => () => current });
      const task = await stale.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: stale.workspace('project-A') });
      const gate = Promise.withResolvers();
      stale.factoryGates.set('project-A', gate.promise);
      const pending = rejects(() => stale.registry.launchReserved({ conversationId: task.conversationId, requestId: task.requestId }), 'tool_guard_unavailable');
      try { await tick(); current = false; }
      finally { gate.resolve(); await pending; }
      assert.equal(stale.children.length, 1);
      assert.equal(stale.children[0].startCalls, 0);
      assert.equal(stale.children[0].disposeCalls, 1);
      assert.equal(stale.registry.liveCount(), 0);
    });

    for (const stage of ['factory', 'start']) await check(stage + ' 失败只清理本 child，保留幂等记录及兄弟 owner', async () => {
      const bad = fixture('failure-' + stage);
      const peer = await bad.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: bad.workspace('worktree-B') });
      await bad.registry.launchReserved({ conversationId: peer.conversationId, requestId: peer.requestId });
      await tick();
      const peerOwner = bad.registry.getOwner(peer.conversationId);
      const task = await bad.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: bad.workspace('worktree-A') });
      bad[stage === 'factory' ? 'failFactory' : 'failStart'] = 'worktree-A';
      const launches = await Promise.allSettled(Array.from({ length: 12 }, () => bad.registry.launchReserved({ conversationId: task.conversationId, requestId: task.requestId })));
      assert.ok(launches.every(result => result.status === 'rejected' && result.reason.code === 'fixture_' + stage + '_failed'));
      assert.equal(bad.children.length, 2);
      assert.equal(bad.registry.getOwner(task.conversationId), null);
      assert.deepEqual(bad.registry.getOwner(peer.conversationId), peerOwner);
      assert.equal(bad.registry.inUse(bad.workspace('worktree-A').root), false);
      assert.equal(bad.registry.liveCount(), 1);
      assert.equal(bad.registry.findByRequestId(task.requestId).conversationId, task.conversationId);
      const replay = await bad.registry.reserveInternal({ requestId: task.requestId, workspace: bad.workspace('worktree-A') });
      assert.equal(replay.conversationId, task.conversationId);
      assert.equal(bad.children.length, 2);
      const failedContext = bad.children.at(-1).context;
      assert.equal(failedContext.isCurrent(), false);
      const count = bad.events.length;
      bad.children.at(-1).emit({ type: 'agent_start' });
      assert.equal(bad.events.length, count);
      await bad.registry.dispose();
      bad.reopen();
      assert.equal(bad.registry.findByRequestId(task.requestId).conversationId, task.conversationId);
      assert.equal(bad.registry.liveCount(), 0);
      assert.equal(bad.children.length, 2);
    });
    await check('清理未确认时保留原 lease，重放 launch 不另起 child', async () => {
      const bad = fixture('cleanup');
      const task = await bad.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: bad.workspace('worktree-A') });
      bad.failStart = 'worktree-A';
      bad.failCleanup = true;
      await rejects(() => bad.registry.launchReserved({ conversationId: task.conversationId, requestId: task.requestId }), 'fixture_start_failed');
      assert.equal(bad.registry.inUse(bad.workspace('worktree-A').root), true);
      assert.equal(bad.registry.findByRequestId(task.requestId).item.lifecycle, 'disposing');
      await rejects(() => bad.registry.launchReserved({ conversationId: task.conversationId, requestId: task.requestId }), 'cleanup_pending');
      assert.equal(bad.children.length, 1);
      bad.failCleanup = false;
      await bad.registry.closeAll();
      assert.equal(bad.registry.inUse(bad.workspace('worktree-A').root), false);
    });
    await check('活跃 worktree 仍独占，内部 reservation 不能绕过公开租约', async () => {
      const exclusive = fixture('exclusive');
      const workspace = exclusive.workspace('worktree-A');
      await exclusive.registry.start({ id: workspace.workspaceId, epoch: workspace.workspaceEpoch });
      const task = await exclusive.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace });
      await rejects(() => exclusive.registry.launchReserved({ conversationId: task.conversationId, requestId: task.requestId }), 'workspace_in_use');
      assert.equal(exclusive.children.length, 1);
      assert.equal(exclusive.registry.findByRequestId(task.requestId).owner, null);
    });
    await check('维护与失效 workspace 在 reserve/launch 均失败关闭', async () => {
      const guarded = fixture('guarded');
      const task = await guarded.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: guarded.workspace('project-A') });
      guarded.blocked = 'maintenance';
      await rejects(() => guarded.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: guarded.workspace('project-B') }), 'maintenance');
      await rejects(() => guarded.registry.launchReserved({ conversationId: task.conversationId, requestId: task.requestId }), 'maintenance');
      guarded.blocked = null;
      guarded.workspaces.set('project-A', { ...guarded.workspace('project-A'), workspaceEpoch: 'replaced' });
      await rejects(() => guarded.registry.launchReserved({ conversationId: task.conversationId, requestId: task.requestId }), 'stale_workspace');
      assert.equal(guarded.children.length, 0);
      assert.equal(guarded.registry.findByRequestId(task.requestId).conversationId, task.conversationId);
    });
    await check('factory 等待期间 workspace 变化时不启动，旧 callback 不串新 owner', async () => {
      const raced = fixture('workspace-race');
      const task = await raced.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: raced.workspace('worktree-A') });
      const gate = Promise.withResolvers();
      raced.factoryGates.set('worktree-A', gate.promise);
      const pending = rejects(() => raced.registry.launchReserved({ conversationId: task.conversationId, requestId: task.requestId }), 'stale_workspace');
      try {
        await tick();
        raced.workspaces.set('worktree-A', { ...raced.workspace('worktree-A'), workspaceEpoch: 'replaced' });
      } finally { gate.resolve(); await pending; }
      assert.equal(raced.children[0].startCalls, 0);
      assert.equal(raced.children[0].disposeCalls, 1);
      assert.equal(raced.registry.liveCount(), 0);
    });
    await check('reserve 写盘失败不留下内存幽灵或覆盖原 manifest', async () => {
      const broken = fixture('save-failure');
      const task = await broken.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: broken.workspace('worktree-A') });
      const file = path.join(broken.options.dataDir, 'conversations.json');
      const original = fs.readFileSync(file);
      fs.renameSync(file, file + '.saved');
      fs.mkdirSync(file);
      const requestId = createSubagentRequestId();
      try {
        await rejects(() => broken.registry.reserveInternal({ requestId, workspace: broken.workspace('worktree-B') }), 'metadata_write_failed');
        assert.equal(broken.registry.findByRequestId(requestId), null);
        assert.equal(broken.registry.snapshot().items.length, 1);
      } finally { fs.rmdirSync(file); fs.renameSync(file + '.saved', file); }
      assert.deepEqual(fs.readFileSync(file), original);
      assert.equal(broken.registry.findByRequestId(task.requestId).conversationId, task.conversationId);
      assert.equal(broken.children.length, 0);
    });
    await check('UUIDv8 内部 namespace 与普通 v4 分离，生成器保留随机唯一身份', async () => {
      const ids = Array.from({ length: 128 }, createSubagentRequestId);
      assert.equal(new Set(ids).size, ids.length);
      assert.ok(ids.every(isSubagentRequestId));
      assert.equal(isSubagentRequestId(randomUUID()), false);
      assert.equal(SUBAGENT_EXECUTION_PROFILE_KIND, 'subagent');
      await rejects(() => f.registry.reserveInternal({ requestId: randomUUID(), workspace: f.workspace('project-A') }), 'invalid_request');
      await rejects(() => f.registry.launchReserved({ requestId: randomUUID(), conversationId: project.conversationId }), 'invalid_request');
    });
    await check('普通 openProjectSession 不接受内部 v8 key，不得认领或启动 reservation', async () => {
      const before = f.children.length;
      await rejects(() => f.registry.openProjectSession({ requestId: projectRequest, workspace: f.workspace('project-A') }), 'invalid_request');
      await rejects(() => f.registry.openProjectSession({ requestId: createSubagentRequestId(), workspace: f.workspace('project-B'), sessionId: 'native-spoof' }), 'invalid_request');
      assert.equal(f.children.length, before);
      assert.equal(f.registry.findByRequestId(projectRequest).owner, null);
    });
    await check('缺 resolver 仍可 reserve/冷读，但内部 launch 与普通 resume 均拒绝执行', async () => {
      const missing = fixture('missing-resolver', { resolveExecutionProfile: null });
      const task = await missing.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: missing.workspace('worktree-A') });
      await rejects(() => missing.registry.launchReserved({ requestId: task.requestId, conversationId: task.conversationId }), 'execution_profile_unavailable');
      await missing.registry.dispose();
      missing.reopen();
      assert.equal(missing.registry.findByRequestId(task.requestId).conversationId, task.conversationId);
      await rejects(() => missing.registry.resume(task.conversationId), 'execution_profile_unavailable');
      await rejects(() => missing.registry.launchReserved({ requestId: task.requestId, conversationId: task.conversationId }), 'execution_profile_unavailable');
      assert.equal(missing.children.length, 0);
      assert.equal(missing.registry.liveCount(), 0);
      assert.equal(missing.registry.inUse(missing.workspace('worktree-A').root), false);
    });
    await check('冷恢复缺 task/policy、错误 kind/绑定/leaf/工具策略，全部在 factory 前失败关闭', async () => {
      const policy = fixture('invalid-profile');
      const task = await policy.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: policy.workspace('project-A') });
      const good = profile(task.requestId);
      const invalid = [null, {}, { ...good, kind: 'native-subagent' }, { ...good, kind: 'ordinary' },
        { ...good, taskId: createSubagentRequestId() }, { ...good, leaf: false }, { ...good, access: 'all' },
        { ...good, builtinTools: undefined }, { ...good, builtinTools: ['bash'] },
        { ...good, builtinTools: ['read', 'mcp'] }, { ...good, builtinTools: ['read', 'read'] }, { ...good, extra: true }];
      for (const value of invalid) {
        await policy.registry.dispose();
        policy.options.resolveExecutionProfile = async () => value;
        policy.reopen();
        await rejects(() => policy.registry.resume(task.conversationId), 'execution_profile_unavailable');
        assert.equal(policy.registry.findByRequestId(task.requestId).conversationId, task.conversationId);
        assert.equal(policy.children.length, 0);
        assert.equal(policy.registry.liveCount(), 0);
      }
      await policy.registry.dispose();
      const observed = [];
      policy.options.resolveExecutionProfile = async target => { observed.push(target); return good; };
      policy.reopen();
      await policy.registry.resume(task.conversationId);
      await tick();
      assert.equal(policy.children.length, 1);
      assert.equal(observed[0].requestId, task.requestId);
      assert.equal(observed[0].conversationId, task.conversationId);
      assert.deepEqual(observed[0].workspace, policy.workspace('project-A'));
      assert.equal(policy.children[0].context.requestId, task.requestId);
      assert.deepEqual(policy.children[0].context.executionProfile, good);
      assert.equal(Object.isFrozen(policy.children[0].context.executionProfile), true);
      assert.equal(Object.isFrozen(policy.children[0].context.executionProfile.builtinTools), true);
      const saved = JSON.parse(fs.readFileSync(path.join(policy.options.dataDir, 'conversations.json')));
      assert.equal(saved.version, 1);
      assert.equal(Object.hasOwn(saved.items[0], 'executionProfile'), false);
      assert.equal(Object.hasOwn(saved.items[0], 'parentTaskId'), false);
    });
    await check('普通 v4 项目会话在缺 resolver 时仍可打开、冷恢复且不强塞 child profile', async () => {
      const ordinary = fixture('ordinary-compatible', { resolveExecutionProfile: null });
      const requestId = randomUUID();
      // Cold recovery concerns a retained native identity; an unsent new draft
      // deliberately has no permanent Registry row after backend restart.
      const opened = await ordinary.registry.openProjectSession({ workspace: ordinary.workspace('project-A'), requestId, sessionId: 'native-ordinary-compatible' });
      await tick();
      await ordinary.registry.dispose();
      ordinary.reopen();
      await ordinary.registry.resume(opened.conversationId);
      await tick();
      assert.equal(ordinary.children.length, 2);
      assert.equal(ordinary.children[1].context.requestId, requestId);
      assert.equal(ordinary.children[1].context.executionProfile, null);
      assert.ok(ordinary.registry.getOwner(opened.conversationId));
    });
    await check('reserve 捕获参数副本，排队期间原 args 变化不改变持久身份', async () => {
      const entered = Promise.withResolvers(), gate = Promise.withResolvers();
      const isolated = fixture('input-race', { admission: async (_args, action, target) => {
        entered.resolve(); await gate.promise; return action({ ...target.workspace });
      } });
      const requestId = createSubagentRequestId(), workspace = isolated.workspace('worktree-A');
      const expected = { ...workspace };
      const args = { requestId, workspace };
      const pending = isolated.registry.reserveInternal(args);
      try {
        await entered.promise;
        args.requestId = createSubagentRequestId();
        args.workspace.cwd = dir;
        args.workspace.workspaceEpoch = 'mutated';
      } finally { gate.resolve(); }
      const saved = await pending;
      assert.equal(saved.requestId, requestId);
      assert.deepEqual(saved.item.workspace, expected);
      assert.equal(isolated.children.length, 0);
    });
    await check('factory 在飞时失效只回收自身，返回的迟到 adapter 不得启动', async () => {
      const invalidated = fixture('internal-invalidate');
      const task = await invalidated.registry.reserveInternal({ requestId: createSubagentRequestId(), workspace: invalidated.workspace('worktree-A') });
      const gate = Promise.withResolvers();
      invalidated.factoryGates.set('worktree-A', gate.promise);
      const pending = rejects(() => invalidated.registry.launchReserved({ requestId: task.requestId, conversationId: task.conversationId }), 'stale_runtime');
      let cleanup;
      try {
        await tick();
        cleanup = invalidated.registry.invalidateWorkspace('worktree-A');
        assert.equal(invalidated.registry.inUse(invalidated.workspace('worktree-A').root), true);
      } finally { gate.resolve(); await Promise.all([pending, cleanup]); }
      assert.equal(invalidated.children[0].startCalls, 0);
      assert.equal(invalidated.children[0].disposeCalls, 1);
      assert.equal(invalidated.registry.liveCount(), 0);
      assert.equal(invalidated.registry.findByRequestId(task.requestId).conversationId, task.conversationId);
    });
    await check('历史已有重复 requestId 不猜测归属，查询/reserve/launch 全部冲突', async () => {
      const ambiguous = fixture('ambiguous');
      const requestId = createSubagentRequestId();
      const task = await ambiguous.registry.reserveInternal({ requestId, workspace: ambiguous.workspace('worktree-A') });
      await ambiguous.registry.dispose();
      const file = path.join(ambiguous.options.dataDir, 'conversations.json');
      const saved = JSON.parse(fs.readFileSync(file));
      saved.items.push({ ...saved.items[0], conversationId: randomUUID(), workspace: ambiguous.workspace('worktree-B') });
      fs.writeFileSync(file, JSON.stringify(saved));
      ambiguous.reopen();
      assert.throws(() => ambiguous.registry.findByRequestId(requestId), error => error.code === 'idempotency_conflict');
      await rejects(() => ambiguous.registry.reserveInternal({ requestId, workspace: ambiguous.workspace('worktree-A') }), 'idempotency_conflict');
      await rejects(() => ambiguous.registry.launchReserved({ conversationId: task.conversationId, requestId }), 'idempotency_conflict');
      assert.equal(ambiguous.children.length, 0);
      assert.equal(JSON.parse(fs.readFileSync(file)).items.length, 2);
    });
  } finally {
    await Promise.allSettled(instances.map(instance => instance.dispose()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`Native subagent registry: ${checks}/${checks}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
