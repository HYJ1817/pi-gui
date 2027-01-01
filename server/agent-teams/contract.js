import { createHash } from 'node:crypto';
import { sanitizeLine } from '../../lib/redact.js';
import { safeName } from '../../lib/agent-material-path.js';

export class TeamError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function check(ok, code = 'invalid') {
  if (!ok) throw new TeamError(code);
}

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function fields(value, names) {
  check(value && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).every(key => names.includes(key)));
}

// Never ingest a provider object, shell arguments, transcript or raw diagnostics.
// Free text must already have been approved for the requested audience by the host.
export function line(value, max = 360, optional = false) {
  check(typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value));
  const clean = value.trim();
  if (!clean && optional) return '';
  check(clean && sanitizeLine(clean, max) === clean
    && !/(?:\bsk-[a-z0-9_-]{8,}|\bgh[pousr]_|github_pat_|-----BEGIN .*KEY|(?:secret|authorization|credential|cookie|token|password|api[_-]?key)["']?\s*[:=])/iu.test(clean));
  return clean;
}

export function ref(id) {
  check(typeof id === 'string' && /^[a-z0-9][a-z0-9._:@/-]{0,159}$/iu.test(id) && !id.includes('..'));
  return line(id, 160);
}

export function validateRole(role) {
  fields(role, ['name', 'duty', 'output', 'profile', 'model', 'thinking', 'toolLimit']);
  check(role.toolLimit === 0 && ['default', 'low', 'medium', 'high'].includes(role.thinking));
  // Empty references are paired and never identify a runnable profile.
  const manual = role.profile === '' && role.model === '';
  check(!manual || role.thinking === 'default');
  return {
    name: line(role.name, 64), duty: line(role.duty, 220), output: line(role.output, 180),
    profile: manual ? '' : ref(role.profile), model: manual ? '' : ref(role.model),
    thinking: role.thinking, toolLimit: 0,
  };
}

function workflowOf(input, count) {
  fields(input, ['leader', 'maxConcurrency', 'maxAttempts', 'tasks']);
  const { leader, maxConcurrency, maxAttempts } = input;
  check(Number.isInteger(maxConcurrency) && maxConcurrency >= 1 && maxConcurrency <= 8);
  check(Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 3);
  check(Array.isArray(input.tasks) && input.tasks.length === count);
  const tasks = Array.from(input.tasks, item => {
    fields(item, ['key', 'dependsOn', 'directories', 'acceptance']);
    const { key, dependsOn, directories } = item;
    check(typeof key === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(key));
    check(Array.isArray(dependsOn) && dependsOn.length < count && new Set(dependsOn).size === dependsOn.length);
    check(Array.isArray(directories) && directories.length <= 16 && new Set(directories).size === directories.length);
    try { for (const dir of directories) safeName(dir); }
    catch { throw new TeamError('invalid'); }
    return { key, dependsOn, directories, acceptance: line(item.acceptance, 180) };
  });
  const remaining = new Map(tasks.map(task => [task.key, task.dependsOn]));
  check(remaining.size === count && remaining.has(leader));
  const done = new Set();
  while (remaining.size) {
    const ready = [...remaining].find(([, deps]) => deps.every(key => done.has(key)));
    check(ready); // cycle or a reference outside this exact preset version
    done.add(ready[0]);
    remaining.delete(ready[0]);
  }
  return { leader, maxConcurrency, maxAttempts, tasks };
}

export function presetContent(input) {
  check(Array.isArray(input.roles) && input.roles.length >= 1 && input.roles.length <= 16);
  const roles = input.roles.map(validateRole);
  check(new Set(roles.map(role => role.name)).size === roles.length);
  const content = { name: line(input.name, 64), roles };
  if (input.workflow != null) content.workflow = workflowOf(input.workflow, roles.length);
  return content;
}

export function materialOf(grant) {
  const item = grant.material;
  check(item?.complete === true && item.immutable === true && item.truncated !== true
    && typeof item.digest === 'string' && /^[a-f0-9]{64}$/.test(item.digest), 'material_unverified');
  return { id: ref(item.id), digest: item.digest };
}

export function execution(grant, delegate, now, scope, commandId) {
  check(typeof delegate === 'function', 'no_delegate');
  check(['fixture', 'qualified'].includes(grant.mode) && grant.readOnly === true && grant.isolated === true
    && Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > now, 'unqualified');
  const material = materialOf(grant);
  if (grant.mode === 'qualified') {
    // A model claim or generic toggle cannot stand in for the host's P2 evidence.
    const proof = grant.proof;
    check(proof?.projectId === scope.projectId && proof.taskId === scope.taskId
      && proof.materialDigest === material.digest && proof.readOnlyVerified === true
      && proof.isolationVerified === true && proof.budgetEnforced === true
      && (!commandId || proof.commandId === commandId) && ref(proof.evidenceRef), 'unqualified');
  }
  check(Array.isArray(grant.profiles) && grant.profiles.length > 0 && grant.profiles.length <= 256, 'unavailable');
  const profiles = grant.profiles.map(p => ({ id: ref(p.id), model: ref(p.model) }));
  return { mode: grant.mode, material, profiles };
}

// One falsifiable proposition per research task. Evidence references must resolve
// in the immutable material. An answer's free text is never a control command.
export function opinion(result, request) {
  if (['absent', 'refused', 'timeout', 'unavailable'].includes(result?.status)) return { status: result.status };
  if (result?.status !== 'returned') return { status: 'unknown' };
  const { commandId, material, promptDigest, mode, role } = request;
  check(result.commandId === commandId && result.mode === mode && result.materialDigest === material.digest
    && result.promptDigest === promptDigest && result.profile === role.profile && result.model === role.model
    && result.isolated === true && result.readOnly === true && result.terminal === true);
  const source = {
    delegationId: ref(result.delegationId), attemptId: ref(result.attemptId), resultRef: ref(result.resultRef),
    threadRef: ref(result.threadRef), model: role.model, profile: role.profile, promptDigest,
  };
  if (result.truncated !== false || result.complete !== true) return { status: 'partial', source };
  if (!Number.isSafeInteger(result.tokens) || result.tokens < 0 || result.tokens > request.maxTokens) {
    return { status: 'budget_unknown', source };
  }
  const { verdict, claim, evidenceRef, costUsd } = result;
  check(['supports', 'disputes', 'unknown'].includes(verdict));
  const cost = Number.isFinite(costUsd) && costUsd >= 0 && costUsd <= 1e6 ? costUsd : null;
  const evidence = evidenceRef ? ref(evidenceRef) : null;
  check(!evidence || result.evidenceVerified === true);
  check(evidence || verdict === 'unknown');
  return { status: 'returned', source, verdict, claim: line(claim), evidenceRef: evidence, tokens: result.tokens, costUsd: cost };
}

export function conflicts(members) {
  const pairs = [];
  for (const [from, a] of members.entries()) {
    if (a.status !== 'returned' || a.verdict !== 'supports') continue;
    for (const [to, b] of members.entries()) {
      if (b.status === 'returned' && b.verdict === 'disputes'
        && (['manual', 'review'].includes(a.source.kind) || a.claim !== b.claim)) {
        pairs.push({ from, to });
      }
    }
  }
  return pairs;
}

export function totals(members) {
  const returned = members.filter(item => item.status === 'returned');
  const sum = key => members.every(m => Number.isFinite(m[key])) ? members.reduce((n, m) => n + m[key], 0) : null;
  return {
    returned: returned.length, gaps: members.length - returned.length,
    evidence: new Set(returned.map(m => m.evidenceRef).filter(Boolean)).size,
    models: new Set(returned.map(m => m.source.model).filter(Boolean)).size,
    tokens: sum('tokens'), costUsd: sum('costUsd'),
  };
}
