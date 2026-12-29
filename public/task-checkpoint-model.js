// Only consume the existing display projections. Never retain native messages,
// tool payloads, approvals, drafts or the Store's mutable plan references.
import { normalizePlan } from './plan-model.js';
import { safeToolName } from './runtime-timeline.js';

const validId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const validTime = value => {
  const ms = typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : value;
  return Number.isFinite(ms) && ms > 0 && ms <= 8640000000000000 ? ms : 0;
};

export function checkpointText(text, limit) {
  if (typeof text !== 'string') return '';
  if (text.length <= limit) return text;
  const end = /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit;
  return text.slice(0, end) + '…';
}

function source(block, index) {
  return {
    kind: block.kind, position: index + 1,
    messageId: validId(block.messageId) ? block.messageId : null,
    at: validTime(block.at), clipped: block.truncated === true,
  };
}

function quote(block, index) {
  const text = checkpointText(block.text?.trim(), 2048);
  return { ...source(block, index), text, clipped: block.truncated === true || block.text.length > 2048 };
}

function toolRecord(tool, block, index) {
  const state = ['running', 'waiting', 'success', 'error', 'interrupted', 'incomplete'].includes(tool.state)
    ? tool.state : 'unknown';
  const name = safeToolName(tool.name);
  const facts = tool.summary;
  const file = typeof facts?.fileName === 'string' && !/[\0\r\n]/.test(facts.fileName)
    ? checkpointText(facts.fileName, 160) : '';
  const range = facts?.lineRange;
  const lines = file && Number.isSafeInteger(range?.start) && range.start > 0
    ? ':' + range.start + (Number.isSafeInteger(range.end) && range.end > range.start ? '–' + range.end : '') : '';
  const command = typeof facts?.command === 'string' && /^[a-zA-Z][\w-]{0,63}$/.test(facts.command) ? facts.command : '';
  const diff = facts?.diffStat;
  const changes = [diff?.added, diff?.removed].every(n => Number.isSafeInteger(n) && n >= 0)
    ? ' +' + diff.added + ' −' + diff.removed : '';
  return { ...source(block, index), name, state, file, text: [name, file + lines || command].filter(Boolean).join(' · ') + changes,
    duration: Number.isFinite(tool.durationMs) && tool.durationMs >= 0 ? Math.round(tool.durationMs) : null };
}

// Highlight literal lines with a concrete reference or constraint. The UI
// attributes them to the speaker, never to an independent verification.
function referenceLines(rows) {
  const found = [];
  const seen = new Set();
  for (const row of rows) {
    for (const line of row.text.split(/\r?\n/)) {
      const text = line.trim();
      if (!text || seen.has(text) || !/(?:约束|禁止|保留|不得|不要|仅限|必须|确认|失败|验收|通过|结果|限制|\b(?:must|never|only|failed?|passed?|error|result|verified)\b|[a-z0-9_-]+\.[a-z]{1,7}\b|#[0-9]+|\d{2,})/i.test(text)) continue;
      found.push({ ...row, text: checkpointText(text, 300), clipped: row.clipped || text.length > 300 });
      seen.add(text);
      if (found.length === 5) return found;
    }
  }
  return found;
}

export function buildTaskCheckpoint(blocks, { partial = false, approvals = 0, pendingPlan = null, priorPlan = null,
  messages = [], settledAt = null } = {}) {
  const list = Array.isArray(blocks) ? blocks : [];
  const goals = [], answers = [], tools = [];
  let plan = null, lastAt = validTime(settledAt), planIndex = -1, lastUser = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    const block = list[i];
    if (!block) continue;
    lastAt = Math.max(lastAt, validTime(block.at));
    partial ||= block.truncated === true;
    if (block.kind === 'user') {
      if (lastUser < 0) lastUser = i;
      if (goals.length < 3 && typeof block.text === 'string' && block.text.trim()) goals.push(quote(block, i));
    } else if (block.kind === 'assistant' && answers.length < 2 && block.state === 'complete'
        && typeof block.text === 'string' && block.text.trim()) {
      answers.push(quote(block, i));
    } else if (block.kind === 'plan' && !plan) {
      const value = normalizePlan(block === pendingPlan ? priorPlan : block.plan);
      if (value) {
        plan = { ...source(block, i), ...value };
        planIndex = i;
      }
    } else if (block.kind === 'tools' && Array.isArray(block.tools)) {
      for (let j = block.tools.length - 1; j >= 0 && tools.length < 8; j--) {
        const tool = block.tools[j];
        if (tool && tool.name !== 'gui_plan') tools.push(toolRecord(tool, block, i));
      }
    }
  }
  // A long tool-only tail can push the last user row beyond MAX_BLOCKS.
  // Never use a saved file to fill gaps in a different live window.
  if (Array.isArray(messages) && messages.length) {
    lastAt = Math.max(lastAt, validTime(messages.at(-1)?.timestamp));
    if (!goals.length && lastUser === -1) {
      const latest = messages.findLast(row => row?.role === 'user' && typeof row.text === 'string' && row.text.trim());
      if (latest) goals.push(quote({ kind: 'user', text: latest.text, at: latest.timestamp, messageId: latest.messageId }, -1));
    }
  }
  const facts = referenceLines([goals[0], answers[0], goals[1], answers[1], goals[2]].filter(Boolean));
  const question = answers[0]?.position > lastUser + 1
    ? answers[0].text.split(/\r?\n/).findLast(line => /[?？]\s*$/.test(line)) : null;
  const tasks = plan?.tasks || [];
  const next = ['failed', 'in_progress', 'pending'].map(status => tasks.find(task => task.status === status)).find(Boolean);
  return {
    goals, plan, tools, facts, answer: answers[0] || null, lastAt, partial,
    approvals: Number.isSafeInteger(approvals) && approvals > 0 ? approvals : 0,
    question: question ? { ...answers[0], text: checkpointText(question.trim(), 300) } : null,
    // The position of a reused plan card is its first appearance. A later
    // user row may also be a steer. Do not infer the current task boundary.
    laterInput: Boolean(plan && lastUser > planIndex), next: next || null,
    hasEvidence: Boolean(goals.length || plan || tools.length || answers.length || approvals),
  };
}

export function checkpointFromHistory(packet) {
  return buildTaskCheckpoint(packet?.execution?.timeline, {
    messages: packet?.messages, partial: Boolean(packet?.truncated || packet?.execution?.truncated),
  });
}

export function validCheckpointSummary(result) {
  const s = result?.summary;
  return result?.ok === true && validId(result.leafId) && (s === null || validId(s?.entryId)
    && !s.newerEntryId && typeof s.text === 'string' && s.text.length <= 32768
    && ['pi', 'extension', 'unknown'].includes(s.source));
}

// originalEntryId is a *boundary*, not a reference for an assertion in the
// summary. Reconstruct only a provable prefix, never by approximate timestamps.
export function rebuildTaskCheckpoint(packet, summary) {
  if (!validId(summary?.originalEntryId) || !validId(summary.firstKeptEntryId)) return null;
  const rows = packet?.messages, timeline = packet?.execution?.timeline;
  if (!Array.isArray(rows) || !Array.isArray(timeline)) return null;
  const at = rows.findIndex(row => row?.messageId === summary.originalEntryId);
  if (at < 0 || rows.findLastIndex(row => row?.messageId === summary.originalEntryId) !== at) return null;
  const kept = rows.findIndex(row => row?.messageId === summary.firstKeptEntryId);
  if (kept !== at + 1 || rows.findLastIndex(row => row?.messageId === summary.firstKeptEntryId) !== kept) return null;
  const prefix = rows.slice(0, at + 1);
  const prefixIds = new Set(prefix.map(row => row?.messageId).filter(validId));
  // A plan card can be mutated in place when a later native message reuses its
  // turnId. It has no native message identity in the projected timeline, so it
  // is unsafe to include it in a prefix reconstructed from the full timeline.
  // Keep only blocks tied to a native message in the frozen prefix. This is
  // deliberately conservative when an older projection lacks that evidence.
  const blocks = timeline.filter(block => prefixIds.has(block?.messageId) || prefixIds.has(block?.sourceMessageId));
  if (!blocks.length) {
    const fallback = prefix.slice(-12).map(row => ({ kind: row.role, text: row.text, at: row.timestamp,
      messageId: row.messageId, state: 'complete' }));
    if (!fallback.some(block => typeof block.text === 'string' && block.text.trim())) return null;
    return buildTaskCheckpoint(fallback, { messages: prefix, partial: true });
  }
  const result = buildTaskCheckpoint(blocks, { messages: prefix, partial: true });
  return result.hasEvidence ? result : null;
}

export function compareTaskCheckpoint(checkpoint, summary) {
  // This is an excerpt check. A paraphrase, a retained message or a clipped
  // summary can all explain an unmatched string. Never claim semantic loss.
  const normal = text => text.replace(/\s+/g, ' ').trim();
  const haystack = normal(summary.text);
  const rows = [];
  function add(kind, text, ref, status = null) {
    const value = normal(text);
    if (!value || rows.some(row => row.kind !== 'plan' && row.text === value)) return;
    rows.push({ kind, text: value, ref, status, found: haystack.includes(value) });
  }
  for (const goal of checkpoint.goals) add('user', goal.text, goal);
  for (const task of checkpoint.plan?.tasks || []) add('plan', task.title, checkpoint.plan, task.status);
  for (const fact of checkpoint.facts) add('fact', fact.text, fact);
  for (const tool of checkpoint.tools) if (tool.file) add('file', tool.file, tool);
  return { rows, unmatched: rows.filter(row => !row.found).length };
}
