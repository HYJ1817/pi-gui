/* Optional normal-sandbox Electron regression. TEMP fake Pi, production main,
 * backend and renderer; this is not external-model or actual-user evidence. */
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process'), { createHash, randomUUID } = require('node:crypto');
const ROOT = path.resolve(__dirname, '..'), FIXTURE = path.join(__dirname, 'fixtures/empty-session-desktop.cjs');
const { createTracker, waitForExit, stopObserved } = require('./fixtures/native-subagent-live-process.cjs');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const inside = (root, file) => { const relative = path.relative(root, file); return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative); };
function environment(world) {
  const env = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)']) if (process.env[key]) env[key] = process.env[key];
  return { ...env, HOME: path.join(world, 'home'), USERPROFILE: path.join(world, 'home'), APPDATA: path.join(world, 'appdata'), LOCALAPPDATA: path.join(world, 'localappdata'),
    TEMP: path.join(world, 'tmp'), TMP: path.join(world, 'tmp'), TMPDIR: path.join(world, 'tmp'), PI_GUI_DATA: path.join(world, 'data'), PI_GUI_RUNTIME_DIR: path.join(world, 'runtime'),
    PI_CODING_AGENT_DIR: path.join(world, 'agent'), PI_GUI_LOG_DIR: path.join(world, 'logs'), PI_GUI_OPEN: '0', PI_OFFLINE: '1', PI_GUI_OFFLINE: '1', PI_TELEMETRY: '0',
    PI_PROVIDER: 'fixture', PI_MODEL: 'empty-session-fixture', PI_THINKING: 'off', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(world, 'no-global'), GIT_TERMINAL_PROMPT: '0',
    Z4_NETWORK_ROLE: 'backend', Z4_NETWORK_TRACE: path.join(world, 'tmp/network/trace.jsonl'), NODE_OPTIONS: '--require="' + path.join(ROOT, 'tests/fixtures/z4-offline-network.cjs').replaceAll('\\', '/') + '"' };
}
function syntax() {
  for (const file of [__filename, FIXTURE]) new (require('node:vm').Script)(fs.readFileSync(file, 'utf8'), { filename: path.basename(file) });
  console.log('Empty-session driver syntax: 2/2');
}
if (process.argv.includes('--check-driver')) { syntax(); process.exit(0); }
if (process.argv.includes('--check-safety')) {
  const assert = require('node:assert/strict'), world = path.join(os.tmpdir(), 'pi-empty-session-safety'), env = environment(world);
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'PI_GUI_DATA', 'PI_GUI_RUNTIME_DIR', 'PI_CODING_AGENT_DIR', 'PI_GUI_LOG_DIR']) assert.ok(inside(world, env[key]), key);
  assert.equal(env.PI_GUI_TOKEN, undefined); assert.equal(env.OPENAI_API_KEY, undefined); assert.ok(env.NODE_OPTIONS.includes('z4-offline-network.cjs')); assert.ok(!inside(world, ROOT));
  syntax(); console.log('Empty-session driver safety: 15/15'); process.exit(0);
}
function fakePackage(world, env) {
  const pkg = path.join(world, 'node_modules/@earendil-works/pi-coding-agent');
  for (const directory of ['dist/core/extensions', 'dist/cli']) fs.mkdirSync(path.join(pkg, directory), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.7.0', bin: { pi: 'cli.cjs' } }));
  fs.copyFileSync(FIXTURE, path.join(pkg, 'cli.cjs'));
  fs.writeFileSync(path.join(pkg, 'dist/core/extensions/types.d.ts'), ['type ExtensionHandler<T,U = void> = (event:T) => Promise<U>;', 'interface ToolCallEventResult { block?: boolean }', 'getAllTools(): ToolInfo[];', 'registerTool<T>(tool: T): void;',
    ...['session_start', 'tool_call', 'tool_result', 'tool_execution_end', 'agent_settled'].map(name => `on(event: "${name}", handler: ExtensionHandler<${name === 'tool_call' ? 'ToolCallEvent, ToolCallEventResult' : 'unknown'}>): void;`)].join('\n'));
  fs.writeFileSync(path.join(pkg, 'dist/core/session-manager.d.ts'), 'getSessionId(): string;');
  fs.writeFileSync(path.join(pkg, 'dist/cli/args.js'), 'if (arg === "--extension") {}');
  env.PI_BIN = path.join(world, 'pi.cmd'); fs.writeFileSync(env.PI_BIN, `@echo off\r\n"${process.execPath}" "${path.join(pkg, 'cli.cjs')}" %*\r\n`);
}
function nativeMenuPackage(world, env) {
  // A synthetic npm installation serves only the two public discovery
  // commands. Any attempt to send a prompt fails and remains in the evidence.
  const prefix = path.join(world, 'cli'), pkg = path.join(prefix, 'node_modules/@anthropic-ai/claude-code');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: '@anthropic-ai/claude-code', version: '3.0.0', bin: { claude: 'cli.cjs' },
  }));
  fs.writeFileSync(path.join(pkg, 'cli.cjs'), `'use strict';
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2), command = args.join(' ') === '--version' ? 'version' :
  args.join(' ') === 'auth status --json' ? 'auth' : 'unexpected';
fs.appendFileSync(path.join(${JSON.stringify(world)}, 'claude-discovery.jsonl'), JSON.stringify({ command }) + '\\n');
if (command === 'version') console.log('3.0.0 (Claude Code)');
else if (command === 'auth') console.log(JSON.stringify({ loggedIn: true, authMethod: 'api_key',
  apiProvider: 'firstParty', email: 'private-fixture@example.invalid', apiKey: 'PRIVATE_CLAUDE_FIXTURE_TOKEN' }));
else process.exitCode = 91;
`);
  const config = path.join(world, 'home/.claude');
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({
    modelPicker: { options: Array.from({ length: 22 }, (_, index) => ({
      model: index === 0 ? 'auto/deepseek-v4.1-flash[1m]' : index === 1 ? 'fixture/claude-sonnet' : 'fixture/route-' + (index + 1),
      label: index === 0 ? 'DeepSeek V4.1 Flash · routing group' : index === 1 ? 'Claude Sonnet · 自定义' : '网关模型 · Gateway ' + (index + 1),
      description: 'PRIVATE_CLAUDE_FIXTURE_TOKEN',
    })) },
    model: 'fixture/claude-sonnet', env: { ANTHROPIC_BASE_URL: 'https://claude-fixture.invalid',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'fixture/claude-sonnet', ANTHROPIC_DEFAULT_SONNET_MODEL: 'fixture/claude-sonnet',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'fixture/claude-sonnet', ANTHROPIC_API_KEY: 'PRIVATE_CLAUDE_FIXTURE_TOKEN' },
  }));
  env.PI_GUI_CLAUDE_PREFIX = prefix;
}
function seedHistory(world, project) {
  const sessionId = randomUUID(), stamp = '2026-01-01T00:00:00.000Z', user = randomUUID(), assistant = randomUUID();
  const directory = path.join(world, 'agent/sessions', '--' + project.replace(/[\\/:]/g, '-') + '--'); fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, '2026-01-01T00-00-00-000Z_' + sessionId + '.jsonl');
  fs.writeFileSync(file, [
    { type: 'session', version: 3, id: sessionId, cwd: project, timestamp: stamp },
    { type: 'message', id: user, parentId: null, timestamp: stamp, message: { role: 'user', content: [{ type: 'text', text: 'Synthetic preserved prior conversation' }], timestamp: 1 } },
    { type: 'message', id: assistant, parentId: user, timestamp: stamp, message: { role: 'assistant', content: [{ type: 'text', text: 'EMPTY_SESSION_SEEDED_HISTORY' }], timestamp: 2, api: 'openai-completions', provider: 'fixture', model: 'empty-session-fixture', stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
    { type: 'session_info', id: randomUUID(), parentId: assistant, timestamp: stamp, name: '原有历史 Preserved history' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  return { sessionId, file, digest: sha(file) };
}
async function main() {
  if (process.platform !== 'win32') throw Error('windows_required'); if (process.argv.includes('--no-sandbox')) throw Error('normal_sandbox_required');
  const packaged = process.argv.includes('--packaged'), world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-empty-session-')), out = path.join(world, 'evidence');
  for (const dir of ['home', 'appdata', 'localappdata', 'tmp/network', 'agent', 'data', 'runtime', 'logs', 'profile', 'evidence', 'project']) fs.mkdirSync(path.join(world, dir), { recursive: true });
  const project = path.join(world, 'project'), env = environment(world), report = { version: 1, world, startedAt: new Date().toISOString(), layer: packaged ? 'production packaged Electron with isolated fake Pi' : 'production source Electron with isolated fake Pi', externalModel: false, actualUserProfile: false, phases: [], completed: false };
  const save = () => fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(report, null, 2)); console.log('Empty-session evidence: ' + out); save();
  Object.assign(env, { EMPTY_SESSION_WORLD: world, EMPTY_SESSION_ROOT: ROOT, EMPTY_SESSION_PROJECT: project, EMPTY_SESSION_APP_MAIN: path.join(ROOT, 'electron/main.cjs'), PI_CWD: project }); fakePackage(world, env);
  if (process.argv.includes('--workbench')) {
    // Pin the package's actual Node entry. The legacy two-line .cmd shim
    // is not a verified npm shim and cannot qualify the tool coordinator.
    env.PI_BIN = path.join(world, 'node_modules/@earendil-works/pi-coding-agent/cli.cjs');
    env.EMPTY_SESSION_WORKBENCH = '1';
    env.PI_GUI_CHAT_AGENTS = '0';
    if (process.argv.includes('--native-menu')) {
      nativeMenuPackage(world, env);
      env.PI_GUI_CHAT_AGENTS = '1';
      env.EMPTY_SESSION_NATIVE_MENU = '1';
    }
  }
  const seed = seedHistory(world, project); fs.writeFileSync(path.join(world, 'seed.json'), JSON.stringify(seed));
  fs.writeFileSync(path.join(world, 'data/projects.json'), JSON.stringify({ active: project, items: [{ path: project, name: '空会话验收 Empty session' }] }));
  fs.writeFileSync(path.join(world, 'data/session-title-settings.json'), JSON.stringify({ version: 1, autoEnabled: false, revision: 1, enabledAt: new Date().toISOString() }));
  const installed = require('electron'), dist = process.env.EMPTY_SESSION_ELECTRON_DIST || (packaged ? path.join(ROOT, 'dist-app/Pi GUI-win32-x64') : path.dirname(installed)), copy = path.join(world, 'electron'); fs.cpSync(dist, copy, { recursive: true });
  let exe, args;
  if (packaged) {
    exe = path.join(copy, 'Pi GUI.exe'); args = []; const appDir = path.join(copy, 'resources/app'), manifest = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')); env.EMPTY_SESSION_APP_MAIN = path.join(appDir, manifest.main);
    const names = ['public/app.js', 'public/runtime-store.js', 'public/subagent-tasks.js', 'public/session-selection.js'];
    if (env.EMPTY_SESSION_WORKBENCH) names.push(...['chat-agents.js', 'agent-platform.js', 'agent-selector.js',
      'agent-model-list.js', 'agent-model-menu.js', 'agent-providers.js', 'agent-provider-discovery.js', 'agent-provider-updates.js',
      'agent-visibility.js', 'provider-management/brand-icon.js',
      'primary-agent-chat.js', 'ui3-model.css', 'ui/icons.js', 'ui/popover.js',
      'agent-handoff.js', 'agent-project-settings.js', 'runtime-models.js', 'ui3-model-picker.js', 'runtime-picker.js', 'runtime-conversation.js',
      'composer.js', 'ui3-composer.css', 'index.html',
      'agent-project-pi.js', 'agent-conversations.js', 'agent-conversations.css', 'agent-teams.js',
      'agent-profiles.js', 'agent-platform.css', 'agent-team-workflow.js', 'agent-teams-review.js',
      'agent-teams-view.js', 'ui/agent-mentions.js', 'ui/inline-command-menu.js',
      'agent-task-receipt.js', 'agent-delegations.js'].map(name => 'public/' + name));
    report.package = { mainMatches: sha(env.EMPTY_SESSION_APP_MAIN) === sha(path.join(ROOT, 'electron/main.cjs')), rendererMatches: names.every(name => sha(path.join(appDir, name)) === sha(path.join(ROOT, name))), backendSha256: sha(path.join(appDir, 'server.cjs')), executableSha256: sha(exe) };
    if (!report.package.mainMatches || !report.package.rendererMatches) throw Error('package_not_rebuilt');
    manifest.main = 'empty-session-observer.cjs'; fs.writeFileSync(path.join(appDir, manifest.main), `require(${JSON.stringify(FIXTURE)});\n`, { flag: 'wx' }); fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(manifest));
  } else { exe = path.join(copy, path.basename(installed)); args = [FIXTURE]; if (sha(exe) !== sha(installed)) throw Error('electron_identity_mismatch'); }
  report.source = Object.fromEntries(['server/runtime-registry.js', 'public/runtime-store.js', 'public/subagent-tasks.js', 'public/runtime-conversation.js'].map(name => [name, sha(path.join(ROOT, name))]));
  const reserve = require('node:net').createServer(); await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve)); env.PORT = String(reserve.address().port); await new Promise(resolve => reserve.close(resolve));
  let child, tracker;
  try {
    for (const phase of ['prepare', 'restart']) {
      child = spawn(exe, [...args, '--user-data-dir=' + path.join(world, 'profile'), '--disable-background-networking'], { cwd: world, env: { ...env, EMPTY_SESSION_PHASE: phase }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      let exit, spawnError; child.once('error', error => { spawnError = error.code; }); child.once('exit', (code, signal) => { exit = { code, signal }; }); child.stdout.on('data', chunk => process.stdout.write(chunk)); child.stderr.on('data', chunk => process.stderr.write(chunk));
      tracker = createTracker({ pid: child.pid, marker: world });
      try { tracker.capture(); } catch { report.initialIdentityObservation = 'unavailable'; }
      const deadline = Date.now() + 180000; let captured = false;
      while (!exit && !spawnError && Date.now() < deadline) { if (!captured && fs.existsSync(path.join(world, phase + '-cleanup-ready'))) { tracker.capture(); fs.writeFileSync(path.join(world, phase + '-observed'), 'yes'); captured = true; } await sleep(100); }
      if (!exit) throw Error(spawnError || 'desktop_deadline');
      const file = path.join(out, phase + '.json'), result = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : { completed: false, failed: 1, failure: 'before_report' }; result.exit = exit; result.processCleanup = tracker.observed.length ? await waitForExit(tracker.observed) : { confirmed: false, unobserved: true };
      fs.writeFileSync(file, JSON.stringify(result, null, 2)); report.phases.push(result); save(); if (exit.code !== 0 || !result.completed || !result.processCleanup.confirmed) throw Error('desktop_phase_failed');
    }
    if (sha(seed.file) !== seed.digest) throw Error('prior_history_changed');
    report.sourceUnchanged = Object.entries(report.source).every(([name, digest]) => sha(path.join(ROOT, name)) === digest);
    if (!report.sourceUnchanged) throw Error('source_changed_during_acceptance');
    report.priorHistoryUnchanged = true; report.completed = true;
  } catch (error) { report.failure = { code: error.safeCode || error.message, name: error.name }; process.exitCode = 1; }
  finally { if (child && child.exitCode === null && tracker?.observed.length) report.fallbackCleanup = await stopObserved(tracker.observed); report.endedAt = new Date().toISOString(); report.passed = report.phases.reduce((n, phase) => n + (phase.checks || []).filter(row => row.pass).length, 0); report.failed = report.phases.reduce((n, phase) => n + (phase.failed || 0), 0) + (report.failure ? 1 : 0); save(); console.log(`Empty-session Electron: ${report.passed} passed; ${report.failed} failed; evidence=${out}`); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
