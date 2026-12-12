'use strict';
// Opt-in complete desktop measurement. Production main starts its own backend
// and renderer. All writable state and the public-protocol fake Pi are in TEMP.
// --prepare --root <checkout-or-packaged-app> [--source <source root>] [--source-ref <SHA>] [--copy-electron]
// Packaged input uses --harness-root <checkout> for existing fixture utilities.
// --run <TEMP world> [--samples 30]
// --record <TEMP world>  (one additional run, excluded from timing aggregates)
// --check-driver         (syntax/contract inspection only; no app or build)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { createRequire, syncBuiltinESMExports } = require('node:module');
const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const index = process.argv.indexOf(name); return index < 0 ? fallback : process.argv[index + 1]; };
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const round = value => Math.round(value * 1000) / 1000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const OWNER_KEYS = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
const MODEL = { provider: 'p5-fixture', id: 'offline', name: 'P5 Offline', reasoning: true, input: ['text'], contextWindow: 128000, maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const SECOND_MODEL = { ...MODEL, provider: 'p5-fixture-secondary', id: 'offline-secondary', name: 'P5 Offline Secondary' };
const MODELS = [MODEL, SECOND_MODEL];
const PROFILE_MARKER = 'p5-desktop-retained-profile';
const OPERATIONS = ['app-cold-launch-through-list-ready', 'app-cold-launch-through-input-actionable',
  'short-history-click-through-first-paint', 'search-input-through-results-actionable', 'search-repeat-input-through-results-actionable',
  'search-hit-click-through-exact-message-visible', 'new-draft-through-provider-model-catalog-ready', 'runtime-first-send-through-owner-model-ready',
  'model-switch-to-secondary-through-native-readback', 'model-switch-back-through-native-readback',
  'project-A-to-B-through-actionable', 'project-B-to-A-through-actionable', 'history-click-through-first-paint', 'long-history-real-wheel-scroll',
  'background-runtime-0-through-model-ready', 'background-runtime-1-through-model-ready',
  'history-first-paint-during-two-background-responses', 'history-scroll-during-two-background-responses',
  'search-input-through-results-during-two-background-responses',
  'app-hot-restart-through-list-ready', 'app-hot-restart-through-input-actionable', 'app-hot-restart-through-owner-model-ready'];
const WINDOWS_PI_SHIM = '@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%P5_DESKTOP_NODE%" "%~dp0cli.cjs" %*\r\n';
function checkedWorld(value, tempValue = os.tmpdir()) {
  const world = fs.realpathSync(value), temp = fs.realpathSync(tempValue);
  const relative = path.relative(temp, world);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative) && path.basename(world).startsWith('pi-gui-p5-desktop-'));
  assert.equal(fs.lstatSync(world).isSymbolicLink(), false);
  return world;
}
function inside(parent, value) {
  const relative = path.relative(fs.realpathSync(parent), fs.realpathSync(value));
  assert.ok(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative), 'fixture path must stay within its world');
  assert.equal(fs.lstatSync(value).isSymbolicLink(), false);
  return fs.realpathSync(value);
}
function fixtureEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|ProgramFiles(?:\(x86\))?|ProgramData|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|ELECTRON_OVERRIDE_DIST_PATH)$/i.test(key)));
}
function tree(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    assert.equal(entry.isSymbolicLink(), false, 'production snapshot must contain plain files');
    const name = prefix + entry.name, file = path.join(directory, entry.name);
    return entry.isDirectory() ? tree(file, name + '/') : [{ name, bytes: fs.statSync(file).size, sha256: sha(fs.readFileSync(file)) }];
  }).sort((a, b) => a.name.localeCompare(b.name));
}
const treeDigest = entries => sha(entries.map(entry => entry.name + '\t' + entry.sha256 + '\n').join(''));
function historyFingerprint(bytes, project) {
  const boundary = bytes.indexOf(10); assert.ok(boundary > 0);
  const header = JSON.parse(bytes.subarray(0, boundary)); assert.equal(header.type, 'session'); assert.equal(header.cwd, project);
  // Only the known TEMP project field in the session header is normalized.
  // Every message/body byte after the first newline remains exactly intact.
  const body = bytes.subarray(boundary + 1); header.cwd = '<P5_TEMP_PROJECT>';
  const logical = Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), body]);
  return { physicalSha256: sha(bytes), physicalBytes: bytes.length, logicalSha256: sha(logical), logicalBytes: logical.length, bodySha256: sha(body), bodyBytes: body.length };
}
function searchFixtureContract(rows, messageId) {
  const header = rows[0];
  assert.equal(header.type, 'session'); assert.equal(header.version, 3, 'desktop fixture is native v3; no v2 coverage is claimed');
  const byId = new Map(), branch = [];
  for (const row of rows.slice(1)) {
    assert.equal(row.type, 'message'); assert.ok(row.message && ['user', 'assistant'].includes(row.message.role));
    assert.ok(Array.isArray(row.message.content) && row.message.content.every(part => part.type === 'text' && typeof part.text === 'string'));
    assert.ok(typeof row.id === 'string' && !byId.has(row.id));
    assert.ok(row.parentId === null || byId.has(row.parentId)); byId.set(row.id, row);
  }
  for (let row = rows.at(-1); row && row !== header; row = byId.get(row.parentId)) branch.unshift(row);
  let userIndex = -1;
  const messages = branch.map((row, index) => {
    if (row.message.role === 'user') userIndex++;
    return { type: row.message.role, index, userIndex: Math.max(0, userIndex), messageId: row.id,
      text: row.message.content.map(part => part.text).join('\n') };
  });
  const target = messages.find(message => message.messageId === messageId); assert.equal(target?.type, 'user');
  const query = target.text.split('\n')[0], title = messages.find(message => message.type === 'user').text.replace(/\s+/g, ' ').slice(0, 80);
  assert.ok(query.length >= 2 && query.length <= 64);
  const matches = title.toLowerCase().includes(query.toLowerCase()) ? [{ type: 'title', index: 0, userIndex: 0, messageId: null, snippet: title }] : [];
  for (const message of messages) {
    const offset = message.text.toLowerCase().indexOf(query.toLowerCase()); if (offset < 0) continue;
    const snippet = message.text.slice(Math.max(0, offset - 60), offset + query.length + 60).replace(/\s+/g, ' ').trim();
    const { text: _text, ...identity } = message; matches.push({ ...identity, snippet });
  }
  assert.ok(matches.length > 0 && matches.length <= 5);
  return { version: header.version, sessionId: header.id, query, title, messageCount: messages.length, matches,
    messageId: target.messageId, userIndex: target.userIndex, text: target.text };
}
function assertSearchResponse(response, expected) {
  assert.equal(response.status, 200); const data = response.data;
  assert.equal(data?.ok, true); assert.equal(data.query, expected.query); assert.equal(data.scope, 'active'); assert.equal(data.hasProject, true);
  assert.equal(data.results?.length, 1, 'exactly one native fixture history must match');
  const result = data.results[0];
  assert.ok(typeof result.id === 'string' && result.id);
  assert.equal(result.sessionId, expected.sessionId); assert.equal(result.title, expected.title); assert.equal(result.archived, false);
  assert.equal(result.messageCount, expected.messageCount); assert.equal(result.matchCount, expected.matches.length);
  assert.deepEqual(result.matches.map(({ type, index, userIndex, messageId, snippet }) => ({ type, index, userIndex, messageId, snippet })), expected.matches);
  return result;
}
function fixtureSdk(models) {
  return `const models=${JSON.stringify(models)},model=models[0];
export class ModelRuntime {
 static async create(options){if(options.allowModelNetwork!==false||options.refreshOnCreate!==false)throw Error('offline_policy_required');return new ModelRuntime();}
 getProviders(){return models.map(model=>({id:model.provider,name:'Offline fixture',auth:{}}));}
 async listCredentials(){return [];}
 async checkAuth(){return null;}
 async login(){throw Error('fixture_login_forbidden');}
 async logout(){throw Error('fixture_logout_forbidden');}
 async getAvailable(){return models;}
 getAvailableSnapshot(){return models;} getModels(){return models;}
}
export const SettingsManager={fromStorage(storage){let settings={};storage.withLock('global',raw=>{settings=JSON.parse(raw||'{}');});return{getEnabledModels:()=>[],getDefaultProvider:()=>settings.defaultProvider,getDefaultModel:()=>settings.defaultModel};}};
export const SessionManager={inMemory:()=>({})};
export const createExtensionRuntime=()=>({});
export const resolveCliModel=({cliProvider,cliModel,cliThinking})=>{const model=models.find(model=>model.provider===cliProvider&&model.id===cliModel);return model?{model,thinkingLevel:cliThinking||'medium'}:{error:'fixture_model_unavailable'};};
export async function createAgentSession(){return {session:{model,thinkingLevel:'medium',setModel(value){this.model=value;},setThinkingLevel(value){this.thinkingLevel=value;},dispose(){}}};}
`;
}
// Pi 1.6 response envelopes and v3 message entries follow the existing
// html-artifact-fake-pi fixture. The fake never resolves an installed Pi or SDK.
async function fakePi() {
  const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline');
  const { randomUUID } = require('node:crypto'), { pathToFileURL } = require('node:url');
  process.env.Z4_NETWORK_ROLE = 'pi'; require(process.env.P5_DESKTOP_OFFLINE_GUARD); require('node:module').syncBuiltinESMExports();
  if (process.argv.includes('--version')) { console.log('1.6.0'); return; }
  if (!process.argv.includes('--mode')) return;
  const models = JSON.parse(process.env.P5_DESKTOP_MODELS), model = models[0], cwd = process.cwd();
  const arg = name => { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; };
  const resumed = arg('--session'), native = resumed ? JSON.parse(fs.readFileSync(resumed, 'utf8').split('\n')[0]).id : randomUUID();
  const directory = arg('--session-dir') || path.join(process.env.PI_CODING_AGENT_DIR, 'sessions', '--' + cwd.replace(/[\\/:]/g, '-') + '--');
  fs.mkdirSync(directory, { recursive: true });
  const file = resumed || path.join(directory, new Date().toISOString().replace(/[:.]/g, '-') + '_' + native + '.jsonl');
  if (!resumed) fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id: native, cwd, timestamp: new Date().toISOString() }) + '\n');
  let entries = fs.readFileSync(file, 'utf8').trim().split('\n').slice(1).map(JSON.parse), leafId = entries.at(-1)?.id || null;
  let streaming = false, active = null, currentModel = model, thinkingLevel = 'medium';
  const hooks = new Map(), tools = new Map(), timers = new Set();
  const ctx = { cwd, model, sessionManager: { getSessionId: () => native, getLeafId: () => leafId, getBranch: () => entries } };
  const api = { on(type, handler) { const list = hooks.get(type) || []; list.push(handler); hooks.set(type, list); },
    registerTool(tool) { tools.set(tool.name, tool); }, getAllTools: () => [] };
  const notify = async type => { for (const handler of hooks.get(type) || []) await handler({}, ctx); };
  const send = value => process.stdout.write(JSON.stringify(value) + '\n');
  const response = (command, data = {}) => send({ type: 'response', id: command.id, command: command.type, success: true, data });
  const append = message => {
    const entry = { type: 'message', id: randomUUID(), parentId: leafId, timestamp: new Date().toISOString(), message };
    entries.push(entry); leafId = entry.id; fs.appendFileSync(file, JSON.stringify(entry) + '\n'); return entry;
  };
  const ready = (async () => {
    for (let index = 0; index < process.argv.length - 1; index++) {
      if (process.argv[index] !== '--extension' || !/pi-gui-(html|tool-guard)[\\/]/.test(process.argv[index + 1])) continue;
      const extension = await import(pathToFileURL(process.argv[++index]).href); extension.default(api);
    }
    await notify('session_start');
  })();
  async function settle(run, aborted = false) {
    if (active !== run) return;
    for (const timer of timers) clearInterval(timer); timers.clear();
    streaming = false; active = null; await notify('agent_settled'); send({ type: 'agent_settled', aborted });
  }
  async function prompt(command) {
    const run = active = {}, text = String(command.message || ''), user = append({ role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() });
    streaming = true; response(command, { disposition: 'started' }); send({ type: 'agent_start' }); send({ type: 'message_end', message: user.message });
    const background = text.includes('P5_BACKGROUND'), tag = background ? 'P5_BACKGROUND_REPLY_' + native : 'P5_QUICK_REPLY';
    let value = '', index = 0;
    const message = () => ({ role: 'assistant', content: [{ type: 'text', text: value }], stopReason: 'stop', timestamp: Date.now(),
      model: currentModel.id, provider: currentModel.provider, api: 'offline', usage: { input: 0, output: 0, totalTokens: 0, cost: { total: 0 } } });
    send({ type: 'message_start', message: message() });
    const timer = setInterval(() => {
      if (active !== run) { clearInterval(timer); timers.delete(timer); return; }
      value += tag + ' chunk ' + (++index) + '.\n\n';
      send({ type: 'message_update', message: message(), assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: tag + '\n', partial: message() } });
      const released = fs.existsSync(path.join(process.env.P5_DESKTOP_CONTROL, 'release-background'));
      if ((!background && index >= 3) || (background && released)) {
        clearInterval(timer); timers.delete(timer); const complete = append(message()); send({ type: 'message_end', message: complete.message });
        send({ type: 'agent_end', messages: [complete.message] }); void settle(run);
      }
    }, background ? 80 : 25); timers.add(timer);
  }
  readline.createInterface({ input: process.stdin }).on('line', line => { void (async () => {
    await ready; const command = JSON.parse(line);
    if (command.type === 'prompt') { await prompt(command); return; }
    if (command.type === 'abort') { if (active) await settle(active, true); response(command); return; }
    if (command.type === 'set_model') {
      const chosen = models.find(model => model.provider === command.provider && model.id === command.modelId);
      if (!chosen) { send({ type: 'response', id: command.id, command: command.type, success: false, error: 'fixture_model_unavailable' }); return; }
      currentModel = chosen; ctx.model = chosen; response(command, currentModel); return;
    }
    if (command.type === 'set_thinking_level') { thinkingLevel = command.level; response(command, { level: thinkingLevel }); return; }
    if (['new_session', 'switch_session', 'fork'].includes(command.type)) { send({ type: 'response', id: command.id, command: command.type, success: false, error: 'fixture_mutation_unsupported' }); return; }
    const data = command.type === 'get_state' ? { sessionId: native, sessionFile: file, model: currentModel, thinkingLevel, isStreaming: streaming, isCompacting: false, messageCount: entries.length, pendingMessageCount: 0 }
      : command.type === 'get_available_models' ? { models } : command.type === 'get_available_thinking_levels' ? { levels: ['off', 'medium', 'high'] }
      : command.type === 'get_entries' ? { entries, leafId } : command.type === 'get_messages' ? { messages: entries.filter(entry => entry.type === 'message').map(entry => entry.message) }
      : command.type === 'get_tree' ? { tree: entries, leafId } : command.type === 'get_commands' ? { commands: [] }
      : command.type === 'get_session_stats' ? { sessionId: native, sessionFile: file, totalMessages: entries.length, tokens: { total: 0 }, cost: 0 } : {};
    response(command, data);
  })().catch(() => process.exit(32)); });
}
function createFixture(directory, state) {
  const locations = Object.fromEntries(['home', 'data', 'agent', 'runtime', 'logs', 'tmp', 'profile', 'control', 'evidence', 'appdata', 'localappdata'].map(name => [name, path.join(directory, name)]));
  for (const folder of Object.values(locations)) fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(locations.tmp, 'network'));
  const pkg = path.join(directory, 'node_modules/@earendil-works/pi-coding-agent');
  for (const folder of ['dist/core/extensions', 'dist/cli']) fs.mkdirSync(path.join(pkg, folder), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', type: 'module', version: '1.6.0', bin: { pi: 'cli.cjs' }, exports: { '.': './index.js' } }));
  fs.writeFileSync(path.join(pkg, 'index.js'), fixtureSdk(MODELS));
  fs.writeFileSync(path.join(pkg, 'cli.cjs'), '(' + fakePi.toString() + ')().catch(()=>process.exit(31));\n');
  fs.writeFileSync(path.join(pkg, 'pi.cmd'), WINDOWS_PI_SHIM);
  fs.copyFileSync(path.join(state.world, 'fixture-extension-types.d.ts'), path.join(pkg, 'dist/core/extensions/types.d.ts'));
  fs.writeFileSync(path.join(pkg, 'dist/core/session-manager.d.ts'), 'export declare class SessionManager { getSessionId(): string; getLeafId(): string | null; getBranch(leafId?: string): SessionEntry[]; }');
  fs.writeFileSync(path.join(pkg, 'dist/cli/args.js'), 'const flags = ["--extension"];');
  fs.writeFileSync(path.join(locations.agent, 'settings.json'), JSON.stringify({ defaultProvider: MODEL.provider, defaultModel: MODEL.id, defaultThinkingLevel: 'medium', packages: [], extensions: [], skills: [], quietStartup: true }));
  const projects = ['A', 'B'].map((name, projectIndex) => {
    const project = path.join(directory, 'project-' + name); fs.mkdirSync(project);
    cp.execFileSync('git', ['init', '-b', 'main'], { cwd: project, windowsHide: true, stdio: 'ignore', env: { ...fixtureEnvironment(), HOME: locations.home, USERPROFILE: locations.home,
      APPDATA: locations.appdata, LOCALAPPDATA: locations.localappdata, TEMP: locations.tmp, TMP: locations.tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(directory, 'no-global') } });
    fs.writeFileSync(path.join(project, 'fixture.txt'), 'P5 temporary project ' + name + '\n');
    const bucket = path.join(locations.agent, 'sessions', '--' + project.replace(/[\\/:]/g, '-') + '--'); fs.mkdirSync(bucket, { recursive: true });
    const histories = ['short', 'long'].map((kind, historyIndex) => {
      const id = `${projectIndex + 1}${historyIndex + 1}111111-1111-4111-8111-111111111111`, date = kind === 'short' ? '2026-12-11T00:00:00.000Z' : '2026-12-10T00:00:00.000Z';
      const rows = [{ type: 'session', version: 3, id, cwd: project, timestamp: date }]; let parentId = null;
      for (let index = 0; index < (kind === 'long' ? 320 : 4); index++) {
        const role = index % 2 ? 'assistant' : 'user', entryId = `${name}-${kind}-${index}`;
        const text = `P5_${name}_${kind.toUpperCase()}_${index}\n\n` + (kind === 'long' ? ('Normal fixture paragraph with complete Markdown and Chinese 正文。 '.repeat(18) + '\n\n').repeat(2) : 'Offline temporary history.');
        rows.push({ type: 'message', id: entryId, parentId, timestamp: date, message: { role, content: [{ type: 'text', text }], timestamp: Date.parse(date),
          ...(role === 'assistant' ? { provider: MODEL.provider, model: MODEL.id, api: 'offline', stopReason: 'stop', usage: { input: 0, output: 0, totalTokens: 0, cost: { total: 0 } } } : {}) } }); parentId = entryId;
      }
      const file = path.join(bucket, date.replace(/[:.]/g, '-') + '_' + id + '.jsonl'); fs.writeFileSync(file, rows.map(JSON.stringify).join('\n') + '\n');
      return { kind, id, ...historyFingerprint(fs.readFileSync(file), project), messages: rows.length - 1,
        search: searchFixtureContract(fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse), `${name}-${kind}-${kind === 'long' ? 200 : 0}`) };
    }); return { path: project, name: 'P5 Project ' + name, histories };
  });
  fs.writeFileSync(path.join(locations.data, 'projects.json'), JSON.stringify({ active: projects[0].path, items: projects.map(({ path, name }) => ({ path, name })) }));
  fs.writeFileSync(path.join(locations.data, 'session-title-settings.json'), JSON.stringify({ version: 1, autoEnabled: false, revision: 1, enabledAt: '2026-12-11T00:00:00.000Z' }));
  const contract = { fakeSha256: sha(fs.readFileSync(path.join(pkg, 'cli.cjs'))), sdkSha256: sha(fs.readFileSync(path.join(pkg, 'index.js'))),
    shimSha256: sha(fs.readFileSync(path.join(pkg, 'pi.cmd'))),
    settingsSha256: sha(fs.readFileSync(path.join(locations.agent, 'settings.json'))), typesSha256: sha(fs.readFileSync(path.join(pkg, 'dist/core/extensions/types.d.ts'))),
    projects: projects.map(project => ({ name: project.name, histories: project.histories.map(({ kind, id, logicalSha256, logicalBytes, bodySha256, bodyBytes, messages }) => ({ kind, id, logicalSha256, logicalBytes, bodySha256, bodyBytes, messages })) })) };
  return { ...locations, ...contract, projects, cli: path.join(pkg, 'pi.cmd'), nodeEntry: path.join(pkg, 'cli.cjs'), inputContract: contract, logicalInputSha256: sha(JSON.stringify(contract)),
    normalization: 'Only session header.cwd is replaced with a fixed token; every message BODY byte is retained. Absolute TEMP paths and complete physical SHA/bytes are retained separately.' };
}
async function prepare() {
  const root = fs.realpathSync(path.resolve(arg('--root', ROOT))), packaged = fs.existsSync(path.join(root, 'resources/app/main.cjs'));
  const harnessRoot = fs.realpathSync(path.resolve(arg('--harness-root', packaged ? ROOT : root)));
  const source = fs.realpathSync(path.resolve(arg('--source', root)));
  const world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-gui-p5-desktop-'));
  let snapshot, mainFile, backendFile, electron, originalExecutable, electronVersion, bootstrap = null;
  const dependency = path.join(harnessRoot, 'node_modules'), load = createRequire(path.join(harnessRoot, 'package.json'));
  let production;
  if (packaged) {
    assert.equal(source, root, 'packaged qualification consumes --root package bytes; source 30-sample proof is separate');
    const application = path.join(world, 'application'); fs.cpSync(root, application, { recursive: true });
    snapshot = path.join(application, 'resources/app'); production = tree(snapshot);
    const manifestFile = path.join(snapshot, 'package.json'), originalManifest = fs.readFileSync(manifestFile, 'utf8'), manifest = JSON.parse(originalManifest);
    mainFile = path.resolve(snapshot, manifest.main); inside(snapshot, mainFile); backendFile = path.join(snapshot, 'server.cjs');
    for (const file of [mainFile, backendFile, path.join(snapshot, 'public/index.html')]) assert.ok(fs.statSync(file).isFile());
    originalExecutable = path.join(root, 'Pi GUI.exe'); electron = path.join(application, 'Pi GUI.exe');
    const observerFile = path.join(snapshot, 'p5-desktop-observer.cjs');
    fs.writeFileSync(observerFile, "process.argv.push('--electron-observer');require(" + JSON.stringify(path.join(world, 'driver.cjs')) + ');\n');
    manifest.main = path.basename(observerFile); writeJson(manifestFile, manifest);
    bootstrap = { originalManifest, manifestSha256: sha(fs.readFileSync(manifestFile)), observerFile, observerSha256: sha(fs.readFileSync(observerFile)),
      description: 'TEMP package copy changes only package.json main to an observation bootstrap; original production main/backend/public bytes retained and fingerprinted.' };
    electronVersion = null;
  } else {
    for (const file of ['electron/main.cjs', 'server.js', 'public/index.html']) assert.ok(fs.statSync(path.join(source, file)).isFile(), 'complete source app required: ' + file);
    snapshot = path.join(world, 'source'); fs.mkdirSync(snapshot);
    const names = ['electron', 'lib', 'server', 'public', 'extensions', 'assets', 'server.js', 'package.json'];
    for (const name of names) fs.cpSync(path.join(source, name), path.join(snapshot, name), { recursive: true });
    production = names.flatMap(name => fs.statSync(path.join(snapshot, name)).isDirectory() ? tree(path.join(snapshot, name), name + '/') : [{ name, bytes: fs.statSync(path.join(snapshot, name)).size, sha256: sha(fs.readFileSync(path.join(snapshot, name))) }]);
    assert.ok(fs.statSync(dependency).isDirectory());
    fs.symlinkSync(dependency, path.join(snapshot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    mainFile = path.join(snapshot, 'electron/main.cjs'); backendFile = path.join(snapshot, 'server.js'); originalExecutable = load('electron'); electron = originalExecutable;
    if (process.argv.includes('--copy-electron')) { const runtime = path.join(world, 'electron'); fs.cpSync(path.dirname(originalExecutable), runtime, { recursive: true }); electron = path.join(runtime, path.basename(originalExecutable)); }
    electronVersion = load('electron/package.json').version;
  }
  assert.equal(sha(fs.readFileSync(electron)), sha(fs.readFileSync(originalExecutable)), 'runtime copy must retain exact executable SHA');
  const p1 = fs.readFileSync(path.join(harnessRoot, 'scripts/audit-p1-hotpath-performance.cjs'), 'utf8');
  const types = p1.match(/fs\.writeFileSync\(path\.join\(pkg, 'dist\/core\/extensions\/types\.d\.ts'\), `([\s\S]*?)`\);/);
  assert.ok(types, 'reuse the existing offline Pi public capability fixture');
  fs.writeFileSync(path.join(world, 'fixture-extension-types.d.ts'), types[1]);
  fs.copyFileSync(__filename, path.join(world, 'driver.cjs'));
  fs.copyFileSync(path.join(harnessRoot, 'tests/fixtures/z4-offline-network.cjs'), path.join(world, 'offline-network.cjs'));
  fs.copyFileSync(path.join(harnessRoot, 'tests/fixtures/native-subagent-live-process.cjs'), path.join(world, 'process-tracker.cjs'));
  const suppliedRef = arg('--source-ref', null); if (suppliedRef) assert.match(suppliedRef, /^[a-f\d]{40}$/i);
  let checkoutHead = null; try { checkoutHead = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: harnessRoot, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  const state = { version: 1, world, hostTemp: fs.realpathSync(os.tmpdir()), root, harnessRoot, source, snapshot, packaged, mainFile, backendFile, bootstrap, preparedAt: new Date().toISOString(),
    sourceReference: { suppliedRef, checkoutHead, authoritative: 'production file hashes; checkoutHead is harness context only and does not claim candidate source is committed' },
    driverSha256: sha(fs.readFileSync(__filename)), guardSha256: sha(fs.readFileSync(path.join(world, 'offline-network.cjs'))), typesSha256: sha(types[1]),
    trackerSha256: sha(fs.readFileSync(path.join(world, 'process-tracker.cjs'))), dependency, electron: { path: electron, sha256: sha(fs.readFileSync(electron)), sourcePath: originalExecutable, sourceSha256: sha(fs.readFileSync(originalExecutable)), version: electronVersion }, node: { path: process.execPath, version: process.version, sha256: sha(fs.readFileSync(process.execPath)) },
    production, productionDigest: treeDigest(production), publicDigest: treeDigest(production.filter(entry => entry.name.startsWith('public/'))),
    fixture: { fakeSha256: sha('(' + fakePi.toString() + ')().catch(()=>process.exit(31));\n'), sdkSha256: sha(fixtureSdk(MODELS)), projects: 2, historiesPerProject: 2, longMessages: 320, models: MODELS },
    host: { platform: process.platform, arch: process.arch, osRelease: os.release(), cpu: os.cpus()[0]?.model, cpus: os.cpus().length, memoryBytes: os.totalmem() },
    conditions: `Complete production ${packaged ? 'packaged' : 'source'} main/backend/renderer, temporary public-protocol Pi and SDK. Each independent sample has a fresh app/profile/cache launch followed by a full process restart retaining that sample's profile, fixture and loopback origin. OS page cache unchanged. Only profile/evidence directories receive a low integrity label; runtime binaries retain inherited labels. No real Pi/model/user files. Recording is an additional run excluded from timing. Action measurements include 20ms polling, CDP dispatch and explicit authoritative confirmation reads.` };
  writeJson(path.join(world, 'state.json'), state);
  console.log(JSON.stringify({ world, state: path.join(world, 'state.json'), next: ['node scripts/audit-p5-desktop-performance.cjs --run ' + JSON.stringify(world) + ' --samples 30',
    'node scripts/audit-p5-desktop-performance.cjs --record ' + JSON.stringify(world)], productionDigest: state.productionDigest }, null, 2));
}
function verifyState(world) {
  const state = JSON.parse(fs.readFileSync(path.join(world, 'state.json')));
  assert.equal(state.world, world); assert.equal(state.version, 1);
  assert.equal(sha(fs.readFileSync(__filename)), state.driverSha256, 'driver changed; freeze a new world');
  assert.equal(sha(fs.readFileSync(path.join(world, 'driver.cjs'))), state.driverSha256, 'executed driver copy changed; freeze a new world');
  assert.equal(sha(fs.readFileSync(state.electron.path)), state.electron.sha256);
  assert.equal(sha(fs.readFileSync(path.join(world, 'offline-network.cjs'))), state.guardSha256);
  assert.equal(sha(fs.readFileSync(path.join(world, 'fixture-extension-types.d.ts'))), state.typesSha256);
  assert.equal(sha(fs.readFileSync(path.join(world, 'process-tracker.cjs'))), state.trackerSha256);
  if (state.bootstrap) { assert.equal(sha(fs.readFileSync(path.join(state.snapshot, 'package.json'))), state.bootstrap.manifestSha256); assert.equal(sha(fs.readFileSync(state.bootstrap.observerFile)), state.bootstrap.observerSha256); }
  for (const entry of state.production) assert.equal(sha(state.bootstrap && entry.name === 'package.json' ? state.bootstrap.originalManifest : fs.readFileSync(path.join(state.snapshot, entry.name))), entry.sha256, 'snapshot changed: ' + entry.name);
  return state;
}
function assertPhase(report, state, exit) {
  assert.ok(report.identity, 'desktop identity was not confirmed');
  assert.equal(report.identity.sandbox, true); assert.equal(report.identity.nodeIntegration, false); assert.equal(report.identity.contextIsolation, true);
  assert.equal(report.identity.backendProduction, true); assert.equal(report.identity.noSandboxSwitch, false);
  assert.equal(report.identity.packaged, state.packaged, 'packaged and source qualification must remain distinct');
  if (!report.completed) throw Object.assign(Error(report.failure || 'observer failed'), { recoverableSample: true });
  assert.equal(exit.code, 0);
}
async function launchSample(state, index, record) {
  const directory = path.join(state.world, record ? 'recording' : 'sample-' + String(index).padStart(3, '0'));
  assert.equal(fs.existsSync(directory), false, 'do not overwrite existing sample evidence'); fs.mkdirSync(directory);
  const fixture = createFixture(directory, state); writeJson(path.join(directory, 'fixture.json'), fixture);
  const identity = { index, directory, recording: record, fixture: { fakeSha256: fixture.fakeSha256, sdkSha256: fixture.sdkSha256,
    logicalInputSha256: fixture.logicalInputSha256, inputContract: fixture.inputContract, projects: fixture.projects } };
  if (process.platform === 'win32') for (const folder of [fixture.profile, fixture.evidence]) cp.execFileSync('icacls.exe', [folder, '/setintegritylevel', '(OI)(CI)L'], { windowsHide: true, stdio: 'ignore' });
  const env = fixtureEnvironment();
  Object.assign(env, { HOME: fixture.home, USERPROFILE: fixture.home, APPDATA: fixture.appdata, LOCALAPPDATA: fixture.localappdata,
    TEMP: fixture.tmp, TMP: fixture.tmp, TMPDIR: fixture.tmp, PI_CODING_AGENT_DIR: fixture.agent, PI_GUI_DATA: fixture.data, PI_GUI_RUNTIME_DIR: fixture.runtime,
    PI_GUI_LOG_DIR: fixture.logs, PI_GUI_OPEN: '0', PI_GUI_OFFLINE: '1', PI_OFFLINE: '1', PI_TELEMETRY: '0', PI_CWD: '', PI_BIN: fixture.cli, PI_NO_CONTINUE: '1',
    PI_PROVIDER: MODEL.provider, PI_MODEL: MODEL.id, PI_THINKING: 'medium', P5_DESKTOP_MODELS: JSON.stringify(MODELS), P5_DESKTOP_CONTROL: fixture.control,
    P5_DESKTOP_WORLD: state.world, P5_DESKTOP_HOST_TEMP: state.hostTemp, P5_DESKTOP_SAMPLE: directory, P5_DESKTOP_RECORD: record ? '1' : '0', P5_DESKTOP_NODE: process.execPath,
    P5_DESKTOP_OFFLINE_GUARD: path.join(state.world, 'offline-network.cjs'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(directory, 'no-global'), GIT_TERMINAL_PROMPT: '0', Z4_NETWORK_TRACE: path.join(fixture.tmp, 'network/network.jsonl'), Z4_NETWORK_ROLE: 'backend' });
  const reserve = require('node:net').createServer(); await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve)); env.PORT = String(reserve.address().port); await new Promise(resolve => reserve.close(resolve));
  const proxy = require('node:http').createServer((_req, res) => { res.writeHead(502); res.end(); });
  proxy.on('connect', (_req, socket) => socket.end('HTTP/1.1 502 Offline fixture\r\n\r\n'));
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  // Production main reapplies its saved network policy, so flags alone do not
  // establish offline routing. Use its real preference contract and a local
  // refusing proxy; no webRequest listener replaces the production owner.
  const network = { schemaVersion: 1, mode: 'custom', proxy: 'http://127.0.0.1:' + proxy.address().port, bypass: '', relaxed: false };
  const networkFile = path.join(fixture.profile, 'system-network.json'); writeJson(networkFile, network);
  writeJson(path.join(directory, 'network-policy.json'), { physicalSha256: sha(fs.readFileSync(networkFile)), physicalBytes: fs.statSync(networkFile).size,
    logical: { ...network, proxy: 'http://127.0.0.1:<P5_REFUSING_PROXY_PORT>' }, boundary: 'Node fetch/http/https guard plus production Chromium custom proxy to local refusing server; not an OS socket sandbox.' });
  const flags = ['--disable-background-networking', '--proxy-server=http://127.0.0.1:' + proxy.address().port, '--proxy-bypass-list=127.0.0.1;localhost;[::1]', '--user-data-dir=' + fixture.profile];
  const args = state.packaged ? flags : [path.join(state.world, 'driver.cjs'), '--electron-observer', ...flags];
  const { createTracker, stopObserved } = require(path.join(state.world, 'process-tracker.cjs'));
  async function launchPhase(phase) {
  const prefix = phase + '-';
  env.P5_DESKTOP_PHASE = phase;
  writeJson(path.join(directory, prefix + 'launch.json'), { executable: state.electron.path, flags, argv: args, sandboxDisabled: false, source: state.snapshot, recording: record && phase === 'cold', phase });
  let child, tracker, trackingError = null, exit, report;
  try {
    env.P5_DESKTOP_LAUNCH_AT = String(performance.timeOrigin + performance.now());
    child = cp.spawn(state.electron.path, args, { cwd: directory, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    // Retain structured observer errors; production diagnostic payloads/tokens
    // are not copied into this performance report.
    child.stdout.resume(); child.stderr.resume();
    let spawnError; child.once('error', error => { spawnError = error.code || 'spawn_failed'; });
    const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
    tracker = createTracker({ pid: child.pid, marker: state.packaged ? state.electron.path : path.join(state.world, 'driver.cjs') });
    const deadline = Date.now() + (record ? 240000 : 180000);
    while (!fs.existsSync(path.join(directory, prefix + 'observations-complete')) && child.exitCode === null && !spawnError && Date.now() < deadline) await sleep(40);
    if (spawnError) throw Error('electron_' + spawnError);
    if (!fs.existsSync(path.join(directory, prefix + 'observations-complete'))) throw Error('desktop_observer_incomplete_' + phase);
    // CIM snapshots are deliberately outside every timed operation.
    try { tracker.capture(); } catch (error) { trackingError = error.safeCode || error.code || 'identity_unknown'; }
    fs.writeFileSync(path.join(directory, prefix + 'allow-shutdown'), 'yes');
    let shutdownTimer;
    try { exit = await Promise.race([exited, new Promise((_resolve, reject) => { shutdownTimer = setTimeout(() => reject(Error('desktop_shutdown_timeout')), 30000); })]); }
    finally { clearTimeout(shutdownTimer); }
    report = JSON.parse(fs.readFileSync(path.join(directory, prefix + 'report.json')));
    assertPhase(report, state, exit);
  } finally {
    if (child && tracker) {
      if (child.exitCode === null) try { tracker.capture(); } catch (error) { trackingError ||= error.safeCode || error.code || 'identity_unknown'; }
      const cleanup = await stopObserved(tracker.observed);
      writeJson(path.join(directory, prefix + 'cleanup.json'), { ...cleanup, observed: tracker.observed.length, trackingError });
      if (!cleanup.confirmed || trackingError || !tracker.observed.length) throw Error('process_cleanup_unconfirmed');
    }
  }
  return { exit, ...report };
  }
  try {
    const cold = await launchPhase('cold');
    assert.ok(fs.existsSync(path.join(directory, 'restart-contract.json')), 'cold run must prepare a confirmed native history and profile marker');
    const hot = await launchPhase('hot');
    assert.notEqual(hot.restart.owner.backendInstance, cold.observations.find(row => row.operation === 'final-owner-identities').first.owner.backendInstance,
      'fresh backend identity after confirmed complete process cleanup');
    return { ...cold, ...identity, timings: [...cold.timings, ...hot.timings], checks: [...cold.checks, ...hot.checks], hotRestart: hot };
  } catch (error) {
    // Keep failed cold/hot reports untouched. Completed operations in a failed
    // sample remain usable; the failed operation's duration is separate.
    const phases = ['cold', 'hot'].map(phase => {
      const file = path.join(directory, phase + '-report.json');
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null;
    });
    error.desktopSample = { ...identity, completed: false, failure: error.message,
      timings: phases.flatMap(report => report?.timings || []), checks: phases.flatMap(report => report?.checks || []),
      phases: phases.filter(Boolean), evidence: ['cold-report.json', 'hot-report.json', 'cold-cleanup.json', 'hot-cleanup.json']
        .filter(name => fs.existsSync(path.join(directory, name))) };
    throw error;
  } finally { proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); }
}
function summary(samples, attempted = samples.length) {
  const operations = [...new Set([...OPERATIONS, ...samples.flatMap(sample => sample.timings.map(row => row.operation))])];
  return Object.fromEntries(operations.map(operation => {
    const rows = samples.flatMap(sample => sample.timings.filter(row => row.operation === operation)
      .map(row => ({ ...row, completed: row.completed === true && sample.timingIdentityConfirmed !== false })));
    const values = rows.filter(row => row.completed === true).map(row => row.wallMs).sort((a, b) => a - b);
    const p50 = values.length ? round((values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2) : null;
    return [operation, { count: values.length, attempted: rows.length, failed: rows.length - values.length, notReached: attempted - rows.length,
      sampleEvidence: values.length >= 30 ? 'sufficient' : 'insufficient', failedDurationsMs: rows.filter(row => row.completed !== true).map(row => row.wallMs),
      min: values[0] ?? null, p50, median: p50, p95: values[Math.ceil(values.length * .95) - 1] ?? null,
      p99: values.length >= 100 ? values[Math.ceil(values.length * .99) - 1] : null, p99Evidence: values.length >= 100 ? 'empirical' : 'insufficient',
      quantiles: 'P50 is median; P95/P99 use empirical nearest rank. P95 with 30 samples is exploratory; P99 is null below 100 samples.',
      max: values.at(-1) ?? null, mean: values.length ? round(values.reduce((a, b) => a + b, 0) / values.length) : null }];
  }));
}
async function collectSamples(report, launch, save, onSample = () => {}) {
  for (let index = 0; index < report.samplesRequested; index++) {
    report.attempted++; let row, failure;
    try {
      row = await launch(index);
      assert.equal(row.completed, true, 'sample did not complete');
      if (report.fixtureLogicalSha256) assert.equal(row.fixture.logicalInputSha256, report.fixtureLogicalSha256, 'fixture identity drift');
      else report.fixtureLogicalSha256 = row.fixture.logicalInputSha256;
      row = { ...row, timingIdentityConfirmed: true }; report.succeeded++;
    } catch (error) {
      row ||= error.desktopSample; failure = error; report.failed++;
      // Even a product failure cannot be continued under a changed fixture.
      if (row && report.fixtureLogicalSha256 && row.fixture.logicalInputSha256 !== report.fixtureLogicalSha256)
        failure = Error('fixture identity drift');
      if (!report.fixtureLogicalSha256 && row) report.fixtureLogicalSha256 = row.fixture.logicalInputSha256;
      if (row) row = { ...row, completed: false, failure: failure.message, timingIdentityConfirmed: Boolean(failure.recoverableSample) };
    }
    if (row) report.samples.push(row);
    save(); onSample(row, index, failure);
    if (failure && !failure.recoverableSample) throw failure;
  }
}
async function run(worldValue, record) {
  assert.equal(process.platform, 'win32', 'normal Windows sandbox qualification required');
  const world = checkedWorld(worldValue), state = verifyState(world), count = record ? 1 : Number(arg('--samples', 30));
  assert.ok(Number.isSafeInteger(count) && count > 0, 'positive sample count required');
  const file = path.join(world, record ? 'recording-results.json' : 'results.json'); assert.equal(fs.existsSync(file), false, 'raw results already exist');
  const report = { version: 2, startedAt: new Date().toISOString(), layer: `production ${state.packaged ? 'packaged' : 'source'} main/backend/renderer with offline public-protocol Pi`, qualification: 'pending',
    samplesRequested: count, attempted: 0, succeeded: 0, failed: 0, recording: record, includedInTimingAggregates: !record, packaged: state.packaged, conditions: state.conditions, source: { reference: state.sourceReference, productionDigest: state.productionDigest, publicDigest: state.publicDigest }, samples: [] };
  writeJson(file, report);
  try {
    await collectSamples(report, index => launchSample(state, index, record), () => writeJson(file, report), (row, index, failure) =>
      console.log(`desktop ${index + 1}/${count}: ${failure ? 'FAILED ' + failure.message : row.timings.length + ' operations; owner/model confirmed'}`));
    report.completedAt = new Date().toISOString(); report.qualification = report.failed ? 'failed-samples' : 'normal-sandbox';
    if (!record) report.summary = summary(report.samples, report.attempted); writeJson(file, report);
    if (report.failed) process.exitCode = 1;
  } catch (error) { report.failure = error.message; report.qualification = 'failed'; if (!record) report.summary = summary(report.samples, report.attempted); writeJson(file, report); throw error; }
  console.log(JSON.stringify({ output: file, qualification: report.qualification, summary: report.summary }, null, 2));
}
async function observe() {
  const { app, BrowserWindow } = require('electron');
  const world = checkedWorld(process.env.P5_DESKTOP_WORLD, process.env.P5_DESKTOP_HOST_TEMP), directory = inside(world, process.env.P5_DESKTOP_SAMPLE);
  const state = JSON.parse(fs.readFileSync(path.join(world, 'state.json'))), fixture = JSON.parse(fs.readFileSync(path.join(directory, 'fixture.json')));
  assert.equal(state.hostTemp, fs.realpathSync(process.env.P5_DESKTOP_HOST_TEMP));
  assert.equal(fs.realpathSync(os.tmpdir()), inside(directory, fixture.tmp));
  for (const name of ['home', 'data', 'agent', 'runtime', 'logs', 'profile', 'control', 'evidence']) inside(directory, fixture[name]);
  const phase = process.env.P5_DESKTOP_PHASE;
  assert.ok(['cold', 'hot'].includes(phase));
  const hot = phase === 'hot', prefix = phase + '-', recording = process.env.P5_DESKTOP_RECORD === '1' && !hot;
  app.setPath('userData', fixture.profile); app.setPath('logs', fixture.logs);
  assert.equal(app.commandLine.hasSwitch('no-sandbox'), false); assert.equal(process.argv.includes('--no-sandbox'), false);
  require(path.join(world, 'offline-network.cjs')); syncBuiltinESMExports();
  const backendFile = state.backendFile, originalSpawn = cp.spawn;
  let backend = null;
  // Only install the existing offline guard in the real backend. It still
  // receives the production main's cwd, IPC, auth and launch environment.
  cp.spawn = function(command, args, options) {
    const isBackend = args?.[0] === backendFile;
    const child = originalSpawn.call(this, command, isBackend ? ['--require', path.join(world, 'offline-network.cjs'), ...args] : args, options);
    if (isBackend) backend = { pid: child.pid, entry: args[0], ipc: options.stdio?.includes('ipc') === true };
    return child;
  };
  const report = { completed: false, phase, recording, timings: [], checks: [], screenshots: [], videos: [], observations: [], identity: null, errors: [] };
  const save = () => writeJson(path.join(directory, prefix + 'report.json'), report);
  const check = (condition, name) => { assert.ok(condition, name); report.checks.push(name); };
  let win = null, recorder = null, stopRecording = null;
  app.on('browser-window-created', (_event, created) => {
    if (!win) win = created;
    created.webContents.on('render-process-gone', (_e, details) => report.errors.push({ event: 'render-process-gone', reason: details.reason }));
  });
  require(state.mainFile);
  const deadline = Date.now() + 160000;
  const read = code => win.webContents.executeJavaScript(code, true);
  const until = async (action, name, timeout = 60000) => {
    const end = Math.min(deadline, Date.now() + timeout);
    while (Date.now() < end) { if (await action()) return true; await sleep(20); }
    throw Error('timeout_' + name);
  };
  const painted = () => read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
  const visible = selector => read(`!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`);
  async function click(selector, label = null) {
    await until(() => read(`(()=>{const list=[...document.querySelectorAll(${JSON.stringify(selector)})];return list.some(node=>node.getClientRects().length&&!node.disabled&&(${JSON.stringify(label)}===null||node.textContent.trim()===${JSON.stringify(label)}))})()`), 'click_target');
    const point = await read(`(()=>{const node=[...document.querySelectorAll(${JSON.stringify(selector)})].find(node=>node.getClientRects().length&&!node.disabled&&(${JSON.stringify(label)}===null||node.textContent.trim()===${JSON.stringify(label)}));node.scrollIntoView({block:'nearest'});const r=node.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
  }
  const api = body => read(`fetch('/api/runtime-sessions',${JSON.stringify(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})}).then(response=>response.json())`);
  const selected = () => read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId||null`);
  const ownerValid = owner => owner && OWNER_KEYS.every(key => Object.hasOwn(owner, key) && owner[key] !== null && owner[key] !== '');
  const projectSelector = project => '.project[data-project-path=' + JSON.stringify(project.path) + ']';
  const input = '#runtimeView .rtc-composer textarea';
  const searchInput = '#projectSidebar .pj-search-input';
  const searchTraffic = [];
  const searchNetwork = (_event, method, params) => {
    if (method === 'Network.requestWillBeSent') {
      const url = new URL(params.request.url);
      if (url.origin !== new URL(win.webContents.getURL()).origin || url.pathname !== '/api/sessions/search') return;
      searchTraffic.push({ requestId: params.requestId, sequence: (searchTraffic.at(-1)?.sequence || 0) + 1,
        query: url.searchParams.get('q'), scope: url.searchParams.get('scope'), project: url.searchParams.get('project'), startedAt: performance.now() });
      if (searchTraffic.length > 32) searchTraffic.shift();
    }
    const entry = searchTraffic.find(value => value.requestId === params.requestId); if (!entry) return;
    if (method === 'Network.responseReceived') entry.status = params.response.status;
    if (method === 'Network.loadingFailed') entry.error = params.canceled ? 'cancelled' : 'transport_failed';
    if (method === 'Network.loadingFinished') {
      void win.webContents.debugger.sendCommand('Network.getResponseBody', { requestId: entry.requestId }).then(value => {
        entry.data = JSON.parse(value.base64Encoded ? Buffer.from(value.body, 'base64').toString('utf8') : value.body);
        entry.finishedAt = performance.now();
      }).catch(() => { entry.error = 'response_observation_failed'; });
    }
  };
  async function type(text) {
    await click(input + ':enabled');
    for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'A', modifiers: ['control'] });
    if (text) await win.webContents.debugger.sendCommand('Input.insertText', { text });
    else for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Backspace' });
    await until(() => read(`document.querySelector(${JSON.stringify(input)})?.value===${JSON.stringify(text)}`), 'input_value');
  }
  async function confirm(id, expected = MODEL) {
    let item;
    await until(async () => {
      item = (await api()).items?.find(item => item.conversationId === id);
      if (item?.lifecycle === 'error') throw Error('runtime_error');
      return item?.lifecycle === 'ready' && ownerValid(item.owner);
    }, 'native_owner_ready');
    const owner = { ...item.owner };
    await until(() => read(`(()=>{const root=document.querySelector('#runtimeView .runtime-conversation');if(root?.dataset.conversationId!==${JSON.stringify(id)})return false;const model=root.querySelector('select[aria-label="当前会话模型"]'),thinking=root.querySelector('select[aria-label="当前会话推理强度"]'),trigger=root.querySelector('.rtc-model-trigger');let value;try{value=JSON.parse(model?.value||'null');}catch{}return value?.providerId===${JSON.stringify(expected.provider)}&&value?.modelId===${JSON.stringify(expected.id)}&&thinking?.value==='medium'&&!thinking.disabled&&!trigger.disabled&&trigger?.getAttribute('aria-busy')==='false';})()`), 'renderer_model_readback');
    const values = await Promise.all(['get_state', 'get_available_models', 'get_available_thinking_levels'].map(type => api({ action: 'read', owner, command: { type } })));
    check(values.every(value => value.ok), 'native model reads succeed for full owner');
    check(values[0].data.sessionId === owner.sessionId && values[0].data.model?.provider === expected.provider && values[0].data.model?.id === expected.id && values[0].data.thinkingLevel === 'medium', 'native session/model/thinking match');
    check(MODELS.every(expected => values[1].data.models.some(model => model.provider === expected.provider && model.id === expected.id))
      && values[1].data.models.length === MODELS.length && values[2].data.levels.includes('medium'), 'native model directory and levels confirmed');
    const current = (await api()).items.find(item => item.conversationId === id);
    check(OWNER_KEYS.every(key => current?.owner?.[key] === owner[key]), 'owner unchanged across model confirmation');
    await painted(); return owner;
  }
  async function measure(operation, action) {
    let started = performance.now(), value, completed = false, actionError = null, metricsError = null, metrics = null;
    try {
      await read(`window.__p5DesktopMetric={started:performance.now(),gaps:[],longTasks:[]};window.__p5DesktopLast=performance.now();window.__p5DesktopTick=setInterval(()=>{const now=performance.now();window.__p5DesktopMetric.gaps.push(now-window.__p5DesktopLast);window.__p5DesktopLast=now},10);window.__p5DesktopObserver=new PerformanceObserver(list=>{for(const entry of list.getEntries())window.__p5DesktopMetric.longTasks.push(entry.duration)});window.__p5DesktopObserver.observe({type:'longtask'});true`);
      started = performance.now();
      value = await action(); await painted(); completed = true;
    } catch (error) { actionError = error; }
    const wallMs = round(performance.now() - started);
    try {
      metrics = await read(`(()=>{clearInterval(window.__p5DesktopTick);window.__p5DesktopObserver.disconnect();const value=window.__p5DesktopMetric;return{rendererMaxGapMs:Math.max(0,...value.gaps),longTasks:value.longTasks}})()`);
      assert.ok(metrics && Number.isFinite(metrics.rendererMaxGapMs) && Array.isArray(metrics.longTasks)
        && metrics.longTasks.every(Number.isFinite), 'renderer metric result must be complete');
    } catch (error) { metricsError = error; metrics = null; completed = false; }
    report.timings.push({ operation, completed, wallMs, metricsState: metricsError ? 'unknown' : 'confirmed',
      rendererMaxGapMs: metrics ? round(metrics.rendererMaxGapMs) : null,
      longTaskCount: metrics ? metrics.longTasks.length : null, longTaskMaxMs: metrics ? round(Math.max(0, ...metrics.longTasks)) : null,
      ...(actionError ? { actionError: actionError.code || actionError.message } : {}),
      ...(metricsError ? { metricsError: metricsError.code || metricsError.message } : {}) }); save();
    if (actionError) throw actionError;
    if (metricsError) throw metricsError;
    return value;
  }
  async function shot(name) {
    const file = name + '.png'; fs.writeFileSync(path.join(fixture.evidence, file), (await win.webContents.capturePage()).toPNG()); report.screenshots.push(file); save();
  }
  async function createDraft() {
    await click(projectSelector(fixture.projects[0]) + ' .pj-header-action');
    await until(async () => { const id = await selected(); return (await api()).items?.some(item => item.conversationId === id && item.provisional && !item.owner); }, 'new_draft');
    return selected();
  }
  async function closePicker() {
    for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Escape' });
    await until(() => read(`document.querySelector('#composerPopover')?.hidden===true`), 'model_menu_closed');
  }
  async function catalogueReady() {
    await click('#runtimeView .rtc-model-trigger:enabled');
    await until(() => read(`(()=>{const pop=document.querySelector('#composerPopover');return pop&&!pop.hidden&&pop.getAttribute('aria-busy')==='false'&&${JSON.stringify(MODELS)}.every(model=>!!pop.querySelector('.model-rail-item[data-provider="'+model.provider+'"]'));})()`), 'all_fixture_providers_available');
    // Drafts deliberately have no authoritative native select mirror yet.
    // Inspect every real provider tab and model row in the visible picker.
    for (const model of MODELS) {
      const row = '#composerPopover .ui3-model-item[data-provider=' + JSON.stringify(model.provider) + '][data-model-id=' + JSON.stringify(model.id) + ']';
      await click('#composerPopover .model-rail-item[data-provider=' + JSON.stringify(model.provider) + ']');
      await until(() => visible(row), 'provider_model_row_visible');
    }
    await painted();
  }
  async function newRuntime(tag, draft = null) {
    const id = draft || await createDraft(); await type(tag); await click('#runtimeView .rtc-send:enabled');
    const owner = await confirm(id); return { id, owner };
  }
  async function switchModel(runtime, expected) {
    await until(async () => (await api()).items?.find(item => item.conversationId === runtime.id)?.activity === 'idle', 'model_switch_idle');
    await catalogueReady();
    await click('#composerPopover .model-rail-item[data-provider=' + JSON.stringify(expected.provider) + ']');
    await click('#composerPopover .ui3-model-item[data-provider=' + JSON.stringify(expected.provider) + '][data-model-id=' + JSON.stringify(expected.id) + ']');
    const owner = await confirm(runtime.id, expected);
    check(OWNER_KEYS.every(key => owner[key] === runtime.owner[key]), 'model switch preserves complete runtime owner');
    await closePicker();
  }
  async function switchProject(project) {
    await click(projectSelector(project) + ' .pj-row-menu-trigger'); await click('#actionMenu [role="menuitem"]', '切换到此项目');
    await until(() => read(`import('/runtime-state.js').then(({runtimeStore})=>{const id=document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId;return runtimeStore.get(id)?.item?.workspace.cwd===${JSON.stringify(project.path)};})`), 'project_conversation_owner');
    await until(() => visible(input + ':enabled'), 'project_composer');
    check(await visible(projectSelector(project) + ' .pj-select[aria-current="true"]'), 'selected project rendered');
    await painted();
  }
  async function history(project, kind = 'long') {
    const history = project.histories.find(item => item.kind === kind), marker = 'P5_' + (project === fixture.projects[0] ? 'A' : 'B') + '_' + kind.toUpperCase() + '_';
    const disclosure = projectSelector(project) + ' .pj-select';
    if (await read(`document.querySelector(${JSON.stringify(disclosure)})?.getAttribute('aria-expanded')==='false'`)) await click(disclosure);
    await click('.pj-sess[data-session-id=' + JSON.stringify(history.id) + '] .pj-sess-primary');
    await until(() => read(`import('/runtime-state.js').then(({runtimeStore})=>{const id=document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId;return runtimeStore.get(id)?.item?.nativeSessionId===${JSON.stringify(history.id)}&&document.querySelector('#runtimeView .rtc-output')?.textContent.includes(${JSON.stringify(marker)});})`), 'history_identity_and_content');
    await painted(); return history;
  }
  async function typeSearch(text) {
    await click(searchInput + ':enabled');
    await until(() => read(`document.activeElement===document.querySelector(${JSON.stringify(searchInput)})`), 'native_search_input_focused');
    for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'A', modifiers: ['control'] });
    if (text) await win.webContents.debugger.sendCommand('Input.insertText', { text });
    else for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Backspace' });
    await until(() => read(`document.querySelector(${JSON.stringify(searchInput)})?.value===${JSON.stringify(text)}`), 'search_input_value');
  }
  async function openSearch() {
    await click('#navSearch');
    await until(() => read(`(()=>{const input=document.querySelector(${JSON.stringify(searchInput)}),r=input?.getBoundingClientRect();return document.querySelector('#navSearch')?.getAttribute('aria-expanded')==='true'&&r?.height>0&&!input.closest('[inert]')&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===input;})()`), 'search_open');
    await painted();
  }
  async function clearSearch() {
    await typeSearch('');
    await until(() => read(`import('/session-search.js').then(search=>search.currentQuery()===''&&search.currentScope()==='active'&&document.querySelectorAll('#projectSidebar .pj-sr').length===0)`), 'search_cleared_to_list');
    await painted();
  }
  async function closeSearch() {
    await clearSearch(); await click('#navSearch');
    await until(() => read(`document.querySelector('#navSearch')?.getAttribute('aria-expanded')==='false'&&!document.querySelector('#projectSidebar')?.classList.contains('search-open')&&document.querySelector(${JSON.stringify(searchInput)})?.value===''&&!!document.querySelector('.pj-sess-primary')`), 'search_closed_to_normal_list');
    await painted();
  }
  async function searchResults(expected) {
    const selectedBefore = await selected(), sequence = searchTraffic.at(-1)?.sequence || 0;
    await typeSearch(expected.query);
    let receipt;
    await until(() => {
      receipt = searchTraffic.find(entry => entry.sequence > sequence && entry.query === expected.query
        && entry.scope === 'active' && entry.project === fixture.projects[0].path && (entry.data || entry.error));
      if (receipt?.error) {
        report.observations.push({ operation: 'actual-ui-search-response', query: receipt.query, requestSequence: receipt.sequence,
          status: receipt.status ?? null, error: receipt.error }); save(); throw Error('search_' + receipt.error);
      }
      return Boolean(receipt?.data);
    }, 'actual_ui_search_response');
    report.observations.push({ operation: 'actual-ui-search-response', query: receipt.data.query, scope: receipt.data.scope, hasProject: receipt.data.hasProject,
      status: receipt.status, ok: receipt.data.ok, code: receipt.data.code ?? null, requestSequence: receipt.sequence,
      responseMs: round(receipt.finishedAt - receipt.startedAt), resultCount: receipt.data.results?.length ?? null,
      results: receipt.data.results?.map(({ id, sessionId, title, archived, messageCount, matchCount, matches }) => ({ id, sessionId, title,
        archived, messageCount, matchCount, matches })), fixtureVersion: expected.version,
      timingScope: 'Native input, production debounce and HTTP response, exact rendered result metadata, live hit controls and two animation frames; no extra search request.' }); save();
    const result = assertSearchResponse(receipt, expected);
    const box = '#projectSidebar .pj-sr[data-native-session-id=' + JSON.stringify(expected.sessionId) + ']';
    await until(() => read(`import('/session-search.js').then(search=>{const expected=${JSON.stringify(expected)},rows=[...document.querySelectorAll('#projectSidebar .pj-sr')],box=document.querySelector(${JSON.stringify(box)}),list=box?.parentElement,hits=[...box?.querySelectorAll('.pj-sr-hit')||[]];return search.currentQuery()===expected.query&&search.currentScope()==='active'&&rows.length===1&&list?.getAttribute('aria-busy')==='false'&&list.dataset.view==='search'&&box?.getClientRects().length&&box.dataset.sessionId===${JSON.stringify(result.id)}&&box.querySelector('.pj-sr-title')?.textContent===expected.title&&box.querySelector('.pj-sr-head')?.getAttribute('aria-disabled')!=='true'&&hits.length===expected.matches.length&&hits.every((hit,index)=>{const match=expected.matches[index];return hit.dataset.matchKey===match.type+':'+(match.messageId||'title')&&hit.dataset.matchType===match.type&&hit.getAttribute('aria-disabled')!=='true'&&!hit.disabled&&hit.getClientRects().length&&hit.querySelector('.pj-sr-snip')?.textContent===match.snippet&&[...hit.querySelectorAll('mark')].some(mark=>mark.textContent===expected.query);});})`), 'exact_search_results_actionable');
    check(await selected() === selectedBefore, 'search input and results preserve selected conversation');
    await painted(); return expected;
  }
  async function locateSearchHit(expected) {
    const hit = '#projectSidebar .pj-sr[data-native-session-id=' + JSON.stringify(expected.sessionId)
      + '] .pj-sr-hit[data-match-key=' + JSON.stringify('user:' + expected.messageId) + ']:not([aria-disabled="true"])';
    await click(hit);
    await until(() => read(`import('/runtime-state.js').then(({runtimeStore})=>{const expected=${JSON.stringify(expected)},id=document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId,output=document.querySelector('#runtimeView .rtc-output'),row=output?.querySelector('[data-history-message-id="'+expected.messageId+'"]'),text=row?.querySelector('.rtc-history-user-text'),paragraphs=[...text?.querySelectorAll(':scope > div > p')||[]].map(node=>node.textContent),r=row?.getBoundingClientRect(),o=output?.getBoundingClientRect();return runtimeStore.get(id)?.item?.nativeSessionId===expected.sessionId&&row?.dataset.historyUserIndex===String(expected.userIndex)&&JSON.stringify(paragraphs)===JSON.stringify(expected.text.trim().split(/\\n{2,}/))&&output?.dataset.historyMatchState==='found'&&output.dataset.historyMatch===JSON.stringify([null,expected.userIndex])&&r.height>0&&r.bottom>o.top&&r.top<o.bottom;})`), 'search_hit_native_identity_text_and_visible_location');
    check(true, 'real search hit click locates exact native message text and user turn inside output viewport');
    await painted();
  }
  async function scrollHistory() {
    const point = await read(`(()=>{const output=document.querySelector('#runtimeView .rtc-output');output.scrollTop=0;const r=output.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,height:output.clientHeight,total:output.scrollHeight}})()`);
    check(point.total > point.height * 2, 'long history has real overflow'); await painted();
    for (let index = 0; index < 12; index++) {
      await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: point.x, y: point.y, deltaX: 0, deltaY: 420 }); await painted();
    }
    await until(() => read(`document.querySelector('#runtimeView .rtc-output')?.scrollTop>400`), 'history_scroll_moved');
    const observation = await read(`(()=>{const output=document.querySelector('#runtimeView .rtc-output');return{scrollTop:output.scrollTop,scrollHeight:output.scrollHeight,clientHeight:output.clientHeight,nodes:output.querySelectorAll('*').length}})()`);
    report.observations.push({ operation: 'long-history-scroll', ...observation });
  }
  async function beginRecording() {
    const file = path.join(directory, 'recorder.html');
    fs.writeFileSync(file, '<!doctype html><canvas id="canvas"></canvas><script>let rec,parts,ctx;window.begin=(w,h)=>{canvas.width=w;canvas.height=h;ctx=canvas.getContext("2d");parts=[];rec=new MediaRecorder(canvas.captureStream(12),{mimeType:"video/webm;codecs=vp9",videoBitsPerSecond:2000000});rec.ondataavailable=e=>parts.push(e.data);rec.start(100)};window.frame=async data=>{const image=new Image;image.src=data;await image.decode();ctx.drawImage(image,0,0)};window.end=()=>new Promise(resolve=>{rec.onstop=async()=>{const bytes=new Uint8Array(await new Blob(parts).arrayBuffer());let text="";for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));resolve(btoa(text))};rec.stop()})</script>');
    recorder = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } }); await recorder.loadFile(file);
    const size = (await win.webContents.capturePage()).getSize(); await recorder.webContents.executeJavaScript(`begin(${size.width},${size.height})`);
    let active = true, frames = 0;
    const loop = (async () => { while (active) { const bytes = (await win.webContents.capturePage()).toJPEG(72); await recorder.webContents.executeJavaScript(`frame(${JSON.stringify('data:image/jpeg;base64,' + bytes.toString('base64'))})`); frames++; await sleep(80); } })();
    stopRecording = async () => { active = false; await loop; const bytes = Buffer.from(await recorder.webContents.executeJavaScript('end()'), 'base64'); fs.writeFileSync(path.join(fixture.evidence, 'desktop.webm'), bytes); report.videos.push({ file: 'desktop.webm', bytes: bytes.length, frames, viewport: size, includedInTimingAggregates: false }); recorder.destroy(); recorder = null; };
  }
  const launchPrefix = hot ? 'app-hot-restart' : 'app-cold-launch';
  let launchOperation = launchPrefix + '-through-list-ready';
  const launchTiming = completed => ({ operation: launchOperation, completed, wallMs: round(performance.timeOrigin + performance.now() - Number(process.env.P5_DESKTOP_LAUNCH_AT)) });
  try {
    await until(() => win && !win.isDestroyed() && /^http:\/\/127\.0\.0\.1:\d+\//.test(win.webContents.getURL()), 'production_window');
    if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach('1.3');
    const restart = hot ? JSON.parse(fs.readFileSync(path.join(directory, 'restart-contract.json'))) : null;
    await until(() => read(`document.readyState==='complete'&&document.querySelectorAll('.project[data-project-path]').length===2&&!!document.querySelector('.pj-sess-primary')`), 'list_actionable');
    await painted();
    report.timings.push(launchTiming(true)); launchOperation = launchPrefix + '-through-input-actionable';
    report.observations.push({ operation: 'startup-ready-predicate', phase, description: 'Document complete, exactly two project rows, session list primary present, then two requestAnimationFrame callbacks. Input readiness additionally requires real native typing and observed textarea value; history selection is measured separately.' }); save();
    await until(() => visible(input + ':enabled'), 'startup_input'); await type('P5_INPUT_CANARY'); await painted();
    report.timings.push(launchTiming(true)); launchOperation = null; save();
    await type('');
    const preferences = win.webContents.getLastWebPreferences();
    report.identity = { sandbox: preferences.sandbox === true, contextIsolation: preferences.contextIsolation === true, nodeIntegration: preferences.nodeIntegration === true,
      noSandboxSwitch: app.commandLine.hasSwitch('no-sandbox'), argv: process.argv, electron: process.versions.electron, node: process.versions.node,
      main: state.mainFile, mainSha256: sha(fs.readFileSync(state.mainFile)), packaged: app.isPackaged, expectedPackaged: state.packaged,
      backendProduction: backend?.entry === backendFile && backend.ipc, backendPid: backend?.pid, backendSha256: sha(fs.readFileSync(backendFile)),
      publicDigest: state.publicDigest, sourceProductionDigest: state.productionDigest, rendererUrl: win.webContents.getURL(), viewport: win.getContentSize() };
    check(report.identity.sandbox && report.identity.contextIsolation && !report.identity.nodeIntegration && report.identity.backendProduction && report.identity.packaged === state.packaged, 'complete production desktop with normal sandbox and expected package identity');
    if (hot) {
      launchOperation = 'app-hot-restart-through-owner-model-ready';
      check(await read(`localStorage.getItem(${JSON.stringify(PROFILE_MARKER)})===${JSON.stringify(restart.marker)}`), 'same persisted Chromium profile and loopback origin restored');
      check(await selected() === restart.conversationId, 'hot restart restores selected conversation bookmark');
      await until(() => read(`import('/runtime-state.js').then(({runtimeStore})=>{const id=document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId;return runtimeStore.get(id)?.item?.nativeSessionId===${JSON.stringify(restart.nativeSessionId)}&&document.querySelector('#runtimeView .rtc-output')?.textContent.includes('P5_A_LONG_');})`), 'hot_restored_native_history');
      const owner = await confirm(restart.conversationId);
      check(owner.sessionId === restart.nativeSessionId && owner.backendInstance !== restart.previousBackendInstance, 'hot restart resumes the same native history under a fresh backend owner');
      report.restart = { ...restart, owner };
      report.timings.push(launchTiming(true)); launchOperation = null;
      report.completed = true; save(); return;
    }
    if (recording) { await shot('startup-identity'); await beginRecording(); }
    await measure('short-history-click-through-first-paint', () => history(fixture.projects[0], 'short'));
    win.webContents.debugger.on('message', searchNetwork); await win.webContents.debugger.sendCommand('Network.enable');
    const shortSearch = fixture.projects[0].histories.find(item => item.kind === 'short').search;
    await openSearch();
    await measure('search-input-through-results-actionable', () => searchResults(shortSearch));
    await clearSearch();
    await measure('search-repeat-input-through-results-actionable', () => searchResults(shortSearch));
    await measure('search-hit-click-through-exact-message-visible', () => locateSearchHit(shortSearch));
    if (recording) await shot('search-exact-result-and-message');
    await closeSearch();
    const draft = await measure('new-draft-through-provider-model-catalog-ready', async () => {
      const id = await createDraft(); await catalogueReady(); await closePicker(); return id;
    });
    const first = await measure('runtime-first-send-through-owner-model-ready', () => newRuntime('P5_QUICK', draft));
    await measure('model-switch-to-secondary-through-native-readback', () => switchModel(first, SECOND_MODEL));
    await measure('model-switch-back-through-native-readback', () => switchModel(first, MODEL));
    if (recording) await shot('runtime-owner-model-ready');
    await measure('project-A-to-B-through-actionable', () => switchProject(fixture.projects[1]));
    await measure('project-B-to-A-through-actionable', () => switchProject(fixture.projects[0]));
    check(OWNER_KEYS.every(key => ((first.owner || {})[key] === undefined ? false : true)), 'initial owner complete');
    const retained = (await api()).items.find(item => item.conversationId === first.id);
    check(OWNER_KEYS.every(key => retained?.owner?.[key] === first.owner[key]), 'A to B to A preserves independent runtime owner');
    await measure('history-click-through-first-paint', () => history(fixture.projects[0]));
    if (recording) await shot('long-history-first-paint');
    await measure('long-history-real-wheel-scroll', scrollHistory);
    const backgrounds = [];
    for (let index = 0; index < 2; index++) backgrounds.push(await measure('background-runtime-' + index + '-through-model-ready', () => newRuntime('P5_BACKGROUND_' + index)));
    const running = (await api()).items.filter(item => backgrounds.some(background => background.id === item.conversationId));
    check(running.length === 2 && running.every(item => item.activity === 'running' && ownerValid(item.owner)), 'two concurrent independent background responses');
    check(backgrounds[0].owner.runtimeId !== backgrounds[1].owner.runtimeId && backgrounds[0].owner.sessionId !== backgrounds[1].owner.sessionId, 'background runtimes have independent native identities');
    await measure('history-first-paint-during-two-background-responses', () => history(fixture.projects[0]));
    await measure('history-scroll-during-two-background-responses', scrollHistory);
    const selectedBeforeSearch = await selected();
    await openSearch();
    await measure('search-input-through-results-during-two-background-responses', async () => {
      const before = (await api()).items;
      check(backgrounds.every(background => before.find(item => item.conversationId === background.id)?.activity === 'running'
        && OWNER_KEYS.every(key => before.find(item => item.conversationId === background.id)?.owner?.[key] === background.owner[key])), 'both background owners running before search input');
      await searchResults(fixture.projects[0].histories.find(item => item.kind === 'long').search);
      const after = (await api()).items;
      check(backgrounds.every(background => after.find(item => item.conversationId === background.id)?.activity === 'running'
        && OWNER_KEYS.every(key => after.find(item => item.conversationId === background.id)?.owner?.[key] === background.owner[key])), 'both background owners remain running after actionable search results');
    });
    if (recording) await shot('search-during-two-background-responses');
    await closeSearch();
    check(await selected() === selectedBeforeSearch, 'closing background search preserves selected long history for hot restart');
    if (recording) { await shot('two-background-history-scroll'); await sleep(1500); }
    fs.writeFileSync(path.join(fixture.control, 'release-background'), 'yes');
    await until(async () => { const rows = (await api()).items; return backgrounds.every(background => rows.find(item => item.conversationId === background.id)?.activity === 'idle'); }, 'background_settled');
    const rows = (await api()).items;
    check(backgrounds.every(background => OWNER_KEYS.every(key => rows.find(item => item.conversationId === background.id)?.owner?.[key] === background.owner[key])), 'late background completion preserves each full owner');
    check(report.errors.length === 0, 'renderer process survives all desktop operations');
    report.observations.push({ operation: 'final-owner-identities', first, backgrounds });
    // The last real history selection is retained through the normal app quit;
    // only an audit marker is added, never a synthetic session/selection state.
    const selectedId = await selected(), selectedItem = (await api()).items.find(item => item.conversationId === selectedId);
    check(selectedItem?.nativeSessionId === fixture.projects[0].histories.find(item => item.kind === 'long').id, 'hot restart target is the currently selected native long history');
    const marker = crypto.randomUUID();
    await read(`localStorage.setItem(${JSON.stringify(PROFILE_MARKER)},${JSON.stringify(marker)});true`);
    writeJson(path.join(directory, 'restart-contract.json'), { marker, conversationId: selectedId, nativeSessionId: selectedItem.nativeSessionId, previousBackendInstance: first.owner.backendInstance,
      profile: fixture.profile, origin: new URL(win.webContents.getURL()).origin, scope: 'Same fixture, local profile and HTTP origin after all cold processes have exited; OS page cache unchanged. Native JSONL remains authoritative.' });
    if (stopRecording) { await stopRecording(); stopRecording = null; }
    report.completed = true; save();
  } catch (error) {
    if (launchOperation) report.timings.push(launchTiming(false));
    report.failure = error.message; save(); if (win && !win.isDestroyed()) try { await shot('failure'); } catch {}
  } finally {
    if (win && !win.isDestroyed()) win.webContents.debugger.removeListener('message', searchNetwork);
    if (stopRecording) try { await stopRecording(); } catch {}
    if (recorder && !recorder.isDestroyed()) recorder.destroy();
    if (win && !win.isDestroyed()) try { for (const item of (await api()).items || []) if (item.owner) await api({ action: 'close', owner: item.owner }); } catch {}
    save(); fs.writeFileSync(path.join(directory, prefix + 'observations-complete'), 'yes');
    const end = Date.now() + 30000; while (!fs.existsSync(path.join(directory, prefix + 'allow-shutdown')) && Date.now() < end) await sleep(50);
    app.quit(); setTimeout(() => app.exit(report.completed ? 0 : 1), 10000).unref();
  }
}
async function main() {
  assert.equal(process.argv.includes('--no-sandbox'), false, 'never disable Chromium sandbox');
  if (process.argv.includes('--check-driver')) {
    const vm = require('node:vm'); new vm.Script(fs.readFileSync(__filename, 'utf8')); new vm.Script('(' + fakePi.toString() + ')');
    new vm.Script(fixtureSdk(MODELS).replaceAll('export ', ''));
    const firstProject = path.join(os.tmpdir(), 'pi-gui-p5-desktop-contract-one/project-A'), secondProject = path.join(os.tmpdir(), 'pi-gui-p5-desktop-contract-two/project-A');
    const body = Buffer.from('{"type":"message","message":{"role":"user","content":"BODY retains C:\\\\TEMP and Chinese 正文"}}\r\n');
    const bytes = project => Buffer.concat([Buffer.from(JSON.stringify({ type: 'session', version: 3, id: 'fixture', cwd: project }) + '\n'), body]);
    const first = historyFingerprint(bytes(firstProject), firstProject), second = historyFingerprint(bytes(secondProject), secondProject);
    assert.notEqual(first.physicalSha256, second.physicalSha256);
    assert.equal(first.logicalSha256, second.logicalSha256); assert.equal(first.logicalBytes, second.logicalBytes);
    assert.equal(first.bodySha256, sha(body)); assert.equal(second.bodyBytes, body.length);
    const modified = Buffer.concat([bytes(firstProject), Buffer.from(' ')]);
    assert.notEqual(historyFingerprint(modified, firstProject).logicalSha256, first.logicalSha256);
    assert.throws(() => historyFingerprint(bytes(firstProject), secondProject));
    assert.match(WINDOWS_PI_SHIM, /%~dp0cli\.cjs/); assert.match(WINDOWS_PI_SHIM, /%P5_DESKTOP_NODE%/);
    assert.equal(new Set(MODELS.map(model => model.provider + '/' + model.id)).size, 2);
    assert.notEqual(MODEL.id, SECOND_MODEL.id); assert.notEqual(MODEL.provider, SECOND_MODEL.provider);
    assert.match(fakePi.toString(), /currentModel = chosen/); assert.match(fixtureSdk(MODELS), /refreshOnCreate!==false/);
    const metrics = count => summary(Array.from({ length: count }, (_unused, index) => ({ timings: [{ operation: 'contract', completed: true, wallMs: index + 1 }] }))).contract;
    assert.deepEqual([metrics(30).p50, metrics(30).p95, metrics(30).p99, metrics(30).p99Evidence], [15.5, 29, null, 'insufficient']);
    assert.deepEqual([metrics(100).p50, metrics(100).p95, metrics(100).p99, metrics(100).p99Evidence], [50.5, 95, 99, 'empirical']);
    let accountingChecks = 0;
    const contract = async run => { await run(); accountingChecks++; };
    const good = index => ({ completed: true, index, fixture: { logicalInputSha256: 'same' }, timings: [
      { operation: 'first', completed: true, wallMs: index + 1 }, { operation: 'contract', completed: true, wallMs: index + 1 }] });
    const newReport = samplesRequested => ({ samplesRequested, attempted: 0, succeeded: 0, failed: 0, samples: [] });
    await contract(async () => {
      const report = newReport(3), launched = [], saved = [];
      await collectSamples(report, async index => { launched.push(index); if (index === 1) throw Object.assign(Error('product failure'), {
        recoverableSample: true, desktopSample: { ...good(index), completed: false, timings: [good(index).timings[0], { operation: 'contract', completed: false, wallMs: 90000 }] } }); return good(index);
      }, () => saved.push(JSON.parse(JSON.stringify(report))));
      assert.deepEqual(launched, [0, 1, 2]); assert.deepEqual([report.attempted, report.succeeded, report.failed], [3, 2, 1]);
      assert.deepEqual(saved.map(value => value.attempted), [1, 2, 3]); assert.equal(report.samples[1].failure, 'product failure');
      const result = summary(report.samples);
      assert.deepEqual([result.contract.count, result.contract.failed, result.contract.p50, result.contract.p95, result.contract.p99], [2, 1, 2, 3, null]);
      assert.deepEqual(result.contract.failedDurationsMs, [90000]); assert.equal(result.contract.sampleEvidence, 'insufficient');
      assert.equal(result.first.count, 3, 'completed operation in a failed sample remains valid');
      assert.equal(result[OPERATIONS[0]].notReached, 3); assert.equal(result[OPERATIONS[0]].p50, null);
    });
    for (const mode of ['cleanup', 'identity', 'success-fixture-drift', 'failed-fixture-drift']) await contract(async () => {
      const report = newReport(3), launched = [];
      await assert.rejects(() => collectSamples(report, async index => {
        launched.push(index); const row = good(index); if (index !== 1) return row;
        if (mode.endsWith('fixture-drift')) row.fixture.logicalInputSha256 = 'drift';
        if (mode === 'success-fixture-drift') return row;
        throw Object.assign(Error(mode), { desktopSample: row, ...(mode === 'failed-fixture-drift' ? { recoverableSample: true } : {}) });
      }, () => {}));
      assert.deepEqual(launched, [0, 1]); assert.deepEqual([report.attempted, report.succeeded, report.failed], [2, 1, 1]);
      assert.equal(report.samples[1].timingIdentityConfirmed, false); assert.equal(summary(report.samples).contract.count, 1);
    });
    await contract(() => {
      const identity = { sandbox: true, nodeIntegration: false, contextIsolation: true, backendProduction: true, noSandboxSwitch: false, packaged: false };
      assert.doesNotThrow(() => assertPhase({ completed: true, identity }, { packaged: false }, { code: 0 }));
      assert.throws(() => assertPhase({ completed: false, identity, failure: 'product failure' }, { packaged: false }, { code: 1 }), error => error.recoverableSample === true);
      for (const changed of [null, { ...identity, sandbox: false }, { ...identity, backendProduction: false }, { ...identity, packaged: true }])
        assert.throws(() => assertPhase({ completed: false, identity: changed }, { packaged: false }, { code: 1 }), error => !error.recoverableSample);
      assert.throws(() => assertPhase({ completed: true, identity }, { packaged: false }, { code: 1 }), error => !error.recoverableSample);
    });
    await contract(async () => {
      const report = newReport(30); await collectSamples(report, async index => good(index), () => {});
      assert.deepEqual([report.attempted, report.succeeded, report.failed], [30, 30, 0]);
      assert.equal(summary(report.samples).contract.sampleEvidence, 'sufficient'); assert.equal(summary(report.samples).contract.p99, null);
      assert.equal(new Set(OPERATIONS).size, 22);
    });
    let searchChecks = 0;
    const searchContract = async run => { await run(); searchChecks++; };
    const searchRows = [{ type: 'session', version: 3, id: 'native-search' }, ...Array.from({ length: 4 }, (_unused, index) => ({
      type: 'message', id: 'search-' + index, parentId: index ? 'search-' + (index - 1) : null,
      message: { role: index % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `EXACT_SEARCH_${index}\n\nActual body ${index}.` }] },
    }))];
    const expectedSearch = searchFixtureContract(searchRows, 'search-0');
    const searchResponse = () => ({ status: 200, data: { ok: true, query: expectedSearch.query, scope: 'active', hasProject: true,
      results: [{ id: 'opaque', sessionId: 'native-search', title: expectedSearch.title, archived: false,
        messageCount: 4, matchCount: expectedSearch.matches.length, matches: expectedSearch.matches.map(match => ({ ...match })) }] } });
    await searchContract(() => {
      assert.deepEqual(OPERATIONS.filter(name => name.startsWith('search-')), ['search-input-through-results-actionable',
        'search-repeat-input-through-results-actionable', 'search-hit-click-through-exact-message-visible',
        'search-input-through-results-during-two-background-responses']);
      assert.equal(expectedSearch.title, 'EXACT_SEARCH_0 Actual body 0.');
      assert.deepEqual(expectedSearch.matches.map(({ type, index, userIndex, messageId }) => ({ type, index, userIndex, messageId })), [
        { type: 'title', index: 0, userIndex: 0, messageId: null }, { type: 'user', index: 0, userIndex: 0, messageId: 'search-0' }]);
      assertSearchResponse(searchResponse(), expectedSearch);
    });
    for (const mutate of [value => value.data.results.push({}), value => value.data.results[0].matches.reverse(),
      value => { value.data.results[0].matches[1].messageId = 'wrong'; }, value => { value.data.results[0].title += ' wrong'; },
      value => { value.data.query += ' old'; }, value => { value.data.results[0].archived = true; }]) await searchContract(() => {
      const value = searchResponse(); mutate(value); assert.throws(() => assertSearchResponse(value, expectedSearch));
    });
    await searchContract(() => {
      const later = searchFixtureContract(searchRows, 'search-2');
      assert.deepEqual([later.messageId, later.userIndex, later.matches.length], ['search-2', 1, 1]);
      const flattened = searchRows.map(row => row.type === 'message' ? { ...row, ...row.message, message: undefined } : row);
      assert.throws(() => searchFixtureContract(flattened, 'search-0'), 'fixture must preserve the actual nested native message shape');
      assert.equal(summary([{ timings: [] }])[OPERATIONS.find(name => name.startsWith('search-'))].notReached, 1);
    });
    await searchContract(async () => {
      const source = fs.readFileSync(__filename, 'utf8'), begin = source.indexOf('  const searchNetwork = ');
      const listenerSource = source.slice(begin, source.indexOf('  async function type(text)', begin));
      const searchTraffic = [], data = searchResponse().data, commands = [];
      const win = { webContents: { getURL: () => 'http://127.0.0.1:12345/', debugger: { sendCommand: async (command, args) => {
        commands.push({ command, args }); return { base64Encoded: true, body: Buffer.from(JSON.stringify(data)).toString('base64') };
      } } } };
      const listener = vm.runInNewContext(listenerSource + '\nsearchNetwork', { URL, Buffer, performance, win, searchTraffic });
      for (const url of ['https://invalid.test/api/sessions/search?q=x', 'http://127.0.0.1:12345/api/runtime-sessions'])
        listener(null, 'Network.requestWillBeSent', { requestId: 'irrelevant', request: { url } });
      assert.equal(searchTraffic.length, 0);
      const url = 'http://127.0.0.1:12345/api/sessions/search?' + new URLSearchParams({ q: expectedSearch.query, scope: 'active', project: firstProject });
      listener(null, 'Network.requestWillBeSent', { requestId: 'real-ui-request', request: { url } });
      listener(null, 'Network.responseReceived', { requestId: 'real-ui-request', response: { status: 200 } });
      listener(null, 'Network.loadingFinished', { requestId: 'real-ui-request' });
      await Promise.resolve(); await Promise.resolve();
      assert.equal(commands.length, 1); assert.equal(commands[0].command, 'Network.getResponseBody');
      assert.equal(commands[0].args.requestId, 'real-ui-request');
      assert.equal(searchTraffic[0].project, firstProject); assert.equal(searchTraffic[0].sequence, 1);
      assertSearchResponse(JSON.parse(JSON.stringify(searchTraffic[0])), expectedSearch);
    });
    for (const mode of ['action-and-metrics', 'metrics-only', 'metric-setup']) await contract(async () => {
      const source = fs.readFileSync(__filename, 'utf8'), begin = source.indexOf('  async function measure(operation, action) {');
      const measureSource = source.slice(begin, source.indexOf('  async function shot(name)', begin));
      const report = { timings: [] }, actionError = Error('original operation failed'), metricsError = Error('renderer metrics unavailable');
      let reads = 0, actions = 0, saves = 0;
      const measure = vm.runInNewContext('(' + measureSource + ')', { assert, performance, round, report,
        read: async () => { if (++reads === 1 && mode !== 'metric-setup') return true; throw metricsError; },
        painted: async () => {}, save: () => { saves++; } });
      await assert.rejects(() => measure('collector-fault', async () => { actions++; if (mode === 'action-and-metrics') throw actionError; }),
        error => error === (mode === 'action-and-metrics' ? actionError : metricsError));
      assert.equal(report.timings.length, 1); assert.equal(saves, 1);
      const row = report.timings[0];
      assert.equal(row.operation, 'collector-fault'); assert.equal(row.completed, false); assert.equal(row.metricsState, 'unknown');
      assert.ok(Number.isFinite(row.wallMs) && row.wallMs >= 0); assert.equal(row.rendererMaxGapMs, null);
      assert.equal(row.metricsError, metricsError.message); assert.equal(actions, mode === 'metric-setup' ? 0 : 1);
      if (mode === 'action-and-metrics') assert.equal(row.actionError, actionError.message);
      assert.equal(summary([{ timings: report.timings }])['collector-fault'].failed, 1);
    });
    console.log(`P5 full desktop driver: 3/3 syntax contracts, 16/16 fixture identity/launcher/model/quantile contracts, ${accountingChecks}/${accountingChecks} failure-accounting contracts and ${searchChecks}/${searchChecks} search contracts; no files written, Electron, build, Pi, model or benchmark started`); return;
  }
  if (process.argv.includes('--electron-observer')) return observe();
  if (process.argv.includes('--prepare')) return prepare();
  if (process.argv.includes('--run')) return run(arg('--run'), false);
  if (process.argv.includes('--record')) return run(arg('--record'), true);
  throw Error('Use --prepare --root <checkout-or-package> [--source <archive> --source-ref <SHA>] [--harness-root <checkout>] [--copy-electron], --run <world> --samples 30, --record <world>, or --check-driver');
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
