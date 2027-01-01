import { randomUUID } from 'node:crypto';
import { check, conflicts, digest, fields, line } from './contract.js';

// Check every line without changing indentation, which matters for quoted evidence.
function excerptText(value, limit) {
  check(typeof value === 'string' && value.length <= limit && value.trim());
  const text = value.replace(/\r\n?/g, '\n');
  for (const part of text.split('\n')) line(part.replaceAll('\t', ' '), limit, true);
  return text;
}

// Local text is a frozen excerpt, not a verified P2 snapshot. Its digest
// identifies the text only. Project decisions reference it without copying it.
export function startManual(state, scope, command, now) {
  fields(command, ['type', 'revision', 'presetId', 'issue', 'excerpt']);
  const preset = state.presets.find(p => p.id === command.presetId);
  check(preset, 'conflict');
  check(!preset.workflow, 'denied');
  check(state.runs.length < 128, 'capacity');
  const excerpt = excerptText(command.excerpt, 1200);
  const hash = digest(excerpt);
  const run = {
    id: randomUUID(), taskId: scope.taskId, mode: 'manual', startedAt: now,
    preset, issue: line(command.issue), excerpt, material: { id: 'manual:' + hash.slice(0, 12), digest: hash },
    members: preset.roles.map(() => ({ status: 'pending' })), sealed: false,
  };
  state.runs.push(run);
  // Staged answers are private to the store, outside every read projection.
  // This is application-level blinding, not encryption or reviewer authentication.
  (state.manualPending ??= []).push({ runId: run.id, answers: [] });
}

function answerFor(run, command, keys) {
  const absent = command.verdict === 'absent';
  const detail = ['trigger', 'impact', 'counterexample', 'gaps'];
  fields(command, absent ? keys : [...keys, 'claim', 'evidenceRef', 'quote', ...detail]);
  const source = { kind: 'manual' };
  if (absent) return { status: 'absent', source };
  check(['supports', 'disputes', 'unknown'].includes(command.verdict));
  const answer = {
    status: 'returned', source, verdict: command.verdict, claim: line(command.claim),
    evidenceRef: line(command.evidenceRef, 240),
  };
  for (const key of detail) {
    const value = line(command[key] ?? '', 240, true);
    if (value) answer[key] = value;
  }
  if (command.quote != null && command.quote !== '') {
    const quote = excerptText(command.quote, 360);
    const offset = run.excerpt.indexOf(quote);
    check(offset >= 0, 'unmatched');
    answer.quote = quote;
    answer.quoteLine = run.excerpt.slice(0, offset).split('\n').length;
  }
  return answer;
}

export function submitManual(state, run, command, now) {
  check(run.mode === 'manual' && !run.sealed, 'conflict');
  const pending = state.manualPending?.find(item => item.runId === run.id);
  check(pending && pending.answers.length === command.index
    && run.members[command.index]?.status === 'pending', 'conflict');
  pending.answers.push(answerFor(run, command, ['type', 'revision', 'runId', 'index', 'verdict']));
  run.members[command.index] = { status: 'submitted' };
  if (pending.answers.length === run.members.length) {
    run.members = pending.answers;
    run.sealed = true;
    run.sealedAt = now;
    state.manualPending = state.manualPending.filter(item => item !== pending);
  }
}

// One locally transcribed reply. No execution, forwarding, or alteration of votes.
export function challengeManual(run, command, now) {
  check(run.mode === 'manual' && run.sealed && !run.followup && !run.recordId && !run.comparison, 'conflict');
  const { from, to } = command;
  check(conflicts(run.members).some(pair => pair.from === from && pair.to === to), 'no_conflict');
  const answer = answerFor(run, command, ['type', 'revision', 'runId', 'from', 'to', 'verdict']);
  run.followup = {
    kind: 'challenge', from, to, answer, createdAt: now, pending: false,
    newEvidence: answer.status === 'returned' && !run.members.some(m => m.evidenceRef === answer.evidenceRef),
  };
}
