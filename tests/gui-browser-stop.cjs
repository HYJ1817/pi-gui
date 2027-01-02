/* Stop（停止）在装配层、Router、bridge 与前端之间的完整契约 —— 包含 P29 的
 * 内置浏览器取消确认。
 *
 * 这一份**只管浏览器那一段**（内置浏览器自动动作必须先失效、且必须有确认），
 * Pi 侧的权威停止时序（clear_queue → abort → 等应答 → 屏障）在 tests/stop-barrier.cjs。
 * 两者合起来才是完整的 Stop：**browser cancellation confirmed + Pi cancellation confirmed**。
 *
 * 契约（换过一版，别按旧行为改回去）：
 *   - 浏览器没确认之前，**一个字节都不许进 pi**（HTTP 也压着不回）；
 *   - 浏览器确认失败 ≠ 不停 Pi：abort 照样送，但**绝不宣称成功**，
 *     HTTP 503 + 固定安全文案（不回显任何原始错误）；
 *   - 时间轴上永远 clear_queue 在 abort 之前；
 *   - 前端：「正在停止…」是点击那一刻就写的（不是「已请求停止…」——
 *     那会让用户以为已经停了）；失败不覆盖状态栏、只弹一条安全 toast。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { JSDOM } = require('jsdom');
const { bundle } = require('./esm-bundle.cjs');
const ROOT = path.resolve(__dirname, '..');
let passed = 0, failed = 0;
async function check(name, run) {
  try { await run(); passed++; console.log('  ok  ' + name); }
  catch (error) { failed++; console.error(' FAIL ' + name + ': ' + error.message); }
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(what, fn, timeoutMs = 4000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > until) throw new Error('等待超时：' + what);
    await sleep(5);
  }
}

async function main() {
  const { createRpcBridge } = await import('../server/rpc-bridge.js');
  const { createPiActivity } = await import('../server/pi-activity.js');
  const { createCompactionReader } = await import('../server/compaction.js');
  const { createRouter } = await import('../server/router.js');
  const { createSystemStorage } = await import('../server/system-storage.js');
  const { createEnvironmentRoutes } = await import('../server/environment-routes.js');
  const { createReviewCommentStore } = await import('../server/review-comment-store.js');
  const { createReviewCommentAuthority } = await import('../server/review-comment-authority.js');
  const { createReviewCommentRoutes } = await import('../server/review-comment-routes.js');
  const { createSessionRevertRoutes } = await import('../server/session-revert-routes.js');
  const { createSessionRevertAuthority, createSessionRevertMutationAuthority } = await import('../server/session-revert-authority.js');
  const { createSessionRevertAdmission } = await import('../server/session-revert-admission.js');
  const { createSessionRevertStopAndDrain } = await import('../server/session-revert-object-runtime-authority.js');
  const { createCollabStore } = await import('../server/collab-store.js');
  const { createCollabAuthority } = await import('../server/collab-authority.js');
  const { createCollabService } = await import('../server/collab-service.js');
  const { createCollabProposalSource } = await import('../server/collab-proposal-source.js');
  const { createProposalQueue } = await import('../server/collab-proposal-queue.js');
  const { createCollabRoutes } = await import('../server/collab-routes.js');
  const { createMessageEditRoutes } = await import('../server/message-edit-routes.js');
  const { createMessageEditService } = await import('../server/message-edit.js');
  const { createClassicEditRecovery } = await import('../server/message-edit-recovery.js');
  const { createSessionToolScheduler } = await import('../server/session-tool-scheduler.js');
  const { createSubagentMutationAdmission } = await import('../server/subagents/mutation-admission.js');
  const { createSubagentStore } = await import('../server/subagents/store.js');
  const { createSubagentCoordinationProof } = await import('../server/subagents/coordination.js');
  const { createSubagentWorkspaceCoordinator } = await import('../server/subagents/workspace.js');
  const { createNativeSubagents } = await import('../server/subagents/orchestration.js');
  const { createSubagentDisplaySources } = await import('../server/subagents/display-source.js');
  const { createSubagentConversations } = await import('../server/subagents/conversation.js');
  const { createSubagentConversationStore } = await import('../server/subagents/conversation-store.js');
  const { createSubagentRoutes } = await import('../server/subagents/routes.js');
  const { createUploadConversationGuard } = await import('../server/uploads.js');
  let ack, entered, stopped = false, writeError = null, lastSendResult, parentStopCalls = 0;
  let abortReply = true;
  const writes = [], guarded = [], modelAccepted = [], activityAccepted = [];
  const activity = createPiActivity();
  const raw = createRpcBridge({
    runtime: { getCurrentCwd: () => os.tmpdir(), isShuttingDown: () => stopped },
    publish() {}, piBin: 'fixture-pi', isWin: false, env: {},
    stopTimeoutMs: 300,
    browserLaunch: {
      available: () => true,
      prepare: async () => ({ args: [], env: {} }),
      invalidate: (options) => {
        if (!options?.strict) return Promise.resolve();
        entered.resolve();
        return ack.promise;
      },
    },
    spawnProcess: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.stdout.setEncoding = child.stderr.setEncoding = () => {};
      const reply = (command) => {
        const ok = { id: command.id, type: 'response', command: command.type, success: true, data: { isStreaming: false, isCompacting: false, pendingMessageCount: 0 } };
        child.stdout.emit('data', JSON.stringify(ok) + '\n');
      };
      child.stdin = { on() {}, end() {}, write(line) {
        if (writeError) throw writeError;
        const command = JSON.parse(line);
        writes.push(command);
        /* 浏览器确认失败的那条路径也照样要停 Pi —— 用例通过 abortReply 决定
         * 这条 abort 应答是不是会回来。 */
        if (command.type === 'abort') { if (abortReply) setImmediate(() => reply(command)); }
        else if (command.id !== undefined) setImmediate(() => reply(command));
      } };
      child.kill = () => {};
      return child;
    },
  });
  await raw.start();
  // Evaluate the production composition block verbatim: do not copy its send wrapper.
  const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const start = source.indexOf('const environmentRoutes = createEnvironmentRoutes({');
  // The update maintenance wrapper now sits between Router composition and HTTP.
  // Evaluate only the real Router facade, keeping every Stop assertion below.
  const end = source.indexOf('\nconst updateMaintenance = createAppUpdateMaintenance({', start);
  assert.ok(start >= 0 && end > start, 'server.js Router assembly must be found');
  let syncing = false, guardError = null, wrapped = null, captureError = null, disabled = 0, owner = null, captureGate = null;
  const environmentReport = { requiredReady: false };
  const environmentJob = { id: 'fixture-environment-job', state: 'running' };
  /* server.js now wraps the single writer admission for GUI actions outside the
   * cooperating tool scheduler (Git/revert/candidate/native tasks). Evaluate the
   * real adapter over the same admission; this Stop fixture never enters native
   * task execution. The scheduler is real too, so coordination checks keep their
   * production shape instead of becoming an undefined identifier. */
  const mutationAdmission = createSessionRevertAdmission();
  const toolScheduler = createSessionToolScheduler({ admission: mutationAdmission });
  const externalMutationAdmission = createSubagentMutationAdmission({ admission: mutationAdmission,
    isCoordinating: () => toolScheduler.coordinating() });
  const unexpectedAgentCall = () => assert.fail('Stop test entered the Agent platform');
  const providerInstaller = Object.freeze({
    inspect: unexpectedAgentCall, version: unexpectedAgentCall, install: unexpectedAgentCall,
  });
  const providerUpdates = Object.freeze({ discover: unexpectedAgentCall, apply: unexpectedAgentCall });
  const context = {
    // Keep the real composition dependency shape. This Stop fixture never
    // calls comment routes, so constructing the lazy store performs no I/O.
    createReviewCommentStore, createReviewCommentAuthority, createReviewCommentRoutes,
    createCollabStore, createCollabAuthority, createCollabService, createCollabRoutes,
    createCollabProposalSource, createProposalQueue,
    createEnvironmentRoutes,
    createUploadConversationGuard,
    /* 装配片段现在也构造历史消息编辑路由与 collab 的编辑闸门。本 fixture
     * 不进入编辑或 collab 生成，但用真实服务与真实路由工厂保持生产形状，
     * 不用隐式全局或空对象掩盖装配引用漂移。 */
    createMessageEditRoutes,
    createClassicEditRecovery,
    messageEditService: createMessageEditService(),
    messageEditLaunch: { command: () => null, token: () => null },
    primaryNativeSession: null,
    desktopEnvironment: false,
    environmentSetup: { check: async () => environmentReport },
    environmentInstall: { getJob: (id) => id === environmentJob.id ? environmentJob : null },
    invalidatePiCaches() {},
    // This fixture has no candidate run. Preserve the production facade shape
    // without scanning a shared TEMP data directory; candidate Stop has its own
    // isolated lifecycle and real Electron coverage.
    createCandidateRuns: () => ({busy: () => false}), createCandidateRoutes: () => null, candidateRunsRef: null,
    DATA_DIR: os.tmpdir(), MODELS_JSON: path.join(os.tmpdir(), 'fixture-agent', 'models.json'), __dirname: ROOT,
    path, process: { env: {}, versions: {} }, runningInSea: false, createSystemStorage,
    // Stop 只装配路由。两种宿主都关闭，误入 Agent 调用或存储时立即失败。
    agentRegistry: new Map([['codex', { createProfile: unexpectedAgentCall, createInteractive: unexpectedAgentCall }]]),
    externalSettings: Object.freeze({}), resolveEntry: unexpectedAgentCall, createExternalProfile: unexpectedAgentCall,
    os: require('node:os'), createChatAgentHost: () => ({ reviewParent: null }),
    platformHost: null, reviewPermits: null, reviewModels: [],
    pinReviewSource: unexpectedAgentCall, createPiReviewProfile: unexpectedAgentCall, piReviewInstallation: unexpectedAgentCall,
    // Provider maintenance is constructed by the real assembly but cannot be
    // entered by Stop. Preserve its exact wiring without probing or installing.
    createProviderInstaller: () => providerInstaller,
    createProviderUpdates(options) { assert.equal(options.installer, providerInstaller); return providerUpdates; },
    findNpmCli: unexpectedAgentCall, resolveExecutable: unexpectedAgentCall, verifiedCodex: unexpectedAgentCall,
    runCli: unexpectedAgentCall, isOffline: unexpectedAgentCall,
    compareVersions: unexpectedAgentCall, lookupPiVersion: unexpectedAgentCall,
    createAgentPlatform(options) {
      assert.equal(options.providerUpdates, providerUpdates);
      return { handle: unexpectedAgentCall };
    },
    taskScope: unexpectedAgentCall, readMagpieCatalog: unexpectedAgentCall,
    createAgentMaterial: unexpectedAgentCall, screen: unexpectedAgentCall,
    createStoreDisk: unexpectedAgentCall, createStorePermissions: unexpectedAgentCall,
    createDelegations: unexpectedAgentCall, createLedger: unexpectedAgentCall,
    createAgentTeamsService: unexpectedAgentCall, createAgentIntegrationService: unexpectedAgentCall,
    withWorkspaceIdentity: (...args) => context.conversationWorkspaces.withWorkspace(...args),
    createSessionRevertRoutes, createSessionRevertAuthority, createSessionRevertMutationAuthority, createSessionRevertStopAndDrain,
    mutationAdmission, toolScheduler, externalMutationAdmission,
    /* Production now constructs the native subagent composition before Router.
     * Keep the real factories and production dependency shape; this Stop
     * fixture does not create or query native tasks. */
    createSubagentStore, createSubagentCoordinationProof, createSubagentWorkspaceCoordinator,
    createNativeSubagents, createSubagentDisplaySources, createSubagentConversations,
    createSubagentConversationStore, createSubagentRoutes,
    nativeRuntimeConversations: new Set(), nativeWorkspaceRef: null, nativeSubagentsRef: null, nativeConversationsRef: null,
    runtimeRegistryRef: null,
    getEvidenceStore: async () => { throw Error('fixture evidence unavailable'); },
    createRouter(options) { wrapped = options.rpc; return createRouter(options); },
    rpc: { ...raw, send(command) {
      lastSendResult = raw.send(command);
      // Observe without replacing the Promise; also avoid an unhandled rejection.
      lastSendResult?.catch(() => {});
      return lastSendResult;
    }, abortAndWait(command) {
      /* 停止走的是这个入口（不是 send）—— 同样只观察、不替换。 */
      lastSendResult = raw.abortAndWait(command);
      lastSendResult?.catch(() => {});
      return lastSendResult;
    } },
    auth: { denyRequest: () => null }, sse: {}, managedProcesses: { manager: null }, worktrees: null,
    specs: null, extensionPackages: null, extensionMarket: null,
    /* This Stop fixture never enters the Files or Terminal routes; their real
     * handlers have isolated suites. The Router facade still needs the
     * composition identifiers to exist. */
    files: null,
    terminal: null,
    /* 装配片段现在把经典会话和普通项目统一交给 conversationWorkspaces。
     * 本用例不进入 revert 路由，但必须提供真实形状的依赖，避免 VM 装配
     * 用隐式全局或 null 掩盖生产引用已经漂移。 */
    conversationWorkspaces: { withWorkspace: () => {
      throw Object.assign(Error('fixture_workspace_unavailable'), { code: 'unknown_workspace' });
    } },
    logging: null,
    sessionChanges: { assertReady: async () => {
      if (captureError) throw captureError;
      captureGate?.entered.resolve();
      await captureGate?.release.promise;
    }, disable: async () => { disabled++; } },
    providerAuth: { snapshot: () => ({ sync: { state: syncing ? 'syncing' : 'idle' } }) },
    providerManagement: null,
    modelGeneration: {
      guardCommand(command) { if (guardError) throw guardError; guarded.push(command); },
      noteCommandAccepted: (command) => modelAccepted.push(command),
    },
    piActivity: {
      ...activity,
      noteCommandAccepted(command) {
        activity.noteCommandAccepted(command);
        activityAccepted.push(command);
      },
    },
    primaryToolGuard: { resume() {}, async recoverState() {} },
    /* server.js routes abort through the native parent Stop fence. This fixture
     * has no native parent scope, so use its documented no-anchor passthrough:
     * the original Stop still executes and its own suite proves the fence. */
    primaryNativeParent: { stop: async (stopOriginal) => {
      parentStopCalls++;
      try { return { parent: { status: 'fulfilled', value: await stopOriginal() }, children: [], closure: null }; }
      catch (reason) { return { parent: { status: 'rejected', reason }, children: [], closure: null }; }
    } },
    observeClassicSubmission() {},
    serveClassicExecutionHistory() { assert.fail('Stop test routed to execution history'); },
    createCompactionReader,
    capturePrimaryHistoryGuard() { assert.fail('Stop test routed to primary chat'); },
    historyMessageText() { assert.fail('Stop test routed to chat history'); },
    isTerminalSuccess() { assert.fail('Stop test routed to turn verification'); },
    RUNTIME_HISTORY_LIMITS: require('../server/execution-timeline.js').RUNTIME_HISTORY_LIMITS,
    classicExecutionBranch() { assert.fail('Stop test routed to compaction history'); },
    primaryToolOwner() { assert.fail('Stop test requested compaction history owner'); },
    classicExecutionEpoch: 1,
    createSessionExport: () => null,
    runtime: { getCurrentCwd: () => os.tmpdir(), isShuttingDown: () => stopped }, piLaunch: { packageDir: () => null },
    toolApprovalSettings: { requireApproval: () => false },
    promptSuggestionSettings: null, // This fixture exercises Stop, not optional prompt inference.
  };
  for (const name of ['providers', 'projects', 'projectConfig', 'skills', 'mcp', 'mcpNative', 'mcpManager',
    'approvalProbe', 'extensions', 'sessions', 'sessionSearch', 'sessionTitles', 'planner', 'gitRoutes',
    'uploads', 'diagnostics', 'updateCheck', 'piUpdate', 'capabilityInstall', 'quota', 'piCompat']) context[name] = {};
  Object.assign(context, { runtimeRoutes: null, htmlArtifacts: null, htmlWidgetHttp: null, primaryOwner: () => owner, runtimeRegistry: { liveCount: () => 0 } });
  const { createClassicBranch } = await import('../server/classic-branch.js');
  context.classicBranch = createClassicBranch({ rpc: context.rpc, owner: context.primaryOwner });
  const route = vm.runInNewContext(source.slice(start, end) + '\nroute;', context);
  let responseFinished = false;
  const server = http.createServer((req, res) => {
    res.once('finish', () => { responseFinished = true; });
    route(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/command`;
  const post = async (command, expectedOwner = null) => {
    const headers = { 'Content-Type': 'application/json' };
    if (expectedOwner) headers['X-Pi-Gui-Owner'] = JSON.stringify(expectedOwner);
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(command) });
    return { status: response.status, body: await response.json() };
  };
  try {
    await check('装配：环境检测和安装任务通过生产 Router 分发', async () => {
      const report = await fetch(new URL('/api/environment', url));
      assert.equal(report.status, 200);
      assert.deepEqual(await report.json(), { ok: true, environment: environmentReport });

      const jobUrl = new URL('/api/environment/job', url);
      jobUrl.searchParams.set('id', environmentJob.id);
      const job = await fetch(jobUrl);
      assert.equal(job.status, 200);
      assert.deepEqual(await job.json(), { ok: true, job: environmentJob });
    });
    await check('装配：Classic 活动状态在 agent_start 后生效，agent_settled 后清除', async () => {
      const active = async () => (await (await fetch(new URL('/api/status', url))).json()).classicRunActive;
      activity.noteCommandAccepted({ type: 'prompt' });
      assert.equal(await active(), false);
      activity.observe({ type: 'agent_start' });
      assert.equal(await active(), true);
      activity.observe({ type: 'agent_end' });
      assert.equal(await active(), true);
      activity.observe({ type: 'agent_settled' });
      assert.equal(await active(), false);
    });
    await check('装配：追加和跟进必须匹配会话及整轮身份，异步准入后再次核对', async () => {
      owner = { backendInstance: 'backend', projectId: 'workspace', repoId: null, workspaceId: 'workspace', workspaceEpoch: '1',
        conversationId: 'classic-chat', runtimeId: 'runtime', runtimeGeneration: '1', sessionId: 'fixture-session' };
      const status = async () => (await (await fetch(new URL('/api/status', url))).json());
      const before = writes.length;
      try {
        activity.observe({ type: 'agent_start' });
        const first = (await status()).classicTurnId;
        assert.ok(first);
        activity.observe({ type: 'agent_end' });
        activity.observe({ type: 'agent_start' });
        assert.equal((await status()).classicTurnId, first, '重试仍属于同一轮');

        captureGate = { entered: deferred(), release: deferred() };
        const pending = post({ type: 'follow_up', message: '旧一轮的跟进', __classicTurn: first }, owner);
        await captureGate.entered.promise;
        activity.observe({ type: 'agent_settled' });
        assert.equal((await status()).classicTurnId, null);
        activity.observe({ type: 'agent_start' });
        captureGate.release.resolve();
        captureGate = null;
        assert.equal((await pending).body.code, 'stale_runtime');

        const current = (await status()).classicTurnId;
        assert.ok(current && current !== first);
        const follow = { type: 'follow_up', message: '本轮结束后处理', __classicTurn: current };
        const staleOwner = await post(follow, { ...owner, sessionId: 'other-session' });
        assert.equal(staleOwner.status, 409);
        assert.equal(staleOwner.body.code, 'stale_runtime');
        assert.equal(writes.length, before, '失效请求不能写入 Pi');
        assert.deepEqual(await post(follow, owner), { status: 200, body: { ok: true } });
        assert.deepEqual(writes.slice(before), [{ type: 'follow_up', message: follow.message }]);
      } finally {
        captureGate?.release.resolve();
        captureGate = null;
        owner = null;
        activity.observe({ type: 'agent_settled' });
      }
    });
    await check('A 浏览器未确认时，HTTP 与 Pi 都压着；确认后按 clear_queue → abort 的顺序发出，abort 应答回来才算成功', async () => {
      ack = deferred(); entered = deferred(); responseFinished = false;
      const before = writes.length;
      const response = post({ type: 'abort' });
      await entered.promise;
      try {
        assert.ok(lastSendResult instanceof Promise);
        await sleep(30);
        assert.equal(responseFinished, false, 'HTTP 不能在浏览器取消确认之前结束');
        assert.equal(writes.length, before, 'Pi 不能提前收到任何命令');
      } finally { ack.resolve(); }
      const result = await response;
      assert.deepEqual(result, { status: 200, body: { ok: true, stop: { evidence: 'abort-response', queue: 'cleared' } } });
      assert.deepEqual(writes.slice(before).map((c) => c.type), ['clear_queue', 'abort']);
    });
    await check('B 浏览器确认失败：abort 照样送出去，HTTP 503 只有安全文案，且不宣称成功', async () => {
      ack = deferred(); entered = deferred();
      const before = writes.length;
      const response = post({ type: 'abort' });
      await entered.promise;
      ack.reject(new Error('token=fixture-secret raw bridge error stack'));
      const result = await response;
      /* 报告先于「把命令写进 pi」返回，所以这里等写入落地再断言顺序。 */
      await waitFor('abort 写进 Pi', () => writes.some((c) => c.type === 'abort'));
      assert.deepEqual(writes.slice(before).map((c) => c.type), ['clear_queue', 'abort']);
      assert.equal(result.status, 503);
      assert.equal(result.body.ok, false);
      assert.equal(result.body.code, 'browser_cancel_unconfirmed');
      assert.equal(result.body.error, 'Pi 已收到停止请求，但内置浏览器取消确认不可用。');
      assert.ok(!/token|fixture-secret|stack|raw bridge error/.test(JSON.stringify(result.body)));
      /* 浏览器确认失败只是**报告**失败；Pi 侧照旧有权威确认 → 屏障必须解除。 */
      await waitFor('屏障解除', () => !raw.stopState());
      assert.ok(!JSON.stringify(raw.getState()).includes('fixture-secret'));
    });
    await check('C prompt 与 steer 仍是同步发送，剥掉备用标记并保持接受顺序', async () => {
      assert.ok(wrapped, '生产装配层的 rpc facade 必须被取到');
      for (const type of ['prompt', 'steer']) {
        const command = { type, message: 'fixture', __fallbackOwner: 'owner' };
        const before = writes.length;
        assert.equal(wrapped.send(command), undefined);
        assert.equal(writes.length, before + 1);
        assert.deepEqual(writes.at(-1), { type, message: 'fixture' });
        assert.equal(guarded.at(-1), command);
        assert.equal(modelAccepted.at(-1), command);
        assert.equal(activityAccepted.at(-1), command);
        assert.deepEqual(await post({ type, message: 'fixture' }), { status: 200, body: { ok: true } });
      }
    });
    await check('C 同步写失败保持错误身份，且不标记「已接受」', () => {
      const before = [modelAccepted.length, activityAccepted.length];
      writeError = new Error('fixture synchronous failure');
      try { assert.throws(() => wrapped.send({ type: 'prompt' }), error => error === writeError); }
      finally { writeError = null; }
      assert.deepEqual([modelAccepted.length, activityAccepted.length], before);
    });
    await check('P33 capture admission rejects before synchronous Pi send', async () => {
      const before = writes.length; captureError = Error('source_unverified');
      try { assert.equal((await post({ type: 'prompt', message: 'fixture' })).status, 503); assert.equal(writes.length, before); }
      finally { captureError = null; }
    });
    await check('P33 explicit disable works without forwarding a model prompt', async () => {
      const before = writes.length; captureError = Error('capture_unavailable');
      try { assert.equal((await post({ type: 'prompt', message: '/gui-capture disable' })).status, 200); assert.equal(disabled, 1); assert.equal(writes.length, before); }
      finally { captureError = null; }
    });
    await check('P33.4 retained workspace lease rejects every new turn before Pi stdin or acceptance bookkeeping', async () => {
      const lease = context.mutationAdmission.acquire(os.tmpdir());
      const before = [writes.length, modelAccepted.length, activityAccepted.length];
      try {
        for (const type of ['prompt', 'steer', 'follow_up']) {
          assert.throws(() => wrapped.send({ type, message: 'blocked' }), { code: 'workspace_revert_busy' });
          assert.equal((await post({ type, message: 'blocked' })).status, 503);
        }
        assert.deepEqual([writes.length, modelAccepted.length, activityAccepted.length], before);
      } finally { lease.release(); }
      wrapped.send({ type: 'prompt', message: 'released' });
      assert.equal(writes.length, before[0] + 1);
    });
    await check('C 供应商只读同步不阻断 prompt，模型守卫拒绝时仍不写不记账', () => {
      const initial = [writes.length, modelAccepted.length, activityAccepted.length];
      syncing = true;
      try { assert.equal(wrapped.send({ type: 'prompt', message: 'sync is read only' }), undefined); }
      finally { syncing = false; }
      const before = initial.map(count => count + 1);
      assert.deepEqual([writes.length, modelAccepted.length, activityAccepted.length], before);
      guardError = new Error('fixture guard');
      try { assert.throws(() => wrapped.send({ type: 'steer' }), error => error === guardError); }
      finally { guardError = null; }
      assert.deepEqual([writes.length, modelAccepted.length, activityAccepted.length], before);
    });
    await check('D 包装层经父级停止屏障后交回 bridge 的真实应答（不吞、不伪造），确认前不写 Pi', async () => {
      ack = deferred(); entered = deferred();
      const before = writes.length, callsBefore = parentStopCalls;
      const result = wrapped.send({ type: 'abort' });
      try {
        /* P1 起 abort 先经 primaryNativeParent.stop 撤销原生任务栅栏，包装层
         * 必然生成新的 Promise；契约从「Promise 身份不变」改为「屏障被调用，
         * 且最终交回的仍是 bridge 的真实应答对象」，失败仍原样抛出。 */
        assert.ok(result instanceof Promise, '包装层必须返回 Promise');
        assert.equal(parentStopCalls, callsBefore + 1, 'abort 必须经过父级停止屏障');
        await entered.promise;
        assert.equal(writes.length, before, '浏览器没确认之前一个字节都不写');
      } finally { ack.resolve(); }
      assert.equal(await result, await lastSendResult, '包装层必须交回 bridge 的真实应答，不能伪造或吞掉');
      assert.deepEqual(writes.slice(before).map((c) => c.type), ['clear_queue', 'abort']);
    });
    await check('退出时接管已等待浏览器的 Stop：仍发一次 abort，未确认不能变成成功', async () => {
      ack = deferred(); entered = deferred();
      const before = writes.length, turn = raw.abortAndWait();
      await entered.promise;
      try {
        assert.equal(writes.length, before);
        const first = raw.prepareShutdown(false);
        assert.equal(first, raw.prepareShutdown(true));
        assert.equal(await first, false);
        assert.equal((await turn).ok, false);
        assert.deepEqual(writes.slice(before).map(c => c.type), ['clear_queue', 'abort']);
        assert.ok(raw.stopState()?.pending);
      } finally { ack.resolve(); }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(writes.length, before + 2);
    });
  } finally {
    ack?.resolve(); stopped = true; raw.stop(); server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }

  const pub = path.join(ROOT, 'public');
  const dom = new JSDOM(fs.readFileSync(path.join(pub, 'index.html'), 'utf8'),
    { url: 'http://localhost:7788', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, commands = [];
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  let commandReply;
  w.fetch = async (target, options) => {
    assert.equal(target, '/api/command');
    commands.push(JSON.parse(options.body));
    const body = await commandReply;
    return { ok: body.ok !== false, status: body.ok === false ? 503 : 200, json: async () => body };
  };
  // Real rpc.js -> api.sendCommand -> existing toast / shell status functions.
  const frontend = w.eval(bundle(path.join(pub, 'rpc.js')).code);
  const reset = () => {
    frontend.S.streaming = true; frontend.S.stopping = false; frontend.S.stopOwnedTurn = false;
    frontend.S.bridgeRun = 1; frontend.S.hasProject = true; frontend.S.bridgeState = 'ready';
    frontend.el.statusText.textContent = '正在处理'; frontend.el.toasts.replaceChildren(); commands.length = 0;
  };
  try {
    await check('前端：浏览器确认失败时状态栏停在「正在停止…」，只有一条安全 toast', async () => {
      reset(); commandReply = { ok: false, code: 'browser_cancel_unconfirmed', error: '内置浏览器取消确认不可用' };
      const changes = [];
      const observer = new w.MutationObserver(records => changes.push(...records));
      observer.observe(frontend.el.statusText, { childList: true, characterData: true, subtree: true });
      try {
        await frontend.stop();
        /* 点击那一刻写的是「正在停止…」；失败路径**不许**再改它（也没有「已请求停止…」）。 */
        assert.equal(frontend.el.statusText.textContent, '正在停止…');
        assert.equal(changes.length + observer.takeRecords().length, 1, '状态栏只该被写一次（点击时）');
      } finally { observer.disconnect(); }
      assert.equal(frontend.S.stopping, true, 'Pi 侧还没确认，必须保持保护');
      assert.equal(frontend.el.toasts.querySelectorAll('.toast.error').length, 1);
      assert.equal(frontend.el.toasts.textContent, '内置浏览器取消确认不可用');
      assert.equal(commands.length, 1); assert.equal(commands[0].type, 'abort');
    });
    await check('前端：成功时显示「已停止」而不是「已请求停止…」，且不再多弹 toast', async () => {
      reset(); commandReply = { ok: true, stop: { evidence: 'abort-response' } };
      await frontend.stop();
      assert.equal(frontend.el.statusText.textContent, '已停止');
      assert.equal(frontend.S.stopping, false);
      assert.equal(frontend.S.streaming, false);
      assert.equal(frontend.el.toasts.children.length, 0);
      assert.equal(commands.length, 1);
    });
    await check('前端：等待确认期间就显示「正在停止…」（不是「已请求停止…」）', async () => {
      reset(); const pending = deferred(); commandReply = pending.promise;
      const stopping = frontend.stop();
      assert.equal(commands.length, 1);
      assert.equal(frontend.el.statusText.textContent, '正在停止…');
      assert.equal(frontend.S.stopping, true);
      pending.resolve({ ok: true, stop: { evidence: 'abort-response' } });
      await stopping;
      assert.equal(frontend.el.statusText.textContent, '已停止');
    });
  } finally { w.close(); }
  console.log(`gui-browser-stop: ${passed}/${passed + failed} cases passed`);
  process.exitCode = failed ? 1 : 0;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
