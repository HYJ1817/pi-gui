const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
let checks = 0;
async function check(name, fn) { await fn(); checks++; console.log('  ok  ' + name); }
const tick = () => new Promise(resolve => setImmediate(resolve));
(async () => {
  let createRuntimeRegistry;
  try { ({ createRuntimeRegistry } = await import('../server/runtime-registry.js')); } catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
  await check('独立 registry 可用', () => assert.equal(typeof createRuntimeRegistry, 'function'));
  await require('./runtime-pull-request-checks.cjs')(check);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p32-runtime-registry-'));
  const events = [], contexts = new Map(), adapters = [], workspaces = new Map();
  for (const id of ['A', 'B', 'C']) { const cwd = path.join(dir, id); fs.mkdirSync(cwd); workspaces.set(id, { projectId: 'project', repoId: 'repo', workspaceId: id, workspaceEpoch: 'epoch-' + id, cwd, root: cwd, branch: id }); }
  let external = 0, blocked = false, hold = null, spawnCount = 0;
  const options = { dataDir: dir, publish: e => events.push(e), externalCount: () => external,
    beforeStart: () => blocked ? 'maintenance' : null,
    resolveWorkspace: async args => { if (hold) await hold; const w = workspaces.get(args.id); if (!w || args.epoch !== w.workspaceEpoch) throw Object.assign(Error(), { code: 'stale_workspace' }); return { ...w }; },
    validateWorkspace: async w => { if (hold) await hold; if (workspaces.get(w.workspaceId)?.workspaceEpoch !== w.workspaceEpoch) throw Object.assign(Error(), { code: 'stale_workspace' }); },
    factory: async (context, emit) => {
      spawnCount++; contexts.set(context.owner.conversationId, context);
      let status = { state: 'starting', bridgeRun: 1 }, disposed = false, sessionId = null;
      const commands = [], adapter = { commands, context, emit, start() { status.state = 'ready'; sessionId = 'native-' + context.owner.workspaceId; emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
        getState: () => ({ ...status, piRunning: !disposed, stop: null }),
        send: cmd => { commands.push(cmd); }, abortAndWait: async () => { commands.push({ type: 'abort' }); return { ok: true, evidence: 'pi-abort-response' }; },
        request: async cmd => cmd.type === 'get_state' ? { sessionId, isStreaming: false } : { messages: [] },
        dispose: async () => { disposed = true; }, cleanupConfirmed: () => disposed };
      adapters.push(adapter); return adapter;
    } };
  let registry = createRuntimeRegistry(options);
  const reject = (fn, code) => assert.rejects(fn, e => e.code === code);
  const start = (id, extra = {}) => registry.start({ id, epoch: 'epoch-' + id, ...extra });
  function controlled(name, { locator = () => null, cleanup = async () => {}, beforeAdapter = async () => {},
    validateWorkspace, admission, beforeCommand, adapterExtra = null, sessionTitle, compactionCheckMs } = {}) {
    const scopedEvents = [], children = [];
    const w = { ...workspaces.get('A') };
    const instance = createRuntimeRegistry({ dataDir: path.join(dir, name), resolveWorkspace: async () => ({ ...w }),
      validateWorkspace, admission, beforeCommand, sessionTitle, compactionCheckMs, publish: e => scopedEvents.push(e),
      factory: async (context, emit) => {
        const index = children.length; let disposed = false;
        const adapter = { emit, context, disposeCalls: 0,
          start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
          request: async () => ({ sessionId: 'native-controlled-A' }),
          getState: () => ({ state: 'ready', stop: null }), send() {},
          sessionLocator: () => locator(index),
          async dispose() { adapter.disposeCalls++; await cleanup(index); disposed = true; },
          cleanupConfirmed: () => disposed, ...(adapterExtra || {}) };
        children.push(adapter); await beforeAdapter(index); return adapter;
      } });
    return { instance, children, events: scopedEvents, workspace: w };
  }
  try {
    await check('列举不 spawn', () => { assert.equal(registry.snapshot().items.length, 0); assert.equal(spawnCount, 0); });
    await check('组件内部提交复用原生 prompt followUp，保留普通忙碌拒绝与 Stop/owner 闸门', async () => {
      const f = controlled('widget-follow-up');
      try {
        await f.instance.start({}); await tick();
        const owner = f.instance.snapshot().items[0].owner, child = f.children[0], sent = [];
        child.send = (cmd, { beforeSend }) => { beforeSend(); sent.push(cmd); };
        const submit = message => f.instance.command(owner, { type: 'prompt', message }, { queueIfBusy: true });
        await submit('idle widget input');
        assert.equal(sent[0].type, 'prompt'); assert.equal(sent[0].streamingBehavior, 'followUp');
        child.emit({ type: 'agent_start' });
        await reject(() => f.instance.command(owner, { type: 'prompt', message: 'ordinary input' }), 'runtime_busy');
        await submit('busy widget input');
        assert.equal(sent[1].streamingBehavior, 'followUp'); assert.equal(sent.length, 2);
        await reject(() => f.instance.command({ ...owner, runtimeGeneration: 'retired' },
          { type: 'prompt', message: 'stale' }, { queueIfBusy: true }), 'stale_runtime');
        let stopped;
        child.abortAndWait = () => new Promise(resolve => { stopped = resolve; });
        const stopping = f.instance.command(owner, { type: 'abort' });
        await tick();
        await reject(() => submit('during stop'), 'stop_in_progress'); assert.equal(sent.length, 2);
        stopped({ ok: true, evidence: 'fixture-stop' }); await stopping;
        await submit('after stop'); assert.equal(sent.length, 3);
      } finally { await f.instance.dispose(); }
    });
    await check('P5 停止必须命中可见运行，重复和过期请求均不得触碰后继轮次', async () => {
      const f = controlled('reconnect-stop');
      try {
        await f.instance.start({}); await tick();
        const item = () => f.instance.snapshot().items[0], { owner } = item(), child = f.children[0];
        let finish, calls = 0;
        child.abortAndWait = cmd => {
          assert.deepEqual(cmd, { type: 'abort' });
          calls++;
          return new Promise(resolve => { finish = resolve; });
        };
        const stop = stopTarget => f.instance.command(owner, { type: 'abort' }, { stopTarget });
        await f.instance.command(owner, { type: 'prompt', message: 'first' });
        const first = item().stopTarget;
        assert.ok(first);
        child.emit({ type: 'agent_start' });
        assert.equal(item().stopTarget, first);
        child.emit({ type: 'agent_settled' });
        await f.instance.command(owner, { type: 'prompt', message: 'second' });
        const second = item().stopTarget;
        assert.notEqual(second, first);
        await reject(() => stop(first), 'stale_runtime');
        await reject(() => stop(null), 'stale_runtime');
        assert.equal(calls, 0);
        const pending = stop(second);
        await reject(() => stop(second), 'stop_in_progress');
        assert.equal(calls, 1);
        finish({ ok: true });
        await pending;
        await reject(() => stop(second), 'stale_runtime');
        assert.equal(calls, 1);
      } finally { await f.instance.dispose(); }
    });
    await check('手动压缩独占当前会话，匹配应答释放，失败不污染生成状态', async () => {
      const f = controlled('manual-compact');
      try {
        await f.instance.start({}); await tick();
        const item = () => f.instance.snapshot().items[0], owner = item().owner, child = f.children[0];
        const sent = [];
        child.send = async (cmd, { beforeSend }) => { beforeSend(); sent.push(cmd); };
        const compact = () => f.instance.command(owner, { type: 'compact', branchEpoch: item().execution.branchEpoch });
        const prompt = () => f.instance.command(owner, { type: 'prompt', message: 'next task' });
        await compact();
        assert.equal(item().compacting, true);
        await reject(compact, 'runtime_busy'); await reject(prompt, 'runtime_busy');
        child.emit({ type: 'response', command: 'compact', id: 'unrelated', success: false });
        assert.equal(item().compacting, true); assert.equal(sent.length, 1);
        child.emit({ type: 'compaction_start', reason: 'manual' });
        child.emit({ type: 'compaction_end', reason: 'manual', compactionCode: 'too_small' });
        child.emit({ type: 'response', command: 'compact', id: sent[0].id, success: false });
        assert.ok(!item().compacting); assert.equal(item().error, null); assert.equal(item().activity, 'idle');
        await prompt(); await reject(compact, 'runtime_busy');
        child.emit({ type: 'agent_start' }); child.emit({ type: 'agent_end' });
        await reject(compact, 'runtime_busy');
        child.emit({ type: 'agent_settled' });
        child.send = () => { throw Error('fixture send failed'); };
        await assert.rejects(compact, /fixture send failed/);
        assert.ok(!item().compacting);
      } finally { await f.instance.dispose(); }
    });
    await check('手动压缩缺少回执，结束事件和 Stop 后仍可继续发送', async () => {
      const f = controlled('compact-missing-response');
      try {
        await f.instance.start({}); await tick();
        const item = () => f.instance.snapshot().items[0], owner = item().owner, child = f.children[0];
        const sent = [];
        child.send = (cmd, { beforeSend }) => { beforeSend(); sent.push(cmd.type); };
        child.request = async () => ({ sessionId: owner.sessionId, isCompacting: false, isStreaming: false, pendingMessageCount: 0 });
        child.abortAndWait = async () => ({ ok: true, evidence: 'abort-response' });
        await f.instance.command(owner, { type: 'compact', branchEpoch: item().execution.branchEpoch });
        child.emit({ type: 'compaction_start', reason: 'manual', bridgeRun: 1 });
        child.emit({ type: 'compaction_end', reason: 'manual', bridgeRun: 1, success: true });
        assert.equal((await f.instance.command(owner, { type: 'abort' })).ok, true);
        await f.instance.command(owner, { type: 'prompt', message: '继续' });
        assert.deepEqual(sent, ['compact', 'prompt']);
        assert.ok(!item().compacting);
      } finally { await f.instance.dispose(); }
    });
    await check('手动压缩的停止被拒绝或抛错且没有 Stop 屏障，原生空闲后允许继续发送', async () => {
      for (const throws of [true, false]) {
        const f = controlled('compact-stop-failed-' + throws);
        try {
          await f.instance.start({}); await tick();
          const item = () => f.instance.snapshot().items[0], owner = item().owner, child = f.children[0];
          let active = true;
          child.request = async () => ({ sessionId: owner.sessionId, isCompacting: active, isStreaming: false, pendingMessageCount: 0 });
          child.abortAndWait = async () => {
            if (throws) throw Error('parent stop failed');
            return { ok: false, code: 'stop_unconfirmed' };
          };
          await f.instance.command(owner, { type: 'compact', branchEpoch: item().execution.branchEpoch });
          child.emit({ type: 'compaction_start', reason: 'manual' });
          const stop = f.instance.command(owner, { type: 'abort', compactionId: item().compactionId });
          if (throws) await assert.rejects(stop, /parent stop failed/);
          else assert.equal((await stop).ok, false);
          await reject(() => f.instance.command(owner, { type: 'prompt' }), 'runtime_busy');
          active = false;
          child.emit({ type: 'compaction_end', reason: 'manual' }); await tick();
          assert.equal(item().compacting, false);
          assert.equal(item().activity, 'idle');
          await f.instance.command(owner, { type: 'prompt', message: '继续' });
        } finally { await f.instance.dispose(); }
      }
    });
    await check('自动和扩展压缩结束前停止失败，保留原回合并按真实结算继续', async () => {
      for (const reason of ['overflow', 'threshold', 'manual']) {
        const f = controlled('native-stop-failed-' + reason);
        try {
          await f.instance.start({}); await tick();
          const item = () => f.instance.snapshot().items[0], owner = item().owner, child = f.children[0];
          const running = reason !== 'manual';
          if (running) child.emit({ type: 'agent_start' });
          child.emit({ type: 'compaction_start', reason });
          const id = item().compactionId;
          child.emit({ type: 'compaction_start', reason });
          assert.equal(item().compactionId, id);
          child.abortAndWait = async () => ({ ok: false, code: 'stop_unconfirmed' });
          await f.instance.command(owner, { type: 'abort', compactionId: id });
          assert.equal(item().activity, running ? 'running' : 'idle');
          for (const type of ['prompt', 'steer', 'follow_up', 'compact']) {
            const cmd = type === 'compact' ? { type, branchEpoch: item().execution.branchEpoch, customInstructions: 'blocked' } : { type, message: 'blocked' };
            await reject(() => f.instance.command(owner, cmd), 'runtime_busy');
          }
          child.emit({ type: 'compaction_end', reason, willRetry: running });
          assert.equal(item().compacting, false);
          if (running) {
            assert.equal(item().activity, 'running');
            await reject(() => f.instance.command(owner, { type: 'prompt' }), 'runtime_busy');
            child.emit({ type: 'agent_settled' }); await tick();
          }
          assert.equal(item().activity, 'idle');
          await f.instance.command(owner, { type: 'prompt', message: '继续' });
        } finally { await f.instance.dispose(); }
      }
    });
    await check('同一手动压缩的应答先到而停止失败，迟到停止也不能清除新任务', async () => {
      const f = controlled('compact-stop-race');
      try {
        await f.instance.start({}); await tick();
        const item = () => f.instance.snapshot().items[0], owner = item().owner, child = f.children[0];
        await f.instance.command(owner, { type: 'compact', branchEpoch: item().execution.branchEpoch });
        const first = item().compactionId;
        child.abortAndWait = async () => {
          child.emit({ type: 'response', command: 'compact', success: true, id: first });
          throw Error('parent failed');
        };
        await assert.rejects(f.instance.command(owner, { type: 'abort', compactionId: first }), /parent failed/);
        assert.equal(item().activity, 'idle');
        await f.instance.command(owner, { type: 'compact', branchEpoch: item().execution.branchEpoch });
        const second = item().compactionId;
        await reject(() => f.instance.command(owner, { type: 'abort', compactionId: first }), 'stale_runtime');
        child.emit({ type: 'response', command: 'compact', success: true, id: first });
        assert.notEqual(second, first); assert.equal(item().compactionId, second);
        let finish;
        child.abortAndWait = () => new Promise(resolve => { finish = resolve; });
        const stopping = f.instance.command(owner, { type: 'abort', compactionId: second });
        child.emit({ type: 'stop_state', pending: false, state: 'stopped' });
        await f.instance.command(owner, { type: 'prompt', message: '下一轮' });
        finish({ ok: true }); await stopping;
        assert.equal(item().activity, 'running');
        await reject(() => f.instance.command(owner, { type: 'prompt' }), 'runtime_busy');
      } finally { await f.instance.dispose(); }
    });
    await check('压缩超时只触发核对，预检空闲、错会话、模拟丢包、排队或字段缺失均保持占用', async () => {
      const f = controlled('compact-state-readback', { compactionCheckMs: 5 });
      const waitUntil = async condition => {
        const deadline = Date.now() + 3000;
        while (!condition()) {
          if (Date.now() >= deadline) assert.fail('等待原生压缩状态超时');
          await new Promise(resolve => setTimeout(resolve, 5));
        }
      };
      try {
        await f.instance.start({}); await tick();
        const item = () => f.instance.snapshot().items[0], owner = item().owner, child = f.children[0];
        const idle = { sessionId: owner.sessionId, isCompacting: false, isStreaming: false, pendingMessageCount: 0 };
        let probe, reads = 0;
        child.request = (cmd, options) => {
          assert.equal(cmd.type, 'get_state'); assert.equal(options.strict, true);
          return new Promise(resolve => { reads++; probe = resolve; });
        };
        await f.instance.command(owner, { type: 'compact', branchEpoch: item().execution.branchEpoch });
        const id = item().compactionId;
        await waitUntil(() => reads === 1);
        const respond = async state => {
          const count = reads;
          probe(state);
          await waitUntil(() => reads > count);
          assert.equal(item().compactionId, id);
          assert.equal(f.instance.busy(), true); assert.equal(f.instance.updateBusy(), true);
        };
        await respond(idle);
        assert.equal(item().compactionUnconfirmed, true);
        child.emit({ type: 'compaction_end', reason: 'manual' }); // A late end may belong to a prior request.
        await respond(idle); await respond(idle);
        await respond({ ...idle, isCompacting: true });
        assert.equal(item().compactionUnconfirmed, false);
        for (const state of [null, { ...idle, sessionId: 'other' }, { ...idle, isCompacting: undefined },
          { ...idle, isStreaming: true }, { ...idle, pendingMessageCount: 1 }, { ...idle, pendingMessageCount: undefined }]) {
          await respond(state);
          await reject(() => f.instance.command(owner, { type: 'prompt', message: 'blocked' }), 'runtime_busy');
        }
        probe(idle); await waitUntil(() => !item().compacting);
        assert.equal(f.instance.busy(), false); assert.equal(f.instance.updateBusy(), false);
        await f.instance.command(owner, { type: 'prompt', message: '恢复' });
      } finally { await f.instance.dispose(); }
    });
    await check('压缩结束读回与退出换代交错，旧进程事件及异步结果不影响新请求', async () => {
      const f = controlled('compact-exit');
      try {
        await f.instance.start({}); await tick();
        const item = () => f.instance.snapshot().items[0], owner = item().owner, child = f.children[0];
        const read = child.request;
        let release;
        child.request = () => new Promise(resolve => { release = resolve; });
        await f.instance.command(owner, { type: 'compact', branchEpoch: item().execution.branchEpoch });
        const first = item().compactionId;
        child.emit({ type: 'compaction_start', reason: 'manual', bridgeRun: 1 });
        child.emit({ type: 'compaction_end', reason: 'manual', bridgeRun: 1 });
        child.emit({ type: 'bridge_status', state: 'exited', bridgeRun: 1 });
        child.emit({ type: 'compaction_start', reason: 'manual', bridgeRun: 1 });
        assert.equal(item().compacting, false);
        child.request = read;
        child.emit({ type: 'bridge_status', state: 'ready', bridgeRun: 2 }); await tick();
        const next = item().owner;
        await reject(() => f.instance.command(owner, { type: 'abort' }), 'stale_runtime');
        await f.instance.command(next, { type: 'compact', branchEpoch: item().execution.branchEpoch });
        const second = item().compactionId;
        child.emit({ type: 'response', command: 'compact', id: first, success: true, bridgeRun: 1 });
        release({ sessionId: owner.sessionId, isCompacting: false, isStreaming: false, pendingMessageCount: 0 }); await tick();
        assert.equal(item().compactionId, second);
        await reject(() => f.instance.command(next, { type: 'prompt' }), 'runtime_busy');
      } finally { await f.instance.dispose(); }
    });
    await check('委派带回在 RPC 停止守卫和候选任务准入拒绝时均能证明零发送', async () => {
      let blocked = null, stopping = false;
      const f = controlled('prompt-blocked', { beforeCommand: () => blocked });
      try {
        await f.instance.start({}); await tick();
        const owner = f.instance.snapshot().items[0].owner, child = f.children[0], sent = [];
        const submit = (confirmPrompt = true) => f.instance.command(owner,
          { type: 'prompt', message: 'return' }, { confirmPrompt });
        child.captureCommandGuard = () => () => {
          if (stopping) throw Object.assign(Error('stop'), { code: 'stop_in_progress' });
        };
        child.send = (cmd, { beforeSend }) => {
          beforeSend();
          sent.push(cmd);
          child.emit({ type: 'response', command: 'prompt', success: true, id: cmd.id, data: { disposition: 'started' } });
        };
        const refused = { ok: false, notSent: true, reason: 'runtime_busy' };
        stopping = true;
        const guard = await submit();
        stopping = false;
        blocked = 'runtime_busy';
        const candidate = await submit();
        assert.deepEqual({ guard, candidate }, {
          guard: { ...refused, reason: 'stop_in_progress' }, candidate: refused,
        });
        blocked = 'maintenance';
        await reject(submit, 'maintenance');
        blocked = null;
        assert.equal(sent.length, 0);
        assert.deepEqual(await submit(), { ok: true, disposition: 'started' });
        assert.equal(sent.length, 1);
      } finally { await f.instance.dispose(); }
    });
    await check('委派带回跨过完整 Stop 仅在身份仍有效且发送前允许手动重试', async () => {
      const { createRpcBridge } = await import('../server/rpc-bridge.js');
      const { EventEmitter } = require('node:events'), { PassThrough } = require('node:stream');
      const pi = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {},
      });
      const writes = [];
      pi.stdin.on('data', line => {
        const { type, id } = JSON.parse(line);
        writes.push(type);
        const data = { get_state: { sessionId: 'native-controlled-A', isStreaming: false, isCompacting: false, pendingMessageCount: 0 },
          clear_queue: { steering: [], followUp: [] }, abort: {}, prompt: { disposition: 'started' } }[type];
        assert.ok(data, type);
        setImmediate(() => pi.stdout.write(JSON.stringify({ type: 'response', command: type, id, success: true, data }) + '\n'));
      });
      let gate, workspaceGeneration = 1, authorized = true;
      const f = controlled('prompt-stop-generation', { validateWorkspace: () => {
        if (gate) { gate.entered = true; return gate.promise; }
      } });
      const rpc = createRpcBridge({
        runtime: { getCurrentCwd: () => f.workspace.cwd, getWorkspaceGeneration: () => workspaceGeneration, isShuttingDown: () => false },
        publish: event => f.children[0].emit(event), piBin: 'fixture-pi', isWin: false, env: {}, spawnProcess: () => pi,
      });
      try {
        await f.instance.start({}); await tick();
        await rpc.start(); pi.emit('spawn'); await tick();
        assert.equal(rpc.getState().bridgeState, 'ready');
        const { owner, execution } = f.instance.snapshot().items[0], child = f.children[0], sent = [];
        const prompt = { type: 'prompt', message: 'return' };
        const submit = (confirmPrompt = true) => f.instance.command(owner, prompt, {
          confirmPrompt, requestConnected: () => authorized && f.instance.isExecutionBranchCurrent(owner, execution.branchEpoch),
        });
        const stop = () => f.instance.command(owner, { type: 'abort' });
        child.captureCommandGuard = rpc.captureCommandGuard;
        child.abortAndWait = rpc.abortAndWait;
        child.send = (cmd, { beforeSend }) => {
          sent.push(cmd); beforeSend(); rpc.send(cmd);
        };
        async function crossStop({ alreadyStopping = false, confirmPrompt = true, invalidate } = {}) {
          gate = Promise.withResolvers();
          const stopping = alreadyStopping && stop();
          const pending = submit(confirmPrompt);
          try {
            assert.equal(gate.entered, true);
            assert.equal(Boolean(rpc.stopState()), alreadyStopping);
            assert.equal((await (stopping || stop())).ok, true);
            assert.equal(rpc.stopState(), null);
            invalidate?.();
          } finally { gate.resolve(); gate = null; }
          return pending;
        }
        const refused = { ok: false, notSent: true, reason: 'stop_in_progress' };
        const results = [];
        for (const alreadyStopping of [true, false]) {
          results.push(await crossStop({ alreadyStopping }).catch(error => error.code));
        }
        assert.equal(sent.length, 0);
        assert.deepEqual(results, [refused, refused]);
        const send = child.send;
        async function adapterStop({ invalidate, afterWrite = false } = {}) {
          const entered = Promise.withResolvers(), release = Promise.withResolvers();
          child.send = async (cmd, { beforeSend }) => {
            if (afterWrite) { beforeSend(); sent.push(cmd); }
            entered.resolve();
            await release.promise;
            // The tool proof may expire before session-runtime invokes
            // its own RPC guard. The error code alone is not evidence.
            throw Object.assign(Error('fixture'), { code: 'stale_runtime' });
          };
          const pending = submit();
          try {
            await entered.promise;
            assert.equal((await stop()).ok, true);
            invalidate?.();
          } finally { release.resolve(); child.send = send; }
          return pending;
        }
        assert.deepEqual(await adapterStop(), refused);
        assert.equal(sent.length, 0);
        await reject(() => adapterStop({ invalidate: () => { workspaceGeneration++; } }), 'stale_runtime');
        await reject(() => adapterStop({ invalidate: () => { authorized = false; } }), 'stale_runtime');
        authorized = true;
        assert.equal(sent.length, 0);
        await assert.rejects(crossStop({ confirmPrompt: false }), error => {
          assert.deepEqual({ ...error }, { code: 'stale_runtime' });
          return true;
        });
        await reject(() => crossStop({ invalidate: () => { workspaceGeneration++; } }), 'stale_runtime');
        await reject(() => crossStop({ invalidate: () => { authorized = false; } }), 'stale_runtime');
        authorized = true;
        const stopping = stop();
        const pending = submit();
        workspaceGeneration++;
        await reject(() => pending, 'stop_in_progress');
        assert.equal((await stopping).ok, true);
        assert.equal(sent.length, 0);
        assert.deepEqual(await submit(), { ok: true, disposition: 'started' });
        assert.equal(sent.length, 1);
        child.emit({ type: 'agent_settled' });
        const prior = sent.length;
        await reject(() => adapterStop({ afterWrite: true }), 'stale_runtime');
        assert.equal(sent.length, prior + 1);
        const afterStop = sent.length;
        await reject(() => crossStop({ alreadyStopping: true,
          invalidate: () => child.emit({ type: 'execution_branch', bridgeRun: 1 }) }), 'stale_runtime');
        assert.equal(sent.length, afterStop);
        assert.equal(writes.filter(type => type === 'prompt').length, 1);
      } finally { await rpc.stop(); await f.instance.dispose(); }
    });
    await check('委派带回只认匹配的 prompt 回执，等待期间不可重复提交，断线不重发', async () => {
      const f = controlled('prompt-proof');
      try {
        await f.instance.start({}); await tick();
        const owner = f.instance.snapshot().items[0].owner, child = f.children[0];
        const sent = [];
        child.send = async (cmd, { beforeSend }) => { beforeSend(); sent.push(cmd); };
        const submit = () => f.instance.command(owner, { type: 'prompt', message: 'return', id: 'caller' },
          { confirmPrompt: true });
        const ack = (id, disposition, success = true) => child.emit({ type: 'response', command: 'prompt',
          success, id, data: { disposition } });
        let done = false;
        const first = submit().then(value => { done = true; return value; });
        await tick();
        assert.notEqual(sent[0].id, 'caller');
        ack('caller', 'started'); await tick();
        assert.equal(done, false);
        assert.deepEqual(await submit(), { ok: false, notSent: true, reason: 'runtime_busy' });
        assert.equal(sent.length, 1);
        ack(sent[0].id, 'started');
        assert.deepEqual(await first, { ok: true, disposition: 'started' });
        child.emit({ type: 'agent_settled' }); await tick();
        const second = submit(); await tick();
        ack(sent[1].id, null, false);
        await reject(() => second, 'prompt_rejected');
        const third = submit(); await tick();
        child.emit({ type: 'agent_settled' });
        await reject(() => third, 'acceptance_unknown');
        assert.equal(sent.length, 3);
        for (const code of ['runtime_busy', 'stop_in_progress', 'stale_runtime']) {
          child.send = async (cmd, { beforeSend }) => {
            beforeSend(); sent.push(cmd);
            throw Object.assign(Error('uncertain write'), { code });
          };
          const count = sent.length;
          await reject(submit, code);
          assert.equal(sent.length, count + 1);
        }
      } finally { await f.instance.dispose(); }
    });
    await check('追加要求原轮仍在执行，按 Pi 对应请求的应答确认，结算释放等待', async () => {
      const f = controlled('steer-proof');
      try {
        await f.instance.start({}); await tick();
        const owner = f.instance.snapshot().items[0].owner, child = f.children[0];
        const startRun = () => child.emit({ type: 'agent_start', bridgeRun: 1 });
        const submit = (cursor, type = 'steer') => f.instance.command(owner, { type, message: 'next', id: 'caller' }, { steerCursor: cursor });
        const branchEpoch = f.instance.snapshot().items[0].execution.branchEpoch;
        await reject(() => f.instance.command(owner, { type: 'compact', branchEpoch, message: 'unexpected' }), 'invalid_command');
        await reject(() => submit(0), 'stale_history');
        await reject(() => submit(0, 'follow_up'), 'stale_history');
        startRun();
        const cursor = f.events.findLast(frame => frame.type === 'runtime_event').eventSequence;
        const sent = [];
        child.send = async (cmd, { beforeSend }) => { beforeSend(); sent.push(cmd); };
        const ack = (id, success, command = 'steer') => child.emit({ type: 'response', id, command, success,
          ...(success ? { data: { disposition: 'queued' } } : {}) });
        let accepted = false;
        const first = submit(cursor).then(() => { accepted = true; });
        await tick();
        assert.notEqual(sent[0].id, 'caller');
        ack('caller', true); ack(sent[0].id, true, 'prompt'); await tick();
        assert.equal(accepted, false);
        ack(sent[0].id, true); await first;
        const second = submit(cursor); await tick();
        assert.notEqual(sent[0].id, sent[1].id);
        ack(sent[1].id, false); await reject(() => second, 'prompt_rejected');
        const third = submit(cursor); await tick();
        child.emit({ type: 'agent_settled' }); await reject(() => third, 'acceptance_unknown');
        startRun();
        await reject(() => submit(cursor), 'stale_history');
        child.send = async (cmd, { beforeSend }) => {
          child.emit({ type: 'agent_settled' }); startRun(); beforeSend(); sent.push(cmd);
        };
        await reject(() => submit(f.events.findLast(frame => frame.type === 'runtime_event').eventSequence), 'stale_history');
        assert.equal(sent.length, 3);
        await reject(() => submit(cursor, 'follow_up'), 'stale_history');
        const next = () => submit(f.events.findLast(frame => frame.type === 'runtime_event').eventSequence, 'follow_up');
        await reject(next, 'stale_history'); // the same guard runs at the last write
        assert.equal(sent.length, 3);
        child.send = async (cmd, { beforeSend }) => { beforeSend(); sent.push(cmd); };
        for (const disposition of ['queued', 'handled', 'started', undefined]) {
          const turn = next();
          await tick();
          const cmd = sent.at(-1);
          assert.equal(cmd.type, 'follow_up');
          assert.notEqual(cmd.id, 'caller');
          ack(cmd.id, true, 'steer');
          child.emit({ type: 'response', id: cmd.id, command: 'follow_up', success: true, data: { disposition } });
          if (['queued', 'handled'].includes(disposition)) assert.deepEqual(await turn, { ok: true, disposition });
          else await reject(() => turn, 'acceptance_unknown');
        }
        const interrupted = next(); await tick();
        child.emit({ type: 'agent_settled' });
        await reject(() => interrupted, 'acceptance_unknown');
        ack(sent.at(-1).id, true, 'follow_up');
        assert.equal(f.instance.snapshot().items[0].activity, 'idle');
      } finally { await f.instance.dispose(); }
    });
    await check('内容增量逐帧送达，只有首次超出回放窗口才补发摘要', async () => {
      const f = controlled('delta-summary');
      try {
        await f.instance.start({}); await tick();
        const child = f.children[0];
        child.emit({ type: 'agent_start' });
        const before = f.events.length;
        for (let i = 0; i < 220; i++) child.emit({ type: 'message_update', assistantMessageEvent: {
          type: i % 2 ? 'text_delta' : 'thinking_delta', contentIndex: i, delta: 'x'.repeat(8000) } });
        const frames = f.events.slice(before), content = frames.filter(frame => frame.type === 'runtime_event');
        assert.equal(content.length, 220);
        assert.equal(content.at(-1).eventSequence - content[0].eventSequence, 219);
        assert.deepEqual(frames.filter(frame => frame.type === 'runtime_state').map(frame => frame.item.historyRequired), [true]);
        child.emit({ type: 'agent_settled' });
        assert.equal(f.events.at(-1).item.activity, 'idle');
      } finally { await f.instance.dispose(); }
    });
    await check('Pi 诊断只认适配器的真实进程状态，不拿已注册或空闲会话数推断', async () => {
      let running;
      const f = controlled('pi-diagnostics', { adapterExtra: {
        getState: () => {
          if (running instanceof Error) throw running;
          return { state: 'ready', stop: null, piRunning: running };
        },
      } });
      try {
        assert.equal(f.instance.piRunning(), false);
        await f.instance.start({}); await tick();
        assert.equal(f.instance.piRunning(), null);
        running = true;
        assert.equal(f.instance.piRunning(), true);
        running = false;
        assert.equal(f.instance.piRunning(), false);
        running = new Error('adapter unavailable');
        assert.equal(f.instance.piRunning(), null);
        running = false;
      } finally { await f.instance.dispose(); }
    });
    const a = await start('A'); await tick(); const ao = registry.snapshot().items[0].owner;
    const b = await start('B'); await tick(); const bo = registry.snapshot().items.find(e => e.owner.workspaceId === 'B').owner;
    await check('A/B child 与 immutable cwd 独立', () => { assert.equal(spawnCount, 2); assert.notEqual(ao.runtimeId, bo.runtimeId); assert.notEqual(contexts.get(ao.conversationId).cwd, contexts.get(bo.conversationId).cwd); });
    await check('并行 writer 不共用工作区', () => reject(() => start('A'), 'workspace_in_use'));
    const c = await start('C'); await tick();
    await check('第三个 Runtime 无需额外许可且快照不声明伪上限', () => {
      const state = registry.snapshot(); assert.equal(state.liveCount, 3);
      assert.equal(Object.hasOwn(state, 'limit'), false); assert.equal(Object.hasOwn(state, 'hardLimit'), false);
    });
    await check('快照展示实际 Runtime 加 Classic 外部计数', () => {
      external = 40; assert.equal(registry.snapshot().totalCount, 43); external = 0;
    });
    await check('命令缺 owner 拒绝', () => reject(() => registry.command(null, { type: 'prompt', message: 'x' }), 'stale_runtime'));
    await check('旧 generation 拒绝', () => reject(() => registry.command({ ...ao, runtimeGeneration: 'old' }, { type: 'prompt', message: 'x' }), 'stale_runtime'));
    await registry.command(ao, { type: 'prompt', id: 'same', message: 'only A' });
    await registry.command(bo, { type: 'prompt', id: 'same', message: 'only B' });
    await check('同一 Runtime 的第二条 prompt 在确认窗口也不会重复提交', async () => {
      const before = adapters[0].commands.length;
      await reject(() => registry.command(ao, { type: 'prompt', message: 'duplicate A' }), 'runtime_busy');
      assert.equal(adapters[0].commands.length, before);
      assert.equal(registry.snapshot().items.find(item => item.conversationId === bo.conversationId).activity, 'running');
    });
    await check('同 request id 写入各自 stdin且 owner 不进 Pi wire', () => { assert.equal(adapters[0].commands[0].message, 'only A'); assert.equal(adapters[1].commands[0].message, 'only B'); assert.ok(!('owner' in adapters[0].commands[0])); });
    await check('started 应答早于 agent_start 时仍保护同会话执行线', async () => {
      adapters[0].emit({ type: 'response', command: 'prompt', id: 'same', success: true, data: { disposition: 'started' } });
      await reject(() => registry.command(ao, { type: 'prompt', message: 'not another turn' }), 'runtime_busy');
      assert.equal(adapters[0].commands.length, 1);
    });
    adapters[0].emit({ type: 'agent_start', bridgeRun: 1 }); adapters[1].emit({ type: 'agent_start', bridgeRun: 1 });
    await registry.command(ao, { type: 'abort' });
    await check('Stop A 不停止 B，agent_end不代表idle', () => { assert.equal(adapters[0].commands.at(-1).type, 'abort'); assert.equal(adapters[1].commands.length, 1); adapters[1].emit({ type: 'agent_end', bridgeRun: 1 }); assert.equal(registry.snapshot().items.find(i => i.owner.workspaceId === 'B').activity, 'running'); });
    await check('本地关闭仍拒绝缺失或过期 owner，也不越过其它会话的 busy 闸门', async () => {
      const before = adapters.map(adapter => adapter.commands.length);
      await reject(() => registry.command(null, { type: 'prompt', message: '/gui-capture disable' }), 'stale_runtime');
      await reject(() => registry.command({ ...ao, runtimeGeneration: 'old' }, { type: 'prompt', message: '/gui-capture disable' }), 'stale_runtime');
      await reject(() => registry.command(bo, { type: 'prompt', message: '/gui-capture disable' }), 'runtime_busy');
      assert.deepEqual(adapters.map(adapter => adapter.commands.length), before);
      assert.equal(registry.snapshot().items.find(i => i.owner.workspaceId === 'B').activity, 'running');
    });
    await registry.command(ao, { type: 'prompt', message: '/gui-capture disable' });
    await check('Runtime 本地关闭命令不占用待完成轮次', () => {
      assert.equal(adapters[0].commands.at(-1).message, '/gui-capture disable');
      assert.equal(registry.snapshot().items.find(i => i.owner.workspaceId === 'A').activity, 'idle');
    });
    await registry.command(ao, { type: 'prompt', message: 'after local command' });
    await check('本地关闭后下一条 prompt 不被 runtime_busy 错误拦截', () => {
      assert.equal(adapters[0].commands.at(-1).message, 'after local command');
      assert.equal(registry.snapshot().items.find(i => i.owner.workspaceId === 'A').activity, 'running');
    });
    await registry.command(ao, { type: 'abort' });
    await check('本地关闭回归清理后的 Stop 仍可确认', () => assert.equal(registry.snapshot().items.find(i => i.owner.workspaceId === 'A').activity, 'idle'));
    await check('Runtime Stop 等待确认期间不放行新任务，旧 settled 不能误改状态', async () => {
      const adapter = adapters[0], original = adapter.abortAndWait;
      let releaseAbort;
      const awaitingAbort = new Promise(resolve => { releaseAbort = resolve; });
      adapter.abortAndWait = () => awaitingAbort;
      let stopping;
      try {
        stopping = registry.command(ao, { type: 'abort' });
        await tick();
        const activity = () => registry.snapshot().items.find(i => i.owner?.workspaceId === 'A')?.activity;
        assert.equal(activity(), 'stopping');
        adapter.emit({ type: 'agent_settled', bridgeRun: 1 });
        assert.equal(activity(), 'stopping', '停止确认前，即使旧 settled 到达也不能标成 idle');
        const before = adapter.commands.length;
        await reject(() => registry.command(ao, { type: 'prompt', message: 'must remain blocked' }), 'stop_in_progress');
        await reject(() => registry.command(ao, { type: 'prompt', message: '/gui-capture disable' }), 'stop_in_progress');
        assert.equal(adapter.commands.length, before, '未确认的新任务不得进入 Pi');
        assert.equal(registry.snapshot().items.find(i => i.owner?.workspaceId === 'B')?.activity, 'running',
          'A 停止不得影响 B');
        releaseAbort({ ok: true, evidence: 'abort-response' });
        await stopping;
        assert.equal(activity(), 'idle');
      } finally {
        releaseAbort({ ok: true, evidence: 'abort-response' });
        await stopping?.catch(() => {});
        adapter.abortAndWait = original;
      }
    });
    await check('工作区验证等待跨过完整 Stop 后旧 Runtime 输入不能复活', async () => {
      const adapter = adapters[0], originalAbort = adapter.abortAndWait; let stopped = 0, release;
      adapter.captureCommandGuard = cmd => {
        if (!['prompt', 'steer', 'follow_up'].includes(cmd.type)) return null;
        const expected = stopped; return () => { if (expected !== stopped) throw Object.assign(Error('stale_runtime'), { code: 'stale_runtime' }); };
      };
      adapter.abortAndWait = async cmd => { stopped++; return originalAbort(cmd); };
      hold = new Promise(resolve => { release = resolve; });
      const input = { type: 'prompt', message: 'KEEP_REGISTRY_DRAFT' }, copy = JSON.stringify(input);
      const waiting = registry.command(ao, input);
      try {
        await tick(); await registry.command(ao, { type: 'abort' }); hold = null; release();
        await reject(() => waiting, 'stale_runtime'); assert.equal(JSON.stringify(input), copy);
        assert.equal(adapter.commands.filter(cmd => cmd.message === input.message).length, 0);
        await registry.command(ao, input); assert.equal(adapter.commands.filter(cmd => cmd.message === input.message).length, 1);
        await registry.command(ao, { type: 'abort' });
      } finally { hold = null; release(); adapter.abortAndWait = originalAbort; delete adapter.captureCommandGuard; }
    });
    await check('不能用 switch_session 改写固定 conversation', () => reject(() => registry.command(ao, { type: 'switch_session', sessionPath: '/tmp/unknown' }), 'invalid_command'));
    await check('Focus 只选视图，不 spawn/stop', async () => { await registry.focus(bo); await registry.focus(ao); assert.equal(spawnCount, 3); assert.equal(adapters[1].commands.length, 1); });
    await check('Runtime 审批保留绝对截止，超时清卡且相同 ID 不跨 owner', async () => {
      const deadlineA = Date.now() + 45, deadlineB = Date.now() + 10000;
      adapters[0].emit({ type: 'extension_ui_request', id: 'same-deadline-id', method: 'confirm', approvalDeadline: deadlineA });
      adapters[1].emit({ type: 'extension_ui_request', id: 'same-deadline-id', method: 'confirm', approvalDeadline: deadlineB });
      assert.equal(registry.events(ao, 0).approvals[0].approvalDeadline, deadlineA);
      assert.equal(registry.events(bo, 0).approvals[0].approvalDeadline, deadlineB);
      await new Promise(resolve => setTimeout(resolve, 60));
      assert.equal(registry.events(ao, 0).approvals.length, 0);
      assert.equal(registry.events(bo, 0).approvals[0].approvalDeadline, deadlineB);
      await reject(() => registry.command(ao, { type: 'extension_ui_response', id: 'same-deadline-id', approvalDeadline: deadlineA, confirmed: true }), 'stale_approval');
      await reject(() => registry.command(bo, { type: 'extension_ui_response', id: 'same-deadline-id', confirmed: true }), 'stale_approval');
      await registry.command(bo, { type: 'extension_ui_response', id: 'same-deadline-id', approvalDeadline: deadlineB, confirmed: true });
      assert.equal(adapters[1].commands.at(-1).id, 'same-deadline-id');
      adapters[1].commands.pop();
    });
    await check('同 owner 同 ID 的新审批不会收到工作区校验期间失效的旧应答或取消', async () => {
      const child = adapters[0], sent = child.commands.length;
      const id = 'reused-in-flight', first = Date.now() + 10000, next = first + 5000;
      const request = approvalDeadline => child.emit({ type: 'extension_ui_request', id, method: 'confirm', approvalDeadline });
      const respond = (approvalDeadline, decision) => registry.command(ao, { type: 'extension_ui_response', id, approvalDeadline, ...decision });
      request(first);
      let release;
      hold = new Promise(resolve => { release = resolve; });
      const pending = respond(first, { confirmed: true });
      try {
        await tick();
        child.emit({ type: 'extension_ui_expired', id, approvalDeadline: first });
        request(next);
      } finally { hold = null; release(); }
      await reject(() => pending, 'stale_approval');
      await reject(() => respond(first, { cancelled: true }), 'stale_approval');
      assert.equal(child.commands.length, sent);
      assert.equal(registry.events(ao, 0).approvals[0].approvalDeadline, next);
      await respond(next, { cancelled: true });
      assert.equal(child.commands.pop().cancelled, true);
      assert.equal(registry.events(ao, 0).approvals.length, 0);
    });
    await check('适配器已经写出后才出现的同 ID 审批保留，旧请求完成只结算原实例', async () => {
      const f = controlled('approval-after-write');
      try {
        await f.instance.start({}); await tick();
        const owner = f.instance.snapshot().items[0].owner, child = f.children[0];
        const id = 'reused-after-write', first = Date.now() + 10000, next = first + 5000;
        const request = approvalDeadline => child.emit({ type: 'extension_ui_request', id, method: 'confirm', approvalDeadline });
        request(first);
        const sent = [];
        let replaced = false;
        child.send = async (cmd, { beforeSend }) => {
          beforeSend(); sent.push(cmd);
          if (!replaced) { replaced = true; request(next); }
        };
        await f.instance.command(owner, { type: 'extension_ui_response', id, approvalDeadline: first, confirmed: true });
        assert.equal(f.instance.events(owner, 0).approvals[0].approvalDeadline, next);
        await f.instance.command(owner, { type: 'extension_ui_response', id, approvalDeadline: next, cancelled: true });
        assert.equal(sent.length, 2);
        assert.equal(sent[0].confirmed, true);
        assert.equal(sent[1].cancelled, true);
        assert.equal(f.instance.events(owner, 0).approvals.length, 0);
      } finally { await f.instance.dispose(); }
    });
    await check('换焦点时旧会话也被广播（前端按 item.focused 画，否则会两行同时高亮）', async () => {
      const before = events.length;
      await registry.focus(bo);
      const states = events.slice(before).filter(e => e.type === 'runtime_state');
      const touched = new Set(states.map(e => e.owner.workspaceId));
      assert.ok(touched.has('A') && touched.has('B'), '两侧都要广播');
      assert.equal(states.filter(e => e.item.focused).length, 1, '同一时刻只有一条 focused');
      assert.equal(states.find(e => e.item.focused).owner.workspaceId, 'B');
      assert.equal(registry.snapshot().items.filter(i => i.focused).length, 1, '快照里也只有一个 focused');
      await registry.focus(ao);
    });
    await check('事件附完整身份，同 toolCallId不合并', () => { adapters[0].emit({ type: 'tool_execution_start', toolCallId: 'same', toolName: 'write' }); adapters[1].emit({ type: 'tool_execution_start', toolCallId: 'same', toolName: 'write' }); const got = events.filter(e => e.event?.type === 'tool_execution_start'); assert.equal(got.length, 2); assert.notEqual(got[0].owner.conversationId, got[1].owner.conversationId); });
    await check('有界 backlog/bytes且截断显式', () => { for (let i = 0; i < 220; i++) adapters[0].emit({ type: 'message_update', delta: 'x'.repeat(8000) }); const state = registry.events(ao, 0); assert.ok(state.events.length <= 200); assert.ok(state.bytes <= 1024 * 1024); assert.equal(state.historyRequired, true); });
    await check('Unicode backlog按UTF8字节计量，预算不按字符估算', () => {
      for (let i = 0; i < 220; i++) adapters[1].emit({ type: 'message_update', delta: '中🙂'.repeat(1000) });
      const state = registry.events(bo, 0);
      assert.ok(state.bytes <= 1024 * 1024);assert.equal(state.historyRequired, true);
      assert.equal(state.bytes, state.events.reduce((bytes, frame) => bytes + Buffer.byteLength(JSON.stringify(frame), 'utf8'), 0));
      assert.ok(state.events.length < 200);
    });
    let release; hold = new Promise(r => release = r);
    const stale = registry.command(ao, { type: 'prompt', message: 'late' });
    const closed = registry.close(ao); release(); hold = null; await closed;
    await check('异步 preflight 后再次校验，迟到命令不执行', () => reject(() => stale, 'stale_runtime'));
    const before = events.length; adapters[0].emit({ type: 'stop_state', pending: false });
    await check('close 后 late callback 不发布', () => assert.equal(events.length, before));
    const restarted = await registry.resume(a.conversationId); await tick();
    await check('恢复 conversation 生新 generation，旧 scope拒绝', async () => { assert.notEqual(restarted.owner.runtimeGeneration, ao.runtimeGeneration); await reject(() => registry.command(ao, { type: 'abort' }), 'stale_runtime'); });

    /* ---------- 编辑事务互斥：只锁目标 Runtime ---------- */
    {
      const editAdapter = adapters.at(-1);
      const editOwner = registry.getOwner(restarted.conversationId);
      const otherOwner = registry.getOwner(b.conversationId);
      let releaseEdit = null;
      let statusResult = { ok: true, state: 'pending' };
      editAdapter.messageEditCommand = () => 'pi-gui-edit-fixture';
      editAdapter.messageEditToken = () => 'edit-token-fixture';
      editAdapter.messageEdit = {
        preflight: async () => ({ ok: true, canEdit: true }),
        resend: async () => editGate,
        status: async () => statusResult,
        recover: async () => statusResult,
      };
      editAdapter.messageEditRequest = async cmd => cmd?.type === 'get_state'
        ? { sessionId: 'native-A', isStreaming: false, model: {} }
        : { entries: [], leafId: null };
      let editGate;
      const gate = new Promise(resolve => { releaseEdit = resolve; });
      editGate = gate;
      const pending = registry.editResend(editOwner, {
        userIndex: 0, kind: 'edit', text: 'edited fixture',
        expectedEntryId: 'entry-1', expectedParentId: null, expectedLeafId: 'leaf-1',
        expectedSessionId: 'native-A', requestId: 'runtime-edit-lock-1',
      });
      await tick();
      await check('导航事务在飞时：改变历史/owner/代次的命令与关闭/重启目标 Runtime 一律 edit_in_progress', async () => {
        for (const type of ['compact', 'set_session_name', 'prompt', 'steer', 'follow_up', 'set_model', 'cycle_model']) {
          const cmd = type === 'compact' ? { type, customInstructions: 'x', branchEpoch:
            registry.snapshot().items.find(row => row.conversationId === editOwner.conversationId).execution.branchEpoch } : { type, message: 'x' };
          await reject(() => registry.command(editOwner, { ...cmd, id: 'blocked-' + type }), 'edit_in_progress');
        }
        await reject(() => registry.command(editOwner, { type: 'prompt', message: '/gui-capture disable' }), 'edit_in_progress');
        /* new_session / fork / switch_session 在 Runtime 通道本来就被白名单拒绝。 */
        for (const type of ['new_session', 'fork', 'switch_session']) {
          await reject(() => registry.command(editOwner, { type, sessionPath: '/tmp/other', id: 'blocked-' + type }), 'invalid_command');
        }
        assert.throws(() => registry.close(editOwner), e => e.code === 'edit_in_progress');
        await reject(() => registry.restart(editOwner), 'edit_in_progress');
        await reject(() => registry.invalidateWorkspace('A'), 'edit_in_progress');
        assert.equal(editAdapter.commands.some(cmd => cmd.type === 'prompt'), false, 'no user prompt entered Pi');
      });
      await check('导航事务在飞时：读取、Stop 与其它独立 Runtime 不受影响', async () => {
        for (const type of ['get_state', 'get_messages', 'get_entries', 'get_session_stats', 'get_available_models', 'get_available_thinking_levels', 'get_commands']) {
          await registry.read(editOwner, { type });
        }
        await registry.command(editOwner, { type: 'get_tree' });
        await registry.command(editOwner, { type: 'get_entries' });
        await registry.command(editOwner, { type: 'abort' });
        assert.equal(editAdapter.commands.at(-1).type, 'abort');
        await registry.command(otherOwner, { type: 'set_session_name', name: 'B stays usable' });
        await registry.read(otherOwner, { type: 'get_state' });
        await registry.close(otherOwner);
        assert.equal(registry.getOwner(b.conversationId), null);
      });
      releaseEdit({ ok: false, unresolved: true, state: 'acceptance_unknown' });
      const unresolvedResult = await pending;
      await check('结果未知保留锁：未解决事务期间仍禁止 prompt / close，也不永久忙', async () => {
        assert.equal(unresolvedResult.unresolved, true);
        await reject(() => registry.command(editOwner, { type: 'prompt', message: 'must stay blocked' }), 'edit_in_progress');
        assert.throws(() => registry.close(editOwner), e => e.code === 'edit_in_progress');
        statusResult = { ok: true, state: 'acceptance_unknown', result: { ok: false, unresolved: true } };
        const recovered = await registry.editRecover(editOwner, 'runtime-edit-lock-1');
        assert.equal(recovered.state, 'acceptance_unknown');
        await reject(() => registry.command(editOwner, { type: 'prompt', message: 'still blocked' }), 'edit_in_progress');
        statusResult = { ok: true, state: 'accepted', result: { ok: true, accepted: true, newEntryId: 'entry-2' } };
        const status = await registry.editStatus(editOwner, 'runtime-edit-lock-1');
        assert.equal(status.state, 'accepted');
        /* 旧 requestId 的失败状态不能清掉当前事务的 editTurn。 */
        statusResult = { ok: true, state: 'failed', result: { ok: false, code: 'prompt_rejected' } };
        assert.equal((await registry.editStatus(editOwner, 'old-request-9')).state, 'failed');
        statusResult = { ok: true, state: 'accepted', result: { ok: true, accepted: true, newEntryId: 'entry-2' } };
        /* bridge 换代后，旧 owner 仍能用原 requestId 查询：runtimeId /
         * runtimeGeneration 是瞬时字段，稳定归属没有变。 */
        editAdapter.emit({ type: 'bridge_status', state: 'ready', bridgeRun: 2 });
        await tick();
        const statusAfterRestart = await registry.editStatus(editOwner, 'runtime-edit-lock-1');
        assert.equal(statusAfterRestart.state, 'accepted');
        const afterRestartOwner = registry.getOwner(restarted.conversationId);
        /* accepted 后 editTurn 仍保留到 agent_start/settled，堵住应答与开跑之间的窗口。 */
        await reject(() => registry.command(afterRestartOwner, { type: 'prompt', message: 'not yet' }), 'edit_in_progress');
        editAdapter.emit({ type: 'agent_start', bridgeRun: 2 });
        editAdapter.emit({ type: 'agent_settled', bridgeRun: 2 });
        await registry.command(afterRestartOwner, { type: 'get_tree' });
        /* bridge 掉线后仍能用原 requestId 查询已提交事务。 */
        editAdapter.emit({ type: 'bridge_status', state: 'exited', bridgeRun: 2 });
        const afterExit = await registry.editStatus(editOwner, 'runtime-edit-lock-1');
        assert.equal(afterExit.state, 'accepted');
        await registry.close(afterRestartOwner);
        assert.equal(registry.getOwner(restarted.conversationId), null);
      });
    }

    /* 网络重试会带同一个 requestId 再次提交。后端返回缓存的成功结果
     * （duplicate:true），不会启动新 Agent；Registry 不能重新占用 editTurn，
     * 否则没有 agent_start / settled 来释放，Runtime 永久 runtime_busy。 */
    await check('重复提交已完成事务：缓存结果不重新占用执行锁', async () => {
      const accepted = { ok: true, accepted: true, newEntryId: 'entry-2', newLeafId: 'leaf-2', acceptance: 'started' };
      const f = controlled('edit-duplicate-replay', {
        adapterExtra: {
          messageEditCommand: () => 'pi-gui-edit-fixture',
          messageEditToken: () => 'edit-token-fixture',
          messageEdit: {
            preflight: async () => ({ ok: true, canEdit: true }),
            resend: async () => ({ ...accepted, duplicate: true }),
            status: async () => ({ ok: true, state: 'accepted', result: accepted }),
            recover: async () => ({ ok: true, state: 'accepted', result: accepted }),
          },
          messageEditRequest: async cmd => cmd?.type === 'get_state'
            ? { sessionId: 'native-controlled-A', isStreaming: false, model: {} }
            : { entries: [], leafId: null },
        },
      });
      try {
        const started = await f.instance.start({ id: 'A', epoch: 'epoch-A' });
        await tick();
        const owner = f.instance.getOwner(started.conversationId);
        const input = {
          userIndex: 0, kind: 'edit', text: 'edited fixture',
          expectedEntryId: 'entry-1', expectedParentId: null, expectedLeafId: 'leaf-1',
          expectedSessionId: 'native-controlled-A', requestId: 'runtime-edit-replay-1',
        };
        const replay = await f.instance.editResend(owner, input);
        assert.equal(replay.ok, true);
        assert.equal(replay.duplicate, true);
        /* 没有新 run 就没有 agent 事件：同一个 requestId 还能再重试一次。 */
        const replayAgain = await f.instance.editResend(owner, input);
        assert.equal(replayAgain.duplicate, true);
        /* prompt / close 都被 editTurn 拦截；能通过就证明锁已经释放。 */
        await f.instance.command(owner, { type: 'prompt', message: 'usable after replay', id: 'after-replay' });
        await f.instance.close(owner);
        assert.equal(f.instance.getOwner(started.conversationId), null);
      } finally { await f.instance.dispose(); }
    });

    /* 结果未知且生命周期已不可用：显式关闭/重启必须是唯一逃生口。
     * 工作正常的 Runtime 仍不能靠关闭“释放”事务锁；一旦 bridge 身份无法
     * 确认（refreshSession 失败进入 error），通道已不可核对，允许用户关闭。 */
    await check('结果未知且身份不可确认时，显式关闭是唯一逃生口', async () => {
      let failRefresh = false;
      const f = controlled('edit-unconfirmed-lifecycle', {
        adapterExtra: {
          messageEditCommand: () => 'pi-gui-edit-fixture',
          messageEditToken: () => 'edit-token-fixture',
          messageEdit: {
            preflight: async () => ({ ok: true, canEdit: true }),
            resend: async () => ({ ok: false, unresolved: true, state: 'acceptance_unknown' }),
            status: async () => ({ ok: true, state: 'acceptance_unknown', result: { ok: false, unresolved: true } }),
            recover: async () => ({ ok: true, state: 'acceptance_unknown', result: { ok: false, unresolved: true } }),
          },
          messageEditRequest: async () => null,
          request: async cmd => {
            if (failRefresh && cmd?.type === 'get_state') throw Object.assign(Error('fixture read failure'), { code: 'fixture' });
            return cmd?.type === 'get_state' ? { sessionId: 'native-controlled-A' } : { messages: [] };
          },
        },
      });
      try {
        const started = await f.instance.start({ id: 'A', epoch: 'epoch-A' });
        await tick();
        const owner = f.instance.getOwner(started.conversationId);
        const result = await f.instance.editResend(owner, {
          userIndex: 0, kind: 'edit', text: 'edited fixture',
          expectedEntryId: 'entry-1', expectedParentId: null, expectedLeafId: 'leaf-1',
          expectedSessionId: 'native-controlled-A', requestId: 'runtime-edit-dead-1',
        });
        assert.equal(result.unresolved, true);
        assert.throws(() => f.instance.close(owner), e => e.code === 'edit_in_progress',
          'a working Runtime must not be closed to shed the transaction lock');
        failRefresh = true;
        f.children[0].emit({ type: 'bridge_status', state: 'ready', bridgeRun: 2 });
        await tick();
        assert.equal(f.instance.snapshot().items[0].lifecycle, 'error');
        const current = f.instance.getOwner(started.conversationId);
        await f.instance.close(current);
        assert.equal(f.instance.getOwner(started.conversationId), null);
      } finally { await f.instance.dispose(); }
    });

    await check('未确认事务在 agent_settled 到达时自动核对并释放孤儿编辑锁', async () => {
      let statusChecks = 0;
      let statusState = 'acceptance_unknown';
      const f = controlled('edit-settled-reconcile', {
        adapterExtra: {
          messageEditCommand: () => 'pi-gui-edit-fixture',
          messageEditToken: () => 'edit-token-fixture',
          messageEdit: {
            preflight: async () => ({ ok: true, canEdit: true }),
            resend: async () => ({ ok: false, unresolved: true, state: 'acceptance_unknown' }),
            status: async () => { statusChecks++; return { ok: true, state: statusState, result: statusState === 'accepted' ? { ok: true, accepted: true } : { ok: false, unresolved: true } }; },
            recover: async () => ({ ok: true, state: statusState }),
            busyForSession: () => statusState === 'acceptance_unknown',
          },
          messageEditRequest: async () => null,
        },
      });
      try {
        const started = await f.instance.start({ id: 'A', epoch: 'epoch-A' });
        await tick();
        const owner = f.instance.getOwner(started.conversationId);
        const res = await f.instance.editResend(owner, {
          userIndex: 0, kind: 'edit', text: 'edited',
          expectedEntryId: 'e1', expectedParentId: null, expectedLeafId: 'l1',
          expectedSessionId: 'native-controlled-A', requestId: 'runtime-edit-settle-1',
        });
        assert.equal(res.unresolved, true);
        f.children[0].emit({ type: 'agent_start', bridgeRun: 1 });
        /* agent_start 期间尚未确认，不能提前释放 live.editing。 */
        await reject(() => f.instance.command(owner, { type: 'prompt', message: 'still locked' }), 'edit_in_progress');
        statusState = 'accepted';
        f.children[0].emit({ type: 'agent_settled', bridgeRun: 1 });
        await tick();
        await tick();
        assert.ok(statusChecks >= 1, 'agent_settled triggered automatic status reconciliation');
        await f.instance.command(owner, { type: 'prompt', message: 'usable after settled reconcile', id: 'after-reconcile' });
        await f.instance.close(owner);
      } finally { await f.instance.dispose(); }
    });

    await check('editStatus 返回 unknown 且服务无锁时释放残留编辑锁，error 态 editRecover 收敛', async () => {
      let serviceBusy = false;
      const f = controlled('edit-unknown-release', {
        adapterExtra: {
          messageEditCommand: () => 'pi-gui-edit-fixture',
          messageEditToken: () => 'edit-token-fixture',
          messageEdit: {
            preflight: async () => ({ ok: true, canEdit: true }),
            resend: async () => ({ ok: false, unresolved: true, state: 'recovery_pending' }),
            status: async () => ({ ok: true, state: 'unknown' }),
            recover: async io => {
              try { io.validate(); } catch (e) { return { ok: true, state: 'recovery_required', result: { ok: false, code: e.code } }; }
              return { ok: true, state: 'unknown' };
            },
            busyForSession: () => serviceBusy,
          },
          messageEditRequest: async () => null,
        },
      });
      try {
        const started = await f.instance.start({ id: 'A', epoch: 'epoch-A' });
        await tick();
        const owner = f.instance.getOwner(started.conversationId);
        await f.instance.editResend(owner, {
          userIndex: 0, kind: 'edit', text: 'edited',
          expectedEntryId: 'e1', expectedParentId: null, expectedLeafId: 'l1',
          expectedSessionId: 'native-controlled-A', requestId: 'runtime-edit-unknown-1',
        });
        const st = await f.instance.editStatus(owner, 'runtime-edit-unknown-1');
        assert.equal(st.state, 'unknown');
        await f.instance.command(owner, { type: 'prompt', message: 'usable after unknown release', id: 'after-unknown' });
        await f.instance.close(owner);
      } finally { await f.instance.dispose(); }
    });

    await check('不可确认编辑复用整树清理屏障，旧 owner 立即失效且确认清理前不能恢复第二个 writer', async () => {
      let releaseCleanup;
      const cleanupGate = new Promise(resolve => { releaseCleanup = resolve; });
      const requestId = 'isolated-runtime-edit';
      const f = controlled('edit-isolation', {
        cleanup: () => cleanupGate,
        adapterExtra: {
          messageEdit: {
            resend: async () => ({ ok: false, unresolved: true, state: 'recovery_pending' }),
            recover: async io => {
              const isolated = await io.isolateForRecovery({ requestId, sessionId: 'native-controlled-A' });
              return { ok: true, state: isolated ? 'recovery_required' : 'recovery_pending' };
            },
          },
        },
      });
      let recovering;
      try {
        const started = await f.instance.start({ id: 'A', epoch: 'epoch-A' }); await tick();
        const owner = f.instance.getOwner(started.conversationId);
        await f.instance.editResend(owner, { userIndex: 0, requestId });
        recovering = f.instance.editRecover(owner, requestId);
        for (let i = 0; i < 5; i++) await tick();
        assert.equal(f.children[0].disposeCalls, 1);
        await reject(() => f.instance.command(owner, { type: 'prompt', message: 'must not enter old channel' }), 'stale_runtime');
        let resumed = false;
        const resuming = f.instance.resume(started.conversationId).then(() => { resumed = true; }, () => {});
        await tick();
        assert.equal(resumed, false);
        assert.equal(f.children.length, 1, 'no second writer before cleanup proof');
        releaseCleanup();
        assert.equal((await recovering).state, 'recovery_required');
        await resuming;
      } finally { releaseCleanup(); await recovering?.catch(() => {}); await f.instance.dispose(); }
    });

    await registry.dispose(); registry = createRuntimeRegistry(options);
    await check('应用重启只重发现记录，不 spawn、不认旧child', () => { assert.equal(registry.snapshot().liveCount, 0); assert.equal(registry.snapshot().items.length, 3); assert.equal(spawnCount, 4); });
    blocked = true;
    await check('维护禁止新 child', () => reject(() => registry.resume(b.conversationId), 'maintenance'));
    blocked = false; external = 3;
    await check('外部主 child/CLI 数量不阻止恢复', async () => {
      await registry.resume(b.conversationId); await tick();
      assert.equal(registry.snapshot().liveCount, 1); assert.equal(registry.snapshot().totalCount, 4);
      await registry.close(registry.getOwner(b.conversationId));
    });
    external = 0;
    workspaces.set('B', { ...workspaces.get('B'), workspaceEpoch: 'replaced' });
    await check('重发现 external replacement epoch不继承', () => reject(() => registry.resume(b.conversationId), 'stale_workspace'));
    await check('manifest没有env/消息/PID', () => { const raw = fs.readFileSync(path.join(dir, 'conversations.json'), 'utf8'); assert.ok(!raw.includes('only A')); assert.ok(!raw.includes('pid')); assert.ok(!raw.includes('env')); });
    await check('after restart backendInstance不同', () => assert.notEqual(registry.snapshot().backendInstance, ao.backendInstance));
    await check('迟到旧 sessionLocator 不修改恢复后的共享 record', async () => {
      let resolveOld;const oldLocator = new Promise(r => { resolveOld = r; });
      const freshPath = path.join(dir, 'new-session.jsonl'), stalePath = path.join(dir, 'old-session.jsonl');
      fs.writeFileSync(freshPath, 'new fixture');fs.writeFileSync(stalePath, 'old fixture');
      const f = controlled('locator-race', { locator: index => index === 0 ? oldLocator : freshPath });
      try {
        const first = await f.instance.start({ id: 'A', epoch: 'epoch-A' });await tick();
        const oldOwner = f.instance.getOwner(first.conversationId);
        await f.instance.close(oldOwner);await f.instance.resume(first.conversationId);await tick();
        const newOwner = f.instance.getOwner(first.conversationId);
        assert.notEqual(newOwner.runtimeId, oldOwner.runtimeId);
        resolveOld(stalePath);await tick();
        const record = JSON.parse(fs.readFileSync(path.join(dir, 'locator-race/conversations.json'), 'utf8')).items[0];
        assert.equal(record.sessionLocator, freshPath);
        assert.equal(record.sessionId, 'native-controlled-A');
        const next = await f.instance.start({ id: 'unused' }).catch(() => null);
        assert.equal(next, null); // A failed admission/save must not persist the old locator later.
        assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'locator-race/conversations.json'), 'utf8')).items[0].sessionLocator, freshPath);
      } finally { resolveOld(stalePath);await f.instance.dispose(); }
    });
    await check('并发 close/retire 共享清理承诺，新 lease 与 owner 保留', async () => {
      let releaseCleanup;const cleanupGate = new Promise(r => { releaseCleanup = r; });
      const f = controlled('retire-race', { cleanup: index => index === 0 ? cleanupGate : Promise.resolve() });
      let pending;
      try {
        const first = await f.instance.start({ id: 'A', epoch: 'epoch-A' });await tick();
        const oldOwner = f.instance.getOwner(first.conversationId);
        const closing = f.instance.close(oldOwner), retiring = f.instance.closeAll();
        const resuming = f.instance.resume(first.conversationId);pending = Promise.all([closing, retiring, resuming]);
        await tick();assert.equal(f.children[0].disposeCalls, 1);
        assert.equal(f.instance.inUse(f.workspace.root), true);
        releaseCleanup();await pending;await tick();
        const newOwner = f.instance.getOwner(first.conversationId);
        assert.notEqual(newOwner.runtimeId, oldOwner.runtimeId);
        assert.equal(f.instance.inUse(f.workspace.root), true);assert.equal(f.instance.liveCount(), 1);
        assert.equal(f.events.filter(e => e.type === 'runtime_closed' && e.owner.runtimeId === oldOwner.runtimeId).length, 1);
        const before = f.events.length;f.children[0].emit({ type: 'stop_state', pending: false });assert.equal(f.events.length, before);
        await f.instance.command(newOwner, { type: 'prompt', message: 'new owner remains usable' });
      } finally { releaseCleanup();await pending?.catch(() => {});await f.instance.dispose(); }
    });
    await check('工作区失效等待迟到的 factory 并释放未启动的 adapter', async () => {
      const entered = Promise.withResolvers(), release = Promise.withResolvers();
      const f = controlled('launch-invalidate-race', { beforeAdapter: () => { entered.resolve(); return release.promise; } });
      const started = reject(() => f.instance.start({ id: 'A', epoch: 'epoch-A' }), 'stale_runtime');
      let invalidated;
      try {
        await entered.promise;
        invalidated = f.instance.invalidateWorkspace('A');
        await tick();
        assert.equal(f.instance.inUse(f.workspace.root), true);
        release.resolve();
        await Promise.all([started, invalidated]);
        assert.equal(f.children[0].disposeCalls, 1);
        assert.equal(f.events.some(event => event.type === 'runtime_event' && event.event.state === 'ready'), false);
        assert.equal(f.instance.inUse(f.workspace.root), false);
      } finally { release.resolve(); await Promise.allSettled([started, invalidated]); await f.instance.dispose(); }
    });
    await check('持久化恢复核对 admission 全部不可变 workspace 字段', async () => {
      let admitted = { ...workspaces.get('A') };
      let f = controlled('admission-fields', { admission: (_args, action) => action({ ...admitted }) });
      try {
        const first = await f.instance.start({ id: 'A', epoch: 'epoch-A' });await tick();await f.instance.close(f.instance.getOwner(first.conversationId));
        await f.instance.dispose();f = controlled('admission-fields', { admission: (_args, action) => action({ ...admitted }) });
        assert.equal(f.instance.snapshot().items.length, 1);assert.equal(f.children.length, 0);
        for (const key of ['projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'cwd', 'root', 'branch']) {
          admitted = { ...f.workspace, [key]: ['cwd', 'root'].includes(key) ? path.join(dir, 'different-' + key) : 'changed-' + key };
          await reject(() => f.instance.resume(first.conversationId), 'stale_workspace');
          assert.equal(f.children.length, 0, key + ' mismatch spawned a child');
          assert.equal(f.instance.liveCount(), 0);assert.equal(f.instance.inUse(f.workspace.root), false);
        }
        admitted = { ...f.workspace };await f.instance.resume(first.conversationId);await tick();assert.equal(f.children.length, 1);
      } finally { await f.instance.dispose(); }
    });
    /* Many dormant records must not become an admission or aggregate-byte cap.
     * These adapters are native-shaped mocks; no per-record process is spawned. */
    {
      const capacityDir = path.join(dir, 'unbounded-records'), children = [];
      const w = { ...workspaces.get('A'), branch: Array(24).fill('mock-topic-'.repeat(16)).join('/') };
      let failFactory = false, failStart = false, sendGate = null;
      const capacityOptions = { dataDir: capacityDir, externalCount: () => 20,
        resolveWorkspace: async () => ({ ...w }), validateWorkspace: async () => {}, sharedAdmission: async () => () => true,
        factory: async (context, emit) => {
          if (failFactory) throw Object.assign(Error('fixture'), { code: 'fixture_factory_failure' });
          let disposed = false;
          const rejectStart = failStart, child = { context, emit, commands: [], disposeCalls: 0,
            async start() {
              if (rejectStart) throw Object.assign(Error('fixture'), { code: 'fixture_start_failure' });
              emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 });
            },
            request: async () => ({ sessionId: context.sessionId || 'native-' + context.owner.conversationId }),
            getState: () => ({ state: 'ready', stop: null }),
            async send(command) { child.commands.push(command); if (sendGate) await sendGate; },
            abortAndWait: async () => ({ ok: true }),
            async dispose() { child.disposeCalls++; disposed = true; }, cleanupConfirmed: () => disposed };
          children.push(child); return child;
        } };
      let many = createRuntimeRegistry(capacityOptions);
      const ids = [];
      try {
        await check('创建超过 256 条普通与 worktree 会话记录且不逐条起子进程', async () => {
          for (let i = 0; i < 270; i++) {
            w.cwd = w.root = path.join(capacityDir, 'workspace-' + i); fs.mkdirSync(w.root);
            const result = i % 2 === 0 ? await many.start({ id: 'A', epoch: 'epoch-A' })
              : await many.openProjectSession({ workspace: { ...w, workspaceId: 'project-mock' }, sessionId: 'native-capacity-' + i,
                requestId: require('node:crypto').randomUUID() }); // Retained identities, not unsent drafts.
            await tick(); ids.push(result.conversationId); await many.close(many.getOwner(result.conversationId));
          }
          assert.equal(many.snapshot().items.length, 270); assert.equal(many.liveCount(), 0);
          const saved = fs.readFileSync(path.join(capacityDir, 'conversations.json'));
          assert.ok(saved.length > 1024 * 1024); assert.equal(JSON.parse(saved).items.length, 270);
          console.log('    capacity manifest bytes=' + saved.length + ', records=270, real children=0');
        });
        await check('大 manifest 完整读回为 dormant，不自动启动也不丢记录', async () => {
          const previous = many.snapshot().backendInstance; await many.dispose(); many = createRuntimeRegistry(capacityOptions);
          assert.equal(many.snapshot().ok, true); assert.equal(many.liveCount(), 0);
          assert.deepEqual(many.snapshot().items.map(item => item.conversationId), ids);
          assert.notEqual(many.snapshot().backendInstance, previous); assert.equal(children.length, 270);
          for (const id of ids) assert.ok(many.historyTarget(id));
        });
        await check('五个 Runtime 在多个既有会话及 Classic 计数下同时恢复', async () => {
          for (const id of ids.slice(0, 5)) await many.resume(id);
          await tick(); assert.equal(many.liveCount(), 5); assert.equal(many.snapshot().totalCount, 25);
          assert.equal(new Set(ids.slice(0, 5).map(id => many.getOwner(id).runtimeId)).size, 5);
        });
        await check('五个模型命令都先进入各自 adapter，不经全局执行 FIFO', async () => {
          const release = Promise.withResolvers(); sendGate = release.promise;
          const sends = ids.slice(0, 5).map(id => many.command(many.getOwner(id), { type: 'prompt', id: 'same', message: 'overlap' }));
          try {
            await tick(); assert.equal(children.slice(-5).filter(child => child.commands.length === 1).length, 5);
            assert.equal(many.runningCount(), 5);
          } finally { sendGate = null; release.resolve(); await Promise.all(sends); }
        });
        await check('已有多个执行线时重启只换目标 owner，其他回合保持运行', async () => {
          const peers = ids.slice(1, 5).map(id => many.getOwner(id)), old = many.getOwner(ids[0]);
          const report = many.restartImpact(old); assert.equal(report.impact.turn, true);
          await many.restart(old, { version: report.version, confirmed: true }); await tick(); const current = many.getOwner(ids[0]);
          assert.notEqual(current.runtimeId, old.runtimeId); assert.equal(current.sessionId, old.sessionId);
          assert.equal(many.liveCount(), 5); assert.equal(many.runningCount(), 4);
          assert.deepEqual(ids.slice(1, 5).map(id => many.getOwner(id)), peers);
          await reject(() => many.command(old, { type: 'abort' }), 'stale_runtime');
        });
        await check('单个 factory 或异步 start 失败只清理本次资源，不影响五个已有会话', async () => {
          const peers = ids.slice(0, 5).map(id => many.getOwner(id)), before = many.snapshot().items.length;
          failFactory = true;
          await reject(() => many.start({ id: 'A', epoch: 'epoch-A' }), 'fixture_factory_failure'); failFactory = false;
          assert.equal(many.liveCount(), 5); assert.equal(many.snapshot().items.length, before);
          // Use another worktree root to exercise startup, not its exclusive lease.
          const otherRoot = path.join(dir, 'start-failure-root'); fs.mkdirSync(otherRoot); const originalRoot = w.root; w.root = otherRoot;
          failStart = true;
          try { await reject(() => many.start({ id: 'A', epoch: 'epoch-A' }), 'fixture_start_failure'); }
          finally { failStart = false; w.root = originalRoot; }
          assert.equal(children.at(-1).disposeCalls, 1); assert.equal(many.inUse(otherRoot), false);
          assert.equal(many.liveCount(), 5); assert.equal(many.snapshot().items.length, before);
          assert.deepEqual(ids.slice(0, 5).map(id => many.getOwner(id)), peers);
          await many.read(peers[1], { type: 'get_state' }); await many.command(peers[1], { type: 'abort' });
        });
      } finally { failFactory = false; failStart = false; await many.dispose(); }
      await check('大记录集仍拒绝坏 schema、重复身份与 manifest 链接，保留原文件', async () => {
        const file = path.join(capacityDir, 'conversations.json'), original = fs.readFileSync(file);
        const saved = JSON.parse(original);
        for (const mutate of [value => { value.items[269].unexpected = true; }, value => { value.items[269].conversationId = value.items[0].conversationId; }]) {
          const value = structuredClone(saved); mutate(value); const raw = JSON.stringify(value); fs.writeFileSync(file, raw);
          const invalid = createRuntimeRegistry(capacityOptions);
          try {
            assert.equal(invalid.snapshot().ok, false);
            assert.equal(invalid.snapshot().code, 'registry_unavailable');
            await reject(() => invalid.start({ id: 'A', epoch: 'epoch-A' }), 'registry_unavailable');
            assert.equal(fs.readFileSync(file, 'utf8'), raw);
          } finally { await invalid.dispose(); }
        }
        fs.writeFileSync(file, original);
        const linkedDir = path.join(dir, 'linked-manifest'); fs.mkdirSync(linkedDir);
        fs.symlinkSync(capacityDir, path.join(linkedDir, 'conversations.json'), process.platform === 'win32' ? 'junction' : 'dir');
        const linked = createRuntimeRegistry({ ...capacityOptions, dataDir: linkedDir });
        try { assert.equal(linked.snapshot().ok, false); assert.deepEqual(fs.readFileSync(file), original); }
        finally { await linked.dispose(); }
        const linkType = process.platform === 'win32' ? 'junction' : 'dir';
        const danglingDir = path.join(dir, 'dangling-manifest'); fs.mkdirSync(danglingDir);
        fs.symlinkSync(path.join(dir, 'does-not-exist'), path.join(danglingDir, 'conversations.json'), linkType);
        const dangling = createRuntimeRegistry({ ...capacityOptions, dataDir: danglingDir });
        try { assert.equal(dangling.snapshot().code, 'registry_unavailable'); }
        finally { await dangling.dispose(); }
        const pendingDir = path.join(capacityDir, 'branch-pending'); fs.mkdirSync(pendingDir, { recursive: true });
        const pendingLink = path.join(pendingDir, saved.items[0].conversationId);
        fs.symlinkSync(path.join(dir, 'does-not-exist'), pendingLink, linkType);
        const badBranch = createRuntimeRegistry(capacityOptions);
        try { assert.equal(badBranch.snapshot().code, 'registry_unavailable'); }
        finally { await badBranch.dispose(); fs.rmSync(pendingLink, { force: true }); }
        const utf8 = structuredClone(saved); utf8.items[0].sessionName = 'unique-malformed-byte';
        const raw = Buffer.from(JSON.stringify(utf8));
        raw[raw.indexOf('unique-malformed-byte')] = 0xff;
        fs.writeFileSync(file, raw);
        const invalidUtf8 = createRuntimeRegistry(capacityOptions);
        try {
          assert.equal(invalidUtf8.snapshot().code, 'registry_unavailable');
          assert.deepEqual(fs.readFileSync(file), raw);
        } finally { await invalidUtf8.dispose(); }
      });
    }
    const failedTurn = controlled('generation-failure');
    try {
      const initial = await failedTurn.instance.start({ id: 'A', epoch: 'epoch-A' });await tick();
      const expected = failedTurn.instance.getOwner(initial.conversationId), child = failedTurn.children[0];
      await failedTurn.instance.command(expected, { type: 'prompt', id: 'first-turn', message: 'fixture task' });
      child.emit({ type: 'agent_start', bridgeRun: 1 });
      child.emit({ type: 'agent_settled', bridgeRun: 1, generationResult: { requestId: 'first-turn', outcome: 'failed', hasVisibleOutput: false, failure: { class: 'server_error' } } });
      await check('生成失败保留ready与owner，空输出也记录error/attention', () => {
        const item = failedTurn.instance.snapshot().items[0];
        assert.equal(item.lifecycle, 'ready');assert.equal(item.activity, 'idle');assert.equal(item.error, 'generation_failed');assert.equal(item.attention, true);
        assert.deepEqual(item.owner, expected);assert.equal(failedTurn.instance.liveCount(), 1);
      });
      await check('failed generation摘要附失败会话owner而不变成bridge crash', () => {
        const frame = failedTurn.events.find(e => e.event?.generationResult?.outcome === 'failed');
        assert.deepEqual(frame.owner, expected);assert.equal(frame.event.generationResult.failure.class, 'server_error');
        assert.ok(!failedTurn.events.some(e => e.type === 'runtime_closed'));
      });
      await check('失败后同一owner可retry，清error且不另spawn', async () => {
        const retry = await failedTurn.instance.command(expected, { type: 'prompt', id: 'retry-turn', message: 'retry fixture task' });
        const item = failedTurn.instance.snapshot().items[0];assert.equal(retry.ok, true);
        assert.equal(item.lifecycle, 'ready');assert.equal(item.activity, 'running');assert.equal(item.error, null);
        assert.deepEqual(item.owner, expected);assert.equal(failedTurn.children.length, 1);
      });
      await check('Pi crash保留已证明native session身份并权威发布错误态', async () => {
        child.emit({type:'bridge_status',state:'exited',bridgeRun:1});
        const item=failedTurn.instance.snapshot().items[0];
        assert.equal(item.lifecycle,'error');assert.equal(item.activity,'idle');assert.equal(item.error,'runtime_unavailable');
        assert.deepEqual(item.owner,expected);
        await reject(()=>failedTurn.instance.command(expected,{type:'prompt',message:'dead child'}),'runtime_not_ready');
      });
    } finally { await failedTurn.instance.dispose(); }
    /* 回归：settled 后的 refreshSession 失败时，副作用的 .then 必须消费
     * rejection，且不能拿未确认的 locator 触发标题。 */
    {
      const unhandled = [];
      const onUnhandled = reason => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      let f = null;
      try {
        const observed = [];
        let child = null, getStateCalls = 0;
        const w = { ...workspaces.get('A') };
        f = createRuntimeRegistry({
          dataDir: path.join(dir, 'title-settled-reject'),
          resolveWorkspace: async () => ({ ...w }),
          validateWorkspace: async () => {},
          publish: () => {},
          sessionTitle: { resolve: () => null, observe: payload => observed.push(payload) },
          factory: async (context, emit) => {
            child = { emit, context,
              start: () => emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }),
              request: async cmd => {
                if (cmd.type !== 'get_state') return {};
                getStateCalls++;
                if (getStateCalls >= 2) throw Object.assign(Error('unconfirmed'), { code: 'pi_request_unconfirmed' });
                return { sessionId: 'native-title-A' };
              },
              getState: () => ({ state: 'ready', stop: null }), send() {},
              sessionLocator: async () => null,
              async dispose() {}, cleanupConfirmed: () => true };
            return child;
          }
        });
        await f.start({ id: 'A', epoch: 'epoch-A' });
        await tick(); await tick();
        assert.ok(child, 'child spawned');
        child.emit({ type: 'agent_start', bridgeRun: 1 });
        child.emit({ type: 'agent_settled', bridgeRun: 1, generationResult: { requestId: 'settle-1', outcome: 'success', hasVisibleOutput: true } });
        await tick();
        await new Promise(resolve => setTimeout(resolve, 30));
        await check('settled 刷新失败不产生 unhandledRejection 也不触发标题', () => {
          assert.deepEqual(unhandled, []);
          assert.equal(observed.length, 0);
        });
      } finally {
        process.off('unhandledRejection', onUnhandled);
        await f?.dispose();
      }
    }
    /* 回归：HTTP start 等待自己的 adapter.start()，但不能占住全局生命周期队列；
     * 无关工作区的启动不得排在慢启动后面。 */
    {
      const gates = new Map(), slowDir = path.join(dir, 'slow-start'); fs.mkdirSync(slowDir);
      const slow = createRuntimeRegistry({ dataDir: slowDir, publish: () => {},
        resolveWorkspace: async args => { const cwd = path.join(dir, args.id); fs.mkdirSync(cwd, { recursive: true });
          return { projectId: 'p', repoId: 'r', workspaceId: args.id, workspaceEpoch: 'epoch-' + args.id, cwd, root: cwd, branch: args.id }; },
        validateWorkspace: async () => {},
        factory: async (context, emit) => ({ start: async () => { const gate = gates.get(context.workspace.workspaceId); if (gate) await gate;
            emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
          request: async () => ({ sessionId: 'native-' + context.workspace.workspaceId }), getState: () => ({ state: 'ready', stop: null }), send() {},
          dispose: async () => {}, cleanupConfirmed: () => true }) });
      const gate = Promise.withResolvers(); gates.set('slow-A', gate.promise);
      try {
        const pending = slow.start({ id: 'slow-A', epoch: 'epoch-slow-A' }); await tick();
        const fast = await Promise.race([slow.start({ id: 'fast-B', epoch: 'epoch-fast-B' }),
          new Promise((_, rejectSlow) => setTimeout(() => rejectSlow(Error('start_blocked_by_unrelated_slow_start')), 5000))]);
        await check('慢启动只占自己的 HTTP 等待，无关 Runtime 仍可完成登记并启动', () => {
          assert.equal(slow.liveCount(), 2); assert.ok(slow.getOwner(fast.conversationId));
        });
        gate.resolve(); await pending;
      } finally { gate.resolve(); await slow.dispose(); }
    }
    /* 回归 I-3：协调键。同一 git common-dir 的不同工作树（路径互不包含）必须
     * 判定为重叠；不同仓库 / 非 Git 目录不重叠；不可读取的路径按保守重叠处理。 */
    {
      const repo = path.join(dir, 'coord-repo'); fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
      const treeA = path.join(dir, 'coord-tree-a'), treeB = path.join(dir, 'coord-tree-b');
      fs.mkdirSync(treeA); fs.mkdirSync(treeB);
      // 两份 linked worktree：.git 文件指向同一仓库的 per-worktree gitdir，
      // gitdir 内的 commondir 指向共享对象库 —— 与 git worktree add 的真实形状一致。
      const sharedGit = path.join(repo, '.git');
      for (const [tree, name] of [[treeA, 'tree-a'], [treeB, 'tree-b']]) {
        const gitdir = path.join(sharedGit, 'worktrees', name); fs.mkdirSync(gitdir, { recursive: true });
        fs.writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
        fs.writeFileSync(path.join(tree, '.git'), 'gitdir: ' + gitdir + '\n');
      }
      const plain = path.join(dir, 'coord-plain'); fs.mkdirSync(plain);
      const wAt = root => ({ projectId: 'project', repoId: 'repo', workspaceId: 'w-' + path.basename(root), workspaceEpoch: 'epoch', cwd: root, root, branch: '' });
      const coord = createRuntimeRegistry({ dataDir: path.join(dir, 'coord-data'), publish: () => {},
        resolveWorkspace: async args => { const root = { treeA, treeB, plain }[args.id] || args.id; return { ...wAt(root) }; },
        validateWorkspace: async () => {},
        factory: async (context, emit) => ({ start() { emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); },
          request: async () => ({ sessionId: 'native-coord' }), getState: () => ({ state: 'ready', stop: null }), send() {},
          dispose: async () => {}, cleanupConfirmed: () => true }) });
      try {
        const opened = await coord.start({ id: 'treeA', epoch: 'epoch' }); await tick();
        assert.ok(opened.ok);
        await check('同库 worktree 的普通会话被判定为协调重叠', () => {
          assert.equal(coord.inUseOverlapping(treeB), true, 'same common-dir must overlap even without path containment');
          assert.equal(coord.inUseOverlapping(treeA), true);
        });
        await check('Planner 重叠摘要只给类别与数量，不暴露路径、标题和 owner', () => {
          assert.deepEqual(coord.overlapSummary(treeB),
            { kind: 'sessions', ordinary: 0, isolated: 1, child: 0, cleaning: 0, unknown: 0 });
          assert.equal(coord.overlapSummary(plain).isolated, 0);
          assert.equal(coord.overlapSummary(path.join(dir, 'coord-missing')).unknown, 1);
        });
        await check('非 Git 目录与同库 worktree 不重叠', () => {
          assert.equal(coord.inUseOverlapping(plain), false);
        });
        await check('不可读取的协调键按保守重叠处理', () => {
          const missing = path.join(dir, 'coord-missing');
          assert.equal(coord.inUseOverlapping(missing), true, 'unknown keys must fail closed');
        });
        await coord.close(coord.getOwner(opened.conversationId));
        await check('关闭后协调重叠随之解除', () => {
          assert.equal(coord.inUseOverlapping(treeB), false);
          assert.equal(coord.overlapSummary(treeB).isolated, 0);
        });
      } finally { await coord.dispose().catch(() => {}); }
    }
    /* Native lookup may be temporarily unconfirmed after an established binding.
     * Promise gates fix the refresh completion order without timing or processes. */
    {
      const failures = [];
      let refreshCases = 0, refreshPassed = 0;
      const refreshCheck = async (name, fn) => {
        refreshCases++;
        try { await check(name, fn); refreshPassed++; }
        catch (error) { failures.push(error); console.error('  not ok  ' + name); console.error(error); }
      };
      const lookupFailure = () => Object.assign(Error('fixture lookup was not confirmed'), { code: 'session_lookup_unconfirmed' });
      function refreshFixture(name, { adapterExtra = {} } = {}) {
        const file = path.join(dir, name + '.jsonl'), gates = [], observations = [];
        let abortCalls = 0;
        fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: 'native-controlled-A',
          cwd: workspaces.get('A').cwd }) + '\n');
        const f = controlled(name, { sessionTitle: { observe: value => observations.push(value) },
          adapterExtra: { abortAndWait: async () => { abortCalls++; return { ok: true, evidence: 'fixture-stop-confirmed' }; }, ...adapterExtra }, locator: () => {
          const gate = gates.shift();
          if (!gate) return file;
          gate.entered.resolve();
          return gate.result.promise;
        } });
        return { ...f, file, observations, abortCalls: () => abortCalls,
          gate() { const gate = { entered: Promise.withResolvers(), result: Promise.withResolvers() }; gates.push(gate); return gate; },
          async bind() {
            const started = await f.instance.start({ id: 'A', epoch: 'epoch-A' }); await tick();
            const owner = f.instance.getOwner(started.conversationId), item = f.instance.snapshot().items[0];
            assert.equal(item.lifecycle, 'ready'); assert.equal(owner.sessionId, 'native-controlled-A');
            assert.equal(f.instance.historyTarget(started.conversationId).sessionLocator, file);
            assert.ok(f.instance.historyTarget(started.conversationId).sessionIdentity);
            return owner;
          },
          async settleGate(gate, child = f.children.at(-1)) {
            child.emit({ type: 'agent_settled', bridgeRun: 1 });
            await gate.entered.promise;
          }
        };
      }
      await refreshCheck('已绑定 settled locator 失败保留 child/slot/lease，并拒绝新 prompt', async () => {
        const f = refreshFixture('refresh-settled-reject'); let gate;
        try {
          const expected = await f.bind(); gate = f.gate(); await f.settleGate(gate);
          gate.result.reject(lookupFailure()); await tick();
          const item = f.instance.snapshot().items[0];
          assert.deepEqual(item.owner, expected); assert.equal(f.children[0].disposeCalls, 0);
          assert.equal(f.instance.liveCount(), 1); assert.equal(f.instance.inUse(f.workspace.root), true);
          assert.equal(f.events.some(event => event.type === 'runtime_closed'), false);
          assert.equal(item.lifecycle, 'error'); assert.equal(item.error, 'session_state_unconfirmed'); assert.equal(item.attention, true);
          await reject(() => f.instance.command(expected, { type: 'prompt', id: 'after-unconfirmed', message: 'fixture' }), 'runtime_not_ready');
        } finally { gate?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('已绑定 ready locator 失败仍发布 error 并保留资源', async () => {
        const f = refreshFixture('refresh-ready-reject'); let gate;
        try {
          const expected = await f.bind(); gate = f.gate();
          f.children[0].emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); await gate.entered.promise;
          gate.result.reject(lookupFailure()); await tick();
          const item = f.instance.snapshot().items[0];
          assert.equal(item.lifecycle, 'error'); assert.equal(item.error, 'session_state_unconfirmed'); assert.equal(item.attention, true);
          assert.deepEqual(item.owner, expected); assert.equal(f.children[0].disposeCalls, 0);
          assert.equal(f.instance.liveCount(), 1); assert.equal(f.instance.inUse(f.workspace.root), true);
          await reject(() => f.instance.command(expected, { type: 'prompt', message: 'fixture' }), 'runtime_not_ready');
        } finally { gate?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('restart 前历史暂不可读时保留旧实例和焦点，恢复同一文件后才换代', async () => {
        const f = refreshFixture('restart-missing');
        try {
          const previous = await f.bind(), child = f.children[0];
          await f.instance.focus(previous);
          fs.renameSync(f.file, f.file + '.held');
          await reject(() => f.instance.restart(previous), 'session_unavailable');
          assert.equal(child.disposeCalls, 0); assert.equal(f.instance.getAdapter(previous), child);
          assert.equal(f.instance.snapshot().items[0].focused, true);
          assert.equal(f.instance.inUse(f.workspace.root), true);
          assert.ok(!f.events.some(event => event.type === 'runtime_closed'));
          fs.renameSync(f.file + '.held', f.file);
          await f.instance.restart(previous); await tick();
          assert.equal(child.disposeCalls, 1); assert.equal(f.children.length, 2);
          const current = f.instance.getOwner(previous.conversationId);
          assert.equal(current.sessionId, previous.sessionId); assert.notEqual(current.runtimeGeneration, previous.runtimeGeneration);
          assert.throws(() => f.instance.getAdapter(previous), { code: 'stale_runtime' });
        } finally { await f.instance.dispose(); }
      });
      for (const problem of ['lookup', 'locator', 'file', 'cwd', 'session']) {
        await refreshCheck('restart 拒绝未确认或不匹配的 ' + problem + '，不关闭原实例、不泄露路径', async () => {
          const f = refreshFixture('restart-reject-' + problem);
          try {
            const previous = await f.bind(), child = f.children[0], copy = f.file + '.other';
            if (problem === 'lookup') child.sessionLocator = async () => { throw Error(f.file); };
            if (problem === 'locator') { fs.copyFileSync(f.file, copy); child.sessionLocator = async () => copy; }
            if (problem === 'file') { fs.renameSync(f.file, copy); fs.copyFileSync(copy, f.file); }
            if (problem === 'cwd' || problem === 'session') {
              const header = JSON.parse(fs.readFileSync(f.file, 'utf8'));
              header[problem === 'cwd' ? 'cwd' : 'id'] = 'other';
              fs.writeFileSync(f.file, JSON.stringify(header) + '\n');
            }
            await assert.rejects(() => f.instance.restart(previous), error =>
              error.code === 'session_unavailable' && !String(error).includes(f.file));
            assert.equal(child.disposeCalls, 0); assert.equal(f.instance.getAdapter(previous), child);
            assert.equal(f.children.length, 1); assert.equal(f.instance.inUse(f.workspace.root), true);
          } finally { await f.instance.dispose(); }
        });
      }
      await refreshCheck('restart 的预检晚到不能关闭手动恢复后的新 owner', async () => {
        const f = refreshFixture('restart-race'); let gate;
        try {
          const previous = await f.bind(); gate = f.gate();
          const restarting = f.instance.restart(previous); restarting.catch(() => {});
          await tick(); assert.equal(f.children[0].disposeCalls, 0);
          await f.instance.close(previous); await f.instance.resume(previous.conversationId); await tick();
          const current = f.instance.getOwner(previous.conversationId);
          gate.result.resolve(f.file); await reject(() => restarting, 'stale_runtime');
          assert.deepEqual(f.instance.getOwner(previous.conversationId), current);
          assert.equal(f.children[1].disposeCalls, 0); assert.equal(f.children.length, 2);
        } finally { gate?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('restart 预检通过也不能跳过清理后启动前的文件复核', async () => {
        const f = refreshFixture('restart-final-proof');
        try {
          const previous = await f.bind(), child = f.children[0], dispose = child.dispose;
          child.dispose = async () => { fs.renameSync(f.file, f.file + '.held'); await dispose(); };
          await reject(() => f.instance.restart(previous), 'session_unavailable');
          assert.equal(child.disposeCalls, 1); assert.equal(f.children.length, 1);
          assert.equal(f.instance.getOwner(previous.conversationId), null);
          assert.equal(f.instance.historyTarget(previous.conversationId).sessionId, previous.sessionId);
        } finally { await f.instance.dispose(); }
      });
      await refreshCheck('settled lookup 未确认后显式 restart 清理旧 child 并建立新 owner', async () => {
        const f = refreshFixture('refresh-reject-restart'); let gate;
        try {
          const previous = await f.bind(); gate = f.gate(); await f.settleGate(gate);
          gate.result.reject(lookupFailure()); await tick();
          const report = f.instance.restartImpact(previous); assert.equal(report.impact.unknown, true);
          await f.instance.restart(previous, { version: report.version, confirmed: true }); await tick();
          const current = f.instance.getOwner(previous.conversationId), item = f.instance.snapshot().items[0];
          assert.equal(f.children[0].disposeCalls, 1); assert.equal(f.children.length, 2); assert.equal(f.children[1].disposeCalls, 0);
          assert.notEqual(current.runtimeId, previous.runtimeId); assert.notEqual(current.runtimeGeneration, previous.runtimeGeneration);
          assert.equal(current.sessionId, previous.sessionId); assert.equal(item.lifecycle, 'ready'); assert.equal(item.error, null);
          assert.equal(f.instance.liveCount(), 1); assert.equal(f.instance.inUse(f.workspace.root), true);
          await reject(() => f.instance.command(previous, { type: 'prompt', message: 'fixture' }), 'stale_runtime');
          await f.instance.command(current, { type: 'prompt', id: 'new-owner', message: 'fixture' });
        } finally { gate?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('settled lookup 未确认后显式 close 只清理一次并释放 slot/lease', async () => {
        const f = refreshFixture('refresh-reject-close'); let gate;
        try {
          const expected = await f.bind(); gate = f.gate(); await f.settleGate(gate);
          gate.result.reject(lookupFailure()); await tick(); await f.instance.close(expected);
          assert.equal(f.children[0].disposeCalls, 1); assert.equal(f.instance.liveCount(), 0);
          assert.equal(f.instance.inUse(f.workspace.root), false);
          assert.equal(f.events.filter(event => event.type === 'runtime_closed').length, 1);
          assert.equal(f.instance.historyTarget(expected.conversationId).sessionLocator, f.file);
        } finally { gate?.result.resolve(f.file); await f.instance.dispose(); }
      });
      for (const staleResult of ['null', 'reject']) {
        await refreshCheck('同 generation 较新刷新成功后，旧 locator ' + staleResult + ' 不关闭或降级绑定', async () => {
          const f = refreshFixture('refresh-order-' + staleResult); let older, newer;
          try {
            const expected = await f.bind(); older = f.gate(); await f.settleGate(older);
            newer = f.gate(); await f.settleGate(newer);
            newer.result.resolve(f.file); await tick();
            assert.deepEqual(f.instance.getOwner(expected.conversationId), expected);
            const before = f.events.length;
            if (staleResult === 'null') older.result.resolve(null); else older.result.reject(lookupFailure());
            await tick();
            const item = f.instance.snapshot().items[0];
            assert.equal(f.children[0].disposeCalls, 0); assert.equal(f.instance.liveCount(), 1);
            assert.equal(f.instance.inUse(f.workspace.root), true); assert.deepEqual(item.owner, expected);
            assert.equal(item.lifecycle, 'ready'); assert.equal(item.error, null);
            assert.equal(f.instance.historyTarget(expected.conversationId).sessionLocator, f.file);
            assert.equal(f.events.length, before, 'obsolete refresh must not publish another state');
            await f.instance.command(expected, { type: 'prompt', id: 'after-newer-refresh', message: 'fixture' });
          } finally { older?.result.resolve(f.file); newer?.result.resolve(f.file); await f.instance.dispose(); }
        });
      }
      await refreshCheck('bridge 换代后旧 settled lookup 失败不污染当前 generation', async () => {
        const f = refreshFixture('refresh-generation-reject'); let gate;
        try {
          const previous = await f.bind(); gate = f.gate(); await f.settleGate(gate);
          f.children[0].emit({ type: 'bridge_status', state: 'ready', bridgeRun: 2 }); await tick();
          const current = f.instance.getOwner(previous.conversationId);
          assert.equal(current.runtimeId, previous.runtimeId); assert.notEqual(current.runtimeGeneration, previous.runtimeGeneration);
          assert.equal(current.sessionId, previous.sessionId);
          const before = f.events.length; gate.result.reject(lookupFailure()); await tick();
          const item = f.instance.snapshot().items[0];
          assert.deepEqual(item.owner, current); assert.equal(item.lifecycle, 'ready'); assert.equal(item.error, null);
          assert.equal(f.children[0].disposeCalls, 0); assert.equal(f.instance.liveCount(), 1);
          assert.equal(f.instance.inUse(f.workspace.root), true); assert.equal(f.events.length, before);
          await f.instance.command(current, { type: 'prompt', id: 'after-bridge-generation', message: 'fixture' });
        } finally { gate?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('退休并恢复后旧 settled lookup 失败不污染新 owner 或 lease', async () => {
        const f = refreshFixture('refresh-retired-reject'); let gate;
        try {
          const previous = await f.bind(); gate = f.gate(); await f.settleGate(gate);
          await f.instance.close(previous); await f.instance.resume(previous.conversationId); await tick();
          const current = f.instance.getOwner(previous.conversationId), before = f.events.length;
          gate.result.reject(lookupFailure()); await tick();
          const item = f.instance.snapshot().items[0];
          assert.notEqual(current.runtimeId, previous.runtimeId); assert.notEqual(current.runtimeGeneration, previous.runtimeGeneration);
          assert.deepEqual(item.owner, current); assert.equal(item.lifecycle, 'ready'); assert.equal(item.error, null);
          assert.equal(f.children[0].disposeCalls, 1); assert.equal(f.children[1].disposeCalls, 0);
          assert.equal(f.instance.liveCount(), 1); assert.equal(f.instance.inUse(f.workspace.root), true); assert.equal(f.events.length, before);
          await f.instance.command(current, { type: 'prompt', id: 'after-retired-refresh', message: 'fixture' });
        } finally { gate?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('后续当前刷新成功清除 session_state_unconfirmed 并恢复原 owner 可用', async () => {
        const f = refreshFixture('refresh-current-recover'); let failed, recovered;
        try {
          const expected = await f.bind(); failed = f.gate(); await f.settleGate(failed);
          failed.result.reject(lookupFailure()); await tick();
          assert.equal(f.instance.snapshot().items[0].error, 'session_state_unconfirmed');
          recovered = f.gate(); await f.settleGate(recovered); recovered.result.resolve(f.file); await tick();
          const item = f.instance.snapshot().items[0];
          assert.equal(item.lifecycle, 'ready'); assert.equal(item.error, null); assert.deepEqual(item.owner, expected);
          assert.equal(f.children[0].disposeCalls, 0); assert.equal(f.instance.liveCount(), 1);
          await f.instance.command(expected, { type: 'prompt', id: 'after-confirmed-refresh', message: 'fixture' });
        } finally { failed?.result.resolve(f.file); recovered?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('当前刷新成功保留 generation_failed，不能当成身份失败一起清除', async () => {
        const f = refreshFixture('refresh-preserve-generation-error');
        try {
          const expected = await f.bind();
          f.children[0].emit({ type: 'agent_start', bridgeRun: 1 });
          f.children[0].emit({ type: 'agent_settled', bridgeRun: 1, generationResult: {
            requestId: 'failed-generation', outcome: 'failed', hasVisibleOutput: false, failure: { class: 'server_error' } } });
          await tick();
          const item = f.instance.snapshot().items[0];
          assert.equal(item.lifecycle, 'ready'); assert.equal(item.error, 'generation_failed'); assert.equal(item.attention, true);
          assert.deepEqual(item.owner, expected); assert.equal(f.children[0].disposeCalls, 0);
        } finally { await f.instance.dispose(); }
      });
      await refreshCheck('未确认后的重复 ready 在新 proof pending 时仍拒绝 prompt', async () => {
        const f = refreshFixture('refresh-ready-pending'); let failed, pending;
        try {
          const expected = await f.bind(); failed = f.gate(); await f.settleGate(failed);
          failed.result.reject(lookupFailure()); await tick();
          pending = f.gate();
          f.children[0].emit({ type: 'bridge_status', state: 'ready', bridgeRun: 1 }); await pending.entered.promise;
          assert.equal(f.instance.snapshot().items[0].lifecycle, 'error');
          await reject(() => f.instance.command(expected, { type: 'prompt', message: 'pending-proof' }), 'runtime_not_ready');
          pending.result.resolve(f.file); await tick();
          assert.equal(f.instance.snapshot().items[0].lifecycle, 'ready');
          await f.instance.command(expected, { type: 'prompt', message: 'confirmed-proof' });
        } finally { failed?.result.resolve(f.file); pending?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('身份失败不能遮盖并在下一轮成功后复活旧 generation_failed', async () => {
        const f = refreshFixture('refresh-no-error-resurrection'); let failed;
        try {
          const expected = await f.bind(); failed = f.gate();
          f.children[0].emit({ type: 'agent_start', bridgeRun: 1 });
          f.children[0].emit({ type: 'agent_settled', bridgeRun: 1, generationResult: {
            requestId: 'old-failure', outcome: 'failed', hasVisibleOutput: false, failure: { class: 'server_error' } } });
          await failed.entered.promise; failed.result.reject(lookupFailure()); await tick();
          f.children[0].emit({ type: 'agent_start', bridgeRun: 1 });
          f.children[0].emit({ type: 'agent_settled', bridgeRun: 1, generationResult: {
            requestId: 'new-success', outcome: 'success', hasVisibleOutput: true } });
          await tick();
          const item = f.instance.snapshot().items[0];
          assert.equal(item.lifecycle, 'ready'); assert.equal(item.error, null);
          assert.deepEqual(item.owner, expected); assert.equal(f.children[0].disposeCalls, 0);
        } finally { failed?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('旧 settled proof 未确认时仍能停止已经运行的下一轮', async () => {
        const f = refreshFixture('refresh-unconfirmed-stop'); let pending;
        try {
          const expected = await f.bind(); pending = f.gate(); await f.settleGate(pending);
          await f.instance.command(expected, { type: 'prompt', message: 'next-running-turn' });
          f.children[0].emit({ type: 'agent_start', bridgeRun: 1 });
          pending.result.reject(lookupFailure()); await tick();
          assert.equal(f.instance.snapshot().items[0].lifecycle, 'error');
          const result = await f.instance.command(expected, { type: 'abort' });
          assert.equal(result.ok, true); assert.equal(f.abortCalls(), 1); assert.equal(f.instance.snapshot().items[0].activity, 'idle');
          assert.equal(f.children[0].disposeCalls, 0); assert.equal(f.instance.liveCount(), 1);
          await reject(() => f.instance.command(expected, { type: 'prompt', message: 'still-unconfirmed' }), 'runtime_not_ready');
        } finally { pending?.result.resolve(f.file); await f.instance.dispose(); }
      });
      await refreshCheck('工具准入等待期间身份刷新失败，最终发送前仍拒绝 prompt', async () => {
        const entered = Promise.withResolvers(), admission = Promise.withResolvers(), sent = [];
        const f = refreshFixture('refresh-send-admission', { adapterExtra: {
          send: async (cmd, { beforeSend }) => { entered.resolve(); await admission.promise; beforeSend(); sent.push(cmd.type); }
        } });
        let pending, command;
        try {
          const expected = await f.bind(); pending = f.gate(); await f.settleGate(pending);
          command = f.instance.command(expected, { type: 'prompt', id: 'waiting-admission', message: 'fixture' });
          await entered.promise; pending.result.reject(lookupFailure()); await tick();
          assert.equal(f.instance.snapshot().items[0].error, 'session_state_unconfirmed');
          admission.resolve(); await reject(() => command, 'runtime_not_ready');
          assert.deepEqual(sent, []); assert.deepEqual(f.instance.getOwner(expected.conversationId), expected);
          assert.equal(f.children[0].disposeCalls, 0); assert.equal(f.instance.liveCount(), 1);
          assert.equal(f.instance.inUse(f.workspace.root), true); assert.equal(f.instance.snapshot().items[0].activity, 'idle');
        } finally { admission.resolve(); pending?.result.resolve(f.file); await command?.catch(() => {}); await f.instance.dispose(); }
      });
      await refreshCheck('较新失败轮的当前 proof 仍兑现首个成功轮的标题观察资格', async () => {
        const f = refreshFixture('refresh-title-order'); let older, newer;
        try {
          const expected = await f.bind(); older = f.gate();
          await f.instance.command(expected, { type: 'prompt', id: 'first-success', message: 'first-turn' });
          f.children[0].emit({ type: 'agent_start', bridgeRun: 1 });
          f.children[0].emit({ type: 'agent_settled', bridgeRun: 1, generationResult: {
            requestId: 'first-success', outcome: 'success', hasVisibleOutput: true } });
          await older.entered.promise;
          newer = f.gate();
          await f.instance.command(expected, { type: 'prompt', id: 'later-failure', message: 'second-turn' });
          f.children[0].emit({ type: 'agent_start', bridgeRun: 1 });
          f.children[0].emit({ type: 'agent_settled', bridgeRun: 1, generationResult: {
            requestId: 'later-failure', outcome: 'failed', hasVisibleOutput: false, failure: { class: 'server_error' } } });
          await newer.entered.promise; newer.result.resolve(f.file); await tick();
          older.result.resolve(null); await tick();
          assert.equal(f.observations.length, 1);
          assert.equal(f.observations[0].generationResult.requestId, 'first-success');
          assert.equal(f.observations[0].sessionLocator, f.file);
          assert.deepEqual(f.observations[0].sessionIdentity, f.instance.historyTarget(expected.conversationId).sessionIdentity);
          assert.equal(f.instance.snapshot().items[0].error, 'generation_failed');
          assert.equal(f.children[0].disposeCalls, 0);
        } finally { older?.result.resolve(f.file); newer?.result.resolve(f.file); await f.instance.dispose(); }
      });
      console.log(`Runtime refresh regressions: ${refreshPassed}/${refreshCases} cases passed, ${failures.length} failed`);
      if (failures.length) throw new AggregateError(failures, 'runtime refresh regressions failed');
    }
  } finally { await registry.dispose(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`Runtime registry: ${checks}/${checks}`);
})().catch(e => { console.error(e); process.exitCode = 1; });
