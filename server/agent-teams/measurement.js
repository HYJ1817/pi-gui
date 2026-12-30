import { check, conflicts, digest, fields, line, ref } from './contract.js';

const controls = ['single', 'independent', 'extraBlind'];
const arms = [...controls, 'challenge'];
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000;
const quantile = (sorted, q) => sorted.length ? sorted[Math.ceil(sorted.length * q) - 1] : null;

// Deterministic paired bootstrap over questions, including unresolved pairs as
// zero change. Missing outcomes remain separately visible and block inference.
function paired(rows, name) {
  let corrected = 0, regressed = 0, unresolved = 0;
  const changes = rows.map(row => {
    const before = row[name].correct, after = row.challenge.correct;
    if (before === null || after === null) { unresolved++; return 0; }
    if (before === after) return 0;
    if (after) { corrected++; return 1; }
    regressed++;
    return -1;
  });
  let seed = 39221;
  const n = changes.length;
  const samples = n < 2 ? [] : Array.from({ length: 2000 }, () => {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      sum += changes[Math.floor(seed * n / 4294967296)];
    }
    return sum / n;
  }).sort((a, b) => a - b);
  return { corrected, regressed, unresolved, netGain: n ? (corrected - regressed) / n : null,
    interval95: samples.length ? [quantile(samples, 0.025), quantile(samples, 0.975)] : null };
}

function summarize(rows) {
  const byArm = {};
  for (const arm of arms) {
    const entries = rows.map(row => row[arm]);
    const sum = key => entries.length && entries.every(e => e[key] !== null)
      ? entries.reduce((n, e) => n + e[key], 0) : null;
    byArm[arm] = {
      timeouts: entries.filter(e => e.timeout).length, unknown: entries.filter(e => e.correct === null).length,
      falsePositives: sum('falsePositives'), omissions: sum('omissions'), evidence: sum('evidence'),
      tokens: sum('tokens'), costUsd: sum('costUsd'), unknownCosts: entries.filter(e => e.costUsd === null).length,
      p95Ms: quantile(entries.map(e => e.elapsedMs).sort((a, b) => a - b), 0.95),
    };
  }
  return { count: rows.length, byArm, comparisons: Object.fromEntries(controls.map(name => [name, paired(rows, name)])) };
}

// Offline analysis of externally blinded, human/hidden-test adjudicated pairs.
// Never use model agreement or this report as a qualification or feature switch.
export function measureTeams(rows) {
  return report(rows, ['fixture', 'qualified']);
}

function report(rows, modes) {
  check(Array.isArray(rows) && rows.length <= 1000);
  const seen = new Set();
  for (const row of rows) {
    check(row && !seen.has(ref(row.questionId)) && typeof row.triggered === 'boolean'
      && row.questionType === rows[0].questionType && ref(row.questionType)
      && ['human', 'hiddenTest'].includes(row.judge) && row.blinded === true
      && modes.includes(row.mode) && row.mode === rows[0].mode);
    seen.add(row.questionId);
    const base = row.independent;
    check(base && count(base.maxTokens) && base.maxTokens > 0 && count(base.durationMs) && base.durationMs > 0
      && typeof base.materialDigest === 'string' && /^[a-f0-9]{64}$/.test(base.materialDigest)
      && ref(base.sealRef) && ref(base.promptRef));
    for (const arm of arms) {
      const e = row[arm];
      check(e && e.maxTokens === base.maxTokens && e.durationMs === base.durationMs
        && e.promptRef === base.promptRef && e.materialDigest === base.materialDigest
        && (arm === 'single' || e.sealRef === base.sealRef), 'unmatched');
      check([true, false, null].includes(e.correct) && typeof e.timeout === 'boolean' && (!e.timeout || e.correct === null)
        && Number.isSafeInteger(e.elapsedMs) && e.elapsedMs >= 0 && (e.timeout || e.elapsedMs <= e.durationMs)
        && (e.costUsd === null || Number.isFinite(e.costUsd) && e.costUsd >= 0 && e.costUsd <= 1e6)
        && (e.tokens === null || count(e.tokens) && e.tokens <= e.maxTokens)
        && [e.falsePositives, e.omissions, e.evidence].every(v => v === null || count(v)));
    }
  }
  return { mode: rows[0]?.mode ?? null, questionType: rows[0]?.questionType ?? null,
    all: summarize(rows), triggered: summarize(rows.filter(r => r.triggered)), challengeDefault: false };
}

// Separate self-reported cohort. The host never treats these as execution receipts.
// A single common ceiling prevents per-arm overrides. The seal is computed here,
// never accepted from the form. Non-triggered cases retain the independent result.
export function compareManual(run, command) {
  check(run.mode === 'manual' && run.sealed && !run.comparison && run.members.length >= 2, 'conflict');
  check(run.members.some(m => m.status === 'returned'), 'no_evidence');
  const triggered = !!run.followup;
  check(triggered || !conflicts(run.members).length, 'no_conflict');
  const names = triggered ? arms : controls;
  fields(command, ['type', 'runId', 'revision', 'maxTokens', 'durationMs', 'blinded', 'judgeRef', ...names]);
  const { maxTokens, durationMs, blinded } = command;
  check(blinded === true);
  const common = { maxTokens, durationMs, materialDigest: run.material.digest, promptRef: digest(run.issue) };
  const row = { questionId: run.id, triggered, mode: 'manual', questionType: 'fact',
    judge: 'human', blinded, judgeRef: line(command.judgeRef, 240) };
  const sealRef = digest([run.id, run.members]);
  for (const name of names) {
    const result = command[name];
    fields(result, ['correct', 'timeout', 'elapsedMs', 'costUsd', 'tokens', 'falsePositives', 'omissions', 'evidence']);
    check(count(result.elapsedMs) && result.elapsedMs > 0 && (result.timeout || result.elapsedMs <= durationMs)
      && (result.tokens === null || count(result.tokens) && result.tokens <= maxTokens), 'budget');
    row[name] = { ...common, ...result, sealRef: name === 'single' ? null : sealRef };
  }
  if (!triggered) row.challenge = row.independent;
  if (run.followup?.answer.status === 'absent') check(row.challenge.correct === null);
  report([row], ['manual']);
  run.comparison = row;
}

export function manualReport(runs) {
  const rows = runs.filter(r => r.mode === 'manual' && r.comparison).map(r => r.comparison);
  return rows.length ? report(rows, ['manual']) : null;
}
