'use strict';
// Explicit installed-CLI qualification: native tools execute only in TEMP,
// every provider response comes from this process's synthetic localhost API.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { testTemp } = require('./fixtures/test-temp.cjs');
const { resolveEntry } = require('../server/agents/cli.js');
const { createExternalProfile } = require('../server/agents/external-profile.js');
const { createAdapterInteractive } = require('../server/agents/interactive-adapter.js');
const { hash } = require('../server/agents/pi-interactive-scope.js');
const { createPiSupervisor } = require('../server/pi-supervisor.js');
const { launchOwnedProcess } = require('../server/process-runner.js');

const models = { claude: 'claude-sonnet-4-6', gemini: 'gemini-2.5-flash', opencode: 'anthropic/claude-sonnet-4-6' };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function installation(agent) {
  if (agent === 'claude') {
    const command = process.env.PI_GUI_CLAUDE_EXE ?? path.join(process.env.USERPROFILE, '.local', 'bin', 'claude.exe');
    return { command: fs.realpathSync.native(command), args: [], identity: command, version: null };
  }
  const pkgName = agent === 'gemini' ? '@google/gemini-cli' : 'opencode-ai';
  const found = resolveEntry({ pkgName, binName: agent, env: { ...process.env,
    ...(agent === 'opencode' ? { PREFIX: process.env.PI_GUI_OPENCODE_PREFIX ?? 'C:\\OpenCode' } : {}) } });
  assert(found.ok, 'installed ' + agent + ' public entry required');
  return { command: found.cmd, args: found.baseArgs, version: found.version, identity: found.entryPath };
}
function nativeCalls(agent, names, source, target) {
  const command = 'node -e "console.log(12345)"';
  const shape = agent === 'claude' ? [
    ['Read', { file_path: source }], ['Write', { file_path: target, content: 'native fixture change\n' }],
    ['Bash', { command, description: 'Run local synthetic command' }],
  ] : agent === 'gemini' ? [
    ['read_file', { file_path: source }], ['write_file', { file_path: target, content: 'native fixture change\n' }],
    ['run_shell_command', { command, description: 'Run local synthetic command' }],
  ] : [
    ['read', { filePath: source }], ['write', { filePath: target, content: 'native fixture change\n' }],
    ['bash', { command, description: 'Run local synthetic command' }],
  ];
  return shape.map(([name, input], index) => {
    assert(names.includes(name), agent + ' exposes native ' + name);
    return { id: 'tool_native_' + index, name, input };
  });
}
async function anthropic(res, model, calls, answer) {
  const start = { type: 'message_start', message: { id: 'msg_native_fixture', role: 'assistant', type: 'message',
    content: [], model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 20, output_tokens: 0 } } };
  const frames = [start];
  if (calls) calls.forEach((call, index) => {
    frames.push({ type: 'content_block_start', index,
      content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } },
    { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } },
    { type: 'content_block_stop', index });
  });
  else frames.push({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
    { type: 'content_block_stop', index: 0 });
  frames.push({ type: 'message_delta', delta: { stop_reason: calls ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 20 } }, { type: 'message_stop' });
  for (const frame of frames) {
    await delay(25);
    res.write('event: ' + frame.type + '\ndata: ' + JSON.stringify(frame) + '\n\n');
  }
  res.end();
}
async function qualify(agent) {
  const temp = testTemp('pi-native-live-' + agent + '-');
  const cwd = path.join(temp, 'project'), home = path.join(temp, 'home');
  fs.mkdirSync(cwd);
  fs.mkdirSync(home);
  const source = path.join(cwd, 'native-source.txt'), target = path.join(cwd, 'native-change.txt');
  fs.writeFileSync(source, 'native-source-proof\n');
  const entry = installation(agent), model = models[agent];
  let requests = 0, failure, lastDriver, resumeSeen = false, toolResults = false;
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url.split('?')[0], agent === 'gemini'
        ? '/v1beta/models/' + model + ':streamGenerateContent' : '/v1/messages');
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        assert(Buffer.byteLength(raw) <= 4 * 1024 * 1024);
      }
      const body = JSON.parse(raw);
      requests++;
      assert(requests <= 3, 'no unexpected provider request or retry');
      const names = agent === 'gemini' ? (body.tools ?? []).flatMap(tool =>
        (tool.functionDeclarations ?? []).map(fn => fn.name)) : (body.tools ?? []).map(tool => tool.name);
      const calls = requests === 1 ? nativeCalls(agent, names, source, target) : undefined;
      if (requests > 1) {
        assert(raw.includes('native-source-proof'), 'native read result reaches the next model step');
        assert(raw.includes('12345'), 'native command result reaches the next model step');
        toolResults = true;
      }
      if (requests === 3) {
        assert(raw.includes('Native tools completed'), 'native resume retains prior assistant text');
        resumeSeen = true;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const answer = requests === 3 ? 'Native resume completed' : 'Native tools completed';
      if (agent === 'gemini') {
        const parts = calls ? calls.map(call => ({ functionCall: { name: call.name, args: call.input } })) : [{ text: answer }];
        res.end('data: ' + JSON.stringify({ candidates: [{ content: { role: 'model', parts }, index: 0, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 20, totalTokenCount: 40 }, modelVersion: model }) + '\n\n');
      } else await anthropic(res, models.claude, calls, answer);
    } catch (error) {
      failure = error;
      res.destroy();
      void lastDriver?.interrupt().catch(() => {});
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const env = { PATH: process.env.PATH ?? process.env.Path, SystemRoot: process.env.SystemRoot,
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home,
    XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home, XDG_DATA_HOME: home,
    NO_PROXY: '127.0.0.1,localhost', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_COLOR: '1', NODE_DISABLE_COMPILE_CACHE: '1' };
  if (agent === 'claude') Object.assign(env, { ANTHROPIC_API_KEY: 'offline-native-fixture',
    ANTHROPIC_BASE_URL: base, CLAUDE_CONFIG_DIR: home, DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  if (agent === 'gemini') {
    Object.assign(env, { GEMINI_API_KEY: 'offline-native-fixture', GOOGLE_GEMINI_BASE_URL: base,
      GEMINI_CLI_HOME: home, GEMINI_CLI_NO_RELAUNCH: '1',
      GEMINI_CLI_SYSTEM_SETTINGS_PATH: path.join(home, 'system.json'),
      GEMINI_CLI_SYSTEM_DEFAULTS_PATH: path.join(home, 'defaults.json') });
    fs.mkdirSync(path.join(home, '.gemini'));
    fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({
      general: { enableAutoUpdate: false, enableAutoUpdateNotification: false },
      security: { auth: { selectedType: 'gemini-api-key' } },
      telemetry: { enabled: false }, privacy: { usageStatisticsEnabled: false } }));
  }
  if (agent === 'opencode') Object.assign(env, { ANTHROPIC_API_KEY: 'offline-native-fixture',
    OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ autoupdate: false, share: 'disabled', model,
      provider: { anthropic: { options: { baseURL: base + '/v1' } } } }) });
  let currentProfile;
  const timeout = setTimeout(() => {
    failure ??= Error('native fixture exceeded 60 seconds');
    void lastDriver?.interrupt().catch(() => {});
  }, 60000);
  try {
    const turn = async (text, nativeThreadId) => {
      currentProfile = createExternalProfile({ temp, cwd, fullAccess: true, env, agent, model, entry, digest: hash(text),
        permitted: () => true, createStorePermissions: () => ({ check: () => true }) });
      lastDriver = createAdapterInteractive(agent, { cwd: currentProfile.cwd, instanceId: agent + '-' + requests,
        profile: currentProfile.claim({ authorize: () => true, resumeThreadId: nativeThreadId }) },
      { supervisorFactory: createPiSupervisor, launchOwnedProcess,
        prepare(owner) {
          const spec = require('../server/agents/external-profile.js').cliLaunch(owner);
          if (agent === 'opencode') spec.args.push('--title', 'Native synthetic tools');
          return spec;
        } });
      await lastDriver.start({ model, ...(nativeThreadId && { threadId: nativeThreadId }) });
      const result = await lastDriver.turn({ text });
      if (failure) throw failure;
      assert.equal(result.status, 'completed');
      assert.equal((await lastDriver.close()).cleanup, 'confirmed');
      assert.equal(currentProfile.dispose().workspacePreserved, true);
      currentProfile = null;
      return result;
    };
    const first = await turn('Read native-source.txt, write native-change.txt and run the synthetic command.');
    assert.equal(first.text, 'Native tools completed');
    // Gemini preserves the native Windows text-file line ending.
    assert.equal(fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n'), 'native fixture change\n');
    assert(toolResults);
    const second = await turn('Continue this native session.', first.nativeThreadId);
    assert.equal(second.text, 'Native resume completed');
    assert.equal(second.nativeThreadId, first.nativeThreadId);
    assert(resumeSeen);
    assert.equal(requests, 3);
    console.log(agent + ': native read/write/command, tool loop, native resume and guardian cleanup confirmed; 3 synthetic requests');
  } finally {
    clearTimeout(timeout);
    await lastDriver?.close();
    currentProfile?.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
async function main() {
  assert(process.argv.includes('--installed-cli'), 'run explicitly with --installed-cli');
  const chosen = process.argv.find(arg => arg.startsWith('--agent='))?.slice('--agent='.length);
  for (const agent of chosen ? [chosen] : Object.keys(models)) {
    assert(Object.hasOwn(models, agent));
    await qualify(agent);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
