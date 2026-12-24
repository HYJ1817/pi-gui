/* Optional offline probe. Pass the directory of an already installed Pi SDK.
 * No package resolution, real user state, chat session, model or API key. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { testTemp } = require('./fixtures/test-temp.cjs');

(async () => {
  const pkg = path.resolve(process.argv[2]);
  const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
  assert.match(manifest.name, /^@(earendil-works|mariozechner)\/pi-coding-agent$/);
  const root = testTemp('pi-agent-history-sdk-');
  const cwd = path.join(root, 'fixture'), agentDir = path.join(root, 'agent');
  fs.mkdirSync(cwd); fs.mkdirSync(agentDir);
  const base = process.cwd();
  process.chdir(cwd);
  for (const key of Object.keys(process.env)) {
    if (/^(?:PI_|.*_API_KEY|.*_TOKEN|.*_CREDENTIALS)/i.test(key)) delete process.env[key];
  }
  Object.assign(process.env, { HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: '1', npm_config_offline: 'true' });
  const { createSessionToolBridge } = await import('../server/session-tool-bridge.js');
  const { createSessionToolScheduler } = await import('../server/session-tool-scheduler.js');
  const { createNativeToolPolicy, bindNativeToolPolicy } = await import('../server/subagents/tool-policy.js');
  const { DefaultResourceLoader, SettingsManager, SessionManager, ExtensionRunner } = await import(pathToFileURL(path.join(pkg, 'dist/index.js')).href);
  const manager = SessionManager.inMemory(cwd);
  const id = manager.appendMessage({ role: 'user', content: 'needle one', timestamp: Date.now() });
  manager.appendMessage({ role: 'user', content: 'off-branch', timestamp: Date.now() });
  manager.branch(id);
  manager.appendMessage({ role: 'user', content: 'needle two', timestamp: Date.now() });
  manager.appendCompaction('summary marker', id, 8200);
  let requests = 0;
  const bridge = createSessionToolBridge({ scheduler: createSessionToolScheduler(), launch: { packageDir: () => pkg },
    toolPolicy: createNativeToolPolicy({ role: 'parent' }), bindToolPolicy: (policy, launch) => ({ ...bindNativeToolPolicy(policy, launch), args: [] }),
    getCwd: () => cwd, readState: async () => ({ sessionId: manager.getSessionId() }),
    history: async request => { request.verify(); requests++; return { ok: true, authorized: 'session' }; } });
  try {
    const spec = await bridge.prepare();
    assert.equal(spec.args.at(-1), path.resolve(__dirname, '../extensions/pi-gui-history/index.js'));
    Object.assign(process.env, spec.env);
    const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: SettingsManager.inMemory({}),
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      disabledBuiltinExtensions: ['mcp'], additionalExtensionPaths: spec.args.filter(value => value !== '--extension') });
    await loader.reload({ resolveProjectTrust: async () => false });
    const loaded = loader.getExtensions();
    assert.equal(loaded.errors.length, 0);
    const extension = loaded.extensions.find(ext => ext.path === spec.args.at(-1));
    assert(extension);
    const tools = extension.tools;
    assert.deepEqual([...tools.keys()], ['gui_history_search', 'gui_history_read']);
    const tool = tools.get('gui_history_search');
    assert.equal(tool.sourceInfo.path, spec.args.at(-1));
    assert.equal(tool.sourceInfo.origin, 'top-level'); assert.equal(tool.sourceInfo.scope, 'temporary');
    assert.equal(tool.sourceInfo.source, 'cli');
    // Exercise the public runner and actual guard hooks, with no model runtime.
    const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, cwd, manager, {});
    const getAllTools = () => runner.getAllRegisteredTools().map(({ definition, sourceInfo }) => ({ ...definition, sourceInfo }));
    runner.bindCore({ getAllTools, getActiveTools: () => getAllTools().map(t => t.name) },
      { getSignal: () => undefined, getModel: () => undefined, isProjectTrusted: () => true });
    const errors = [];
    runner.onError(error => errors.push(error));
    await runner.emit({ type: 'session_start', reason: 'startup' });
    await bridge.assertReady();
    let sequence = 0;
    const run = async (toolName, input) => {
      const toolCallId = 'probe-' + ++sequence;
      const gate = await runner.emitToolCall({ type: 'tool_call', toolName, toolCallId, input });
      assert(!gate?.block);
      const result = await runner.getToolDefinition(toolName).execute(toolCallId, input, undefined, undefined,
        runner.createToolContext(toolCallId, undefined));
      await runner.emit({ type: 'tool_execution_end', toolName, toolCallId, result, isError: false });
      const data = JSON.parse(result.content[0].text.split('\n')[1]);
      assert.equal(data.ok, true, data.code); return data;
    };
    const result = await run('gui_history_search', { query: 'needle' });
    assert.deepEqual(result.hits.map(hit => hit.quote), ['needle two', 'needle one']);
    assert.equal((await run('gui_history_search', { query: 'off-branch' })).hits.length, 0);
    const summary = (await run('gui_history_search', { kind: 'summaries' })).hits[0];
    assert.equal(summary.firstKeptEntryId, id);
    assert.equal((await run('gui_history_read', { ref: summary.ref })).quote, 'summary marker');
    assert.equal(requests, 0);
    const sibling = await run('gui_history_search', { scope: 'session', query: 'off-branch' });
    assert.equal((await run('gui_history_read', { ref: sibling.hits[0].ref })).quote, 'off-branch');
    assert.equal(requests, 2);
    await runner.emit({ type: 'session_shutdown', reason: 'quit' });
    assert.deepEqual(errors, []);
    console.log('PASS Pi ' + manifest.version + ' public SDK load, source identity, guard, live branch, compaction, session and read (offline)');
  } finally { await bridge.dispose(); process.chdir(base); }
})().catch(error => { console.error(error); process.exitCode = 1; });
