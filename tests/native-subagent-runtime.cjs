const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let checks = 0;
const check = async (name, fn) => { await fn(); checks++; console.log('  ok  ' + name); };
const until = async fn => {
  const deadline = Date.now() + 8000;
  while (!fn()) { if (Date.now() >= deadline) throw Error('fixture_timeout'); await new Promise(resolve => setTimeout(resolve, 10)); }
};
const REQUEST_ID = '12345678-1234-8123-8123-123456789abc';
const SELECTION = Object.freeze({ provider: 'fixture-provider', modelId: 'fixture-model', thinkingLevel: 'high' });
const FAKE_PI = String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const traceFile = process.env.FIXTURE_TRACE;
const sessionId = 'fixture-native-child';
let model = { provider: 'initial-provider', id: 'initial-model' };
let thinkingLevel = 'medium';
let streaming = false;
const trace = value => fs.appendFileSync(traceFile, JSON.stringify(value) + '\n');
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const reply = (command, data = {}, success = true) => send({ type: 'response', id: command.id, command: command.type, success, data });
trace({ kind: 'launch', args: process.argv.slice(2), env: {
  PI_GUI_TOKEN: process.env.PI_GUI_TOKEN, PI_GUI_SUBAGENT_URL: process.env.PI_GUI_SUBAGENT_URL,
  PI_GUI_SUBAGENT_TOKEN: process.env.PI_GUI_SUBAGENT_TOKEN, PI_PROVIDER: process.env.PI_PROVIDER,
  PI_MODEL: process.env.PI_MODEL, PI_THINKING: process.env.PI_THINKING, PI_NO_SESSION: process.env.PI_NO_SESSION,
  PI_GUI_TOOL_URL: process.env.PI_GUI_TOOL_URL, PI_GUI_TOOL_TOKEN: process.env.PI_GUI_TOOL_TOKEN,
} });
(async () => {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(process.env.PI_GUI_TOOL_URL + '/hello', { method: 'POST',
        headers: { 'x-pi-gui-tool-token': process.env.PI_GUI_TOOL_TOKEN },
        body: JSON.stringify({ sessionId }) });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 10));
  }
})();
readline.createInterface({ input: process.stdin }).on('line', line => {
  const command = JSON.parse(line); trace({ kind: 'command', command });
  const run = () => {
    if (command.type === 'get_available_models') return reply(command, { models: [
      { provider: 'fixture-provider', id: 'fixture-model' }, { provider: 'initial-provider', id: 'initial-model' },
    ] });
    if (command.type === 'set_model') {
      if (process.env.FIXTURE_MODEL_FAILURE === '1') return reply(command, {}, false);
      model = { provider: command.provider, id: command.modelId }; return reply(command, model);
    }
    if (command.type === 'set_thinking_level') { thinkingLevel = command.level; return reply(command); }
    if (command.type === 'get_state') return reply(command, { sessionId, isStreaming: streaming,
      model: process.env.FIXTURE_READBACK === 'model' ? { ...model, id: 'wrong-model' } : model,
      thinkingLevel: process.env.FIXTURE_READBACK === 'thinking' ? 'low' : thinkingLevel });
    if (command.type === 'prompt') { streaming = true; reply(command, { disposition: 'started' }); queueMicrotask(() => { streaming = false; send({ type: 'agent_settled' }); }); return; }
    if (command.type === 'abort') { streaming = false; reply(command); send({ type: 'agent_settled' }); return; }
    reply(command);
  };
  if (command.type === 'get_available_models' && process.env.FIXTURE_DELAY_MODEL_LIST === '1') setTimeout(run, 150);
  else queueMicrotask(run);
});
`;

(async () => {
  const [{ createSessionRuntime }, { createSubagentRequestId }, { probeSubagentModelSelection },
    { createSessionToolScheduler }, contract] = await Promise.all([
    import('../server/session-runtime.js'), import('../server/runtime-subagent-reservation.js'),
    import('../server/subagents/capabilities.js'), import('../server/session-tool-scheduler.js'),
    Promise.resolve(require('./fixtures/native-subagent-model-contract.cjs')),
  ]);
  const worlds = new Set();
  async function fixture({ restricted = true, withParentStop = null, subagentLaunch = null, env = {}, modelProbe = null,
    bindToolPolicyImpl = null, workspaceId = 'project-fixture', browser = null, instructions = null,
    requireToolApproval = () => false } = {}) {
    const world = fs.mkdtempSync(path.join(os.tmpdir(), 'native-subagent-runtime-')); worlds.add(world);
    const cwd = path.join(world, 'workspace'), dataDir = path.join(world, 'data'), traceFile = path.join(world, 'pi-trace.jsonl');
    const packageDir = path.join(world, 'node_modules', '@earendil-works', 'pi-coding-agent');
    fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(dataDir, { recursive: true });
    if (typeof instructions === 'string') {
      fs.mkdirSync(path.join(cwd, '.pi-gui'), { recursive: true });
      fs.writeFileSync(path.join(cwd, '.pi-gui', 'config.json'), JSON.stringify({ version: 2, instructions }));
    }
    fs.mkdirSync(path.join(packageDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.7.0', bin: { pi: 'dist/cli.cjs' } }));
    fs.writeFileSync(path.join(packageDir, 'dist', 'cli.cjs'), FAKE_PI);
    contract.writeModelContract(packageDir);
    const typeDecls = [
      'type ExtensionHandler<E, R> = (event: E) => Promise<R>;',
      'interface ToolCallEventResult { block?: boolean }',
      'interface ToolInfo { sourceInfo: SourceInfo }',
      'interface SourceInfo { path?: string }',
      'interface ExtensionAPI {',
      ' on(event: "session_start", handler: ExtensionHandler<SessionStartEvent, void>): void;',
      ' on(event: "tool_call", handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult>): void;',
      ' on(event: "tool_result", handler: ExtensionHandler<ToolResultEvent, void>): void;',
      ' on(event: "tool_execution_end", handler: ExtensionHandler<ToolExecutionEndEvent, void>): void;',
      ' on(event: "agent_settled", handler: ExtensionHandler<AgentSettledEvent, void>): void;',
      ' getAllTools(): ToolInfo[];',
      '}',
    ].join('\n');
    fs.mkdirSync(path.join(packageDir, 'dist', 'core', 'extensions'), { recursive: true });
    fs.writeFileSync(path.join(packageDir, 'dist', 'core', 'extensions', 'types.d.ts'), typeDecls);
    fs.writeFileSync(path.join(packageDir, 'dist', 'core', 'session-manager.d.ts'), 'getSessionId(): string;\n');

    const owner = { backendInstance: 'fixture-backend', projectId: 'fixture-project', repoId: 'fixture-repo',
      workspaceId: 'project-fixture', workspaceEpoch: 'fixture-epoch', conversationId: 'fixture-conversation',
      runtimeId: 'fixture-runtime', runtimeGeneration: 'fixture-generation', sessionId: null };
    let current = true;
    const events = [];
    const scheduler = restricted ? createSessionToolScheduler() : null;
    const requestId = restricted ? (env.requestId || createSubagentRequestId()) : undefined;
    const profile = restricted ? Object.freeze({ kind: 'subagent', taskId: requestId, access: 'read', builtinTools: Object.freeze(['read','ls','find','grep']), leaf: true }) : undefined;
    const parentEnv = {
      PATH: process.env.PATH || '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR || process.env.SystemRoot } : {}),
      ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}), TEMP: world, TMP: world, HOME: world, USERPROFILE: world,
      APPDATA: world, LOCALAPPDATA: world, PI_NO_CONTINUE: '1', PI_GUI_TOKEN: 'fixture-parent-token',
      PI_GUI_SUBAGENT_URL: 'http://fixture-parent-only', PI_GUI_SUBAGENT_TOKEN: 'fixture-parent-only-token',
      PI_PROVIDER: 'parent-provider', PI_MODEL: 'parent-model', PI_THINKING: 'parent-thinking', PI_NO_SESSION: '1',
      FIXTURE_TRACE: traceFile, ...env,
    };
    const adapter = await createSessionRuntime({
      context: { cwd, workspace: { root: cwd, workspaceId }, requestId, executionProfile: profile,
        owner, getOwner: () => ({ ...owner }), isCurrent: () => current },
      emit: event => events.push(event), executionProfile: profile, withParentStop, subagentLaunch,
      requireToolApproval,
      createSubagentToolPolicy: () => Object.freeze({}),
      bindToolPolicy: bindToolPolicyImpl || (() => ({ role: 'child', access: 'read', current: () => true,
        args: ['--no-extensions','--no-mcp','--tools','read,ls,find,grep'], classify: () => ({ readOnly: true, kind: 'read' }) })),
      probeSubagentModelSelection: modelProbe || probeSubagentModelSelection,
      ...(scheduler ? { toolScheduler: scheduler } : {}), piBin: path.join(packageDir, 'dist', 'cli.cjs'), env: parentEnv, dataDir, browser,
    });
    async function start() {
      await adapter.start(); await until(() => adapter.getState().state === 'ready');
      owner.sessionId = 'fixture-native-child';
      if (restricted) await adapter.assertToolGuardReady();
    }
    function traceRows() { return fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []; }
    async function close() {
      current = false;
      try { await adapter.dispose(); } finally { scheduler?.dispose(); fs.rmSync(world, { recursive: true, force: true }); worlds.delete(world); }
    }
    return { adapter, owner, events, world, cwd, packageDir, traceRows, start, close, setCurrent: value => { current = value; } };
  }

  try {
    await check('UUID v8 request without injected profile fails closed before resolving Pi', async () => {
      await assert.rejects(() => createSessionRuntime({ context: { cwd: os.tmpdir(), requestId: REQUEST_ID, isCurrent: () => true }, emit: () => {} }),
        error => error.code === 'execution_profile_unavailable');
    });
    await check('ordinary runtime keeps managed process capability; v4 request cannot smuggle a profile', async () => {
      const ordinary = await fixture({ restricted: false });
      try { assert.ok(ordinary.adapter.managed); }
      finally { await ordinary.close(); }
      await assert.rejects(() => createSessionRuntime({ context: { cwd: os.tmpdir(), requestId: '12345678-1234-4123-8123-123456789abc',
        executionProfile: { kind: 'subagent', taskId: 'task', access: 'read', builtinTools: ['read'], leaf: true }, isCurrent: () => true }, emit: () => {} }),
        error => error.code === 'execution_profile_unavailable');
    });

    await check('restricted binder rejects tools outside the captured execution profile before spawn', async () => {
      const f = await fixture({ bindToolPolicyImpl: () => ({ role: 'child', access: 'read', current: () => true,
        args: ['--no-extensions','--no-mcp','--tools','read,bash'], classify: () => ({ readOnly: true, kind: 'read' }) }) });
      try {
        await assert.rejects(() => f.start());
        assert.equal(f.adapter.getState().piRunning, false);
        assert.equal(fs.existsSync(path.join(f.cwd, '.pi-gui', 'instructions.generated.md')), false);
      } finally { await f.close(); }
    });

    await check('restricted prompt instructions are written only to owned TEMP storage', async () => {
      const f = await fixture({ workspaceId: 'non-project-fixture', instructions: 'fixture child instructions' });
      let promptPath;
      try {
        await f.start();
        const args = f.traceRows().find(row => row.kind === 'launch').args;
        promptPath = args[args.indexOf('--append-system-prompt') + 1];
        assert.ok(path.isAbsolute(promptPath));
        assert.notEqual(path.resolve(promptPath), path.resolve(f.cwd, '.pi-gui', 'instructions.generated.md'));
        assert.equal(fs.readFileSync(promptPath, 'utf8'), 'fixture child instructions');
        assert.equal(fs.existsSync(path.join(f.cwd, '.pi-gui', 'instructions.generated.md')), false);
      } finally { await f.close(); }
      assert.equal(fs.existsSync(promptPath), false);
    });

    await check('restricted Runtime ignores the enabled ordinary tool-approval preference', async () => {
      const f = await fixture({ requireToolApproval: () => true });
      try {
        await f.start();
        const spec = await f.adapter.toolGuard.prepare();
        const { installToolGuard } = await import('../extensions/pi-gui-tool-guard/index.js');
        const hooks = new Map();
        const extension = installToolGuard({
          on: (type, handler) => hooks.set(type, handler),
          getAllTools: () => [{ name: 'read', sourceInfo: { source: 'builtin', path: 'builtin:read', scope: 'temporary', origin: 'top-level' } }],
        }, { url: spec.env.PI_GUI_TOOL_URL, token: spec.env.PI_GUI_TOOL_TOKEN, policyProof: spec.env.PI_GUI_TOOL_POLICY_PROOF });
        const ctx = { cwd: f.cwd, sessionManager: { getSessionId: () => f.owner.sessionId } };
        try {
          const result = await hooks.get('tool_call')({ toolName: 'read', toolCallId: 'restricted-read', input: { path: 'fixture.txt' } }, ctx);
          assert.equal(result, undefined, 'no approval UI is present in restricted Runtime');
          await hooks.get('tool_execution_end')({ toolCallId: 'restricted-read' });
        } finally { extension.dispose(); }
      } finally { await f.close(); }
    });

    let parentHookCalls = 0;
    const child = await fixture({ withParentStop: () => { parentHookCalls++; throw Error('must-not-run'); } });
    try {
      await child.start();
      await check('restricted adapter exposes exactly null managed process capability', () => assert.equal(child.adapter.managed, null));
      await check('restricted launch uses no extension/MCP plus captured tools and one guard extension only', () => {
        const launch = child.traceRows().find(row => row.kind === 'launch'); assert.ok(launch);
        const args = launch.args, tools = args.indexOf('--tools'), extensions = args.flatMap((arg, index) => arg === '--extension' ? [args[index + 1]] : []);
        assert.ok(args.includes('--no-extensions')); assert.ok(args.includes('--no-mcp'));
        assert.equal(tools >= 0 ? args[tools + 1] : null, 'read,ls,find,grep');
        assert.equal(extensions.length, 1); assert.match(extensions[0], /pi-gui-tool-guard[\\/]index\.js$/);
        // Worktree directory names can contain feature names. Assert on launch
        // options/assets rather than every component of an absolute fixture path.
        const names = args.map(arg => path.isAbsolute(arg) ? path.basename(arg) : arg);
        assert.ok(!names.some(arg => /browser|process|change|edit|html|plan|subagent/i.test(arg)));
      });
      await check('parent GUI, orchestration and model-selection environment is scrubbed from the child', () => {
        const env = child.traceRows().find(row => row.kind === 'launch').env;
        for (const key of ['PI_GUI_TOKEN','PI_GUI_SUBAGENT_URL','PI_GUI_SUBAGENT_TOKEN','PI_PROVIDER','PI_MODEL','PI_THINKING','PI_NO_SESSION']) assert.equal(env[key], undefined, key);
        assert.equal(typeof env.PI_GUI_TOOL_TOKEN, 'string'); assert.equal(typeof env.PI_GUI_TOOL_URL, 'string');
      });
      await check('prompt is rejected until configureTaskSelection has completed', async () => {
        await assert.rejects(() => child.adapter.send({ type: 'prompt', message: 'must-not-run' }), error => error.code === 'task_selection_unconfigured');
        assert.equal(child.traceRows().filter(row => row.kind === 'command' && row.command.type === 'prompt').length, 0);
      });
      await check('restricted adapters close provider-write and historical-edit bypasses', async () => {
        await assert.rejects(() => child.adapter.request({ type: 'set_model', provider: 'x', modelId: 'y' }), error => error.code === 'execution_profile_unavailable');
        await assert.rejects(() => child.adapter.send({ type: 'set_model', provider: 'x', modelId: 'y' }), error => error.code === 'execution_profile_unavailable');
        assert.throws(() => child.adapter.providerRead('set_model'), error => error.code === 'execution_profile_unavailable');
        assert.equal(child.adapter.messageEditCommand(), null); assert.equal(child.adapter.messageEditToken(), null);
        assert.deepEqual(await child.adapter.messageEditRequest({ type: 'prompt', message: 'bypass' }),
          { ok: false, code: 'execution_profile_unavailable' });
      });
      await check('actual TEMP package probe proves non-persist RPC contract and exact model/thinking readback', async () => {
        const result = await child.adapter.configureTaskSelection(SELECTION);
        assert.deepEqual(result, { ok: true, ...SELECTION });
        assert.deepEqual(child.traceRows().filter(row => row.kind === 'command').slice(-4).map(row => row.command.type),
          ['get_available_models','set_model','set_thinking_level','get_state']);
        const commands = child.traceRows().filter(row => row.kind === 'command').slice(-4).map(row => row.command);
        assert.deepEqual(commands[1], { type: 'set_model', provider: SELECTION.provider, modelId: SELECTION.modelId, id: commands[1].id });
        assert.deepEqual(commands[2], { type: 'set_thinking_level', level: SELECTION.thinkingLevel, id: commands[2].id });
        assert.ok(!Object.hasOwn(commands[1], 'persist') && !Object.hasOwn(commands[2], 'persist'));
        await child.adapter.send({ type: 'prompt', message: 'selected-task' });
        await until(() => child.traceRows().some(row => row.kind === 'command' && row.command.type === 'prompt'));
        assert.equal(child.traceRows().filter(row => row.kind === 'command' && row.command.type === 'prompt').length, 1);
      });
      await check('unavailable selection does not fallback and invalidates prior successful witness', async () => {
        await assert.rejects(() => child.adapter.configureTaskSelection({ provider: 'missing', modelId: 'missing', thinkingLevel: 'high' }),
          error => error.code === 'model_selection_unavailable');
        await assert.rejects(() => child.adapter.send({ type: 'prompt', message: 'old-selection-must-not-survive' }),
          error => error.code === 'task_selection_unconfigured');
        assert.equal(child.traceRows().filter(row => row.kind === 'command' && row.command.type === 'set_model').length, 1);
      });
      await check('reconfiguration rejects unknown fields and also clears the old witness', async () => {
        await assert.rejects(() => child.adapter.configureTaskSelection({ ...SELECTION, persist: true }), error => error.code === 'model_selection_invalid');
        await assert.rejects(() => child.adapter.send({ type: 'prompt', message: 'bad-config-must-not-run' }), error => error.code === 'task_selection_unconfigured');
      });
      await check('package source stamp drift stales model selection before prompt admission', async () => {
        await child.adapter.configureTaskSelection(SELECTION);
        const rpcFile = path.join(child.packageDir, 'dist', 'modes', 'rpc', 'rpc-mode.js');
        fs.appendFileSync(rpcFile, '\n// fixture source drift\n');
        const count = child.traceRows().filter(row => row.kind === 'command' && row.command.type === 'prompt').length;
        await assert.rejects(() => child.adapter.send({ type: 'prompt', message: 'source-drift-must-not-run' }), error => error.code === 'task_selection_unconfigured');
        assert.equal(child.traceRows().filter(row => row.kind === 'command' && row.command.type === 'prompt').length, count);
      });
      await check('Stop generation invalidates model witness; restricted child never receives parent Stop hook', async () => {
        await child.adapter.configureTaskSelection(SELECTION);
        const stopped = await child.adapter.abortAndWait({ type: 'abort' }); assert.equal(stopped.ok, true);
        const requestedStop = await child.adapter.request({ type: 'abort' }); assert.equal(requestedStop.ok, true);
        await assert.rejects(() => child.adapter.send({ type: 'prompt', message: 'after-stop-stale' }), error => error.code === 'task_selection_unconfigured');
        assert.equal(parentHookCalls, 0);
      });
    } finally { await child.close(); }

    await check('caller owner predicate is revalidated after model RPC awaits', async () => {
      let current = true;
      const f = await fixture({ env: { FIXTURE_DELAY_MODEL_LIST: '1' } });
      try {
        await f.start();
        const result = f.adapter.configureTaskSelection(SELECTION, { isCurrent: () => current });
        await until(() => f.traceRows().some(row => row.kind === 'command' && row.command.type === 'get_available_models'));
        current = false;
        await assert.rejects(() => result, error => error.code === 'stale_runtime');
        assert.equal(f.traceRows().filter(row => row.kind === 'command' && row.command.type === 'get_available_models').length, 1);
        assert.equal(f.traceRows().filter(row => row.kind === 'command' && row.command.type === 'set_model').length, 0);
      } finally { await f.close(); }
    });

    await check('a stale caller predicate also blocks prompts after successful model configuration', async () => {
      let current = true; const f = await fixture();
      try {
        await f.start(); await f.adapter.configureTaskSelection(SELECTION, { isCurrent: () => current });
        current = false;
        await assert.rejects(() => f.adapter.send({ type: 'prompt', message: 'stale-owner' }),
          error => error.code === 'task_selection_unconfigured');
        assert.equal(f.traceRows().filter(row => row.kind === 'command' && row.command.type === 'prompt').length, 0);
      } finally { await f.close(); }
    });

    await check('model RPC failure and exact readback mismatch fail closed without prompting', async () => {
      for (const env of [{ FIXTURE_MODEL_FAILURE: '1' }, { FIXTURE_READBACK: 'model' }, { FIXTURE_READBACK: 'thinking' }]) {
        const f = await fixture({ env });
        try {
          await f.start();
          await assert.rejects(() => f.adapter.configureTaskSelection(SELECTION), error => error.code === 'model_selection_unconfirmed');
          assert.equal(f.traceRows().filter(row => row.kind === 'command' && row.command.type === 'prompt').length, 0);
        } finally { await f.close(); }
      }
    });

    await check('Stop starting between awaited model RPCs stales configuration and never sends set_model', async () => {
      const f = await fixture({ env: { FIXTURE_DELAY_MODEL_LIST: '1' } });
      try {
        await f.start();
        const configuring = f.adapter.configureTaskSelection(SELECTION);
        await until(() => f.traceRows().some(row => row.kind === 'command' && row.command.type === 'get_available_models'));
        const stop = f.adapter.abortAndWait({ type: 'abort' });
        await assert.rejects(() => configuring, error => error.code === 'stale_runtime');
        assert.equal((await stop).ok, true);
        assert.equal(f.traceRows().filter(row => row.kind === 'command' && row.command.type === 'set_model').length, 0);
      } finally { await f.close(); }
    });

    await check('parent Stop wrapper unwraps the original RPC value for adapter.abortAndWait and send(abort)', async () => {
      const expected = { ok: true, evidence: 'abort-response', queue: 'cleared' }; let calls = 0;
      const f = await fixture({ restricted: false, withParentStop: async stopOriginal => {
        calls++;
        const value = await stopOriginal();
        return { parent: { status: 'fulfilled', value: expected }, children: [{ status: 'fulfilled', value: [] }], closure: { closed: true } };
      } });
      try {
        await f.start(); assert.deepEqual(await f.adapter.abortAndWait({ type: 'abort' }), expected);
        assert.deepEqual(await f.adapter.send({ type: 'abort' }), expected);
        assert.deepEqual(await f.adapter.request({ type: 'abort' }), expected); assert.equal(calls, 3);
      } finally { await f.close(); }
    });

    await check('parent Stop wrapper rethrows the exact reported parent rejection', async () => {
      const original = Error('fixture-parent-stop-error');
      const f = await fixture({ restricted: false, withParentStop: async stopOriginal => {
        await stopOriginal();
        return { parent: { status: 'rejected', reason: original }, children: [{ status: 'rejected', reason: Error('child-failure') }], closure: { closed: false } };
      } });
      try { await f.start(); await assert.rejects(() => f.adapter.abortAndWait({ type: 'abort' }), error => error === original); }
      finally { await f.close(); }
    });

    await check('restricted Runtime ignores an injected parent Stop hook', async () => {
      let calls = 0;
      const f = await fixture({ withParentStop: () => { calls++; throw Error('must-not-run'); } });
      try { await f.start(); assert.equal((await f.adapter.abortAndWait({ type: 'abort' })).ok, true); assert.equal(calls, 0); }
      finally { await f.close(); }
    });

    await check('restricted Runtime never launches or disposes a passed-in parent browser', async () => {
      const f = await fixture({ browser: { available() { assert.fail('parent browser must not be used'); },
        dispose() { assert.fail('child must not dispose parent browser'); } } });
      try { await f.start(); }
      finally { await f.close(); }
    });

    await check('Runtime disposal awaits optional subagent launch disposal', async () => {
      let release; const pending = new Promise(resolve => { release = resolve; }); let disposed = false;
      const f = await fixture({ restricted: false, subagentLaunch: {
        available: () => false, invalidate() {}, dispose: () => pending.then(() => { disposed = true; }),
      } });
      await f.start();
      let finished = false; const closing = f.adapter.dispose().then(() => { finished = true; });
      await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(finished, false);
      release(); await closing; assert.equal(disposed, true); assert.equal(f.adapter.cleanupConfirmed(), true);
      fs.rmSync(f.world, { recursive: true, force: true }); worlds.delete(f.world);
    });
  } finally {
    for (const world of worlds) { try { fs.rmSync(world, { recursive: true, force: true }); } catch {} }
  }
  console.log(`Native subagent runtime: ${checks}/${checks}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
