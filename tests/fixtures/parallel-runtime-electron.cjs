/* Observation bootstrap: loads the unmodified production main, backend,
 * preload and renderer. No fake Pi, API replacement, SSE injection or registry
 * factory is used. Test driver calls only public HTTP/RPC/UI boundaries.
 */
// Pure checks consume only the same closed projections retained by the observer.
// Synthetic offline fixtures exercise these checks; they are never model evidence.
function outputDigest(text) { return require('node:crypto').createHash('sha256').update(text).digest('hex'); }
function sameOwner(actual, expected) {
  const identity = ['backendInstance', 'projectId', 'repoId', 'workspaceId', 'workspaceEpoch', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId'];
  return Boolean(actual && expected && ['backendInstance', 'conversationId', 'runtimeId', 'runtimeGeneration', 'sessionId']
    .every(key => typeof expected[key] === 'string' && expected[key].length > 0)
    && identity.every(key => Object.hasOwn(expected, key) && actual[key] === expected[key]));
}
function modelTurnProof(observed, owner, cursor, expectedOutput) {
  const own = observed.filter(event => Number.isSafeInteger(event.seq) && event.seq > cursor && sameOwner(event.owner, owner));
  const start = own.find(event => event.type === 'agent_start'), settled = own.find(event => event.type === 'agent_settled');
  const turn = own.filter(event => start && event.seq >= start.seq && (!settled || event.seq <= settled.seq));
  const starts = turn.filter(event => event.type === 'tool_execution_start'), ends = turn.filter(event => event.type === 'tool_execution_end');
  const hasId = event => typeof event.toolCallId === 'string' && event.toolCallId.length > 0;
  const idMode = starts.every(hasId) && ends.every(hasId), noIdMode = !starts.some(hasId) && !ends.some(hasId);
  let pairs;
  if (idMode) {
    pairs = starts.map(event => ({ start: event, ends: ends.filter(end => end.toolCallId === event.toolCallId && end.toolName === event.toolName && end.seq > event.seq) }));
  } else if (noIdMode) {
    // Production SSE deliberately drops tool call ids outside its closed wire-id
    // charset (real Pi ids contain '|'). Pair then only by same tool name, order,
    // and exactly-once consumption, never by guessed identity.
    const used = new Set();
    pairs = starts.map(start => {
      const end = ends.find((candidate, index) => !used.has(index) && candidate.seq > start.seq && candidate.toolName === start.toolName);
      if (end) used.add(ends.indexOf(end));
      return { start, ends: end ? [end] : [] };
    });
    pairs.push(...[...ends.keys()].filter(index => !used.has(index)).map(index => ({ start: null, ends: [] })));
  } else {
    pairs = starts.map(() => ({ start: null, ends: [] }));
  }
  const toolPairsComplete = starts.length === ends.length && (idMode ? new Set(starts.map(event => event.toolCallId)).size === starts.length : noIdMode)
    && pairs.every(pair => pair.start && pair.ends.length === 1);
  const completed = pairs.filter(pair => pair.ends.length === 1 && pair.ends[0].isError === false);
  const assistant = turn.findLast(event => event.type === 'message_end' && event.messageRole === 'assistant');
  const agentEnd = turn.findLast(event => event.type === 'agent_end');
  const terminalSequenceValid = Boolean(start && assistant && agentEnd && settled && start.seq < assistant.seq && assistant.seq < agentEnd.seq
    && agentEnd.seq < settled.seq && own.filter(event => event.type === 'agent_start').length === 1
    && own.filter(event => event.type === 'agent_end').length === 1 && own.filter(event => event.type === 'agent_settled').length === 1
    && !own.some(event => event.failureClass || event.stopReason === 'error' || event.stopReason === 'aborted' || event.outcome === 'failed')
    && ends.every(event => event.seq < assistant.seq));
  return { owner, outputMatches: terminalSequenceValid && assistant.messageHash === outputDigest(expectedOutput)
      && assistant.messageBytes === Buffer.byteLength(expectedOutput),
    outputBytes: assistant?.messageBytes ?? null, outputSha256: assistant?.messageHash ?? null,
    toolNames: starts.map(event => event.toolName), completedTools: completed.map(pair => pair.start.toolName),
    toolErrors: ends.filter(event => event.isError !== false).length, toolPairsComplete,
    writeThenRead: toolPairsComplete && completed.some(write => write.start.toolName === 'write'
      && completed.some(read => read.start.toolName === 'read' && write.ends[0].seq < read.start.seq)),
    settled: terminalSequenceValid, firstStartSeq: start?.seq ?? null, settledSeq: settled?.seq ?? null,
    startedAt: start?.at ?? null, settledAt: settled?.at ?? null };
}
function historyProof(history, sessionId, expectedOutput) {
  const messages = Array.isArray(history?.messages) ? history.messages : [];
  const assistantIndex = messages.findLastIndex(message => message.role === 'assistant');
  const userIndex = messages.findLastIndex((message, index) => index < assistantIndex && message.role === 'user');
  const assistantText = messages[assistantIndex]?.text;
  const items = (history?.toolSummary?.items || []).filter(item => Number.isSafeInteger(item.messagePosition)
    && item.messagePosition > userIndex && item.messagePosition <= assistantIndex);
  return { sessionMatches: history?.ok === true && history.sessionId === sessionId,
    assistantMatches: typeof assistantText === 'string' && assistantText === expectedOutput && assistantIndex === messages.length - 1 && userIndex >= 0,
    assistantSha256: typeof assistantText === 'string' ? outputDigest(assistantText) : null, messageCount: messages.length,
    nativeToolsConfirmed: history?.truncated === false && history.toolSummary?.uncertain === false
      && ['write', 'read'].every(name => items.some(item => item.toolName === name && item.source === 'confirmed' && item.status === 'completed'))
      && items.every(item => item.source === 'confirmed' && item.status === 'completed'),
    toolNames: items.map(item => item.toolName) };
}
function historyMatches(proof) { return proof.sessionMatches && proof.assistantMatches && proof.nativeToolsConfirmed; }
function overlapProof(observed, owners, states) {
  const independent = ['sessionId', 'runtimeId', 'runtimeGeneration', 'conversationId'].every(key => new Set(owners.map(owner => owner[key])).size === owners.length);
  const starts = owners.map(owner => observed.find(event => event.type === 'agent_start' && sameOwner(event.owner, owner)));
  const allStreaming = states.length === owners.length && states.every((state, index) => state?.ok === true
    && state.data?.sessionId === owners[index].sessionId && state.data.isStreaming === true);
  const allActive = starts.every((start, index) => start && !observed.some(event => sameOwner(event.owner, owners[index])
    && event.seq > start.seq && ['agent_end', 'agent_settled'].includes(event.type)));
  return { count: owners.length, independent, allStreaming, allActive, starts: starts.map(event => event?.at ?? null),
    eventObserved: starts.every(Boolean), observedAllActiveAt: Date.now() };
}
// Offline syntax check for every literal renderer expression and both
// HTTP request shapes. This deliberately accepts only literal call arguments: adding
// a new dynamic expression requires extending the checker, not silently
// excluding it. No Electron/Pi/config/network is loaded by this mode.
function validateRendererScripts() {
  const vm = require('node:vm');
  const source = require('node:fs').readFileSync(__filename, 'utf8');
  const literals = [...source.matchAll(/\bread\s*\(\s*(`(?:\\[\s\S]|[^`])*`|'(?:\\.|[^'\\])*')/g)];
  const expected = [...source.matchAll(/\bread\s*\(/g)].length - 1; // declaration
  if (literals.length !== expected) throw Error('renderer_check_unsupported_call');
  const sample = { selector: '#runtimeView textarea[data-probe="a\\b"]', sendSelector: '#runtimeView .rtc-send',
    id: 'fixture-conversation', ids: ['fixture-B', 'fixture-C'], projects: ['C:/Temp/pi-parallel-live-fixture/project-one', 'C:/Temp/pi-parallel-live-fixture/project-two'], world: 'C:\\Temp\\pi-parallel-live-quote\'fixture',
    route: '/api/runtime-sessions', theme: 'dark', providerLabel: 'fixture-provider', beforeReload: [{ conversationId: 'fixture-B', runtimeId: 'fixture-runtime' }],
    owner: { conversationId: 'fixture-conversation', sessionId: 'fixture-session', runtimeId: 'fixture-runtime', runtimeGeneration: 'fixture-generation' },
    label: 'fixture menu item', inputSelector: '#runtimeView textarea', draft: 'Fixture draft', title: 'Fixture title',
    row: '.pj-sess[data-conversation-id="fixture-conversation"]', titleSelector: '.pj-sess-title', beforeTitle: 'Original title',
    scrollSelector: '#runtimeView .rtc-output', markerText: 'B_DONE', ownerC: { conversationId: 'fixture-C' },
    finalOwner: { conversationId: 'fixture-conversation', runtimeId: 'fixture-runtime', runtimeGeneration: 'fixture-generation' }, sameOwner };
  let templateIndex = 0;
  for (const body of [null, { action: 'read', owner: { sessionId: 'fixture-session' }, command: { type: 'get_state' } }]) {
    for (const [literal] of literals.map(match => [match[1]])) {
      try {
        const script = new vm.Script(literal).runInNewContext({ ...sample, body }, { timeout: 1000 });
        new vm.Script(script);
      } catch { throw Error('renderer_template_' + templateIndex); }
      templateIndex++;
    }
  }
  return { templates: literals.length, variants: literals.length * 2 };
}
async function closeRuntimeOwners(call) {
  let confirmed = true; const codes = [];
  try {
    const snapshot = await call();
    if (!Array.isArray(snapshot.items)) confirmed = false;
    for (const item of snapshot.items || []) if (item.owner) {
      const closed = await call({ action: 'close', owner: item.owner });
      if (closed.ok !== true) { confirmed = false; codes.push(closed.code === 'cleanup_pending' ? 'cleanup_pending' : 'close_rejected'); }
    }
    const remaining = await call();
    if (!Array.isArray(remaining.items) || remaining.items.some(item => item.owner)) confirmed = false;
  } catch { confirmed = false; codes.push('close_exception'); }
  return { confirmed, codes };
}
async function runOfflineSafetyChecks() {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
  const assert = require('node:assert/strict'), cp = require('node:child_process'), { createHash } = require('node:crypto');
  const root = path.resolve(__dirname, '../..'), source = fs.readFileSync(path.join(root, 'tests/parallel-runtime-live.cjs'), 'utf8');
  const temp = require('./test-temp.cjs').testTemp('pi-parallel-driver-safety-', { evidence: true });
  const checks = [], verify = (name, fn) => { fn(); checks.push({ name, pass: true }); };
  const env = { ...process.env, GIT_DIR: path.join(temp, 'outside/.git'), GIT_WORK_TREE: path.join(temp, 'outside'),
    GIT_INDEX_FILE: path.join(temp, 'outside-index'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: temp,
    git_config_parameters: "'core.hooksPath=hostile'", GIT_CONFIG: path.join(temp, 'outside-config') };
  const helpers = source.split('// SAFETY_HELPERS_BEGIN')[1].split('\n').slice(1).join('\n').split('// SAFETY_HELPERS_END')[0];
  const h = vm.runInNewContext(helpers + '\n({gitEnv,git,phaseValid,acceptanceComplete,qualification,requiredChecks,sandboxCheck,sameProcess,canTerminate,processFamily})',
    { process: { env }, path, execFileSync: cp.execFileSync, createHash });
  verify('default off exits before imports', () => {
    const stop = Symbol('exit'); let imports = 0, exit;
    try { vm.runInNewContext(source.slice(0, source.indexOf("const fs = require")), {
      process: { env: {}, exit(code) { exit = code; throw stop; } }, console: { log() {} }, require() { imports++; },
    }); } catch (error) { assert.equal(error, stop); }
    assert.equal(exit, 0); assert.equal(imports, 0);
  });
  verify('all inherited Git overrides cleared including mixed case', () => {
    const clean = h.gitEnv(temp, env);
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_COUNT', 'GIT_CONFIG', 'git_config_parameters']) assert.equal(clean[key], undefined);
    assert.equal(clean.GIT_ALLOW_PROTOCOL, ''); assert.equal(clean.GIT_CONFIG_NOSYSTEM, '1');
  });
  verify('real TEMP Git cannot redirect config/index or invoke hooks', () => {
    const outside = path.join(temp, 'outside'), inside = path.join(temp, 'inside'); fs.mkdirSync(outside); fs.mkdirSync(inside);
    h.git(outside, 'init', '-b', 'main'); h.git(outside, 'config', 'user.name', 'Outside Fixture');
    const before = fs.readFileSync(path.join(outside, '.git/config'));
    h.git(inside, 'init', '-b', 'main'); h.git(inside, 'config', 'user.name', 'Inside Fixture'); h.git(inside, 'config', 'user.email', 'fixture@example.invalid');
    const hook = path.join(inside, '.git/hooks/pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\nexit 97\n'); fs.chmodSync(hook, 0o755);
    fs.writeFileSync(path.join(inside, 'fixture.txt'), 'synthetic'); h.git(inside, 'add', '.'); h.git(inside, 'commit', '-m', 'fixture baseline');
    assert.deepEqual(fs.readFileSync(path.join(outside, '.git/config')), before);
    assert.equal(fs.existsSync(path.join(temp, 'outside-index')), false);
    assert.equal(h.git(inside, 'config', '--get', 'user.name'), 'Inside Fixture');
  });
  const valid = (phase, sandboxMode = 'normal') => ({ phase, sandboxMode, completed: true, failed: 0, endedAt: new Date().toISOString(), exit: { code: 0, signal: null },
    cleanup: { confirmed: true }, processCleanup: { confirmed: true },
    checks: [h.sandboxCheck[sandboxMode], ...h.requiredChecks.common, ...h.requiredChecks[phase]].map(name => ({ name, pass: true })) });
  verify('complete explicit phase is accepted', () => assert.equal(h.phaseValid(valid('recovery'), 'recovery'), true));
  verify('source no-sandbox measurements never qualify as normal sandbox evidence', () => {
    const fallback = [valid('exercise', 'source-no-sandbox'), valid('recovery', 'source-no-sandbox')];
    const result = h.qualification(fallback, ['exercise', 'recovery'], true);
    assert.equal(result.fullSourceNoSandboxAcceptance, true);
    assert.equal(result.fullLiveAcceptance, false);
    assert.equal(h.phaseValid({ ...fallback[0], sandboxMode: 'normal' }, 'exercise'), false);
  });
  for (const [name, mutate] of [
    ['missing failed count', report => { delete report.failed; }], ['missing ended marker', report => { delete report.endedAt; }],
    ['unfinished phase', report => { report.completed = false; }], ['nonzero exit', report => { report.exit.code = 1; }],
    ['signal exit', report => { report.exit = { code: null, signal: 'SIGTERM' }; }], ['missing required check', report => { report.checks.pop(); }],
    ['failed check', report => { report.checks[0].pass = false; }], ['unconfirmed public close', report => { report.cleanup.confirmed = false; }],
    ['unconfirmed process exit', report => { report.processCleanup.confirmed = false; }],
  ]) verify('fail closed: ' + name, () => { const report = valid('recovery'); mutate(report); assert.equal(h.phaseValid(report, 'recovery'), false); });
  // Exercise the runner's actual loop tail, not a copied transition predicate.
  const transition = source.slice(source.indexOf('// The next app must not overlap'), source.indexOf('\n  }\n  const expectedPhases'));
  assert.ok(transition.includes('break;'), 'runner phase transition must be located');
  for (const [name, mutate, expected] of [
    ['unconfirmed process family', report => { report.processCleanup.confirmed = false; }, 'exercise'],
    ['unconfirmed public close', report => { report.cleanup.confirmed = false; }, 'exercise'],
    ['missing phase evidence', report => { report.checks.pop(); }, 'exercise'],
    ['complete confirmed phase', () => {}, 'exercise,recovery'],
  ]) {
    const report = valid('exercise'); mutate(report);
    const entered = await vm.runInNewContext('(async () => { const entered = []; for (const phase of ["exercise", "recovery"]) { entered.push(phase); const exit = report.exit;\n' + transition + '\n} return entered.join(","); })()',
      { report, phaseValid: h.phaseValid, sleep: async () => {} });
    verify('phase transition respects ' + name, () => assert.equal(entered, expected));
  }
  verify('missing recovery cannot qualify complete', () => assert.equal(h.acceptanceComplete([valid('exercise')], ['exercise', 'recovery'], true), false));
  verify('privacy scan failure cannot qualify complete', () => assert.equal(h.acceptanceComplete([valid('exercise'), valid('recovery')], ['exercise', 'recovery'], false), false));
  verify('complete preflight qualifies only preflight', () => {
    const result = h.qualification([valid('preflight')], ['preflight'], true);
    assert.equal(result.completed, true); assert.equal(result.preflightComplete, true); assert.equal(result.fullLiveAcceptance, false);
  });
  verify('preflight cannot substitute for full exercise/recovery', () => assert.equal(h.qualification([valid('preflight')], ['exercise', 'recovery'], true).fullLiveAcceptance, false));
  verify('failed preflight cannot qualify', () => {
    const report = valid('preflight'); report.failed = 1; assert.equal(h.qualification([report], ['preflight'], true).completed, false);
  });
  verify('preflight with missing output or tool evidence cannot qualify', () => {
    for (const missing of h.requiredChecks.preflight) {
      const report = valid('preflight'); report.checks = report.checks.filter(check => check.name !== missing);
      assert.equal(h.phaseValid(report, 'preflight'), false);
    }
  });
  verify('recovery without real resumed model evidence cannot qualify', () => {
    const report = valid('recovery'); report.checks = report.checks.filter(check => !check.name.includes('genuine start'));
    assert.equal(h.qualification([valid('exercise'), report], ['exercise', 'recovery'], true).fullLiveAcceptance, false);
  });
  verify('only continuous complete exercise/recovery qualifies full acceptance', () => assert.equal(h.qualification([valid('exercise'), valid('recovery')], ['exercise', 'recovery'], true).fullLiveAcceptance, true));
  verify('five-session overlap requires five real owner-scoped active starts and RPC readbacks', () => {
    const owners = 'ABCDE'.split('').map(label => ({ backendInstance: 'backend', projectId: label, repoId: null,
      workspaceId: label, workspaceEpoch: 'epoch', conversationId: label, runtimeId: 'runtime-' + label,
      runtimeGeneration: 'generation-' + label, sessionId: 'native-' + label }));
    const observed = owners.map((owner, index) => ({ owner, type: 'agent_start', seq: index + 1, at: index + 1 }));
    const states = owners.map(owner => ({ ok: true, data: { sessionId: owner.sessionId, isStreaming: true } }));
    const qualifies = proof => proof.count === 5 && proof.independent && proof.allStreaming && proof.allActive && proof.eventObserved;
    assert.equal(qualifies(overlapProof(observed, owners, states)), true);
    assert.equal(qualifies(overlapProof(observed.slice(0, 3), owners, states)), false);
    assert.equal(qualifies(overlapProof(observed.map((event, index) => index === 4 ? { ...event, owner: owners[0] } : event), owners, states)), false);
    assert.equal(qualifies(overlapProof(observed, owners, states.slice(0, 4))), false);
    assert.equal(qualifies(overlapProof([...observed, { owner: owners[4], type: 'agent_settled', seq: 6 }], owners, states)), false);
    assert.equal(qualifies(overlapProof(observed, owners, states.map((state, index) => index === 4 ? { ...state, data: { ...state.data, isStreaming: false } } : state))), false);
    assert.equal(qualifies(overlapProof(observed, [...owners.slice(0, 4), owners[0]], states)), false);
  });
  verify('exercise cannot qualify from the previous three-session evidence set', () => {
    for (const missing of h.requiredChecks.exercise) {
      const report = valid('exercise'); report.checks = report.checks.filter(check => check.name !== missing);
      assert.equal(h.phaseValid(report, 'exercise'), false);
    }
  });
  verify('recovery evidence rejects missing resumed turn and prompt-only history', () => {
    const owner = { backendInstance: 'b', projectId: 'p', repoId: null, workspaceId: 'w', workspaceEpoch: '0', conversationId: 'c', runtimeId: 'r', runtimeGeneration: 'g', sessionId: 's' };
    assert.equal(sameOwner(owner, owner), true);
    for (const field of Object.keys(owner)) assert.equal(sameOwner({ ...owner, [field]: 'foreign' }, owner), false);
    const event = (seq, type, extra = {}) => ({ seq, type, owner, ...extra });
    const message = { messageRole: 'assistant', messageHash: outputDigest('OK'), messageBytes: 2 };
    const complete = [event(1, 'agent_start'), event(2, 'tool_execution_start', { toolName: 'write', toolCallId: 'w' }),
      event(3, 'tool_execution_end', { toolName: 'write', toolCallId: 'w', isError: false }),
      event(4, 'tool_execution_start', { toolName: 'read', toolCallId: 'r' }),
      event(5, 'tool_execution_end', { toolName: 'read', toolCallId: 'r', isError: false }),
      event(6, 'message_end', message), event(7, 'agent_end'), event(8, 'agent_settled')];
    const good = modelTurnProof(complete, owner, 0, 'OK');
    assert.equal(good.outputMatches && good.toolPairsComplete && good.writeThenRead, true);
    assert.equal(modelTurnProof(complete, { ...owner, runtimeGeneration: 'old' }, 0, 'OK').outputMatches, false);
    assert.equal(modelTurnProof(complete, owner, 8, 'OK').outputMatches, false);
    assert.equal(modelTurnProof(complete.filter(e => e.type !== 'agent_end'), owner, 0, 'OK').outputMatches, false);
    assert.equal(modelTurnProof(complete.filter(e => e.seq !== 5), owner, 0, 'OK').toolPairsComplete, false);
    assert.equal(modelTurnProof(complete.map(e => e.seq === 5 ? { ...e, isError: true } : e), owner, 0, 'OK').writeThenRead, false);
    // Real Pi call ids contain '|', outside the production SSE wire-id charset,
    // so the public projection legitimately carries no toolCallId at all.
    const projected = complete.map(({ toolCallId, ...rest }) => rest);
    const projectedGood = modelTurnProof(projected, owner, 0, 'OK');
    assert.equal(projectedGood.outputMatches && projectedGood.toolPairsComplete && projectedGood.writeThenRead, true);
    assert.equal(modelTurnProof(projected.filter(e => e.seq !== 5), owner, 0, 'OK').toolPairsComplete, false);
    assert.equal(modelTurnProof(projected.map(e => e.seq === 2 ? { ...e, toolCallId: 'w' } : e), owner, 0, 'OK').toolPairsComplete, false);
    assert.equal(modelTurnProof(projected.map(e => e.seq === 3 ? { ...e, isError: true } : e), owner, 0, 'OK').writeThenRead, false);
    const history = { ok: true, sessionId: 's', truncated: false, messages: [{ role: 'user', text: 'Reply OK' }, { role: 'assistant', text: 'OK' }],
      toolSummary: { uncertain: false, items: ['write', 'read'].map(toolName => ({ toolName, source: 'confirmed', status: 'completed', messagePosition: 1 })) } };
    assert.equal(historyMatches(historyProof(history, 's', 'OK')), true);
    assert.equal(historyMatches(historyProof({ ...history, sessionId: 'foreign' }, 's', 'OK')), false);
    assert.equal(historyMatches(historyProof({ ...history, messages: [{ role: 'user', text: 'OK' }] }, 's', 'OK')), false);
    assert.equal(historyMatches(historyProof({ ...history, toolSummary: { uncertain: false, items: [] } }, 's', 'OK')), false);
    assert.equal(historyMatches(historyProof({ ...history, toolSummary: { ...history.toolSummary, items: history.toolSummary.items.map(item => ({ ...item, messagePosition: 0 })) } }, 's', 'OK')), false);
    for (const missing of h.requiredChecks.recovery) {
      const report = valid('recovery'); report.checks = report.checks.filter(check => check.name !== missing);
      assert.equal(h.phaseValid(report, 'recovery'), false);
    }
  });
  const original = { pid: 42, birth: '0001', exeSha256: 'fixture-exe', commandSha256: 'fixture-cmd', marker: true };
  const live = { pid: 42, exitCode: null, signalCode: null };
  verify('exact live process identity permits bounded fallback', () => assert.equal(h.canTerminate(live, original, original), true));
  verify('signal-exited handle never permits kill', () => assert.equal(h.canTerminate({ ...live, signalCode: 'SIGTERM' }, original, original), false));
  verify('reused PID never permits kill', () => assert.equal(h.canTerminate(live, original, { ...original, birth: '0002' }), false));
  verify('changed command line never permits kill', () => assert.equal(h.canTerminate(live, original, { ...original, commandSha256: 'other' }), false));
  verify('missing original witness never permits kill', () => assert.equal(h.canTerminate(live, null, original), false));
  verify('PID-reused root cannot own a process family', () => assert.equal(h.processFamily([{ ...original, birth: '0002' }], original).length, 0));
  const pending = await closeRuntimeOwners(async body => body ? { ok: false, code: 'cleanup_pending' } : { items: [{ owner: original }] });
  verify('cleanup_pending is acceptance failure', () => { assert.equal(pending.confirmed, false); assert.equal(pending.codes[0], 'cleanup_pending'); });
  const rejected = await closeRuntimeOwners(async () => { throw Error('synthetic'); });
  verify('cleanup exception is acceptance failure', () => assert.equal(rejected.confirmed, false));
  let closed = false;
  const clean = await closeRuntimeOwners(async body => { if (body) { closed = true; return { ok: true }; } return { items: closed ? [] : [{ owner: original }] }; });
  verify('confirmed close plus no live owner is accepted', () => assert.equal(clean.confirmed, true));
  verify('configured fixture key uses environment reference, never literal', () => assert.match(source, /apiKey: '\$PI_GUI_PARALLEL_KEY'/));
  if (process.env.PI_GUI_PARALLEL_RESOLVER) {
    const resolver = fs.readFileSync(process.env.PI_GUI_PARALLEL_RESOLVER, 'utf8');
    const pure = resolver.slice(resolver.indexOf('const ENV_VAR_NAME_RE'), resolver.indexOf('export function getConfigValueEnvVarName('));
    const parse = value => vm.runInNewContext(pure + '\nresolveTemplate(parseConfigValueTemplate(value), fixtureEnv)', { value,
      fixtureEnv: { PI_GUI_PARALLEL_KEY: 'synthetic-key' }, process: { env: {} } });
    verify('actual upstream pure parser rejects bare env name as reference', () => assert.equal(parse('PI_GUI_PARALLEL_KEY'), 'PI_GUI_PARALLEL_KEY'));
    verify('actual upstream pure parser resolves dollar env reference', () => assert.equal(parse('$PI_GUI_PARALLEL_KEY'), 'synthetic-key'));
  }
  const result = { kind: 'offline-driver-regressions-not-model-evidence', checks, passed: checks.length, failed: 0,
    sourceSha256: createHash('sha256').update(source).digest('hex'), endedAt: new Date().toISOString(), realUserDataTouched: false };
  fs.writeFileSync(path.join(temp, 'safety.json'), JSON.stringify(result, null, 2));
  console.log(`Parallel driver safety: ${checks.length}/${checks.length}; evidence=${temp}`);
}
const safetyOnly = process.argv.includes('--check-safety');
if (safetyOnly) runOfflineSafetyChecks().catch(error => { console.error('Parallel driver safety: failed (' + error.name + ')'); process.exitCode = 1; });
if (process.argv.includes('--check-driver')) {
  try { const checked = validateRendererScripts(); console.log(`Parallel renderer syntax: ${checked.variants}/${checked.variants} (${checked.templates} templates; no Electron/Pi/model)`); }
  catch (error) { console.error('Parallel renderer syntax: failed (' + error.message + ')'); process.exit(1); }
  process.exit(0);
}
if (!safetyOnly) {
if (process.env.PI_GUI_PARALLEL_LIVE !== '1' || !process.versions.electron) process.exit(2);
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, nativeImage } = require('electron');
const world = process.env.PARALLEL_WORLD;
const phase = process.env.PARALLEL_PHASE;
const providerLabel = process.env.PI_PROVIDER || '';
if (!world || !path.isAbsolute(world) || !path.basename(world).startsWith('pi-parallel-live-')) process.exit(2);
const out = path.join(world, 'evidence');
const projects = JSON.parse(process.env.PARALLEL_PROJECTS || 'null');
if (!Array.isArray(projects) || projects.length !== 2 || projects.some(cwd => typeof cwd !== 'string' || !path.isAbsolute(cwd))) process.exit(2);
app.setPath('userData', path.join(world, 'profile'));
app.setPath('logs', path.join(world, 'logs'));
require(process.env.PARALLEL_APP_MAIN);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let win, previousEvents = [], stage = 'startup';
const report = { phase, platform: process.platform, startedAt: new Date().toISOString(), checks: [], shots: [], facts: {}, events: [] };
function save() { fs.writeFileSync(path.join(out, phase + '.json'), JSON.stringify(report, null, 2)); }
function check(pass, name, details) {
  report.checks.push({ name, pass: Boolean(pass), ...(details === undefined ? {} : { details }) }); save();
  console.log((pass ? 'PASS ' : 'FAIL ') + name);
  return Boolean(pass);
}
function requireCheck(pass, name, details) { if (!check(pass, name, details)) throw Error('check_failed'); }
function mark(name) { stage = name; report.stage = stage; save(); console.log('STAGE ' + name); }
async function read(source) {
  try {
    new (require('node:vm').Script)(source);
    return await win.webContents.executeJavaScript(source, true);
  }
  catch (error) {
    // Only classify our driver errors; never save Electron's arbitrary text.
    const code = /await is only valid|Unexpected reserved word/.test(error.message) ? 'renderer_await_syntax'
      : /missing_target/.test(error.message) ? 'missing_target'
        : /target_hidden/.test(error.message) ? 'target_hidden' : 'renderer_evaluation_failed';
    report.facts.driverFailure = { code, scriptSha256: require('node:crypto').createHash('sha256').update(source).digest('hex') };
    throw Object.assign(Error(code), { code });
  }
}
async function until(fn, name, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(100); }
  report.timeout = name; throw Error('condition_timeout');
}
async function api(body, route = '/api/runtime-sessions') {
  // main.cjs adds its own token header. Neither driver nor renderer receives it.
  return read(`(async()=>{const options=${body ? JSON.stringify({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) : '{}'};
    const response=await fetch(${JSON.stringify(route)},options);return response.json();})()`);
}
async function click(selector) {
  const point = await read(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('missing_target');e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();if(r.width<1||r.height<1)throw Error('target_hidden');return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
}
function key(keyCode, modifiers = []) {
  for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers });
}
const composerInput = '#runtimeView .rtc-composer textarea';
const composerSend = '#runtimeView .rtc-send';
const conversationRow = id => `.pj-sess[data-conversation-id=${JSON.stringify(id)}]`;
async function visible(selector) {
  return read(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`);
}
async function typeText(selector, text) {
  await until(() => visible(selector), 'input_visible');
  await click(selector);
  key('A', ['control']);
  await win.webContents.debugger.sendCommand('Input.insertText', { text });
}
async function sendText(text) {
  await typeText(composerInput, text);
  await until(() => read(`Boolean(document.querySelector('#runtimeView .rtc-send:enabled')?.getClientRects().length)`), 'composer_ready');
  await click(composerSend);
}
async function menuAction(id, label) {
  await click(conversationRow(id) + ' .pj-sess-menu-trigger');
  const selector = await read(`(()=>{const menu=document.querySelector('#actionMenu[role="menu"]');
    if(!menu?.getClientRects().length)return null;
    const index=[...menu.querySelectorAll('button')].findIndex(item=>item.getAttribute('role')==='menuitem'&&!item.disabled
      &&item.querySelector('.action-menu-label')?.textContent===${JSON.stringify(label)});
    return index<0?null:'#actionMenu button:nth-of-type('+(index+1)+')';})()`);
  if (!selector) throw Error('missing_target');
  await click(selector);
}
async function attachObserver() {
  await read(`(async()=>{
    const {classifyGenerationError,safeFallbackFailure}=await import('/model-fallback.js');
    const classes=['rate_limited','quota_exhausted','provider_unavailable','retryable_provider_error','model_unavailable','auth_error','request_incompatible','context_overflow','user_cancelled','unknown'];
    const failureClass=event=>{
      if(event.generationResult?.failure)return safeFallbackFailure(event.generationResult.failure).class;
      const message=event.message;
      if(message?.role!=='assistant'||!['error','aborted'].includes(message.stopReason))return null;
      // Production already normalizes error strings. Compare known public
      // reasons before trying the same classifier; never retain the string.
      return classes.find(value=>safeFallbackFailure({class:value}).reason===message.errorMessage)
        ||classifyGenerationError({message:message.errorMessage,source:'pi-assistant',stopReason:message.stopReason}).class;
    };
    window.__parallelEvents=[];window.__parallelOnline=false;window.__parallelObserverFailed=false;
    let pending=Promise.resolve();
    window.__parallelStream=new EventSource('/api/events');
    __parallelStream.onopen=()=>{__parallelOnline=true;};
    __parallelStream.onmessage=message=>{const observedAt=Date.now();pending=pending.then(async()=>{
      let frame;try{frame=JSON.parse(message.data);}catch{return;}
      const event=frame.type==='runtime_event'?frame.event:frame;
      const allowed=['agent_start','agent_end','agent_settled','tool_execution_start','tool_execution_end','tool_wait_state','bridge_status','extension_error','message_update','message_end','generation_result','session_title'];
      const rejectedPrompt=event?.type==='response'&&['prompt','steer','follow_up'].includes(event.command)&&event.success===false;
      if(!allowed.includes(event?.type)&&!['runtime_state','runtime_closed'].includes(frame.type)&&!rejectedPrompt)return;
      const owner=frame.owner||null;
      __parallelEvents.push({at:observedAt,seq:frame._seq,eventSequence:frame.eventSequence||null,
        kind:frame.type,type:event.type,owner,bridgeRun:frame.bridgeRun||null,
        lifecycle:frame.item?.lifecycle||null,activity:frame.item?.activity||null,
        toolName:event.toolName||null,toolCallId:event.toolCallId||null,isError:event.isError===true,
        waiting:event.type==='tool_wait_state'?event.waiting:null,
        outcome:['success','failed','unknown'].includes(event.generationResult?.outcome)?event.generationResult.outcome:rejectedPrompt?'failed':null,
        stopReason:['error','aborted','stop','length','toolUse'].includes(event.message?.stopReason)?event.message.stopReason:null,
        messageRole:['assistant','user','toolResult'].includes(event.message?.role)?event.message.role:null,
        deltaKind:['start','text_start','text_delta','text_end','thinking_start','thinking_delta','thinking_end','toolcall_start','toolcall_delta','toolcall_end','done','error'].includes(event.assistantMessageEvent?.type)?event.assistantMessageEvent.type:null,
        messageHash:await (async()=>{const value=Array.isArray(event.message?.content)?event.message.content.filter(block=>block?.type==='text'&&typeof block.text==='string').map(block=>block.text).join(''):'';if(!value)return null;const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));return [...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');})(),
        messageBytes:Array.isArray(event.message?.content)?event.message.content.filter(block=>block?.type==='text'&&typeof block.text==='string').reduce((size,block)=>size+new TextEncoder().encode(block.text).byteLength,0):0,
        titleEnvelope:event.type==='session_title'&&event.scope==='runtime'?{scope:event.scope,
          source:['manual','auto','native'].includes(event.source)?event.source:null,
          revision:Number.isSafeInteger(event.revision)?event.revision:null,
          sessionId:event.sessionId||null,conversationId:event.conversationId||null,
          titleHash:typeof event.title==='string'?await (async()=>{const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(event.title));return [...new Uint8Array(bytes)].map(byte=>byte.toString(16).padStart(2,'0')).join('');})():null}:null,
        failureClass:failureClass(event)});
      if(__parallelEvents.length>20000)__parallelEvents.shift();
    }).catch(()=>{__parallelObserverFailed=true;});};
  })()`);
  await until(() => read('__parallelOnline'), 'observer_sse_open');
}
async function events() {
  const list = await read(`(()=>{if(window.__parallelObserverFailed)throw Error('observer_projection_failed');return window.__parallelEvents||[];})()`);
  const merged = new Map();
  // SSE reconnect replays earlier frames. Keep the FIRST observation time,
  // never overwrite it with the replay receipt after a renderer reload.
  for (const event of [...previousEvents, ...list]) if (!merged.has(event.seq)) merged.set(event.seq, event);
  report.events = [...merged.values()].sort((a, b) => a.seq - b.seq);
  return report.events;
}
async function untilTask(fn, name, owners, timeout = 120000) {
  await until(async () => {
    if (await fn()) return true;
    const observed = await events();
    for (const owner of owners) {
      const own = observed.filter(event => event.owner?.sessionId === owner.sessionId
        && event.owner?.runtimeId === owner.runtimeId);
      const lastStart = own.findLastIndex(event => event.type === 'agent_start');
      const turn = own.slice(Math.max(0, lastStart));
      const terminal = turn.findLast(event => event.type === 'agent_settled'
        || event.type === 'response' && event.outcome === 'failed');
      if (!terminal) continue;
      const failed = turn.findLast(event => event.failureClass || event.stopReason === 'error' || event.outcome === 'failed');
      report.facts.taskFailure = { expected: name, owner, seq: terminal.seq, at: terminal.at,
        outcome: failed ? 'failed' : terminal.outcome || 'unknown', failureClass: failed?.failureClass || null };
      throw Error(failed ? 'model_request_failed' : 'task_ended_before_expected');
    }
    return false;
  }, name, timeout);
}
function state(owner) {
  return api({ action: 'read', owner, command: { type: 'get_state' } });
}
async function readyOwner(id, previous = null) {
  let owner;
  await until(async () => {
    const item = (await api()).items.find(record => record.conversationId === id);
    owner = item?.owner;
    return item?.lifecycle === 'ready' && Boolean(owner?.sessionId) && (!previous || !sameOwner(owner, previous));
  }, 'ordinary_native_ready', 65000);
  return owner;
}
async function focus(id) {
  const selector = conversationRow(id) + ' .pj-sess-primary';
  if (!await visible(selector)) {
    const item = (await api()).items.find(record => record.conversationId === id);
    if (!item?.workspace?.cwd) throw Error('missing_target');
    const project = `.project[data-project-path=${JSON.stringify(item.workspace.cwd)}] .pj-select[aria-expanded="false"]`;
    if (await visible(project)) await click(project);
  }
  await until(() => visible(selector), 'ordinary_sidebar_row');
  await click(selector);
  await until(() => read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId===${JSON.stringify(id)}&&
    Boolean(document.querySelector('#runtimeView .rtc-output')?.getClientRects().length)`), 'ordinary_conversation_visible');
}
async function newOrdinary(cwd = null) {
  const before = new Set((await api()).items.map(item => item.conversationId));
  const selector = cwd ? `.project[data-project-path=${JSON.stringify(cwd)}] .pj-header-action` : '#navNew';
  await until(() => visible(selector), 'ordinary_new_entry');
  await click(selector);
  let item;
  await until(async () => {
    if (await visible('#confirmLayer:not([hidden])')) throw Error('ordinary_quota_confirmation');
    item = (await api()).items.find(record => !before.has(record.conversationId) && record.kind === 'project');
    return Boolean(item?.conversationId);
  }, 'ordinary_session_created', 65000);
  const owner = await readyOwner(item.conversationId);
  await focus(owner.conversationId);
  await until(() => visible(composerInput), 'ordinary_composer_visible');
  return { owner, cwd: item.workspace.cwd };
}
async function recordProjection(ids) {
  return read(`(async()=>{const {runtimeStore}=await import('/runtime-state.js');return ${JSON.stringify(ids)}.map(id=>{const r=runtimeStore.get(id);return{id,owner:r?.owner,cursor:r?.cursor,lifecycle:r?.item?.lifecycle,activity:r?.item?.activity,
    hasA:r?.text?.includes('A_')||false,hasB:r?.text?.includes('B_')||false,hasC:r?.text?.includes('C_')||false,
    hasD:r?.text?.includes('D_')||false,hasE:r?.text?.includes('E_')||false,
    tools:(r?.tools||[]).map(t=>({name:t.toolName||t.name||null,state:t.status||null})),timelineKinds:(r?.timeline||[]).map(b=>b.kind)};});})()`);
}
async function shot(name, width = 1320, height = 820, theme = 'dark') {
  win.setContentSize(width, height); await read(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`); await sleep(250);
  const metrics = await read(`({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,theme:document.documentElement.dataset.theme,scrollWidth:document.documentElement.scrollWidth})`);
  // Find sensitive text rectangles without changing the DOM/layout, then mask
  // only those pixels in the real capture. Retain coordinates, never text.
  const rectangles = await read(`(()=>{const paths=${JSON.stringify([world, ...projects].flatMap(value => [value, value.replaceAll('\\', '/')]))};const provider=${JSON.stringify(providerLabel)};const needles=[...new Set(paths)].map(text=>({text,kind:'fixture-path'}));if(provider)needles.push({text:provider,kind:'provider-alias'});const found=[];const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let node;while(node=walk.nextNode()){if(node.parentElement?.closest('script,style'))continue;for(const {text,kind} of needles){let offset=0;while(text&&(offset=node.nodeValue.indexOf(text,offset))!==-1){const range=document.createRange();range.setStart(node,offset);range.setEnd(node,offset+text.length);for(const r of range.getClientRects())if(r.width&&r.height)found.push({kind,x:r.x,y:r.y,width:r.width,height:r.height});offset+=text.length;}}}return found;})()`);
  const capture = await win.webContents.capturePage(), size = capture.getSize({ scaleFactor: 1 });
  const pixels = capture.toBitmap({ scaleFactor: 1 });
  if (pixels.length !== size.width * size.height * 4) throw Error('capture_bitmap_shape');
  const masked = rectangles.map(rect => {
    const left = Math.max(0, Math.floor(rect.x * size.width / metrics.width) - 2);
    const top = Math.max(0, Math.floor(rect.y * size.height / metrics.height) - 2);
    const right = Math.min(size.width, Math.ceil((rect.x + rect.width) * size.width / metrics.width) + 2);
    const bottom = Math.min(size.height, Math.ceil((rect.y + rect.height) * size.height / metrics.height) + 2);
    return { kind: rect.kind, x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  }).filter(rect => rect.width && rect.height);
  for (const rect of masked) for (let y = rect.y; y < rect.y + rect.height; y++) for (let x = rect.x; x < rect.x + rect.width; x++) {
    const offset = (y * size.width + x) * 4; pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 24; pixels[offset + 3] = 255;
  }
  const file = name + '.png';
  fs.writeFileSync(path.join(out, file), nativeImage.createFromBitmap(pixels, { ...size, scaleFactor: 1 }).toPNG());
  report.shots.push({ file, metrics, pixelSize: size, masked, redaction: 'opaque pixel rectangles only; unchanged DOM/layout and all unmasked capture pixels' }); save();
}
function marker(cwd, label, suffix = '-started.flag') { return fs.existsSync(path.join(cwd, label + suffix)); }
function release(cwd, label) { fs.writeFileSync(path.join(cwd, 'release-' + label + '.flag'), 'release'); }
const task = label => `This is an authorized temporary fixture acceptance task. Work ONLY in the current project; do not inspect environment, credentials, user directories or use network. Use the native write tool to write ${label.toLowerCase()}-native.txt with exactly ${label}_NATIVE_WRITE. Use the native read tool to verify it. Then use bash to run exactly node hold.cjs ${label} and WAIT for the command to finish (do not background it). Then use the native write tool to write ${label.toLowerCase()}-done.txt with exactly ${label}_DONE, and the native read tool to verify it. Reply only ${label}_OK. Do not modify hold.cjs, flags, or any other files.`;
async function waitReady() {
  await until(async () => {
    try {
      const snapshot = await api();
      report.facts.lastStatus = { ok: snapshot.ok, liveCount: snapshot.liveCount, totalCount: snapshot.totalCount };
      return snapshot.ok === true && await visible('#navNew');
    } catch { return false; }
  }, 'ordinary_app_ready', 65000);
}
function modelTurnTimeout() {
  const timeoutMs = Number(process.env.PI_GUI_PARALLEL_PREFLIGHT_TURN_TIMEOUT_MS || 180000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 30000 || timeoutMs > 300000) throw Error('invalid_preflight_timeout');
  return timeoutMs;
}
async function runModelTurn(owner, label, prompt, expectedOutput, timeoutMs, resume = false) {
  const before = await events();
  const cursor = before.reduce((max, event) => Math.max(max, Number.isSafeInteger(event.seq) ? event.seq : 0), 0);
  const submittedAt = Date.now();
  report.facts.turns ||= [];
  const attempt = { label, owner, submittedAt, timeoutMs, status: 'submitted-outcome-unknown', promptSha256: outputDigest(prompt), autoResent: false };
  report.facts.turns.push(attempt); save();
  await focus(owner.conversationId);
  await sendText(prompt);
  if (resume) {
    owner = await readyOwner(owner.conversationId, owner);
    attempt.owner = owner;
  }
  let turn = [];
  await until(async () => {
    const observed = await events();
    turn = observed.filter(event => event.seq > cursor && sameOwner(event.owner, owner));
    const failed = turn.findLast(event => event.failureClass || event.stopReason === 'error' || event.stopReason === 'aborted' || event.outcome === 'failed');
    if (failed) {
      report.facts.turnFailure = { turn: label, failureClass: failed.failureClass || 'unknown', seq: failed.seq, at: failed.at };
      attempt.status = 'failed'; attempt.failureClass = report.facts.turnFailure.failureClass; save();
      throw Error('model_request_failed');
    }
    const start = turn.findIndex(event => event.type === 'agent_start');
    if (start < 0) return false;
    const current = turn.slice(start);
    const settled = current.findLast(event => event.type === 'agent_settled');
    if (!settled) return false;
    turn = current.slice(0, current.indexOf(settled) + 1);
    return true;
  }, 'preflight_' + label + '_settled', timeoutMs);
  await until(async () => { const current = await state(owner); return current.ok === true
    && current.data?.sessionId === owner.sessionId && current.data.isStreaming === false;
  }, 'preflight_' + label + '_idle', 30000);
  const result = { ...modelTurnProof(await events(), owner, cursor, expectedOutput), idle: true,
    owner, submittedAt, elapsedMs: Date.now() - submittedAt };
  attempt.status = result.outputMatches && result.toolPairsComplete && !result.toolErrors ? 'settled-exact-output' : 'settled-result-mismatch';
  Object.assign(attempt, result); save();
  return result;
}
async function preflight() {
  mark('preflight_ordinary_ready'); await waitReady();
  const { owner } = await newOrdinary();
  const current = await state(owner), selectedProvider = process.env.PI_PROVIDER, selectedModel = process.env.PI_MODEL;
  const model = current.data?.model;
  const modelMatches = model?.provider === selectedProvider && model?.id === selectedModel;
  report.facts.selectedModel = { matchesExplicitSelection: modelMatches, thinkingOff: current.data?.thinkingLevel === 'off',
    thinkingLevel: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(current.data?.thinkingLevel) ? current.data.thinkingLevel : 'unknown' };
  requireCheck(modelMatches, 'preflight real Pi get_state confirms the explicitly selected existing model');
  const timeoutMs = modelTurnTimeout();
  mark('preflight_output_only_turn');
  const outputTurn = await runModelTurn(owner, 'output', 'Reply with exactly PI_GUI_PREFLIGHT_OUTPUT_OK and nothing else. Do not call any tools.', 'PI_GUI_PREFLIGHT_OUTPUT_OK', timeoutMs);
  report.facts.outputTurn = outputTurn;
  requireCheck(outputTurn.outputMatches, 'preflight output-only turn has genuine start, exact output, settled and idle', outputTurn);
  requireCheck(outputTurn.toolNames.length === 0 && outputTurn.completedTools.length === 0 && outputTurn.toolErrors === 0 && outputTurn.toolPairsComplete,
    'preflight output-only turn invokes no tool', { toolCount: outputTurn.toolNames.length, toolPairsComplete: outputTurn.toolPairsComplete });
  mark('preflight_native_write_read_turn');
  const fileName = 'preflight-native.txt', expectedFile = 'PI_GUI_PREFLIGHT_NATIVE';
  const toolTurn = await runModelTurn(owner, 'tools', `Use only the native write and read tools in this temporary project. Write ${fileName} with exactly ${expectedFile}, then read it to verify the exact contents. Do not use bash or any other tool. Reply with exactly PI_GUI_PREFLIGHT_TOOLS_OK and nothing else.`, 'PI_GUI_PREFLIGHT_TOOLS_OK', timeoutMs);
  const file = path.join(projects[0], fileName);
  const actual = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const fileMatches = Boolean(actual && actual.equals(Buffer.from(expectedFile)));
  const fileProof = actual ? { bytes: actual.length, sha256: require('node:crypto').createHash('sha256').update(actual).digest('hex') } : null;
  report.facts.toolTurn = { ...toolTurn, file: fileProof };
  requireCheck(toolTurn.outputMatches && toolTurn.settled && toolTurn.idle && toolTurn.toolPairsComplete && toolTurn.writeThenRead,
    'preflight native write/read turn has genuine start, exact output, settled and idle', toolTurn);
  requireCheck(toolTurn.toolNames.includes('write') && toolTurn.toolNames.includes('read') && toolTurn.completedTools.includes('write')
    && toolTurn.completedTools.includes('read') && toolTurn.toolErrors === 0 && toolTurn.toolPairsComplete,
  'preflight invokes successful native write and read tools', { toolNames: toolTurn.toolNames, completedTools: toolTurn.completedTools, toolErrors: toolTurn.toolErrors, toolPairsComplete: toolTurn.toolPairsComplete });
  requireCheck(fileMatches, 'preflight file has exact expected bytes and digest', fileProof);
}
async function exercise() {
  mark('ordinary_ready'); await waitReady();
  const initial = await api();
  requireCheck(initial.liveCount === 0 && !Object.hasOwn(initial, 'limit') && !Object.hasOwn(initial, 'hardLimit'),
    'ordinary startup has no live ordinary session and no product admission cap', { liveCount: initial.liveCount });

  const labels = ['B', 'C', 'D', 'E'];
  const projectFor = { A: projects[0], B: projects[0], C: projects[1], D: projects[0], E: projects[1] };
  const owners = {};
  for (const label of ['A', ...labels]) {
    mark('open_ordinary_' + label);
    const choice = await newOrdinary(['A', 'B'].includes(label) ? null : projectFor[label]);
    const { owner, cwd } = choice;
    owners[label] = owner;
    const snapshot = await api();
    const all = Object.values(owners);
    report.facts[label] = { owner, kind: 'project', sameProjectAsA: projectFor[label] === projects[0] };
    requireCheck(cwd === projectFor[label] && snapshot.liveCount === all.length
      && all.every(value => snapshot.items.some(item => sameOwner(item.owner, value)))
      && new Set(all.map(value => value.sessionId)).size === all.length,
    label + ' starts with an independent native identity and no confirmation or replacement');
    await sendText(task(label));
    await untilTask(async () => (await events()).some(event => sameOwner(event.owner, owner) && event.type === 'agent_start'), label + '_agent_start', [owner], 90000);
    if (label === 'A' || label === 'C') {
      await untilTask(() => marker(cwd, label), label + '_real_shell_started', [owner]);
      requireCheck(fs.readFileSync(path.join(cwd, label.toLowerCase() + '-native.txt'), 'utf8') === label + '_NATIVE_WRITE',
        label + ' native write and read reached the real delay shell');
    } else {
      await untilTask(async () => (await events()).some(event => sameOwner(event.owner, owner)
        && event.type === 'tool_wait_state' && event.waiting === true), label + '_real_shared_root_tool_wait', [owner]);
    }
  }
  const { A: ownerA, B: ownerB, C: ownerC, D: ownerD, E: ownerE } = owners;
  const allOwners = Object.values(owners);
  const runtimeOwners = labels.map(label => owners[label]);
  requireCheck(allOwners.length === 5 && ['sessionId', 'runtimeId', 'runtimeGeneration', 'conversationId'].every(
    field => new Set(allOwners.map(owner => owner[field])).size === 5),
  'A/B/C/D/E occupy exactly five counted resources with independent owners');
  const overlapStates = await Promise.all(allOwners.map(state));
  report.facts.overlap = overlapProof(await events(), allOwners, overlapStates);
  requireCheck(report.facts.overlap.count === 5 && report.facts.overlap.independent && report.facts.overlap.allStreaming && report.facts.overlap.allActive,
    'five real model tasks overlap while A and C tool shells are still running', report.facts.overlap);
  requireCheck(report.facts.overlap.eventObserved, 'SSE records genuine agent_start for A/B/C/D/E');
  requireCheck([ownerD, ownerE].every(owner => report.events.some(event => sameOwner(event.owner, owner)
    && event.type === 'tool_wait_state' && event.waiting === true))
    && !fs.existsSync(path.join(projects[0], 'd-native.txt')) && !fs.existsSync(path.join(projects[1], 'e-native.txt')),
    'D/E actual write tools wait behind their own shared-root writers, not a runtime admission cap');
  mark('background_switching');
  const draftB = 'Unsent fixture draft B';
  const draftC = 'Unsent fixture draft C';
  await focus(ownerB.conversationId); await typeText(composerInput, draftB);
  await focus(ownerC.conversationId); await typeText(composerInput, draftC);
  for (let i = 0; i < 3; i++) for (const owner of allOwners) await focus(owner.conversationId);
  const afterSwitch = await Promise.all(allOwners.map(state));
  requireCheck(afterSwitch.every((result, i) => result.data?.isStreaming && result.data.sessionId === allOwners[i].sessionId)
    && marker(projects[0], 'A') && marker(projects[1], 'C'),
  'three A/B/C/D/E navigation rounds preserve all real tasks and native owners');
  const ids = allOwners.map(owner => owner.conversationId);
  requireCheck(await read(`(()=>{const rows=[...document.querySelectorAll('.pj-sess[data-conversation-id]')];
    return ${JSON.stringify(ids)}.every(id=>rows.filter(row=>row.dataset.conversationId===id).length===1);})()`),
  'all five ordinary native sessions have exactly one sidebar row');
  for (const [owner, draft] of [[ownerB, draftB], [ownerC, draftC]]) {
    await focus(owner.conversationId);
    const inputSelector = composerInput;
    requireCheck(await read(`document.querySelector(${JSON.stringify(inputSelector)})?.value===${JSON.stringify(draft)}`),
      'ordinary draft stays with ' + (owner === ownerB ? 'B' : 'C') + ' through cross-project switches');
  }
  report.facts.runningProjection = await recordProjection(ids);
  requireCheck(report.facts.runningProjection.every((record, i) => sameOwner(record.owner, allOwners[i]) && record.cursor > 0),
    'public runtime store consumes owner-scoped production SSE eventSequence');

  mark('rename_background_B');
  const title = 'Fixture B title';
  const row = conversationRow(ownerB.conversationId);
  await menuAction(ownerB.conversationId, '重命名');
  await typeText(row + ' .pj-sess-input', title);
  key('Enter');
  await until(() => read(`document.querySelector(${JSON.stringify(row + ' .pj-sess-title')})?.textContent===${JSON.stringify(title)}`),
    'ordinary_renamed_row');
  let titleEvent;
  await until(async () => {
    titleEvent = (await events()).findLast(event => event.type === 'session_title'
      && event.titleEnvelope?.titleHash === outputDigest(title));
    return Boolean(titleEvent);
  }, 'ordinary_title_event');
  const envelope = titleEvent.titleEnvelope;
  requireCheck(envelope.scope === 'runtime' && envelope.sessionId === ownerB.sessionId && envelope.conversationId === ownerB.conversationId
    && envelope.source === 'manual' && envelope.revision > 0
    && await read(`document.querySelector('#runtimeView .runtime-conversation')?.dataset.conversationId===${JSON.stringify(ownerC.conversationId)}`),
  'background title envelope binds B and keeps C selected', envelope);
  await focus(ownerB.conversationId);
  requireCheck(await read(`document.querySelector('#title')?.textContent.includes(${JSON.stringify(title)})`),
    'ordinary title appears in the selected conversation');
  await focus(ownerC.conversationId); await shot('running-C-dark-wide');
  await focus(ownerB.conversationId); await shot('waiting-B-light-narrow', 700, 600, 'light');

  mark('stop_only_A');
  win.setContentSize(1320, 820);
  await focus(ownerA.conversationId);
  const stopSelector = '#runtimeView .rtc-stop';
  await until(() => visible(stopSelector), 'ordinary_stop_visible');
  const stoppedAt = Date.now();
  await click(stopSelector);
  await until(async () => {
    const status = await state(ownerA);
    return status.ok === true && status.data?.isStreaming === false;
  }, 'A_abort_settled', 45000);
  // A stop must release the shared-root writer lease so B's already-queued real
  // write executes. Do not wait for B's bash hold here: B and D share project 0,
  // so B's long-running `node hold.cjs B` may legitimately queue behind D's own
  // shell lease until the later release stage. The write file is the proof that
  // A's lease was released.
  await untilTask(() => { try { return fs.readFileSync(path.join(projects[0], 'b-native.txt'), 'utf8').trim() === 'B_NATIVE_WRITE'; } catch { return false; } }, 'B_write_released_after_A_stop', [ownerB]);
  const afterStop = await Promise.all(runtimeOwners.map(state));
  requireCheck(afterStop.every((result, i) => result.data?.isStreaming && result.data.sessionId === runtimeOwners[i].sessionId), 'stopping A leaves B/C/D/E streaming and same native identities');
  requireCheck(fs.readFileSync(path.join(projects[0], 'b-native.txt'), 'utf8').trim() === 'B_NATIVE_WRITE', 'B actual write proceeds after A lease is released');
  requireCheck(!fs.existsSync(path.join(projects[0], 'a-done.txt')), 'aborted A does not execute its post-delay write');
  report.facts.stopA = { requestedAt: stoppedAt, othersObservedRunningAt: Date.now(), nativeUnchanged: labels };
  const nativeATools = (await events()).filter(event => event.owner?.sessionId === ownerA.sessionId && event.type === 'tool_execution_start');
  requireCheck(nativeATools.some(event => event.toolName === 'write') && nativeATools.some(event => event.toolName === 'read'), 'A genuinely invoked native write and read tools (not only shell)');
  const waiting = report.events.filter(event => event.owner?.conversationId === ownerB.conversationId && event.type === 'tool_wait_state');
  report.facts.BLeaseWait = waiting.map(event => ({ at: event.at, seq: event.seq, eventSequence: event.eventSequence, waiting: event.waiting }));
  requireCheck(waiting.some(event => event.waiting === true) && waiting.some(event => event.waiting === false), 'real B tool_wait_state proves intentional same-root write coordination');
  mark('reload_while_B_C_running');
  await focus(ownerB.conversationId); await shot('running-B-dark-wide');
  const beforeReload = runtimeOwners;
  previousEvents = await events();
  const didLoad = new Promise(resolve => win.webContents.once('did-finish-load', resolve)); win.webContents.reload(); await didLoad;
  await until(() => read(`(async()=>{const {runtimeStore}=await import('/runtime-state.js');return ${JSON.stringify(beforeReload)}.every(owner=>runtimeStore.get(owner.conversationId)?.owner?.runtimeId===owner.runtimeId);})()`), 'reload_runtime_recovery', 45000);
  requireCheck((await Promise.all(runtimeOwners.map(state))).every((result, i) => result.data?.isStreaming && result.data.sessionId === runtimeOwners[i].sessionId),
    'real Electron reload recovers B/C/D/E owners without abort or auto-respawn');
  // Preserve prior structure, then attach a new read-only SSE observation stream.
  await attachObserver();
  await focus(ownerB.conversationId);
  const inputSelector = composerInput, draft = draftB;
  requireCheck(await read(`document.querySelector(${JSON.stringify(inputSelector)})?.value===${JSON.stringify(draft)}`)
    && await read(`document.querySelector('#title')?.textContent.includes(${JSON.stringify(title)})`),
  'real Electron reload restores B draft and title');
  await focus(ownerC.conversationId); await shot('running-C-dark-narrow', 700, 600, 'dark');
  await shot('running-C-light-wide', 1320, 820, 'light');
  mark('complete_B_C_D_E_real_files');
  // Release all owned gates together: queued D/E can then make progress without
  // retaining a writer shell forever. This does not bypass production leases.
  for (const label of labels) release(projectFor[label], label);
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    await untilTask(() => fs.existsSync(path.join(projectFor[label], label.toLowerCase() + '-done.txt')), label + '_final_native_write', [runtimeOwners[i]], 180000);
  }
  await until(async () => { const states = await Promise.all(runtimeOwners.map(state)); return states.every(result => result.ok && result.data?.isStreaming === false); }, 'B_C_D_E_finished', 180000);
  requireCheck(labels.every(label => fs.readFileSync(path.join(projectFor[label], label.toLowerCase() + '-done.txt'), 'utf8') === label + '_DONE'),
    'B/C/D/E completed real native write/read tasks with exact isolated outputs');
  requireCheck(['A', ...labels].every(label => !fs.existsSync(path.join(projects[projectFor[label] === projects[1] ? 0 : 1], label.toLowerCase() + '-native.txt'))
    && !fs.existsSync(path.join(projects[projectFor[label] === projects[1] ? 0 : 1], label.toLowerCase() + '-done.txt'))), 'file results do not cross project boundaries');
  await events();
  const ownerIds = runtimeOwners.map(owner => owner.conversationId);
  for (const [i, label] of labels.entries()) {
    const owner = runtimeOwners[i];
    const tools = report.events.filter(event => event.owner?.conversationId === owner.conversationId && event.type === 'tool_execution_start');
    const toolErrors = report.events.filter(event => event.owner?.conversationId === owner.conversationId && event.type === 'tool_execution_end' && event.isError);
    check(tools.some(event => event.toolName === 'write') && tools.some(event => event.toolName === 'read') && tools.some(event => event.toolName === 'bash'), label + ' real native write/read/bash tool invocation');
    check(toolErrors.length === 0, label + ' has no tool error', { errors: toolErrors.length });
    await until(async () => (await events()).some(event => sameOwner(event.owner, owner) && event.type === 'agent_settled'), label + '_observed_settled');
    const proof = modelTurnProof(report.events, owner, 0, label + '_OK');
    requireCheck(proof.outputMatches && proof.settled && proof.toolPairsComplete && proof.writeThenRead && proof.toolErrors === 0,
      label + ' complete model/tool evidence stays on its exact native owner', proof);
  }
  const projection = await recordProjection(ownerIds); report.facts.completedProjection = projection;
  requireCheck(projection.every((record, i) => sameOwner(record.owner, runtimeOwners[i])
    && ['A', ...labels].every(label => label === labels[i] || record['has' + label] === false)),
    'public runtime store text never mixes A/B/C/D/E completion markers');
  for (const [i, label] of labels.entries()) {
    const owner = runtimeOwners[i];
    const history = await api(null, '/api/runtime-sessions?conversationId=' + encodeURIComponent(owner.conversationId));
    const proof = historyProof(history, owner.sessionId, label + '_OK');
    check(historyMatches(proof), label + ' production read-only history binds exact native session and tool result', proof);
    report.facts[label].history = proof;
  }
  mark('runtime_restart_owner_safety');
  await menuAction(ownerB.conversationId, '重启会话');
  const newB = await readyOwner(ownerB.conversationId, ownerB);
  requireCheck(Boolean(newB), 'ordinary row restart replaces B process while keeping its native session');
  requireCheck(newB.sessionId === ownerB.sessionId && newB.runtimeId !== ownerB.runtimeId && newB.runtimeGeneration !== ownerB.runtimeGeneration, 'restart preserves native session and rotates runtimeId/generation');
  const staleRead = await api({ action: 'read', owner: ownerB, command: { type: 'get_state' } });
  const staleEvents = await api({ action: 'events', owner: ownerB, cursor: 0 });
  requireCheck(staleRead.code === 'stale_runtime' && staleEvents.code === 'stale_runtime', 'old owner cannot read or replay after real runtime restart');
  requireCheck((await Promise.all([ownerC, ownerD, ownerE].map(state))).every((result, index) => result.data?.sessionId === [ownerC, ownerD, ownerE][index].sessionId),
    'B restart does not replace C/D/E');
  report.facts.B.restartedOwner = newB;
  fs.writeFileSync(path.join(out, 'recovery-input.json'), JSON.stringify({ owners: { ...owners, B: newB }, conversations: ownerIds }, null, 2));
  await focus(ownerB.conversationId); await shot('completed-B-light-wide', 1320, 820, 'light');
  report.facts.files = projects.map((cwd, index) => ({ project: index + 1,
    results: ['A', ...labels].flatMap(label => [label.toLowerCase() + '-native.txt', label.toLowerCase() + '-done.txt']).filter(file => fs.existsSync(path.join(cwd, file))).map(file => {
      const bytes = fs.readFileSync(path.join(cwd, file)); return { file, bytes: bytes.length, sha256: require('node:crypto').createHash('sha256').update(bytes).digest('hex') };
    }) }));
}
async function ownerProbe() {
  mark('model_free_restart_probe'); await waitReady();
  const before = await api();
  const prior = JSON.parse(fs.readFileSync(path.join(out, 'exercise.json'), 'utf8'));
  const candidate = prior.facts.C?.owner;
  requireCheck(before.liveCount === 0
    && before.items.some(item => item.conversationId === candidate?.conversationId && !item.owner),
  'probe starts with dormant C and no hidden Pi owner');
  await focus(candidate.conversationId);
  requireCheck((await api()).liveCount === 0, 'probe native history opens without starting Pi');
  const requests = await Promise.all([
    api({ action: 'resume', conversationId: candidate.conversationId }),
    api({ action: 'resume', conversationId: candidate.conversationId }),
  ]);
  const owner = await readyOwner(candidate.conversationId);
  const after = await api();
  requireCheck(requests.some(result => result.ok === true)
    && requests.every(result => result.ok === true || ['workspace_in_use', 'session_in_use'].includes(result.code))
    && after.liveCount === 1 && after.items.filter(item => item.owner?.sessionId === owner.sessionId).length === 1,
  'two resume requests cannot duplicate the persisted native owner');
  report.facts.probeOwner = owner;
  requireCheck((await state(owner)).data?.isStreaming === false, 'probe real Pi is idle before restart');
  const restarted = await api({ action: 'restart', owner });
  report.facts.restartResponse = { ok: restarted.ok === true, code: restarted.code || null };
  const snap = await api();
  report.facts.afterRestart = { totalCount: snap.totalCount, items: snap.items.map(item => ({ conversationId: item.conversationId, owner: item.owner, lifecycle: item.lifecycle })) };
  requireCheck(!(await events()).some(event => event.type === 'agent_start'), 'restart probe sends no prompt or model generation');
  requireCheck(restarted.ok, 'ordinary project restart accepted in model-free probe', report.facts.restartResponse);
  let next;
  await until(async () => { const snapshot = await api(); const item = snapshot.items.find(item => item.conversationId === owner.conversationId); next = item?.owner; return item?.lifecycle === 'ready' && Boolean(next?.sessionId); }, 'probe_restarted_native_identity', 65000);
  requireCheck(next.sessionId === owner.sessionId && next.runtimeId !== owner.runtimeId && next.runtimeGeneration !== owner.runtimeGeneration, 'model-free restart preserves native session and rotates runtime owner');
  const native = await state(next);
  requireCheck(native.ok && native.data?.sessionId === candidate.sessionId && native.data?.isStreaming === false,
    'restarted real Pi get_state confirms the original persisted C session and idle state');
  const rejected = await state(owner), staleEvents = await api({ action: 'events', owner, cursor: 0 });
  requireCheck(rejected.ok === false && rejected.code === 'stale_runtime' && staleEvents.code === 'stale_runtime',
    'model-free restart rejects prior owner reads and event replay', { readCode: rejected.code || null, eventCode: staleEvents.code || null });
  report.facts.restartedOwner = next;
  const history = await api(null, '/api/runtime-sessions?conversationId=' + encodeURIComponent(next.conversationId));
  requireCheck(history.ok && history.sessionId === candidate.sessionId && JSON.stringify(history.messages || []).includes('C_DONE'),
    'model-free resumed C history is from the original real persisted model task');
  requireCheck(!(await events()).some(event => event.type === 'agent_start'), 'entire resume and restart probe performs zero model generations');
  await focus(next.conversationId); await shot('model-free-C-restarted-dark-wide');
}
async function recovery() {
  mark('app_backend_restart_recovery'); await waitReady();
  const prior = JSON.parse(fs.readFileSync(path.join(out, 'recovery-input.json'), 'utf8'));
  const snap = await api();
  report.facts.recoveredSnapshot = { backendInstance: snap.backendInstance, totalCount: snap.totalCount, items: snap.items.map(item => ({ conversationId: item.conversationId, owner: item.owner, lifecycle: item.lifecycle, nativeSessionId: item.nativeSessionId })) };
  requireCheck(snap.backendInstance !== prior.owners.B.backendInstance && snap.liveCount === 0
    && ['B', 'C', 'D', 'E'].every(label => snap.items.some(item => item.conversationId === prior.owners[label].conversationId))
    && snap.items.every(item => item.lifecycle === 'dormant' && !item.owner), 'real app/backend restart restores dormant records without spawning B/C/D/E');
  for (const label of ['B', 'C', 'D', 'E']) {
    const owner = prior.owners[label];
    const hist = await api(null, '/api/runtime-sessions?conversationId=' + encodeURIComponent(owner.conversationId));
    const proof = historyProof(hist, owner.sessionId, label + '_OK');
    requireCheck(historyMatches(proof), label + ' persisted history survives actual Electron/backend restart', proof);
    const stale = await api({ action: 'read', owner, command: { type: 'get_state' } });
    const staleEvents = await api({ action: 'events', owner, cursor: 0 });
    requireCheck(stale.ok === false && stale.code === 'stale_runtime' && staleEvents.ok === false && staleEvents.code === 'stale_runtime',
      label + ' prior backend owner is rejected after restart', { readCode: stale.code || null, eventCode: staleEvents.code || null });
  }
  await focus(prior.owners.B.conversationId);
  await until(() => read(`document.querySelector('#runtimeView .rtc-output')?.textContent.includes('B_DONE')`), 'dormant_B_history_render');
  const expected = prior.owners.B;
  const title = 'Fixture B title';
  const inputSelector = composerInput;
  const draft = 'Unsent fixture draft B';
  requireCheck((await api()).liveCount === 0 && await visible(composerInput),
    'opening dormant native history keeps the ordinary composer and consumes no runtime slot');
  requireCheck(await read(`document.querySelector(${JSON.stringify(inputSelector)})?.value===${JSON.stringify(draft)}`)
    && await read(`document.querySelector('#title')?.textContent.includes(${JSON.stringify(title)})`),
  'dormant B restores its title and unsent draft after process restart');
  await shot('restart-dormant-B-dark-wide');
  requireCheck(!(await events()).some(event => event.type === 'agent_start'), 'recovery history view has zero agent_start');
  const restoredPeers = [];
  for (const label of ['C', 'D', 'E']) {
    const expectedPeer = prior.owners[label];
    await focus(expectedPeer.conversationId);
    await menuAction(expectedPeer.conversationId, '恢复会话');
    const peer = await readyOwner(expectedPeer.conversationId, expectedPeer);
    const actual = await state(peer);
    requireCheck(peer.sessionId === expectedPeer.sessionId && peer.backendInstance === snap.backendInstance
      && peer.runtimeId !== expectedPeer.runtimeId && peer.runtimeGeneration !== expectedPeer.runtimeGeneration
      && actual.ok && actual.data?.sessionId === expectedPeer.sessionId && actual.data.isStreaming === false,
    label + ' recovered peer retains its own real native history and idle RPC owner');
    restoredPeers.push(peer);
  }
  const noPromptEvents = await events();
  requireCheck(!noPromptEvents.some(event => event.type === 'agent_start'), 'ordinary recovery menus never replay a model task',
    { scope: 'startup through peer restores, before the one authorized recovery prompt', agentStarts: 0 });

  mark('recovery_real_native_turn');
  const recoveryProject = projects[0];
  requireCheck(!fs.existsSync(path.join(recoveryProject, 'recovery-native.txt')), 'recovery result file does not predate the authorized model turn');
  const recoveryTurn = await runModelTurn(expected, 'recovery', 'This is an authorized temporary fixture acceptance task. Work ONLY in the current project; do not inspect environment, credentials, user directories or use network. Use only the native write and read tools. Write recovery-native.txt with exactly RECOVERY_NATIVE_WRITE, then read it to verify the exact contents. Do not use bash or any other tool. Reply with exactly RECOVERY_OK and nothing else.', 'RECOVERY_OK', modelTurnTimeout(), true);
  const resumedOwner = recoveryTurn.owner;
  report.facts.resumedOwner = resumedOwner;
  const resumedSnapshot = await api();
  requireCheck(resumedOwner.sessionId === expected.sessionId && resumedOwner.conversationId === expected.conversationId
    && resumedOwner.runtimeId !== expected.runtimeId && resumedOwner.runtimeGeneration !== expected.runtimeGeneration
    && resumedOwner.backendInstance === snap.backendInstance && resumedOwner.backendInstance !== expected.backendInstance,
  'first ordinary send resumes B with its native session and a new runtime identity');
  requireCheck(resumedSnapshot.liveCount === 4
    && restoredPeers.every(owner => resumedSnapshot.items.some(item => sameOwner(item.owner, owner)))
    && !Object.hasOwn(resumedSnapshot, 'limit') && !Object.hasOwn(resumedSnapshot, 'hardLimit'),
  'recovery restores four ordinary native owners without replay or quota confirmation');
  const readback = await state(resumedOwner);
  requireCheck(readback.ok === true && readback.data?.sessionId === expected.sessionId && readback.data.isStreaming === false
    && readback.data.model?.provider === process.env.PI_PROVIDER && readback.data.model?.id === process.env.PI_MODEL,
  'recovery resumed Pi confirms the explicitly selected existing model');
  const recoveryBytes = fs.existsSync(path.join(recoveryProject, 'recovery-native.txt')) ? fs.readFileSync(path.join(recoveryProject, 'recovery-native.txt')) : null;
  const recoveryProof = recoveryBytes ? { bytes: recoveryBytes.length, sha256: outputDigest(recoveryBytes), exact: recoveryBytes.equals(Buffer.from('RECOVERY_NATIVE_WRITE')) } : null;
  report.facts.recoveryTurn = { ...recoveryTurn, file: recoveryProof };
  requireCheck(recoveryTurn.outputMatches && recoveryTurn.settled && recoveryTurn.idle && recoveryTurn.toolPairsComplete && recoveryTurn.writeThenRead,
    'recovery resumed native write/read turn has genuine start, exact output, settled and idle', recoveryTurn);
  requireCheck(recoveryTurn.toolNames.includes('write') && recoveryTurn.toolNames.includes('read') && recoveryTurn.completedTools.includes('write')
    && recoveryTurn.completedTools.includes('read') && recoveryTurn.toolNames.every(name => ['write', 'read'].includes(name))
    && recoveryTurn.toolErrors === 0 && recoveryTurn.toolPairsComplete,
  'recovery invokes successful native write and read tools', { toolNames: recoveryTurn.toolNames, completedTools: recoveryTurn.completedTools, toolErrors: recoveryTurn.toolErrors, toolPairsComplete: recoveryTurn.toolPairsComplete });
  requireCheck(recoveryProof?.exact === true, 'recovery file has exact expected bytes and digest', recoveryProof);
  const beforeFinalRestart = historyProof(await api(null, '/api/runtime-sessions?conversationId=' + encodeURIComponent(resumedOwner.conversationId)), expected.sessionId, 'RECOVERY_OK');
  requireCheck(historyMatches(beforeFinalRestart), 'recovery native history records the new assistant and confirmed tool results before restart', beforeFinalRestart);
  const beforeRestartEvents = await events();
  const restartCursor = beforeRestartEvents.reduce((max, event) => Math.max(max, event.seq || 0), 0);
  await menuAction(resumedOwner.conversationId, '重启会话');
  const finalOwner = await readyOwner(resumedOwner.conversationId, resumedOwner);
  requireCheck(Boolean(finalOwner), 'recovery restarted native session after real model interaction');
  requireCheck(finalOwner.sessionId === expected.sessionId && finalOwner.conversationId === resumedOwner.conversationId
    && finalOwner.backendInstance === resumedOwner.backendInstance && finalOwner.runtimeId !== resumedOwner.runtimeId
    && finalOwner.runtimeGeneration !== resumedOwner.runtimeGeneration,
  'recovery restart preserves resumed native session and rotates runtime owner');
  const finalHistory = historyProof(await api(null, '/api/runtime-sessions?conversationId=' + encodeURIComponent(finalOwner.conversationId)), expected.sessionId, 'RECOVERY_OK');
  requireCheck(historyMatches(finalHistory) && finalHistory.assistantSha256 === beforeFinalRestart.assistantSha256,
    'recovery restart retains real post-recovery native history', finalHistory);
  const oldRead = await api({ action: 'read', owner: resumedOwner, command: { type: 'get_state' } });
  const oldEvents = await api({ action: 'events', owner: resumedOwner, cursor: 0 });
  requireCheck(oldRead.ok === false && oldRead.code === 'stale_runtime' && oldEvents.ok === false && oldEvents.code === 'stale_runtime',
    'recovery old owner read and event replay are rejected', { readCode: oldRead.code || null, eventCode: oldEvents.code || null });
  await focus(finalOwner.conversationId);
  await until(async () => sameOwner((await recordProjection([finalOwner.conversationId]))[0]?.owner, finalOwner), 'recovery_current_projection');
  requireCheck(sameOwner((await recordProjection([finalOwner.conversationId]))[0]?.owner, finalOwner),
    'recovery production projection keeps only current owner after restart');
  const lateWindowStart = Date.now();
  // Observe actual delivery only: do not fabricate an old event or replace SSE.
  // A zero count is a bounded observation, NOT proof that late events cannot exist.
  await sleep(1000);
  const finalState = await state(finalOwner), finalProjection = (await recordProjection([finalOwner.conversationId]))[0];
  const allEvents = await events(), lateEvents = allEvents.filter(event => event.seq > restartCursor && sameOwner(event.owner, resumedOwner));
  report.facts.lateOwnerObservation = { afterSequence: restartCursor, observationStartedAt: lateWindowStart, observationEndedAt: Date.now(),
    oldOwnerFrames: lateEvents.length, oldOwnerModelEvents: lateEvents.filter(event => ['agent_start','message_update','message_end','tool_execution_start','tool_execution_end'].includes(event.type)).length,
    syntheticEventsInjected: false, adversarialLateDelivery: 'not exercised by this real-Pi run; offline regression is separate' };
  requireCheck(finalState.ok === true && finalState.data?.sessionId === expected.sessionId && finalState.data.isStreaming === false
    && sameOwner(finalProjection?.owner, finalOwner),
  'recovery actual post-restart event window preserves current owner projection', report.facts.lateOwnerObservation);
  const starts = allEvents.filter(event => event.type === 'agent_start');
  requireCheck(starts.length === 1 && sameOwner(starts[0].owner, resumedOwner), 'recovery restart does not automatically generate another model task');
  requireCheck((await Promise.all(restoredPeers.map(state))).every((result, index) => result.ok && result.data?.sessionId === restoredPeers[index].sessionId
    && result.data.isStreaming === false), 'recovery restart leaves other restored native owners intact');
  report.facts.finalOwner = finalOwner;
  const closedByRow = restoredPeers[0];
  await focus(closedByRow.conversationId);
  await menuAction(closedByRow.conversationId, '关闭会话');
  await until(() => visible('#confirmLayer:not([hidden]) #confirmCard button.danger'), 'close_confirmation');
  await click('#confirmCard button.danger');
  await until(async () => (await api()).items.some(item => item.conversationId === closedByRow.conversationId
    && item.lifecycle === 'dormant' && !item.owner), 'close_ordinary_peer');
  requireCheck((await state(closedByRow)).code === 'stale_runtime' && (await state(finalOwner)).data?.sessionId === finalOwner.sessionId,
    'ordinary row close retires only the selected peer');
  const peersClosed = await Promise.all(restoredPeers.slice(1).map(owner => api({ action: 'close', owner })));
  requireCheck(peersClosed.every(result => result.ok === true) && (await api()).liveCount === 1
    && (await state(finalOwner)).data?.sessionId === finalOwner.sessionId,
  'parallel recovery closes return all other slots without disturbing the current owner');
  await focus(finalOwner.conversationId); await shot('recovery-native-restarted-dark-wide');
  await menuAction(finalOwner.conversationId, '关闭会话');
  await until(() => visible('#confirmLayer:not([hidden]) #confirmCard button.danger'), 'close_confirmation');
  await click('#confirmCard button.danger');
  await until(async () => (await api()).liveCount === 0, 'close_recovered_ordinary');
  const afterClose = await api();
  requireCheck(afterClose.liveCount === 0 && !afterClose.items.some(item => item.owner)
    && afterClose.items.some(item => item.conversationId === finalOwner.conversationId && item.lifecycle === 'dormant'),
  'ordinary history remains after the last process closes');
}
async function main() {
  const phaseTimeout = phase === 'preflight' ? modelTurnTimeout() * 2 + 90000 : 900000;
  const watchdog = setTimeout(() => { report.failure = { stage, name: 'watchdog_timeout' }; report.failed = report.checks.filter(check => !check.pass).length + 1; save(); app.exit(1); }, phaseTimeout);
  let failed = false;
  try {
    await app.whenReady(); report.electron = process.versions.electron;
    await until(() => { win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http://127.0.0.1:')); return Boolean(win); }, 'production_window', 60000);
    if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    win.webContents.debugger.attach('1.3');
    win.show(); win.focus();
    const prefs = win.webContents.getLastWebPreferences();
    const noSandbox = process.env.PARALLEL_SANDBOX_MODE === 'source-no-sandbox';
    requireCheck(app.commandLine.hasSwitch('no-sandbox') === noSandbox && prefs.contextIsolation && !prefs.nodeIntegration
      && (noSandbox || prefs.sandbox === true), noSandbox
      ? 'explicit source no-sandbox launch retains context isolation and no nodeIntegration'
      : 'production main uses normal sandbox, context isolation and no nodeIntegration');
    requireCheck(await read('window.piGuiDesktop?.isDesktop===true'), 'production preload is active');
    await attachObserver();
    if (phase === 'exercise') await exercise();
    else if (phase === 'preflight') await preflight();
    else if (phase === 'owner-probe') await ownerProbe();
    else if (phase === 'recovery') await recovery();
    else throw Error('unknown_phase');
  } catch (error) {
    failed = true; report.failure = { stage, name: error.name, code: ['condition_timeout', 'check_failed', 'model_request_failed', 'task_ended_before_expected'].includes(error.message) ? error.message : 'driver_exception' };
    check(false, 'runner completed ' + stage, report.failure);
    try {
      await events();
      const snap = await api(); report.facts.failureSnapshot = { totalCount: snap.totalCount, items: snap.items?.map(item => ({ conversationId: item.conversationId, owner: item.owner, lifecycle: item.lifecycle, activity: item.activity, error: item.error })) };
      await shot('failure-' + stage);
    } catch { report.facts.failureSnapshotUnavailable = true; }
  } finally {
    clearTimeout(watchdog);
    // Release owned fixture shells even after failure, then close only the
    // exact production runtimes created in this isolated data directory.
    if (phase === 'exercise') for (const cwd of projects) for (const label of ['A', 'B', 'C', 'D', 'E']) release(cwd, label);
    let familyObserved = false;
    try {
      fs.writeFileSync(path.join(world, phase + '-ready-for-cleanup'), 'ready', { flag: 'wx' });
      const ack = path.join(world, phase + '-processes-observed');
      await until(() => fs.existsSync(ack), 'parent_process_observation', 30000);
      familyObserved = fs.readFileSync(ack, 'utf8') === 'confirmed';
    } catch { familyObserved = false; }
    check(familyObserved, 'parent observed this live process family before cleanup');
    report.cleanup = await closeRuntimeOwners(api);
    const cleanupConfirmed = report.cleanup.confirmed;
    check(cleanupConfirmed, 'cleanup public runtime closes are confirmed', report.cleanup);
    report.endedAt = new Date().toISOString(); report.failed = report.checks.filter(check => !check.pass).length;
    report.completed = !failed && report.failed === 0 && familyObserved && cleanupConfirmed;
    report.unverified = ['long-duration stress/real OS power loss', 'non-Windows platforms', 'other provider/model combinations', 'full canonical and independent security review (owned by main agent)'];
    if (failed) report.unverified.push('all stages following ' + stage);
    save();
    console.log(`Parallel Electron ${phase}: ${report.checks.length - report.failed}/${report.checks.length}; failed=${report.failed}`);
    process.exitCode = failed || report.failed ? 1 : 0;
    app.quit();
    // Production before-quit owns normal cleanup; only fall back if it hangs.
    setTimeout(() => app.exit(process.exitCode || 0), 10000).unref();
  }
}
main();
}
