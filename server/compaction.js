import { classifyGenerationError } from '../lib/model-fallback.js';
import { hasHistoryText } from '../extensions/pi-gui-history/history.js';
import { json, readJsonObject, sendRequestError } from './http-utils.js';

const validEntryId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const sameOwner = (expected, actual) => Boolean(actual && expected
  && Object.keys(expected).length === Object.keys(actual).length
  && Object.keys(actual).every(key => Object.hasOwn(expected, key) && expected[key] === actual[key]));
export const SUMMARY_LIMIT = 32 * 1024;

function compactionFailure(event) {
  const raw = event.errorMessage || event.error;
  if (!raw && event.success !== false) return {};
  // Match only known Pi wrapper prefixes before classifying a provider error.
  const message = typeof raw === 'string' ? raw
    .replace(/^(?:Compaction|Auto-compaction|Context overflow recovery) failed: /, '')
    .replace(/^(?:Summarization|Turn prefix summarization) failed: /, '') : '';
  if (message === 'Nothing to compact (session too small)') return { compactionCode: 'too_small' };
  if (message === 'Already compacted') return { compactionCode: 'already_compacted' };
  if (message === 'Compaction cancelled') return { aborted: true };
  const failure = classifyGenerationError({ message, source: 'pi-assistant' });
  return { errorMessage: '上下文压缩失败', ...(failure.class !== 'unknown' ? { failure } : {}) };
}

// A compact reply duplicates summary, details and usage. Neither it nor the
// lifecycle event is a saved-entry witness. Only the private read below is.
export function projectCompactionEvent(event, activity = null) {
  const type = event?.type;
  if (type === 'response' && event.command === 'compact') {
    const id = event.id;
    return { type, command: 'compact', bridgeRun: event.bridgeRun,
      ...(Number.isSafeInteger(id) || typeof id === 'string' && /^[A-Za-z0-9_.:/#-]{1,160}$/.test(id) ? { id } : {}),
      ...(typeof event.success === 'boolean' ? { success: event.success } : {}), ...compactionFailure(event) };
  }
  if (type !== 'compaction_start' && type !== 'compaction_end') return event;
  const reason = ['manual', 'threshold', 'overflow'].includes(event.reason) ? event.reason : undefined;
  const out = { type, reason, bridgeRun: event.bridgeRun, ...(activity ? { activity } : {}) };
  if (type === 'compaction_start') return out;
  const success = event.success ?? (typeof event.result?.summary === 'string' ? true : undefined);
  return { ...out, aborted: event.aborted === true, willRetry: event.willRetry === true,
    ...(typeof success === 'boolean' ? { success } : {}), ...compactionFailure(event) };
}

// The caller supplies the verified ancestry in display order. Never select
// a native entry by timestamp, message text or event sequence.
function savedSummary(path, requested) {
  const entries = path.filter(entry => entry.type === 'compaction');
  if (!entries.length) return requested ? null : { summary: null };
  const index = requested ? entries.findIndex(entry => entry.id === requested) : entries.length - 1;
  const entry = entries[index];
  if (!entry || !validEntryId(entry.id) || typeof entry.summary !== 'string'
    || !validEntryId(entry.firstKeptEntryId)) return null;
  // Pi uses the compaction's own ID if no old context was kept.
  const boundary = path.findIndex(row => row.id === entry.firstKeptEntryId);
  if (boundary < 0 || boundary > path.indexOf(entry)) return null;
  let originalEntryId = null;
  for (let i = boundary - 1; i >= 0; i--) {
    const row = path[i];
    if (row.type === 'message' && ['user', 'assistant'].includes(row.message?.role) && validEntryId(row.id) && hasHistoryText(row)) {
      originalEntryId = row.id;
      break;
    }
  }
  const adjacent = i => validEntryId(entries[i]?.id) ? entries[i].id : null;
  let end = Math.min(SUMMARY_LIMIT, entry.summary.length);
  const next = entry.summary.charCodeAt(end);
  if (next >= 0xdc00 && next <= 0xdfff) end--;
  return { summary: {
    entryId: entry.id, firstKeptEntryId: entry.firstKeptEntryId, originalEntryId,
    olderEntryId: adjacent(index - 1), newerEntryId: adjacent(index + 1),
    source: entry.fromHook === true ? 'extension' : entry.fromHook === false ? 'pi' : 'unknown',
    ...(Number.isSafeInteger(entry.tokensBefore) && entry.tokensBefore >= 0 ? { tokensBefore: entry.tokensBefore } : {}),
    ...(typeof entry.timestamp === 'string' && /^\d{4}-\d\d-\d\dT[\d:.+-]{8,24}Z?$/.test(entry.timestamp)
      && Number.isFinite(Date.parse(entry.timestamp)) ? { timestamp: entry.timestamp } : {}),
    text: entry.summary.slice(0, end), truncated: end < entry.summary.length,
  } };
}

// Registry and Classic may still reject an observed path during their final
// workspace checks. Require the exact witness returned by the branch reader.
export function createCompactionReader({ classicBranch, classicOwner, classicEpoch, validateClassic, registry }) {
  return async function read(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const invalid = () => json(res, 400, { ok: false, code: 'invalid_request' });
    const unavailable = () => json(res, 409, { ok: false, code: 'summary_unavailable' });
    if (req.method !== 'POST') return json(res, 405, { ok: false, code: 'invalid_request' });
    try {
      const body = await readJsonObject(req, 8192, { allowEmpty: false });
      const { owner, branchEpoch, entryId, leafId } = body;
      if (Object.keys(body).some(key => !['owner', 'branchEpoch', 'entryId', 'leafId'].includes(key))
        || !owner || typeof owner !== 'object' || Array.isArray(owner) || !owner.sessionId
        || !Number.isSafeInteger(branchEpoch) || branchEpoch < 0
        || ((entryId !== undefined || leafId !== undefined) && !(validEntryId(entryId) && validEntryId(leafId)))) return invalid();
      const classic = owner.conversationId === 'classic-chat';
      const current = () => !req.aborted && !res.destroyed && (classic
        ? sameOwner(owner, classicOwner()) && classicEpoch() === branchEpoch
        : registry.isExecutionBranchCurrent(owner, branchEpoch));
      if (!current()) return unavailable();
      if (classic) await validateClassic();
      else {
        const target = registry.historyTarget(owner.conversationId);
        if (!target || target.restricted || target.sessionId !== owner.sessionId) return unavailable();
      }
      if (!current()) return unavailable();
      let observed = null, projection = null;
      const select = (path, witness) => {
        if (witness.branchEpoch !== branchEpoch || (entryId && witness.leafId !== leafId)) return;
        observed = witness;
        projection = savedSummary(path, entryId);
      };
      const branch = classic ? await classicBranch(owner, select, { pathOnly: true })
        : await registry.executionBranch(owner, null, select, { pathOnly: true });
      if (!branch || branch !== observed || !projection || !current()) return unavailable();
      if (classic) await validateClassic();
      if (!current()) return unavailable();
      return json(res, 200, { ok: true, leafId: branch.leafId, ...projection });
    } catch (error) {
      if (!sendRequestError(res, error)) return unavailable();
    }
  };
}
