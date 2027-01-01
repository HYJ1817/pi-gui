import { check, digest, fields, presetContent } from './contract.js';

export const uuid = id => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);

export function receiptFor(state, id) {
  for (const run of state.runs) {
    if (run.mode !== 'review') continue;
    const found = run.coordination?.commands.find(entry => entry.commandId === id);
    if (found) return { taskId: run.taskId, fingerprint: found.fingerprint };
    if (run.commandId === id) return run;
  }
}

export function continuationOf(value) {
  fields(value, ['runId', 'generation', 'operation']);
  check(uuid(value.runId) && Number.isSafeInteger(value.generation) && value.generation > 0 &&
    ['resume', 'rework'].includes(value.operation));
  return { runId: value.runId, generation: value.generation, operation: value.operation };
}

export function taskOf(run, key) {
  const task = run.coordination.tasks.find(t => t.key === key);
  check(task);
  return task;
}

export const pending = task => ['queued', 'blocked'].includes(task.status);
export const unresolved = run => run.members.some(m => m.cleanupPending || m.status === 'cleanup_pending') ||
  run.coordination.tasks.some(task => task.status === 'unknown' || task.status === 'running');

export function ready(run, index) {
  return run.preset.workflow.tasks[index].dependsOn.every(key => {
    const dependency = taskOf(run, key);
    return dependency.status === 'returned' && dependency.acceptance !== 'rejected';
  });
}

export function retryable(run, task, index) {
  return (task.status === 'failed' || task.acceptance === 'rejected') &&
    task.attempts.length < run.preset.workflow.maxAttempts && ready(run, index);
}

export function refresh(run) {
  const c = run.coordination;
  c.tasks.forEach((task, i) => {
    if (pending(task)) task.status = ready(run, i) ? 'queued' : 'blocked';
  });
  if (run.sealed && c.state !== 'stopped') {
    c.state = c.tasks.every(task => task.acceptance === 'accepted') ? 'completed' : 'needs_attention';
  }
}

export function actions(run, controls, current) {
  const c = run.coordination;
  const idle = !controls.active(run) && !c.batchOpen && !run.recordId &&
    !['stopped', 'completed'].includes(c.state) && c.commands.length < 126 && current && !unresolved(run);
  return {
    canRecover: c.batchOpen && !controls.active(run),
    canResume: idle && c.tasks.some(task => task.status === 'queued'),
    canRework: idle && c.tasks.some((task, i) => retryable(run, task, i)),
  };
}

// Never spread an attempt or private command ledger into an unsealed response.
// Native checkpoints are durable even while the other reviewers are working.
export function present(run, controls, presets) {
  const c = run.coordination;
  const current = presets.some(p => samePreset(run, p));
  const flags = actions(run, controls, current);
  const summary = { needsYou: [], inProgress: [], completed: [] };
  const tasks = c.tasks.map((task, i) => {
    const { key, status, commandId } = task;
    if (run.sealed && task.acceptance === 'accepted') summary.completed.push(key);
    else if (!flags.canRecover && (status === 'running' ||
      c.state === 'running' && pending(task))) summary.inProgress.push(key);
    else summary.needsYou.push(key);
    return { key, status, commandId, acceptance: run.sealed ? task.acceptance : 'pending',
      adopted: run.sealed && task.adopted, evidenceRef: run.sealed ? run.members[i].evidenceRef ?? null : null,
      attempts: task.attempts.map(a => {
        const { commandId, previousCommandId, leader, generation, startedAt } = a;
        const info = { commandId, previousCommandId, leader, generation, startedAt };
        if (run.sealed) Object.assign(info, { nativeStatus: a.nativeStatus, finishedAt: a.finishedAt,
          status: a.status, evidenceRef: a.evidenceRef, acceptance: a.acceptance, adopted: a.adopted });
        return info;
      }) };
  });
  const { leader, generation, state } = c;
  // Admission receipts only. A second window may already have continued
  // the run when the original sender tries to reconcile a lost response.
  const batches = c.commands.filter(entry => entry.type === 'startReview')
    .map(({ commandId, leader, generation }) => ({ commandId, leader, generation }));
  const { id, mode, taskId, commandId, preset, issue, startedAt, deadline, sealed, material } = run;
  return { id, mode, taskId, commandId, preset, issue, startedAt, deadline, sealed, material,
    ...(sealed && { elapsedMs: run.elapsedMs }), ...(run.recordId && { recordId: run.recordId }),
    coordination: { leader, generation, state, summary, tasks, batches, ...flags },
    members: run.sealed ? run.members : tasks.map(({ commandId }) => ({ commandId, status: 'unknown' })) };
}

// Validate the journal again on reopen. A missing command or a misaligned
// task could otherwise turn an accepted attempt back into an unsent one.
export function validateWorkflows(state) {
  const ids = new Set();
  function remember(id) {
    check(uuid(id) && !ids.has(id), 'storage');
    ids.add(id);
  }
  for (const run of state.runs) {
    if (!run.coordination && !run.preset?.workflow) continue;
    const c = run.coordination;
    const spec = presetContent(run.preset).workflow;
    check(run.mode === 'review' && spec && c && Array.isArray(c.tasks) && c.tasks.length === spec.tasks.length &&
      c.tasks.length === run.members.length && Number.isSafeInteger(c.generation) && c.generation > 0 &&
      spec.tasks.some(t => t.key === c.leader) && Array.isArray(c.commands) && c.commands.length <= 128 &&
      ['running', 'paused', 'needs_attention', 'completed', 'stopped'].includes(c.state) &&
      (c.state !== 'running' || c.batchOpen) &&
      (c.state !== 'completed' || c.tasks.every(task => task.acceptance === 'accepted')) &&
      typeof c.batchOpen === 'boolean' && (!c.batchOpen || !run.sealed) &&
      (run.sealed === ['needs_attention', 'completed', 'stopped'].includes(c.state)), 'storage');
    for (const [i, entry] of c.commands.entries()) {
      remember(entry.commandId);
      check(/^[a-f0-9]{64}$/.test(entry.fingerprint) && entry.generation <= c.generation &&
        spec.tasks.some(t => t.key === entry.leader) && (i === 0
          ? entry.type === 'startReview' && entry.generation === 1 && entry.leader === spec.leader
          : entry.generation === c.commands[i - 1].generation +
            (['startReview', 'transferTeam', 'stopTeam'].includes(entry.type) ? 1 : 0)), 'storage');
    }
    const latest = c.commands.findLast(e => e.type === 'startReview');
    const last = c.commands.at(-1);
    const legacyStop = c.state === 'stopped' && last?.type !== 'stopTeam';
    check(latest?.commandId === run.commandId && latest.fingerprint === run.fingerprint &&
      last.leader === c.leader && last.generation + (legacyStop ? 1 : 0) === c.generation, 'storage');
    c.tasks.forEach((task, i) => {
      const member = run.members[i];
      const current = task.attempts.at(-1);
      check(task.key === spec.tasks[i].key && Array.isArray(task.attempts) &&
        task.attempts.length <= spec.maxAttempts && task.commandId === (task.attempts.at(-1)?.commandId ?? null) &&
        member.commandId === task.commandId && ['pending', 'accepted', 'rejected'].includes(task.acceptance) &&
        ['queued', 'blocked', 'running', 'returned', 'failed', 'unknown', 'stopped'].includes(task.status) &&
        (task.status !== 'running' || c.batchOpen) && (task.commandId === null) === (pending(task) || task.status === 'stopped') &&
        (task.status !== 'returned' || member.status === 'returned' && member.evidenceRef && member.source) &&
        (!current || current.status === task.status && current.acceptance === task.acceptance &&
          current.adopted === task.adopted) &&
        (task.status !== 'failed' || ['completed', 'not_sent'].includes(current.nativeStatus)) &&
        (task.status !== 'returned' || current.nativeStatus === 'completed' &&
          member.source.attemptId === task.commandId && current.evidenceRef === member.evidenceRef) &&
        (!task.adopted || task.acceptance === 'accepted') &&
        (task.acceptance === 'pending' || task.status === 'returned'), 'storage');
      for (const [j, attempt] of task.attempts.entries()) {
        remember(attempt.commandId);
        check(attempt.previousCommandId === (task.attempts[j - 1]?.commandId ?? null) &&
          c.commands.some(entry => entry.type === 'startReview' && entry.generation === attempt.generation &&
            entry.leader === attempt.leader) && (j === 0 || attempt.generation > task.attempts[j - 1].generation), 'storage');
      }
    });
  }
}

export function samePreset(run, preset) {
  return run.preset.id === preset.id && run.preset.version === preset.version && digest(run.preset) === digest(preset);
}
