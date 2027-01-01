import { bindingActions, bindingView, updateBinding } from './bindings.js';
import { randomUUID } from 'node:crypto';
import { TeamError, check, conflicts, digest, execution, fields, line, opinion, presetContent, ref, totals } from './contract.js';
import { challengeManual, startManual, submitManual } from './manual.js';
import { compareManual, manualReport } from './measurement.js';
import { projectStore } from './store.js';
import { reviewControls } from './review-controls.js';
import { eligible as eligibleReviewer, reviewCapability, startReview } from './review.js';
import { teamControl, teamCommands } from './coordinator.js';
import { present, receiptFor } from './workflow.js';
export { measureTeams } from './measurement.js';

function identity(value) {
  return Object.freeze({ projectId: ref(value?.projectId), taskId: ref(value?.taskId) });
}

function save(state, command, grant) {
  fields(command, ['type', 'revision', 'presetId', 'name', 'roles', 'workflow']);
  const content = presetContent(command);
  check(grant.canManual === true || content.roles.every(role => role.profile), 'denied');
  const current = state.presets.find(p => p.id === command.presetId);
  check(current || command.presetId === undefined, 'conflict');
  check(!state.presets.some(p => p !== current && p.name === content.name), 'conflict');
  if (current) {
    check(!current.workflow || command.workflow !== undefined, 'conflict');
    if (command.workflow === null) delete current.workflow;
    Object.assign(current, content, { version: current.version + 1 });
  }
  else {
    check(state.presets.length < 32, 'capacity');
    state.presets.push({ id: randomUUID(), version: 1, ...content });
  }
}

function taskRun(state, scope, id) {
  const run = state.runs.find(r => r.id === id && r.taskId === scope.taskId);
  check(run, 'conflict');
  return run;
}

function record(state, scope, command, now) {
  fields(command, ['type', 'revision', 'runId', 'summary', 'dissent', 'revisit', 'priorId']);
  const run = taskRun(state, scope, command.runId);
  check(run.sealed && !run.followup?.pending && !run.recordId, 'conflict');
  check(!run.coordination || run.coordination.state === 'completed', 'conflict');
  check(run.members.some(m => m.status === 'returned'), 'no_evidence');
  const prior = state.records.find(r => r.id === command.priorId && r.mode === run.mode);
  check(!command.priorId || prior, 'conflict');
  const entry = {
    id: randomUUID(), taskId: scope.taskId, runId: run.id, mode: run.mode,
    material: run.material, priorId: prior?.id ?? null, summary: line(command.summary, 600),
    dissent: line(command.dissent ?? '', 360, conflicts(run.members).length === 0),
    revisit: line(command.revisit), gaps: totals(run.members).gaps, createdAt: now,
  };
  state.records.push(entry);
  run.recordId = entry.id;
}

function start(state, scope, command, capability, now) {
  fields(command, ['type', 'revision', 'presetId', 'issue', 'materialDigest', 'maxTokens', 'durationMs', 'mode']);
  const preset = state.presets.find(p => p.id === command.presetId);
  check(preset && command.materialDigest === capability.material.digest && command.mode === capability.mode, 'conflict');
  check(!preset.workflow, 'denied');
  check(preset.roles.every(role => role.profile && role.model), 'unavailable');
  const { maxTokens, durationMs } = command;
  check(Number.isSafeInteger(maxTokens) && maxTokens >= preset.roles.length && maxTokens <= 1_000_000
    && Number.isSafeInteger(durationMs) && durationMs >= 1 && durationMs <= 3_600_000, 'budget');
  check(state.runs.length < 128, 'capacity');
  const run = {
    id: randomUUID(), taskId: scope.taskId, preset, issue: line(command.issue, 360),
    material: capability.material, mode: capability.mode, startedAt: now, deadline: now + durationMs, maxTokens,
    members: preset.roles.map(() => ({ commandId: randomUUID(), status: 'unknown' })), sealed: false,
  };
  state.runs.push(run);
  return run;
}

function followup(state, scope, command, capability, now) {
  fields(command, ['type', 'revision', 'runId', 'from', 'to']);
  const run = taskRun(state, scope, command.runId);
  check(!run.coordination && run.mode !== 'manual' && run.sealed && !run.followup && !run.recordId, 'conflict');
  check(run.mode === capability.mode && digest(run.material) === digest(capability.material), 'material_unverified');
  const { tokens } = totals(run.members);
  check(now < run.deadline && tokens !== null && tokens < run.maxTokens, 'budget');
  const { from, to } = command;
  check(conflicts(run.members).some(p => p.from === from && p.to === to), 'no_conflict');
  run.followup = { kind: command.type, from, to, commandId: randomUUID(), pending: true, startedAt: now };
  return run;
}

function requestFor(run, index, maxTokens, commandId) {
  const role = run.preset.roles[index];
  const request = {
    commandId, role, mode: run.mode, material: run.material, issue: run.issue,
    access: 'read', tools: [], context: 'fresh', delegate: false, maxTokens, deadline: run.deadline,
  };
  if (run.followup?.kind === 'challenge') {
    const { claim, evidenceRef } = run.members[run.followup.from];
    request.challenge = { claim, evidenceRef, question: '请核对这条主张，给出可复核的反例和出处，未找到则说明。' };
  }
  return { ...request, promptDigest: digest(request) };
}

function eligible(capability, role) {
  return capability.profiles.some(p => p.id === role.profile && p.model === role.model);
}

function uniqueAnswers(previous, answers) {
  const all = [...previous, ...answers];
  return answers.map(item => {
    const a = item.source;
    if (a && all.some(other => {
      const b = other.source;
      return other !== item && b && (a.threadRef === b.threadRef || a.resultRef === b.resultRef
        || a.delegationId === b.delegationId && a.attemptId === b.attemptId);
    })) return { commandId: item.commandId, status: 'isolation_unknown' };
    return item;
  });
}

// authorize is host-only. 'read' covers the task plus project presets and approved
// project decisions. Every action and individual dispatch needs fresh authority.
// The budgeted execution path must additionally bind the immutable input, verified
// read-only isolated profiles, mode and expiry (see execution in contract.js).
// The host owns final admission, recipient consent, actual fresh-thread isolation,
// hard budget enforcement, terminal receipts and cancellation. Never expose the
// grant, scope or raw receipt to the model. The optional P2 review host has a
// separate single-round contract in review.js. No automatic retries here.
export function createAgentTeamsService({ dataDir, authorize, delegateReadOnly, createStoreDisk, current, teamStorage,
  challengeEnabled = false, manualChallengeEnabled = false, review, now = Date.now } = {}) {
  const store = projectStore(dataDir, { current, createStoreDisk }, teamStorage);
  const controls = reviewControls(teamStorage ?? {}, review?.binding);

  async function permission(scope, action, request) {
    let grant;
    try { grant = await authorize(scope, action, structuredClone(request)); }
    catch { throw new TeamError('denied'); }
    check(grant?.allowed === true, 'denied');
    return grant;
  }

  async function read(input) {
    const scope = identity(input);
    const grant = await permission(scope, 'read');
    const state = store.read(scope.projectId);
    const { revision, presets } = state;
    const runs = state.runs.filter(r => r.taskId === scope.taskId);
    // Only explicitly published summaries are project-wide. Never expose a
    // sibling task's identifiers, excerpts, answers, or comparison outcomes.
    const records = state.records.map(({ taskId, runId, ...entry }) =>
      taskId === scope.taskId ? { ...entry, taskId, runId } : entry);
    let capability = null, reason = null;
    try { capability = execution(grant, delegateReadOnly, now(), scope); }
    catch (error) { reason = error instanceof TeamError ? error.code : 'unqualified'; }
    const reviewers = reviewCapability(review);
    return {
      ...bindingView(state, scope, grant.canBindTeams === true && grant.canEdit === true, role => eligibleReviewer(reviewers, role)),
      revision, presets, records, scopeKey: digest(scope), manualReport: manualReport(runs),
      canEdit: grant.canEdit === true, canRecord: grant.canRecord === true,
      canManual: grant.canManual === true, capability, reason, challengeEnabled: challengeEnabled === true,
      manualChallengeEnabled: manualChallengeEnabled === true, review: reviewers,
      runs: runs.map(run => {
        if (run.mode === 'review') {
          const visible = run.coordination ? present(run, controls, presets) : run;
          return { ...visible, ...controls.describe(run), usage: run.sealed ? totals(run.members) : null,
            pairs: run.sealed ? conflicts(run.members) : [], combined: null, blocked: 'closed' };
        }
        if (run.mode === 'manual') {
          return { ...run, usage: run.sealed ? { ...totals(run.members), models: null } : null,
            pairs: run.sealed ? conflicts(run.members) : [], combined: null, blocked: 'closed' };
        }
        const usage = totals(run.members);
        const combined = run.followup?.answer ? totals([...run.members, run.followup.answer]) : null;
        const pairs = conflicts(run.members);
        const blocked = !run.sealed || run.recordId || run.followup || !pairs.length ? 'closed'
          : reason || (run.mode !== capability.mode || digest(run.material) !== digest(capability.material)
            ? 'material_unverified' : now() >= run.deadline || usage.tokens === null || usage.tokens >= run.maxTokens
              ? 'budget' : null);
        return { ...run, usage, combined, pairs, blocked };
      }),
    };
  }

  async function invoke(scope, request, capability) {
    if (!eligible(capability, request.role)) return { status: 'unavailable' };
    const controller = new AbortController();
    let timer;
    const work = async () => {
      const grant = await permission(scope, 'dispatch', request);
      const current = execution(grant, delegateReadOnly, now(), scope, request.commandId);
      if (request.challenge && grant.exchangeApproved !== true) return { status: 'denied' };
      if (current.mode !== request.mode || !eligible(current, request.role)
        || digest(current.material) !== digest(request.material) || controller.signal.aborted
        || now() >= request.deadline) return { status: 'denied' };
      // Final hand-off after revalidation. The adapter must bind authorization to
      // the exact request, including this selected exchange, without model tools.
      const result = await delegateReadOnly(scope, structuredClone(request), { signal: controller.signal });
      if (now() >= request.deadline) return { status: 'timeout' };
      const answer = opinion(result, request);
      if (answer.source && current.mode === 'qualified') answer.source.proofRef = ref(grant.proof.evidenceRef);
      return answer;
    };
    try {
      if (now() >= request.deadline) return { status: 'timeout' };
      return await Promise.race([work(), new Promise(resolve => {
        timer = setTimeout(() => {
          resolve({ status: 'timeout' });
          controller.abort();
        }, Math.max(0, request.deadline - now()));
      })]);
    } catch (error) {
      return { status: error instanceof TeamError && error.code === 'denied' ? 'denied' : 'unknown' };
    } finally { clearTimeout(timer); }
  }

  async function collect(scope, run, capability) {
    const follow = run.followup;
    const requests = follow
      ? [requestFor(run, follow.to, run.maxTokens - totals(run.members).tokens, follow.commandId)]
      : run.members.map((m, i) => requestFor(run, i, Math.floor(run.maxTokens / run.members.length), m.commandId));
    const results = await Promise.all(requests.map(async request =>
      ({ commandId: request.commandId, ...await invoke(scope, request, capability) })));
    seal(scope, run, results);
  }

  function seal(scope, run, results) {
    const follow = run.followup;
    // Persist all first answers at once. No first answer can be queried mid-round.
    store.change(scope.projectId, state => {
      const target = taskRun(state, scope, run.id);
      check(digest(target) === digest(run), 'conflict');
      const previous = state.runs.flatMap(r => [...r.members, r.followup?.answer,
        ...(r.coordination?.tasks ?? []).flatMap(t => t.attempts.flatMap(a =>
          [a.answer, a.conflictSource && { source: a.conflictSource }]))].filter(Boolean));
      const answers = uniqueAnswers(previous, results);
      if (follow) {
        const answer = answers[0];
        const newEvidence = answer.status === 'returned' && !!answer.evidenceRef
          && !run.members.some(m => m.evidenceRef === answer.evidenceRef);
        target.followup = { ...follow, pending: false, answer, newEvidence, elapsedMs: now() - follow.startedAt };
      } else {
        target.members = answers;
        target.sealed = true;
        target.elapsedMs = now() - run.startedAt;
      }
    });
  }

  async function act(input, raw) {
    const scope = identity(input);
    let command;
    try { command = structuredClone(raw); }
    catch { throw new TeamError('invalid'); }
    const type = command?.type;
    if (type === 'stopReview' || type === 'cleanupReview') {
      await permission(scope, type, command);
      await controls.control(scope, command, store);
      return read(scope);
    }
    if (type === 'startReview') {
      await permission(scope, type, command);
      await startReview({ host: review, scope, command, store, permission, now, seal, controls, uniqueAnswers });
      return read(scope);
    }
    if (bindingActions.includes(type)) {
      const grant = await permission(scope, type, command);
      const reviewers = type === 'bindTeam' ? reviewCapability(review) : null;
      updateBinding({ store, scope, command, grant, eligible: role => eligibleReviewer(reviewers, role) });
      return read(scope);
    }
    if (teamCommands.includes(type)) {
      const grant = await permission(scope, type, command);
      check((type === 'decideTask' ? grant.canRecord : grant.canEdit) === true, 'denied');
      teamControl({ scope, command, store, controls, now, eligible: role => eligibleReviewer(reviewCapability(review), role) });
      return read(scope);
    }
    const manual = ['startManual', 'submitManual', 'challengeManual', 'compareManual'].includes(type);
    check(manual || ['savePreset', 'start', 'challenge', 'extraBlind', 'record'].includes(type));
    if (Object.hasOwn(command, 'scopeKey')) {
      check(command.scopeKey === digest(scope), 'stale_parent');
      delete command.scopeKey;
    }
    check(type !== 'challenge' || challengeEnabled === true, 'challenge_disabled');
    check(type !== 'challengeManual' || manualChallengeEnabled === true, 'challenge_disabled');
    // Project CAS prevents replay even when the caller lost a response.
    const grant = await permission(scope, type, command);
    const local = manual || type === 'savePreset' || type === 'record';
    const capability = local ? null : execution(grant, delegateReadOnly, now(), scope);
    const run = store.change(scope.projectId, state => {
      check(command.revision === state.revision, 'conflict');
      if (type === 'savePreset') {
        check(grant.canEdit === true, 'denied');
        return save(state, command, grant);
      }
      if (manual) {
        check(grant.canManual === true, 'denied');
        if (type === 'startManual') return startManual(state, scope, command, now());
        const target = taskRun(state, scope, command.runId);
        if (type === 'challengeManual') return challengeManual(target, command, now());
        if (type === 'compareManual') return compareManual(target, command);
        return submitManual(state, target, command, now());
      }
      if (type === 'record') {
        check(grant.canRecord === true, 'denied');
        return record(state, scope, command, now());
      }
      return (type === 'start' ? start : followup)(state, scope, command, capability, now());
    });
    if (run) await collect(scope, run, capability);
    return read(scope);
  }
  // A control receipt carries no task data. Reading any answers still
  // requires the host's full, current native branch proof.
  async function controlBound(command) {
    check(['stopReview', 'cleanupReview'].includes(command.type));
    const scope = controls.boundScope(command);
    await permission(scope, command.type, command);
    await controls.control(scope, command, store);
    return { scopeKey: command.scopeKey, commandId: command.commandId,
      ...(command.type === 'stopReview' ? { stopRequested: true } : { cleaned: command.memberId }) };
  }

  // Host-only proof for a failure before the parent branch could be read.
  // No team records or task identities leave the store on this path.
  function reviewAbsent(projectId, commandId) {
    check(typeof commandId === 'string' && /^[0-9a-f-]{36}$/.test(commandId));
    return !receiptFor(store.read(ref(projectId)), commandId);
  }
  return { read, act, controlBound, reviewAbsent };
}
