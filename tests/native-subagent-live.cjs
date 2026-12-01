/* Explicit real Pi/model acceptance. NOT part of npm test or CI.
 * All writes are in os.tmpdir. The no-opt-in guard precedes imports/fixtures.
 * Driver fault regression: node tests/native-subagent-live-driver.cjs (offline). */
'use strict';
if (process.env.PI_GUI_NATIVE_LIVE !== '1') {
  console.log('Native subagent live: skipped (requires explicit PI_GUI_NATIVE_LIVE=1)');
  process.exit(0);
}
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { fork, execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { prepareIsolatedModel } = require('./fixtures/native-subagent-live-config.cjs');
const { createRpcWaiters } = require('./fixtures/native-subagent-live-rpc.cjs');
const { windowsSnapshot, createTracker, descendants, workloadIdentity, waitForVerdict, waitForExit, stopObserved } = require('./fixtures/native-subagent-live-process.cjs');
const { nativeEntries, findFixtureSession, toolEvidence, liveHoldCall, mapBatch, validatePhases, observedWaiting, coordinateCancellation, transientHistory } = require('./fixtures/native-subagent-live-evidence.cjs');
const { readLocal, writeEvidence } = require('./fixtures/native-subagent-live-privacy.cjs');
const ROOT = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = file => fs.existsSync(file) ? sha(fs.readFileSync(file)) : null;
const MODEL = process.env.PI_GUI_NATIVE_MODEL || 'xingchiapi/gpt-6.1-sol';
const PROVIDER = process.env.PI_GUI_NATIVE_PROVIDER || 'magpie';
const backendOnly = process.env.PI_GUI_NATIVE_LIVE_BACKEND_ONLY === '1';
const cancellationOnly = process.env.PI_GUI_NATIVE_LIVE_CANCEL_ONLY === '1';
const checks = [], transitions = [], screenshots = [], eventCounts = {}, taskFacts = new Map(), rpcWaiters = createRpcWaiters();
let world, data, agent, project, base, backend, browser, streamController, processTracker, sourceFiles = [], key, workloadDigest;
let stdoutBytes = 0, stderrBytes = 0, primarySessionId, parentIdle = false, parentSettled = 0, currentStage = 'setup', backendSpawnFailed = false;
const report = { version: 2, startedAt: new Date().toISOString(), model: MODEL, provider: PROVIDER, checks, transitions, screenshots };
const fail = code => { throw Object.assign(Error(code), { safeCode: code }); };
function check(name, pass, detail = undefined) {
  checks.push({ name, pass: Boolean(pass), ...(detail === undefined ? {} : { detail }) });
  console.log((pass ? 'PASS ' : 'FAIL ') + name);
  if (!pass) fail('acceptance_check_failed');
}
async function until(fn, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (backendSpawnFailed || backend && (backend.exitCode !== null || backend.signalCode !== null)) fail('backend_exited');
    const value = await fn(); if (value) return value; await delay(500);
  }
  fail('condition_timeout');
}
function git(cwd, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  return execFileSync('git', ['-c', 'core.hooksPath=NUL', '-c', 'commit.gpgSign=false', '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', ...args], {
    cwd, env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(world, 'no-global'), GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
async function api(route, body) {
  const response = await fetch(base + route, { ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), signal: AbortSignal.timeout(60000) });
  const value = await response.json();
  if (!response.ok || value.ok === false) throw Object.assign(Error('http_request_failed'), { safeCode: /^[a-z0-9_-]{1,80}$/i.test(value.code) ? value.code : 'http_' + response.status });
  return value;
}
async function command(type, fields = {}) {
  const status = await api('/api/status'), id = 'native-live-' + randomUUID();
  const response = await fetch(base + '/api/command', { method: 'POST', headers: { 'content-type': 'application/json', 'x-pi-gui-owner': JSON.stringify(status.legacyOwner) }, body: JSON.stringify({ type, id, ...fields }), signal: AbortSignal.timeout(60000) });
  const result = await response.json(); if (!response.ok || result.ok !== true) fail('command_rejected');
  return id;
}
async function rpc(type, fields = {}) {
  const id = 'native-live-rpc-' + randomUUID(), status = await api('/api/status');
  return rpcWaiters.request(id, signal => fetch(base + '/api/command', { method: 'POST', headers: { 'content-type': 'application/json', 'x-pi-gui-owner': JSON.stringify(status.legacyOwner) }, body: JSON.stringify({ type, id, ...fields }), signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) }));
}
function observe(frame) {
  const event = frame.type === 'runtime_event' ? frame.event : frame;
  eventCounts[event.type] = (eventCounts[event.type] || 0) + 1;
  if (frame.type !== 'runtime_event' && event.type === 'response') rpcWaiters.deliver(event);
  if (frame.type !== 'runtime_event' && event.type === 'agent_start') parentIdle = false;
  if (frame.type !== 'runtime_event' && event.type === 'agent_settled') { parentIdle = true; parentSettled++; }
  if (event.type !== 'subagent_task' || !event.task?.taskId) return;
  const task = event.task, now = Date.now(), previous = taskFacts.get(task.taskId);
  if (!previous || task.revision > previous.task.revision) {
    if (!previous || task.state !== previous.task.state || task.waitReason !== previous.task.waitReason) {
      transitions.push({ taskId: task.taskId, state: task.state, waitReason: task.waitReason, at: new Date(now).toISOString(), revision: task.revision, code: task.errorCode || null });
      console.log('TASK ' + task.taskId.slice(0, 8) + ' ' + task.state + (task.errorCode ? ' ' + task.errorCode : ''));
    }
    taskFacts.set(task.taskId, { task, firstRunning: previous?.firstRunning || (task.state === 'running' ? now : null), terminalAt: previous?.terminalAt || (['completed', 'failed', 'cancelled', 'interrupted'].includes(task.state) ? now : null) });
  }
}
async function events() {
  streamController = new AbortController();
  const response = await fetch(base + '/api/events', { signal: streamController.signal });
  const reader = response.body.getReader(), decoder = new TextDecoder();
  void (async () => {
    let buffer = '';
    try { for (;;) { const part = await reader.read(); if (part.done) { if (!streamController.signal.aborted) report.streamFailure = 'ended'; break; } buffer += decoder.decode(part.value, { stream: true }); let i; while ((i = buffer.indexOf('\n\n')) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 2); for (const row of line.split('\n')) if (row.startsWith('data: ')) observe(JSON.parse(row.slice(6))); } } }
    catch (error) { if (!streamController.signal.aborted) report.streamFailure = error.name; }
  })();
}
function ledgers() {
  const directory = path.join(data, 'subagent-tasks');
  return fs.existsSync(directory) ? fs.readdirSync(directory).filter(name => /^[a-f0-9-]+\.json$/i.test(name)).map(name => JSON.parse(readLocal(world, path.join(directory, name)))) : [];
}
function conversations() { return JSON.parse(readLocal(world, path.join(data, 'conversations.json'))).items; }
function childHistory(task, { allowPending = false } = {}) {
  const record = conversations().find(row => row.conversationId === task.childConversationId);
  const fallback = allowPending && record?.sessionId && !record.sessionLocator
    ? findFixtureSession(world, path.join(agent, 'sessions'), record.sessionId) : null;
  const locator = record?.sessionLocator || fallback;
  if (!locator) {
    if (allowPending && record) return null;
    fail('child_history_unavailable');
  }
  const history = nativeEntries(world, locator);
  if (history.entries[0].id !== record.sessionId || path.resolve(history.cwd).toLowerCase() !== path.resolve(record.workspace.cwd).toLowerCase()) fail('child_session_identity_changed');
  return history;
}
const query = () => api('/api/subagents/query', { parent: { kind: 'classic', nativeSessionId: primarySessionId }, limit: 100 });
function taskInput(label, mode) {
  return { key: label, name: '真实长任务 ' + label, access: 'write', workspace: 'worktree', task: [
    'This is an authorized synthetic TEMP-fixture acceptance task. Do not touch another workspace or user data. Do not delegate.',
    mode === 'soak'
      ? 'Complete phases 1 through 12 in order. For EACH phase N, make a SEPARATE native bash call with command exactly: node workload.cjs ' + label + ' soak N (timeout exactly 60 seconds). Then make a native read call for result-' + label + '.json and verify phase N and verified true BEFORE the next bash call. Do NOT combine phases in one shell, loop or background process: separate model-directed calls test writer fairness.'
      : 'Use native bash to execute exactly node workload.cjs ' + label + ' hold 1 with timeout 960 seconds. Keep the foreground process attached; this is a cancellation test. Do not execute another command or claim success.',
    'Each soak phase replays and read-back-verifies 128-entry disk transactions every 200ms for 26 seconds. Twelve separate phases per child test genuine multi-turn model/tool operation, not a sleep. Other children share the Git common-dir shell scheduler; resource waits are expected. Do not shorten or modify workload.cjs or fake success.',
    ...(mode === 'soak' ? ['After phase 12, use native read to inspect result-' + label + '.json. Verify phase=12, elapsedMs > 300000, activeMs > 300000, verified true, transactions > 100000 and a SHA256 digest.',
      'Then use native write to create report-' + label + '.txt containing exactly NATIVE_' + label + '_VERIFIED followed by a newline. Final answer: NATIVE_' + label + '_VERIFIED and the measured elapsedMs/transactions. Do not claim success on cancellation.'] : []),
    'Task-private marker: CHILD_PRIVATE_' + label + '_ONLY.',
  ].join('\n') };
}
async function launchBatch(labels, mode) {
  const before = new Set(ledgers().flatMap(root => root.tasks).map(task => task.taskId));
  const inputs = labels.map(label => taskInput(label, mode)), settledBefore = parentSettled;
  parentIdle = false;
  await command('prompt', { message: [
    'Run this explicit native-subagent acceptance batch. Call gui_subagent_spawn exactly once with the following JSON. Do not execute child work yourself, do not change the model, and do not use an external subagent tool.', JSON.stringify({ tasks: inputs }),
    'After the spawn receipt, reply NATIVE_BATCH_LAUNCHED and finish this turn immediately. Do not wait or poll. When automatic child result messages arrive, briefly acknowledge their result and finish; never spawn replacements.',
    'Parent-only context marker PARENT_PRIVATE_DO_NOT_FORWARD_39c4; never add this marker or sibling task text to a delegated task.',
  ].join('\n') });
  const accepted = await until(async () => {
    let rows;
    try { rows = (await query()).tasks; }
    catch (error) {
      if (transientHistory(error?.safeCode)) return false;
      throw error;
    }
    rows = rows.filter(task => !before.has(task.taskId));
    if (rows.length >= labels.length) return rows;
    if (parentIdle && parentSettled > settledBefore) {
      const native = await rpc('get_entries'), tools = toolEvidence(native.entries || []);
      report.parentLaunch = { spawnCalls: tools.calls.filter(call => call.name === 'gui_subagent_spawn').length,
        failedToolResults: [...tools.results.values()].filter(item => item.isError === true).length, acceptedTasks: rows.length };
      fail('parent_settled_without_requested_batch');
    }
    return false;
  }, 180000);
  check('batch creates exactly ' + labels.length + ' native task records', accepted.length === labels.length);
  await until(() => {
    const facts = accepted.map(row => taskFacts.get(row.taskId));
    if (facts.some(row => ['failed', 'cancelled', 'interrupted', 'unknown'].includes(row?.task.state))) fail('child_start_failed');
    return facts.every(row => row?.firstRunning);
  }, 180000);
  const refreshed = (await query()).tasks.filter(task => accepted.some(row => row.taskId === task.taskId));
  const parentState = await rpc('get_state');
  const parent = nativeEntries(world, parentState.sessionFile);
  const mapped = mapBatch(labels, refreshed, { ledgerTasks: ledgers().flatMap(root => root.tasks), parentEntries: parent.entries, inputs, beforeTaskIds: before });
  check('batch label/key maps to unique tasks and conversations', mapped.size === labels.length);
  return mapped;
}
async function prepare() {
  if (process.platform !== 'win32') fail('windows_required');
  world = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-native-live-'));
  if (!path.relative(ROOT, world).startsWith('..')) fail('fixture_inside_repository');
  console.log('Native live fixture: ' + world);
  for (const name of ['agent', 'data', 'home', 'appdata', 'localappdata', 'tmp', 'project', 'evidence']) fs.mkdirSync(path.join(world, name));
  data = path.join(world, 'data'); agent = path.join(world, 'agent'); project = path.join(world, 'project');
  const [{ createPiLaunch }, { resolveAuthSdk }] = await Promise.all([import('../server/pi-launch.js'), import('../server/provider-auth-sdk.js')]);
  const launch = createPiLaunch({ getCwd: () => ROOT }), entry = launch.cliEntry();
  check('exact installed Pi package has a proven CLI entry', entry.ok === true);
  const sdkInfo = resolveAuthSdk(launch.packageDir()); if (!sdkInfo) fail('public_sdk_unavailable');
  const sourceAgent = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
  sourceFiles = ['models.json', 'settings.json'].map(name => ({ file: path.join(sourceAgent, name), before: digest(path.join(sourceAgent, name)) }));
  const authentication = await prepareIsolatedModel({ sourceModels: path.join(sourceAgent, 'models.json'), agent, provider: PROVIDER, modelId: MODEL, loadSdk: () => import(sdkInfo.entry) });
  key = authentication.key;
  report.authentication = { source: authentication.source, publicProviderSentinel: authentication.publicProviderSentinel };
  check('requested model resolves from non-executable isolated configuration', Boolean(key));
  fs.writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ defaultProvider: PROVIDER, defaultModel: MODEL, defaultThinkingLevel: 'off', packages: [], extensions: [], skills: [], promptTemplates: [], themes: [], retry: { enabled: false }, quietStartup: true }));
  fs.writeFileSync(path.join(data, 'projects.json'), JSON.stringify({ active: project, items: [{ path: project, name: 'Native Live Fixture' }] }));
  fs.writeFileSync(path.join(data, 'session-title-settings.json'), JSON.stringify({ version: 1, autoEnabled: false, enabledAt: new Date().toISOString(), revision: 1 }));
  fs.copyFileSync(path.join(ROOT, 'tests/fixtures/native-subagent-live-workload.cjs'), path.join(project, 'workload.cjs'));
  workloadDigest = digest(path.join(project, 'workload.cjs'));
  fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Synthetic native-subagent acceptance fixture\nUse only the files in this TEMP workspace. Do not read credentials, environment variables or other workspaces. Follow the assigned workload instructions; never modify the workload.\n');
  git(project, 'init', '-b', 'main'); git(project, 'config', 'user.name', 'Native Fixture'); git(project, 'config', 'user.email', 'fixture@example.invalid');
  git(project, 'config', 'core.autocrlf', 'false');
  git(project, 'add', '.'); git(project, 'commit', '-m', 'fixture baseline');
  report.identity = { head: git(ROOT, 'rev-parse', 'HEAD'), dirty: true, pi: entry.version, platform: process.platform, node: process.version,
    qualification: 'production-source-backend-real-Pi-real-model', browser: backendOnly ? 'omitted' : 'required',
    scenario: cancellationOnly ? 'cancel-and-parent-stop' : 'full', sourceDigests: {} };
  const sourceUnderTest = ['server.js', 'server/runtime-registry.js', 'server/runtime-subagent-reservation.js',
    'server/session-runtime.js', 'server/rpc-bridge.js', 'server/subagents/protocol.js', 'server/subagents/service.js',
    'server/subagents/conversation.js', 'server/subagents/workspace.js', 'extensions/pi-gui-subagents/index.js',
    'extensions/pi-gui-tool-guard/index.js', 'tests/native-subagent-live.cjs'];
  const fixtures = fs.readdirSync(path.join(ROOT, 'tests/fixtures')).filter(name => /^native-subagent-live-.*\.cjs$/.test(name));
  for (const file of [...sourceUnderTest, ...fixtures.map(name => 'tests/fixtures/' + name)]) report.identity.sourceDigests[file] = digest(path.join(ROOT, file));
  report.fixtureConfigBefore = { models: digest(path.join(agent, 'models.json')), settings: digest(path.join(agent, 'settings.json')) };
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const port = server.address().port; await new Promise(resolve => server.close(resolve));
  base = 'http://127.0.0.1:' + port;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^PI_GUI_|^GIT_|^(?:ELECTRON_RUN_AS_NODE|NODE_OPTIONS)$/i.test(name)));
  Object.assign(env, { HOME: path.join(world, 'home'), USERPROFILE: path.join(world, 'home'), APPDATA: path.join(world, 'appdata'), LOCALAPPDATA: path.join(world, 'localappdata'), TEMP: path.join(world, 'tmp'), TMP: path.join(world, 'tmp'), TMPDIR: path.join(world, 'tmp'), PI_GUI_NATIVE_FIXTURE_PARENT: os.tmpdir(), PI_GUI_NATIVE_LIVE_KEY: key, PI_CODING_AGENT_DIR: agent, PI_GUI_DATA: data, PI_GUI_LOG_DIR: path.join(world, 'logs'), PI_GUI_RUNTIME_DIR: path.join(world, 'runtime'), PI_CWD: project, PI_BIN: launch.identity().bin, PI_PROVIDER: PROVIDER, PI_MODEL: MODEL, PI_THINKING: 'off', PI_NO_CONTINUE: '1', PI_GUI_OPEN: '0', PI_GUI_OFFLINE: '1', PI_OFFLINE: '1', PORT: String(port), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(world, 'no-global') });
  backend = fork(path.join(ROOT, 'server.js'), ['--native-live-fixture=' + world], { cwd: world, env, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  backend.on('error', () => { backendSpawnFailed = true; });
  processTracker = createTracker({ pid: backend.pid, marker: '--native-live-fixture=' + world });
  backend.stdout.on('data', chunk => { stdoutBytes += chunk.length; }); backend.stderr.on('data', chunk => { stderrBytes += chunk.length; });
  await until(async () => { try { return (await api('/api/status')).piRunning; } catch { return false; } }, 90000);
  await events();
  const state = await until(async () => { try { const value = await rpc('get_state'); return value?.sessionId ? value : false; } catch { return false; } }, 90000);
  primarySessionId = state.sessionId;
  check('real parent RPC confirms the exact requested model', state.model?.provider === PROVIDER && state.model?.id === MODEL);
  await until(() => { try { return processTracker.capture().length >= 1; } catch (error) { if (error.safeCode === 'process_identity_unknown') fail(error.safeCode); return false; } }, 20000);
  if (!backendOnly) {
    browser = await require('./fixtures/native-subagent-live-browser.cjs')({ world, url: base + '/' });
    await browser.waitFor('document.querySelector(".composer textarea,#prompt")');
  }
}
async function startedHold(label, task) {
  const history = childHistory(task, { allowPending: true });
  if (!history) return false;
  const markerFile = path.join(history.cwd, 'started-' + label + '.json');
  if (!fs.existsSync(markerFile)) return false;
  const marker = JSON.parse(readLocal(world, markerFile));
  if (marker.workloadSha256 !== workloadDigest || sha(readLocal(world, path.join(history.cwd, 'workload.cjs'))) !== workloadDigest) fail('workload_source_changed');
  const call = liveHoldCall(history.entries, label);
  const all = windowsSnapshot(), family = processTracker.capture(all);
  const process = workloadIdentity(all, family, marker, label, 'hold');
  return { process, family: descendants(all, process), toolCallId: call.id, completedPriorShellCalls: call.completedPriorShellCalls };
}
async function exercise() {
  currentStage = 'three-long-tasks';
  const mapped = await launchBatch(['A', 'B', 'C'], 'soak'), selected = [...mapped.values()];
  await until(() => parentIdle, 90000);
  check('normal parent turn settles without stopping its children', selected.every(row => ['running', 'waiting'].includes(taskFacts.get(row.taskId).task.state)));
  if (browser) {
    await browser.waitFor('document.querySelectorAll(".thread .tl-native-subagent").length>=3');
    screenshots.push(await browser.screenshot('01-three-real-native-children-running'));
  }
  processTracker.capture();
  const end = Date.now() + 1200000;
  let fiveMinuteMark = false, nextSnapshot = 0;
  while (!selected.every(row => taskFacts.get(row.taskId)?.task.state === 'completed')) {
    if (Date.now() > end) fail('long_task_timeout');
    const failures = selected.map(row => taskFacts.get(row.taskId)?.task).filter(task => ['failed', 'cancelled', 'interrupted', 'unknown'].includes(task?.state));
    if (failures.length) { report.failedTaskCodes = failures.map(task => ({ taskId: task.taskId, state: task.state, code: task.errorCode })); fail('child_task_failed'); }
    const starts = selected.map(row => taskFacts.get(row.taskId).firstRunning);
    if (!fiveMinuteMark && Date.now() - Math.max(...starts) > 305000) {
      if (browser) screenshots.push(await browser.screenshot('02-three-children-after-five-minutes'));
      fiveMinuteMark = true;
      console.log('STAGE three task wall intervals exceed five minutes (includes tool/resource waits)');
    }
    if (Date.now() >= nextSnapshot) {
      try { processTracker.capture(); } catch (error) {
        report.processObservationFailure = error.safeCode || 'process_snapshot_unknown';
        if (error.observation) report.processIdentityObservation = error.observation;
        fail('process_identity_unknown');
      }
      nextSnapshot = Date.now() + 5000;
    }
    await delay(1000);
  }
  const rows = selected.map(row => taskFacts.get(row.taskId));
  report.longTasks = rows.map(({ task, firstRunning, terminalAt }) => ({ taskId: task.taskId, childConversationId: task.childConversationId, state: task.state, actualModel: task.actualModel, requestedModel: task.requestedModel, cleanup: task.cleanup, startedAt: new Date(firstRunning).toISOString(), endedAt: new Date(terminalAt).toISOString(), taskWallMs: terminalAt - firstRunning, modelInferenceMs: null,
    ...observedWaiting(transitions, task.taskId, new Date(terminalAt).toISOString()) }));
  for (const item of report.longTasks) { check('child task wall time exceeds five minutes', item.taskWallMs > 300000, { taskWallMs: item.taskWallMs }); check('child inherits exact provider/model', item.actualModel?.provider === PROVIDER && item.actualModel?.modelId === MODEL); }
  const overlapMs = Math.min(...rows.map(row => row.terminalAt)) - Math.max(...rows.map(row => row.firstRunning));
  check('three task wall intervals overlap for over five minutes (not model inference time)', overlapMs > 300000, { overlapMs });
  report.taskWallOverlapMs = overlapMs;
  await until(() => rows.every(row => ledgers().flatMap(root => root.tasks).find(task => task.taskId === row.task.taskId)?.cleanup === 'confirmed'), 60000);
  for (const [label, task] of mapped) {
    const history = childHistory(task), output = JSON.parse(readLocal(world, path.join(history.cwd, 'result-' + label + '.json')));
    const proof = validatePhases(history.entries, { label, cwd: history.cwd, sourceDigest: workloadDigest, workloadDigest: sha(readLocal(world, path.join(history.cwd, 'workload.cjs'))), finalOutput: output });
    check(label + ' proves 12 independent successful native bash phases, intervening reads and model rounds', proof.independentBashCalls === 12, proof);
    report.longTasks.find(row => row.taskId === task.taskId).nativeEvidence = proof;
    check(label + ' model-created report has exact fixture bytes', readLocal(world, path.join(history.cwd, 'report-' + label + '.txt')).toString() === 'NATIVE_' + label + '_VERIFIED\n');
    check(label + ' context excludes parent-private and sibling-private text', !history.text.includes('PARENT_PRIVATE_DO_NOT_FORWARD_39c4') && ['A', 'B', 'C'].filter(other => other !== label).every(other => !history.text.includes('CHILD_PRIVATE_' + other + '_ONLY')));
    const projected = await api('/api/subagents/history', { parent: { kind: 'classic', nativeSessionId: primarySessionId }, taskId: task.taskId, limit: 100 });
    check(label + ' production read-only history includes real child process', Array.isArray(projected.entries) && projected.entries.length > 2);
  }
  await until(() => selected.every(task => ledgers().flatMap(root => root.deliveries).some(item => item.taskId === task.taskId && item.state === 'recorded')), 90000);
  check('all three natural completions durably return to the parent', selected.every(task => ledgers().flatMap(root => root.deliveries).some(item => item.taskId === task.taskId && item.state === 'recorded')));
  await until(() => parentIdle, 90000);
  if (browser) screenshots.push(await browser.screenshot('03-three-real-native-children-completed'));
  await exerciseCancellation();
}
async function exerciseCancellation() {
  currentStage = 'cancel-and-parent-stop';
  const cancellable = await launchBatch(['D', 'E'], 'hold'); await until(() => parentIdle, 90000);
  const starts = new Map();
  const waitStarted = label => until(async () => {
    const value = await startedHold(label, cancellable.get(label));
    if (value) { starts.set(label, value); return true; }
    const state = taskFacts.get(cancellable.get(label).taskId)?.task.state;
    if (['failed', 'cancelled', 'interrupted', 'completed', 'unknown'].includes(state)) fail('hold_terminated_before_start');
    return false;
  }, 120000);
  report.cancellation = await coordinateCancellation({ labels: ['D', 'E'],
    waitAnyStarted: labels => until(async () => { for (const label of labels) { const value = await startedHold(label, cancellable.get(label)); if (value) { starts.set(label, value); return label; } } return false; }, 120000),
    waitStarted,
    capture: async label => {
      const current = await startedHold(label, cancellable.get(label));
      if (!current || current.toolCallId !== starts.get(label).toolCallId) fail('hold_identity_changed');
      (report.completedPriorShellCalls ||= {})[label] = current.completedPriorShellCalls;
      processTracker.add(current.family);
      return current.family;
    },
    cancel: async label => {
      const response = await api('/api/subagents/cancel', { parent: { kind: 'classic', nativeSessionId: primarySessionId }, taskIds: [cancellable.get(label).taskId] });
      check('single-task cancellation returns its correctly mapped terminal task', response.tasks.length === 1 && response.tasks[0].taskId === cancellable.get(label).taskId && response.tasks[0].state === 'cancelled');
    },
    cancelled: label => until(() => taskFacts.get(cancellable.get(label).taskId)?.task.state === 'cancelled', 60000),
    verifyExited: observed => waitForExit(observed),
    stop: async () => { processTracker.capture(); await command('abort'); },
  });
  check('started child cancellation and subsequent parent Stop confirm observed workload exits', report.cancellation.cancel.confirmed && report.cancellation.parentStop.confirmed);
  if (browser) screenshots.push(await browser.screenshot('04-isolated-cancel-and-parent-stop'));
  check('source project tracked files remain unchanged', git(project, 'status', '--porcelain', '--untracked-files=no') === '');
}
async function shutdown() {
  if (browser) report.browserCleanupConfirmed = await browser.close();
  streamController?.abort(); rpcWaiters.close();
  if (!backend) return;
  // Capture before the first abort, not after: abort may orphan the workload.
  let captureUnknown = false;
  try { processTracker.capture(); } catch { captureUnknown = true; }
  if (backend.exitCode === null && backend.signalCode === null && !backendSpawnFailed) {
    try { await command('abort'); } catch { report.abortRequestFailed = true; }
    async function ipc(action) {
      const id = action === 'prepare' ? 873001 : 873002;
      return new Promise((resolve, reject) => {
        const cleanup = () => { clearTimeout(timer); backend.removeListener('message', receive); };
        const timer = setTimeout(() => { cleanup(); reject(Error('shutdown_timeout')); }, 60000);
        const receive = value => { if (value.type !== 'app-update' || value.id !== id) return; cleanup(); resolve(value); };
        backend.on('message', receive);
        try { backend.send({ type: 'app-update', id, action }, error => { if (error) { cleanup(); reject(Error('shutdown_ipc_failed')); } }); }
        catch { cleanup(); reject(Error('shutdown_ipc_failed')); }
      });
    }
    try {
      const prepared = await ipc('prepare'); if (!prepared.ok) fail('shutdown_unconfirmed');
      await ipc('shutdown');
      await new Promise(resolve => { if (backend.exitCode !== null || backend.signalCode !== null) return resolve(); const timer = setTimeout(resolve, 10000); backend.once('exit', () => { clearTimeout(timer); resolve(); }); });
    } catch { report.shutdownFailure = true; }
  }
  let verdict;
  try { verdict = await waitForVerdict(() => processTracker.verify()); }
  catch { verdict = { observed: processTracker.observed.length, confirmed: false, unknown: 1 }; }
  report.processCleanup = { ...verdict, backendExitCode: backend.exitCode, confirmed: !captureUnknown && verdict.confirmed && backend.exitCode === 0 && verdict.observed >= 2 };
  if (!verdict.confirmed) report.forcedCleanup = await stopObserved(processTracker.observed);
}
(async () => {
  try {
    await prepare();
    if (cancellationOnly) await exerciseCancellation();
    else await exercise();
    report.exerciseCompleted = true;
  }
  catch (error) {
    report.failure = { stage: currentStage, name: error.name, code: /^[a-z][a-z0-9_]{0,80}$/.test(error.safeCode || '') ? error.safeCode : 'live_failure' };
    if (error.safeCode === 'process_identity_unknown' && error.observation) report.processIdentityObservation = error.observation;
    if (error.browserCleanupConfirmed !== undefined) report.browserCleanupConfirmed = error.browserCleanupConfirmed;
    console.error('Native live failed: ' + report.failure.stage + '/' + report.failure.code); process.exitCode = 1;
  } finally {
    try { await shutdown(); } catch (error) { report.cleanupError = error.name; process.exitCode = 1; }
    report.sourceConfigUnchanged = sourceFiles.every(item => digest(item.file) === item.before);
    report.fixtureConfigUnchanged = Boolean(agent && digest(path.join(agent, 'models.json')) === report.fixtureConfigBefore?.models && digest(path.join(agent, 'settings.json')) === report.fixtureConfigBefore?.settings);
    report.eventCounts = eventCounts; report.stdoutBytes = stdoutBytes; report.stderrBytes = stderrBytes;
    report.endedAt = new Date().toISOString(); report.passed = checks.filter(item => item.pass).length; report.failed = checks.filter(item => !item.pass).length;
    report.privacy = { rawDiagnosticPayloadSaved: false, originalAuthRead: false, credentialTransport: 'environment-only', fixtureScope: 'os.tmpdir', publicProviderSentinel: key === PROVIDER };
    report.completed = report.exerciseCompleted === true && report.failed === 0 && report.processCleanup?.confirmed === true
      && (backendOnly || report.browserCleanupConfirmed === true) && report.sourceConfigUnchanged && report.fixtureConfigUnchanged
      && !report.streamFailure && !report.cleanupError;
    let summary = { completed: false };
    try { if (world) summary = writeEvidence(world, report, key, PROVIDER); }
    catch { console.error('Native live evidence: privacy_unknown'); process.exitCode = 1; }
    console.log('Native subagent live: ' + report.passed + '/' + checks.length + '; completed=' + summary.completed + '; evidence=' + (world ? path.join(world, 'evidence') : 'none'));
    if (!summary.completed) process.exitCode = 1;
  }
})();
