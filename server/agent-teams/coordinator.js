import { check, digest, fields } from './contract.js';
import { actions, pending, ready, receiptFor, refresh, retryable, samePreset, taskOf, unresolved, uuid } from './workflow.js';

export const teamCommands = ['pauseTeam', 'stopTeam', 'transferTeam', 'recoverTeam', 'decideTask'];

function journal(run, command, fingerprint) {
  const { commands, leader, generation } = run.coordination;
  // Reserve the last two slots for reconciliation and emergency stop.
  const limit = command.type === 'stopTeam' ? 128 : command.type === 'recoverTeam' ? 127 : 126;
  check(commands.length < limit, 'budget');
  commands.push({ commandId: command.commandId, type: command.type, fingerprint, leader, generation });
}

function locate(state, taskId, id) {
  const run = state.runs.find(r => r.id === id && r.taskId === taskId && r.coordination);
  check(run, 'conflict');
  return run;
}

function leaderRole(run, leader = run.coordination.leader) {
  const i = run.preset.workflow.tasks.findIndex(t => t.key === leader);
  check(i >= 0);
  return run.preset.roles[i];
}

function checkScope(workflow, material) {
  for (const { directories } of workflow.tasks) {
    if (!directories.length) continue;
    check(material.included.every(item => ['file', 'section', 'patch'].includes(item.kind) &&
      typeof item.path === 'string' && directories.some(dir => item.path.startsWith(dir + '/'))), 'material_unverified');
  }
}

function selected(run, rework) {
  const indices = new Set();
  run.coordination.tasks.forEach((task, i) => {
    if (pending(task) || rework && retryable(run, task, i)) indices.add(i);
  });
  return indices;
}

// Called inside the same CAS as a normal review claim. Only stable identifiers,
// frozen constraints and a digest are stored. Reopening never restores consent.
export function claimBatch(state, initial, command, material, controls, eligible) {
  const { preset, taskId, issue, fingerprint } = initial;
  const { workflow } = preset;
  const next = command.continuation;
  checkScope(workflow, material);
  let run;
  if (next) {
    run = locate(state, taskId, next.runId);
    const c = run.coordination;
    check(samePreset(run, preset) && run.issue === issue && next.generation === c.generation, 'conflict');
    check(run.material.digest === material.digest && c.selectionDigest === digest(command.material.selection),
      'material_changed');
    check(!run.members.some(m => m.cleanupPending), 'cleanup_pending');
    const flags = actions(run, controls, true);
    check(next.operation === 'resume' ? flags.canResume : flags.canRework, 'conflict');
    c.generation++;
    c.state = 'running';
    c.batchOpen = true;
    run.commandId = command.commandId;
    run.fingerprint = fingerprint;
    run.sealed = false;
    run.deadline = initial.deadline;
    delete run.elapsedMs;
  } else {
    // A fresh request ID is not proof that an interrupted delivery failed.
    check(!state.runs.some(r => r.coordination && r.taskId === taskId && r.preset.id === preset.id &&
      r.issue === issue && r.material.digest === material.digest &&
      (r.coordination.batchOpen || unresolved(r) || r.coordination.state === 'paused')), 'conflict');
    run = initial;
    run.members = workflow.tasks.map(() => ({ commandId: null, status: 'not_sent' }));
    run.coordination = {
      leader: workflow.leader, generation: 1, state: 'running', batchOpen: true, commands: [],
      selectionDigest: digest(command.material.selection),
      tasks: workflow.tasks.map(({ key }) => ({ key, status: 'queued', commandId: null,
        attempts: [], acceptance: 'pending', adopted: false })),
    };
    state.runs.push(run);
  }
  refresh(run);
  check(eligible(leaderRole(run)), 'unavailable');
  for (const i of selected(run, next?.operation === 'rework')) check(eligible(preset.roles[i]), 'unavailable');
  journal(run, command, fingerprint);
  return run;
}

function beginAttempt(run, index, request, now) {
  const c = run.coordination;
  const task = c.tasks[index];
  const previous = task.attempts.at(-1);
  check(task.attempts.length < run.preset.workflow.maxAttempts, 'budget');
  if (previous) previous.answer = run.members[index];
  task.attempts.push({ leader: c.leader, generation: c.generation, commandId: request.commandId,
    previousCommandId: task.commandId, startedAt: now, nativeStatus: 'unknown', status: 'running',
    evidenceRef: null, acceptance: 'pending', adopted: false });
  task.status = 'running';
  task.commandId = request.commandId;
  task.acceptance = 'pending';
  run.members[index] = { commandId: request.commandId, status: 'unknown' };
}

function settle(run, index, member, now) {
  const task = run.coordination.tasks[index];
  const attempt = task.attempts.at(-1);
  check(task.status === 'running' && task.commandId === member.commandId, 'conflict');
  // Only a verified completed native turn or proof of non-delivery permits
  // rework. Driver errors after handoff include lost acknowledgements.
  const nativeStatus = member.source ? 'completed' : member.status === 'not_sent' ? 'not_sent' : 'unknown';
  if (member.status === 'returned' && !member.evidenceRef) member.status = 'partial';
  task.status = member.status === 'returned' ? 'returned' : nativeStatus === 'unknown' ? 'unknown' : 'failed';
  run.members[index] = member;
  Object.assign(attempt, { nativeStatus, finishedAt: now, status: task.status, evidenceRef: member.evidenceRef ?? null });
}

function closeBatch(run, now) {
  const c = run.coordination;
  c.batchOpen = false;
  refresh(run);
  if (c.state === 'paused' && c.tasks.some(t => t.status === 'queued') && !unresolved(run)) return;
  run.sealed = true;
  run.elapsedMs = now - run.startedAt;
  refresh(run);
}

function reconcile(run, now) {
  run.coordination.tasks.forEach((task, i) => {
    // A checkpoint is a real answer. The original cleanup authority, however,
    // cannot be reconstructed from disk.
    if (task.status === 'running') settle(run, i, run.members[i], now);
  });
  run.coordination.state = 'paused';
  closeBatch(run, now);
}

export function freeze(run, now = Date.now()) {
  const c = run.coordination;
  check(!['stopped', 'completed'].includes(c.state), 'conflict');
  reconcile(run, now);
  c.state = 'stopped';
  c.generation++;
  for (const task of c.tasks) if (pending(task)) task.status = 'stopped';
  run.sealed = true;
  run.elapsedMs = now - run.startedAt;
}

function decide(run, command) {
  const { key, decision } = command;
  const task = taskOf(run, key);
  check(run.sealed && !run.recordId && task.status === 'returned', 'conflict');
  const attempt = task.attempts.at(-1);
  check(attempt.evidenceRef && attempt.nativeStatus === 'completed', 'no_evidence');
  if (decision === 'adopt') {
    check(task.acceptance === 'accepted' && !task.adopted, 'conflict');
    attempt.adopted = task.adopted = true;
  } else {
    check(['accept', 'reject'].includes(decision));
    check(task.acceptance === 'pending', 'conflict');
    if (decision === 'accept') {
      const spec = run.preset.workflow.tasks.find(item => item.key === key);
      check(spec.dependsOn.every(dep => taskOf(run, dep).acceptance === 'accepted'), 'conflict');
    }
    attempt.acceptance = task.acceptance = decision === 'accept' ? 'accepted' : 'rejected';
  }
  refresh(run);
}

export function teamControl({ scope, command, store, controls, now, eligible }) {
  const { type, runId, commandId, generation, leader, key, decision } = command;
  const extra = type === 'transferTeam' ? ['leader'] : type === 'decideTask' ? ['key', 'decision'] : [];
  fields(command, ['type', 'scopeKey', 'revision', 'runId', 'generation', 'commandId', ...extra]);
  check(command.scopeKey === digest(scope), 'stale_parent');
  check(uuid(commandId) && uuid(runId) && Number.isSafeInteger(generation) && generation >= 1);
  const fingerprint = digest([scope, type, command.revision, runId, generation, leader, key, decision]);
  const snapshot = store.read(scope.projectId);
  const prior = receiptFor(snapshot, commandId);
  if (prior) {
    check(prior.taskId === scope.taskId && prior.fingerprint === fingerprint, 'command_conflict');
    if (type === 'stopTeam') controls.cancel(scope, locate(snapshot, scope.taskId, runId));
    return;
  }
  function transition(state) {
    check(state.revision === command.revision && !receiptFor(state, commandId), 'conflict');
    const run = locate(state, scope.taskId, runId);
    const c = run.coordination;
    check(generation === c.generation && c.state !== 'stopped' && !run.recordId, 'conflict');
    controls.assertOwner(run);
    switch (type) {
      case 'pauseTeam':
        check(c.state === 'running', 'conflict');
        c.state = 'paused';
        break;
      case 'stopTeam':
        freeze(run, now());
        break;
      case 'recoverTeam':
        check(c.batchOpen && !controls.active(run), 'conflict');
        reconcile(run, now());
        break;
      case 'transferTeam':
        check(!c.batchOpen && !controls.active(run) && c.state === 'paused' && !unresolved(run) &&
          leader !== c.leader && state.presets.some(p => samePreset(run, p)), 'conflict');
        check(eligible(leaderRole(run, leader)), 'unavailable');
        c.leader = leader;
        c.generation++;
        break;
      case 'decideTask':
        decide(run, command);
        break;
    }
    journal(run, command, fingerprint);
    return run;
  }
  if (type === 'stopTeam') {
    controls.stopBatch(scope, store, transition, run => run.id === runId &&
      run.coordination.generation === generation + 1 && run.coordination.commands.some(entry =>
        entry.type === type && entry.commandId === commandId && entry.fingerprint === fingerprint));
  } else store.change(scope.projectId, transition);
}

function isolated(state, target, index, answer, uniqueAnswers) {
  if (!answer.source) return answer;
  const previous = [];
  for (const run of state.runs) {
    for (const [i, member] of run.members.entries()) {
      if (run !== target || i !== index) previous.push(member);
      for (const attempt of run.coordination?.tasks[i]?.attempts ?? []) {
        if (attempt.answer) previous.push(attempt.answer);
        if (attempt.conflictSource) previous.push({ source: attempt.conflictSource });
      }
    }
    if (run.followup?.answer) previous.push(run.followup.answer);
  }
  const [verified] = uniqueAnswers(previous, [answer]);
  if (verified.source) return verified;
  // Both members of this blind round lose independence. Keep the rejected
  // source private so a third receipt from the same thread cannot pass.
  const c = target.coordination;
  c.tasks[index].attempts.at(-1).conflictSource = answer.source;
  target.members.forEach((member, i) => {
    const task = c.tasks[i], attempt = task.attempts.at(-1);
    if (i === index || attempt?.generation !== c.generation || !member.source ||
      uniqueAnswers([answer], [member])[0].source) return;
    attempt.conflictSource = member.source;
    target.members[i] = { commandId: member.commandId, status: 'isolation_unknown',
      ...(member.cleanupPending && { cleanupPending: true }) };
    if (task.status !== 'running') {
      task.status = attempt.status = 'unknown';
      attempt.nativeStatus = 'unknown';
      attempt.evidenceRef = null;
    }
  });
  return { ...verified, ...(answer.cleanupPending && { cleanupPending: true }) };
}

// One scheduler owns one fixed set of indices. A wave awaits every release
// before another can start, and at most one Codex lease is in each wave.
export async function schedule({ store, scope, command, now, uniqueAnswers }, { run, tasks }, job, eligible, invoke) {
  const rework = command.continuation?.operation === 'rework';
  const remaining = selected(run, rework);
  const { maxConcurrency } = run.preset.workflow;
  const matches = target => target.commandId === run.commandId && target.coordination.batchOpen &&
    target.coordination.generation === run.coordination.generation &&
    target.coordination.leader === run.coordination.leader;
  const lookup = state => locate(state, scope.taskId, run.id);
  const runnable = (target, i) => ready(target, i) && (pending(target.coordination.tasks[i]) ||
    rework && retryable(target, target.coordination.tasks[i], i));
  let interrupted = false;

  async function send(i) {
    const request = tasks[i];
    const role = run.preset.roles[i];
    let sent = false, released = false, confirmed = false;
    function confirmRelease() {
      if (confirmed) return;
      store.change(scope.projectId, state => {
        const target = lookup(state);
        const c = target.coordination;
        const member = target.members[i];
        const attempt = c.tasks[i].attempts.at(-1);
        check(c.state === 'stopped' && c.generation === run.coordination.generation + 1 &&
          target.commandId === run.commandId && attempt?.generation === run.coordination.generation &&
          attempt.commandId === request.commandId && member.commandId === request.commandId &&
          member.cleanupPending === true, 'conflict');
        delete member.cleanupPending;
        member.cleanupConfirmed = true;
      });
      confirmed = true;
    }
    const hooks = {
      before() {
        if (interrupted || job.signal.aborted) return false;
        // Synchronous intent immediately before handoff, after all awaited
        // material and permission checks. Pause and transfer win this race.
        store.change(scope.projectId, state => {
          const target = lookup(state);
          check(matches(target) && target.coordination.state === 'running' && runnable(target, i) &&
            state.presets.some(p => samePreset(target, p)), 'conflict');
          check(eligible(leaderRole(target)) && eligible(role), 'unavailable');
          check(now() < target.deadline, 'budget');
          beginAttempt(target, i, request, now());
        });
        sent = true;
        return true;
      },
      checkpoint(answer) {
        if (!answer.source || job.signal.aborted) return;
        store.change(scope.projectId, state => {
          const target = lookup(state);
          const member = target.members[i];
          check(matches(target) && member.commandId === request.commandId &&
            target.coordination.tasks[i].status === 'running' && !member.source, 'conflict');
          target.members[i] = { ...isolated(state, target, i, { ...answer, commandId: request.commandId },
            uniqueAnswers), cleanupPending: true };
        });
      },
      released() {
        released = true;
        if (job.signal.aborted) confirmRelease();
      },
    };
    const result = await invoke(request, role, hooks);
    if (job.signal.aborted) {
      if (released) confirmRelease();
      return;
    }
    if (!sent) { interrupted = true; return; }
    const current = lookup(store.read(scope.projectId));
    if (!matches(current)) {
      if (released && current.coordination.state === 'stopped') confirmRelease();
      return;
    }
    store.change(scope.projectId, state => {
      const target = lookup(state);
      check(matches(target), 'conflict');
      const saved = target.members[i];
      let member;
      if (saved.cleanupPending) {
        // Checkpoint wins over late errors and a second inconsistent result.
        member = saved;
        if (released) delete member.cleanupPending;
      } else member = isolated(state, target, i, { commandId: request.commandId, ...result }, uniqueAnswers);
      settle(target, i, member, now());
      refresh(target);
      if (member.cleanupPending || target.coordination.tasks[i].status === 'unknown') interrupted = true;
    });
  }

  while (remaining.size && !interrupted && !job.signal.aborted && now() < run.deadline) {
    const target = lookup(store.read(scope.projectId));
    if (!matches(target)) return;
    if (target.coordination.state !== 'running') break;
    const wave = [];
    let codex = false;
    for (const i of remaining) {
      if (!runnable(target, i) || codex && tasks[i].target === 'codex') continue;
      wave.push(i);
      if (tasks[i].target === 'codex') codex = true;
      if (wave.length === maxConcurrency) break;
    }
    if (!wave.length) break;
    for (const i of wave) remaining.delete(i);
    const settled = await Promise.allSettled(wave.map(send));
    const failure = settled.find(r => r.status === 'rejected');
    if (failure) throw failure.reason;
  }
  if (job.signal.aborted || !matches(lookup(store.read(scope.projectId)))) return;
  store.change(scope.projectId, state => {
    const target = lookup(state);
    check(matches(target), 'conflict');
    if (interrupted || now() >= run.deadline) target.coordination.state = 'paused';
    closeBatch(target, now());
  });
}
