import { createHash } from 'node:crypto';

// Content versions exclude runtime progress and display projections. A revision
// nonce also distinguishes edits which restore the original text (A → B → A).
export function structureVersion(plan) {
  return digest([plan.id, plan.projectRoot, plan.createdAt, plan.editRevision, plan.title, plan.goal, plan.concurrency,
    plan.tasks.map(t => [t.id, t.title, t.description, t.agent, t.dependsOn, t.workingDirectory, t.verification, t.reviewGate])]);
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function attemptVersion(plan, task, a) {
  return digest([plan.id, plan.createdAt, plan.projectRoot, task.id, a.attempt, a.resultId, a.startedAt, a.endedAt,
    a.sessionId, a.agent, a.outcomeStatus, a.success, a.summary, a.error, a.workingDirectorySnapshot ?? task.workingDirectory ?? null,
    a.verificationSnapshot ?? null, a.resultTree ?? null]);
}

// Bind even the first confirmation to the actual directories shown at read
// time. Never make historical reviews/opinions depend on live filesystem state.
export function verificationVersion(resultVersion, record, target) {
  const identity = dir => [dir.dev, dir.ino, String(dir.birthtimeMs)];
  return digest([resultVersion, record?.runId || record || null, record?.status, record?.needsConfirmation,
    target.wantedDir, target.resolved.abs, identity(target.rootIdentity), identity(target.cwdIdentity)]);
}

export function executionVersion(plan) {
  return digest([structureVersion(plan), plan.status, plan.tasks.map(t => [t.status, t.attempt,
    t.attempts.map(a => [attemptVersion(plan, t, a), a.review?.revision, a.opinions, a.verificationResult?.runId, a.verificationResult?.status])])]);
}

export function treeId(value) {
  return typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value) ? value : null;
}

export function gateInvalid(plan) {
  return plan.tasks.some(t => t.reviewGate !== undefined && typeof t.reviewGate !== 'boolean');
}

export const gateError = '历史验收门控的值异常，请核对原始计划。已禁用修改与执行。';

export function frozenResult(a) {
  return Boolean(a && typeof a.resultId === 'string' && a.resultId.trim() && treeId(a.resultTree)
    && typeof a.agent === 'string' && a.agent.trim() && a.agent !== 'auto');
}

// These are attributed, manually transcribed opinions. They never own review,
// verification or workflow state. Validate stored evidence before reusing it.
function sourceLabel(value) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) return '';
  const source = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  return source.length <= 80 ? source : '';
}

function validOpinion(o, limit) {
  return sourceLabel(o?.source) && ['agree', 'needs_changes'].includes(o.status)
    && typeof o.note === 'string' && o.note.trim() && o.note.length <= limit;
}

export function readOpinions(a, version, limit) {
  if (a.opinions === undefined) return [];
  const rows = a.opinions;
  if (!Array.isArray(rows) || rows.length > 2 || !frozenResult(a)
      || !rows.every(o => validOpinion(o, limit) && o.schema === 1 && o.resultVersion === version
        && Number.isSafeInteger(o.recordedAt) && o.recordedAt > 0)
      || new Set(rows.map(o => sourceLabel(o.source).toLowerCase())).size !== rows.length) return null;
  return rows;
}

export function appendOpinion(a, draft, version, limit) {
  const rows = readOpinions(a, version, limit);
  if (!rows || !frozenResult(a) || draft.expectedVersion !== version
      || rows.length >= 2 || draft.expectedCount !== rows.length) {
    return { ok: false, code: 'review-conflict', error: '结果版本或已录入的结论有变化，请保留草稿并刷新核对。' };
  }
  if (!validOpinion(draft, limit)) {
    return { ok: false, code: 'invalid-opinion', error: '请填写来源、判断和审阅意见。' };
  }
  const source = sourceLabel(draft.source);
  if (rows.some(o => sourceLabel(o.source).toLowerCase() === source.toLowerCase())) {
    return { ok: false, code: 'duplicate-source', error: '该来源已有结论，请核对独立实例标识。' };
  }
  a.opinions = [...rows, { schema: 1, source, status: draft.status, note: draft.note,
    resultVersion: version, recordedAt: Date.now() }];
  return { ok: true };
}

// Persist P3 evidence beside the original attempt records in the same atomic
// write. Keep the old attempt schema and the in-memory Planner API unchanged.
const evidenceFields = ['resultId', 'agent', 'resultTree', 'opinions', 'revisionSource'];

function evidenceKey(plan, task, a) {
  return digest([plan.id, plan.createdAt, plan.projectRoot, task.id, a.attempt, a.startedAt, a.endedAt,
    a.sessionId, a.success, a.outcomeStatus, a.summary, a.error]);
}

export function encodeResultEvidence(plan) {
  if (!Array.isArray(plan.tasks)) return plan;
  const tasks = plan.tasks.map(task => {
    if (!Array.isArray(task?.attempts)) return task;
    const records = [];
    const attempts = task.attempts.map(a => {
      if (!a || !evidenceFields.some(field => Object.hasOwn(a, field))) return a;
      const base = { ...a }, record = { key: evidenceKey(plan, task, a) };
      for (const field of evidenceFields) {
        if (Object.hasOwn(base, field)) record[field] = base[field];
        delete base[field];
      }
      records.push(record);
      return base;
    });
    return records.length ? { ...task, attempts, resultEvidence: { schema: 1, records } } : task;
  });
  return { ...plan, tasks };
}

// Reject ambiguous links and unknown formats before any recovery or rewrite.
// Only the explicit fields above may be restored onto an attempt.
export function decodeResultEvidence(plan) {
  for (const task of plan.tasks) {
    const data = task.resultEvidence;
    if (data === undefined) continue;
    if (data?.schema !== 1 || !Array.isArray(data.records) || !Array.isArray(task.attempts)
        || data.records.length > task.attempts.length) throw Error('invalid_result_evidence');
    const targets = new Map();
    for (const a of task.attempts) {
      const key = evidenceKey(plan, task, a);
      targets.set(key, targets.has(key) ? null : a);
    }
    for (const record of data.records) {
      const a = targets.get(record?.key);
      if (!a || evidenceFields.some(field => Object.hasOwn(a, field))) throw Error('invalid_result_link');
      targets.delete(record.key);
      for (const field of evidenceFields) if (Object.hasOwn(record, field)) a[field] = record[field];
    }
    delete task.resultEvidence;
  }
}
