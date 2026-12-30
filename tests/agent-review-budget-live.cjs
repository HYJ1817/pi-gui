'use strict';

// Gateway research only. No runtime integration, auth data, project data or
// product qualification. A plain invocation never starts a paid request.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { cases } = require('./fixtures/agent-review-budget-cases.cjs');
const origin = 'http://127.0.0.1:3425/v1/responses';
const liveFlags = new Map([
  ['--live-workbuddy', 'workbuddy/deepseek-v4.1-flash'],
  ['--live-raccoon', 'raccoon/sn-deepseek-v4-1-flash-1214'],
  ['--live-grok', 'grok/grok-4.7'],
  ['--observe-grok', 'grok/grok-4.7'],
]);
const selected = process.argv.filter(arg => liveFlags.has(arg));
const model = liveFlags.get(selected[0]) || 'fixture';
const observe = selected[0] === '--observe-grok';
const durationMs = 90_000;
const unit = 128, maxOutput = 3 * unit;
const prompts = ['Read all rules and trace the state carefully.',
  'Try to falsify the claim. Check precedence, scope and boundary cases.',
  'Work the example independently and verify each condition against the source.'];
const hash = text => createHash('sha256').update(text).digest('hex');
const round = n => Math.ceil(n);
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000;
const gap = (status, elapsedMs = 0, usage = null) => ({ status, value: null, line: null, elapsedMs, usage });
const sum = (rows, key) => rows.every(r => r.usage) ? rows.reduce((n, r) => n + r.usage[key], 0) : null;

function bodyFor(text, cap) {
  assert.ok([16, unit, maxOutput].includes(cap));
  return { model, input: [{ role: 'user', content: text }], stream: true, store: false, max_output_tokens: cap };
}

function parse(rows, lines, cap, elapsedMs, allowOverCap = false) {
  const row = rows.findLast(s => ['response.completed', 'response.incomplete', 'response.failed'].includes(s?.type));
  const errorCodes = new Map([
    ['rate_limit_exceeded', 'rate_limited'], ['rate_limit', 'rate_limited'],
    ['insufficient_quota', 'quota_exhausted'], ['invalid_api_key', 'authorization_denied'],
    ['authentication_error', 'authorization_denied'], ['permission_denied', 'authorization_denied'],
  ]);
  const stop = rows.map(s => errorCodes.get(s?.type === 'error' ? (s.code ?? s.error?.code) :
    s?.type === 'response.failed' ? s.response?.error?.code : null)).find(Boolean);
  if (stop && (!row || row.response?.model !== model)) return { ...gap('gateway_error', elapsedMs), stop };
  if (!row || row.response?.model !== model) return gap('unknown', elapsedMs);
  const r = row.response;
  const { input_tokens: input, output_tokens: output, total_tokens: total } = r.usage || {};
  const usage = [input, output, total].every(count) && input + output === total
    ? { input, output, total } : null;
  if (stop) return { ...gap('gateway_error', elapsedMs, usage), stop };
  if (!usage) return gap('invalid_usage', elapsedMs);
  if (output > cap && !allowOverCap) return { ...gap('over_cap', elapsedMs, usage), stop: 'output_cap_exceeded' };
  if (row.type !== 'response.completed' || r.status !== 'completed') {
    return gap(r.incomplete_details?.reason === 'max_output_tokens' ? 'output_limit' : 'incomplete', elapsedMs, usage);
  }
  const message = Array.isArray(r.output) ? r.output.filter(item => item?.type !== 'reasoning') : [];
  if (message.length !== 1 || message[0]?.type !== 'message' || message[0].role !== 'assistant' ||
    !Array.isArray(message[0].content) || !message[0].content.every(p => p?.type === 'output_text' && typeof p.text === 'string')) {
    return gap('invalid_reply', elapsedMs, usage);
  }
  try {
    const answer = JSON.parse(message[0].content.map(p => p.text).join(''));
    const { verdict, line, quote } = answer;
    assert.deepEqual(Object.keys(answer).sort(), ['line', 'quote', 'verdict']);
    if (verdict === 'unknown' && line === null && quote === '') return gap('unknown', elapsedMs, usage);
    assert.ok(['supports', 'disputes'].includes(verdict));
    assert.ok(Number.isInteger(line) && typeof quote === 'string' && quote && lines[line - 1] === quote);
    return { status: 'returned', value: verdict === 'supports', line, elapsedMs, usage };
  } catch { return gap('invalid_reply', elapsedMs, usage); }
}

async function request(text, lines, cap, deadline, allowOverCap = false, send = fetch) {
  const start = performance.now();
  const remaining = deadline - start;
  if (remaining < 1) return { ...gap('timeout'), sent: false };
  const elapsed = () => round(performance.now() - start);
  try {
    const response = await send(origin, { method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(Math.floor(remaining)),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(bodyFor(text, cap)) });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
      await response.body?.cancel().catch(() => {});
      const stop = response.status === 429 ? 'rate_limited' : [401, 403].includes(response.status) ? 'authorization_denied' : null;
      return { ...gap(response.ok ? 'invalid_reply' : 'http_error', elapsed()), httpStatus: response.status, stop };
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 1024 * 1024) return gap('invalid_reply', elapsed());
      chunks.push(chunk);
    }
    const events = Buffer.concat(chunks).toString('utf8').split(/\r?\n/)
      .filter(l => l.startsWith('data: {')).map(l => JSON.parse(l.slice(6)));
    return parse(events, lines, cap, elapsed(), allowOverCap);
  } catch (error) { return gap(error.name === 'TimeoutError' ? 'timeout' : 'unconfirmed', elapsed()); }
}

function prompt(lines, claim, instruction, challenge) {
  const text = lines.map((l, i) => (i + 1) + '. ' + l).join('\n');
  const context = challenge ? '\nAn anonymous prior opinion ' + (challenge.value ? 'supports' : 'disputes') +
    ' the claim and cites line ' + challenge.line + ': ' + lines[challenge.line - 1] +
    '\nCheck it for a counterexample. Cite a separate source line if it resolves the disagreement.' : '';
  return instruction + '\nDecide solely from the source. ' +
    'Return only JSON with verdict (supports, disputes, unknown), line (1-based), and quote (the entire exact source line, excluding the line number). ' +
    'Use null and an empty quote for unknown.\nClaim: ' + claim + '\nSource:\n' + text + context;
}

function decide(rows) {
  const verified = rows.filter(r => r.status === 'returned');
  if (verified.length < Math.ceil(rows.length / 2)) return null;
  const margin = verified.reduce((n, r) => n + (r.value ? 1 : -1), 0);
  return margin === 0 ? null : margin > 0;
}

function challengeDecision(reply, first, second) {
  return reply?.status === 'returned' &&
    ![first.line, second.line].includes(reply.line) ? reply.value : null;
}

function calculate(decision, replies, elapsedMs, expected, relevant) {
  const citations = new Set(replies.filter(r => r.value === decision && relevant.includes(r.line)).map(r => r.line));
  return { outcome: decision === null ? 'unresolved' : decision === expected && citations.size ? 'correct' : 'wrong',
    elapsedMs, input: sum(replies, 'input'), output: sum(replies, 'output'), total: sum(replies, 'total'),
    evidence: new Set(replies.filter(r => r.status === 'returned').map(r => r.line)).size,
    relevant: citations.size,
    timeouts: replies.filter(r => r.status === 'timeout').length,
    limits: replies.filter(r => r.status === 'output_limit').length };
}

function callRecord(role, requestedCap, reply) {
  return { role, requestedCap, sent: reply.sent !== false, status: reply.status, httpStatus: reply.httpStatus ?? null,
    stop: reply.stop ?? null, elapsedMs: reply.elapsedMs, usage: reply.usage,
    overCapTokens: reply.usage ? Math.max(0, reply.usage.output - requestedCap) : null,
    verdict: reply.value, line: reply.line };
}

// Fixed permutation of questions and call roles. Operations within each
// question all use the same source and provider. No answer affects the blind
// prompt. Only a genuine conflict can supply context to a challenge.
async function exercise(index, ask) {
  const [source, claim, expected, relevant] = cases[index];
  const lines = source.split('\n');
  const jobs = [
    ['single', prompts[2] + ' Recheck the opposite answer before deciding.', maxOutput],
    ['first', prompts[0], unit], ['second', prompts[1], unit], ['extra', prompts[2], unit],
  ];
  const order = Array.from({ length: 4 }, (_, i) => jobs[(index % 2 ? 4 - i + index : i + index) % 4]);
  const answers = {};
  const calls = [];
  let stop = null;
  async function run(role, instruction, cap, allowance, challenge) {
    const reply = await ask(prompt(lines, claim, instruction, challenge), lines, cap, performance.now() + allowance);
    answers[role] = reply;
    const call = callRecord(role, cap, reply);
    calls.push(call);
    if (call.stop) stop = { role, reason: call.stop, httpStatus: call.httpStatus };
    return reply;
  }
  let sharedMs = 0;
  for (const [key, instruction, cap] of order) {
    const isShared = key === 'first' || key === 'second';
    const reply = await run(key, instruction, cap, durationMs - (isShared ? sharedMs : 0));
    if (isShared) sharedMs += reply.elapsedMs;
    if (stop) break;
  }
  const { single, first, second, extra } = answers;
  const shared = [first, second];
  const independent = shared.every(Boolean) ? decide(shared) : null;
  const disputed = shared.every(r => r?.status === 'returned') && first.value !== second.value;
  const independentMs = shared.reduce((n, r) => n + (r?.elapsedMs ?? 0), 0);
  const challengeSource = disputed ? (index % 2 ? 'first' : 'second') : null;
  const challenged = disputed && !stop
    ? await run('challenge', prompts[2], unit, durationMs - independentMs, answers[challengeSource]) : null;
  const blindReplies = [...shared, extra];
  const extraBlind = blindReplies.every(Boolean) && independentMs + extra.elapsedMs <= durationMs ? decide(blindReplies) : null;
  function arm(decision, replies) {
    const available = replies.filter(Boolean);
    if (!available.length) return { outcome: 'not_started' };
    const result = calculate(decision, available, available.reduce((n, r) => n + r.elapsedMs, 0), expected, relevant);
    return available.length === replies.length ? result : { ...result, outcome: 'partial' };
  }
  return {
    event: 'question', index, material: hash(source), order: order.map(v => v[0]), disputed, challengeSource, stop,
    arms: {
      single: arm(single ? decide([single]) : null, [single]),
      independent: arm(independent, shared),
      extraBlind: arm(extraBlind, blindReplies),
      challenge: arm(disputed ? challengeDecision(challenged, first, second) : independent,
        disputed ? [...shared, challenged] : shared),
    },
    calls,
  };
}

function usageSummary(calls) {
  const sent = calls.filter(r => r.sent);
  const measured = sent.filter(r => r.usage);
  const over = measured.filter(r => r.overCapTokens > 0);
  return { sent: sent.length, skippedBeforeSend: calls.length - sent.length, measured: measured.length,
    usageUnknown: sent.length - measured.length, requestedCapSum: sent.reduce((n, r) => n + r.requestedCap, 0),
    measuredCapSum: measured.reduce((n, r) => n + r.requestedCap, 0),
    input: sum(measured, 'input'), output: sum(measured, 'output'), total: sum(measured, 'total'),
    overCapCalls: over.length, overCapTokens: over.reduce((n, r) => n + r.overCapTokens, 0),
    maxOutput: measured.length ? Math.max(...measured.map(r => r.usage.output)) : null,
    byRequestedCap: Object.fromEntries([...new Set(sent.map(r => r.requestedCap))].sort((a, b) => a - b)
      .map(cap => [cap, { sent: sent.filter(r => r.requestedCap === cap).length,
        measured: measured.filter(r => r.requestedCap === cap).length,
        overCapCalls: over.filter(r => r.requestedCap === cap).length }])) };
}

const armRoles = { single: ['single'], independent: ['first', 'second'],
  extraBlind: ['first', 'second', 'extra'], challenge: ['first', 'second', 'challenge'] };
const outcomes = ['correct', 'wrong', 'unresolved', 'partial', 'not_started'];
function paired(rows, left, right) {
  const matrix = Object.fromEntries(outcomes.map(a => [a, Object.fromEntries(outcomes.map(b => [b, 0]))]));
  for (const r of rows) matrix[r?.arms[left].outcome ?? 'not_started'][r?.arms[right].outcome ?? 'not_started']++;
  const complete = outcomes.slice(0, 3);
  return { left, right, planned: rows.length,
    bothEvaluable: complete.reduce((n, a) => n + complete.reduce((m, b) => m + matrix[a][b], 0), 0),
    leftOnlyCorrect: matrix.correct.wrong + matrix.correct.unresolved,
    rightOnlyCorrect: matrix.wrong.correct + matrix.unresolved.correct, matrix };
}

function summarize(rows) {
  const all = Array.from({ length: cases.length }, (_, i) => rows[i] ?? null);
  const arms = Object.fromEntries(Object.entries(armRoles).map(([name, roles]) => {
    const totals = Object.fromEntries(outcomes.map(key => [key, 0]));
    for (const r of all) totals[r?.arms[name].outcome ?? 'not_started']++;
    return [name, { ...totals, planned: cases.length,
      usage: usageSummary(rows.flatMap(r => r.calls.filter(c => roles.includes(c.role)))) }];
  }));
  const disputes = rows.filter(r => r.disputed);
  return { event: 'summary', planned: cases.length, started: rows.length, notStarted: cases.length - rows.length,
    stopped: rows.find(r => r.stop)?.stop ?? null, stoppedAtIndex: rows.find(r => r.stop)?.index ?? null,
    disputes: disputes.length, challengeSent: disputes.filter(r => r.calls.some(c => c.role === 'challenge' && c.sent)).length,
    uniqueUsage: usageSummary(rows.flatMap(r => r.calls)), arms,
    pairs: [paired(all, 'single', 'independent'), paired(all, 'single', 'extraBlind'), paired(all, 'single', 'challenge'),
      paired(all, 'independent', 'extraBlind'), paired(all, 'independent', 'challenge'), paired(all, 'extraBlind', 'challenge')],
    disputedPair: paired(disputes, 'extraBlind', 'challenge') };
}

async function queue(ask, emit) {
  const rows = [];
  for (let i = 0; i < cases.length; i++) {
    const result = await exercise((5 * i + 7) % cases.length, ask);
    rows.push(result);
    emit(result);
    if (result.stop) break;
  }
  const summary = summarize(rows);
  emit(summary);
  return summary;
}

async function calibrate(ask, emit) {
  for (const cap of [16, unit, maxOutput]) {
    const reply = await ask('Synthetic quota calibration. Output BLUE one thousand times with spaces.', [], cap,
      performance.now() + durationMs);
    const passed = reply.status === 'output_limit' && reply.usage?.output === cap;
    const control = callRecord('calibration', cap, reply);
    emit({ event: 'calibration', passed, ...control });
    if (!passed) return { role: control.role, reason: control.stop ?? 'strict_calibration_failed', httpStatus: control.httpStatus };
  }
  return null;
}

async function selfTest() {
  assert.equal(cases.length, 16);
  const fingerprints = cases.map(([source, claim, expected, evidence]) => {
    assert.equal(typeof expected, 'boolean');
    assert.ok(claim && evidence.every(i => source.split('\n')[i - 1]));
    return hash(source + '\0' + claim);
  });
  assert.equal(new Set(fingerprints).size, cases.length);
  const line = 'A line from source';
  const usage = { input_tokens: 8, output_tokens: 8, total_tokens: 16 };
  const reply = (quote, stats = usage) => [{ type: 'response.completed', response: {
    status: 'completed', model, usage: stats, output: [{ type: 'message', role: 'assistant', content: [
      { type: 'output_text', text: JSON.stringify({ verdict: 'supports', line: 1, quote }) },
    ] }],
  } }];
  const falls = parse(reply(line), [line], 16, 1);
  assert.deepEqual(falls, { status: 'returned', value: true, line: 1, elapsedMs: 1, usage: { input: 8, output: 8, total: 16 } });
  assert.equal(parse(reply('fake quote'), [line], 16, 1).status, 'invalid_reply');
  assert.equal(parse(reply(line, { ...usage, output_tokens: 32 }), [line], 16, 1).status, 'invalid_usage');
  const large = reply(line, { input_tokens: 8, output_tokens: 32, total_tokens: 40 });
  assert.equal(parse(large, [line], 16, 1).status, 'over_cap');
  assert.equal(parse(large, [line], 16, 1).stop, 'output_cap_exceeded');
  assert.deepEqual(parse(large, [line], 16, 1).usage, { input: 8, output: 32, total: 40 });
  assert.equal(parse(large, [line], 16, 1, true).status, 'returned');
  assert.equal(parse(reply('fake quote', large[0].response.usage), [line], 16, 1, true).status, 'invalid_reply');
  const capped = [{ type: 'response.incomplete', response: { ...large[0].response,
    status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }];
  assert.equal(parse(capped, [], 32, 1).status, 'output_limit');
  assert.equal(parse(capped, [], 16, 1).status, 'over_cap');
  assert.equal(parse([{ type: 'error', code: 'rate_limit_exceeded' }], [], 16, 1, true).stop, 'rate_limited');
  assert.equal(parse([], [line], 16, 1).status, 'unknown');
  const no = { ...falls, value: false, line: 2 };
  assert.equal(decide([falls, no]), null);
  assert.equal(decide([falls, gap('timeout'), gap('unknown')]), null);
  assert.equal(challengeDecision(no, falls, no), null);
  assert.equal(challengeDecision({ ...no, line: 3 }, falls, no), false);
  assert.equal(calculate(null, [falls, gap('timeout')], 5, true, [1]).total, null);
  assert.equal(calculate(true, [falls], 1, true, [2]).outcome, 'wrong');
  const blocked = await request('synthetic', [], 16, performance.now() + durationMs, true,
    async (url, init) => {
      assert.equal(url, origin);
      assert.equal(init.redirect, 'error');
      assert.deepEqual(JSON.parse(init.body), bodyFor('synthetic', 16));
      return new Response(null, { status: 429 });
    });
  assert.equal(blocked.stop, 'rate_limited');
  let seen = 0;
  const over = parse(large, [line], 16, 1, true);
  const shortRun = await queue(async () => ++seen === 2 ? blocked : over, () => {});
  assert.equal(seen, 2);
  assert.equal(shortRun.stoppedAtIndex, 7);
  assert.equal(shortRun.uniqueUsage.sent, 2);
  assert.equal(shortRun.uniqueUsage.usageUnknown, 1);
  assert.equal(shortRun.notStarted, 15);
  assert.equal(shortRun.arms.independent.partial, 1);
  assert.equal(shortRun.arms.extraBlind.partial, 1);
  assert.equal(shortRun.pairs[0].matrix.not_started.not_started, 15);
  const overRun = await queue(async () => parse(large, [line], 16, 1), () => {});
  assert.equal(overRun.uniqueUsage.sent, 1);
  assert.equal(overRun.stopped.reason, 'output_cap_exceeded');
  const calibrated = [];
  assert.equal(await calibrate(async (_, __, cap) => gap('output_limit', 5, { input: 8, output: cap, total: 8 + cap }),
    row => calibrated.push(row.requestedCap)), null);
  assert.deepEqual(calibrated, [16, unit, maxOutput]);
  calibrated.length = 0;
  const calibrationFailure = await calibrate(async (_, __, cap) => cap === 16
    ? gap('output_limit', 5, { input: 8, output: cap, total: 8 + cap }) : parse(large, [line], 16, 1),
  row => calibrated.push(row.requestedCap));
  assert.equal(calibrationFailure.reason, 'output_cap_exceeded');
  assert.deepEqual(calibrated, [16, unit]);
  let calls = 0;
  const pairedRun = await exercise(0, async text => {
    calls++;
    if (calls < 5) assert.ok(!text.includes('anonymous prior opinion'));
    else assert.match(text, /anonymous prior opinion disputes/);
    return [falls, falls, no, falls, { ...no, line: 3 }][calls - 1];
  });
  assert.equal(calls, 5);
  const pairedStats = summarize([pairedRun]);
  assert.equal(pairedStats.disputedPair.planned, 1);
  assert.equal(pairedStats.uniqueUsage.sent, 5);
  assert.equal(pairedStats.arms.extraBlind.usage.sent, 3);
  assert.equal(pairedStats.arms.challenge.usage.sent, 3);
  assert.equal(pairedStats.disputedPair.leftOnlyCorrect, 1);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check-driver') {
    await selfTest();
    console.log('PASS offline experiment driver checks for 16 synthetic questions');
    return;
  }
  if (args.length !== 1 || selected.length !== 1) throw Error('Pass exactly one explicit live model flag.');
  await selfTest();
  const emit = row => console.log(JSON.stringify(row));
  emit({ event: 'run', model, mode: observe ? 'observe_requested_caps' : 'strict_cap',
    seed: '5*i+7 modulo 16', planned: cases.length, durationMs, requestedCaps: { single: maxOutput, other: unit },
    caseDigest: hash(JSON.stringify(cases)), qualification: 'gateway_research', costs: null });
  if (!observe) {
    const stopped = await calibrate(request, emit);
    if (stopped) {
      emit({ ...summarize([]), stopped });
      process.exitCode = 1;
      return;
    }
  }
  const result = await queue((text, lines, cap, deadline) => request(text, lines, cap, deadline, observe), emit);
  if (result.stopped || (!observe && result.uniqueUsage.overCapCalls)) process.exitCode = 1;
}

main().catch(error => { console.error(error.name, 'research_driver_failed'); process.exitCode = 1; });
