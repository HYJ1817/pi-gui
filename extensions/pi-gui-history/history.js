/* Both the live Pi extension and the GUI's verified disk reader supply an
 * already authorized list of native entries. This module never opens a path. */
import { createHash } from 'node:crypto';

const ENTRY = /^[A-Za-z0-9_-]{1,128}$/;
const VERSION = /^[a-f0-9]{24}$/;
const CALL = /^[A-Za-z0-9_:|.=-]{1,256}$/;
const SOURCE = /^(?:[bs]\.[a-f0-9]{24}|[pa]\.[a-f0-9]{24}\.[a-f0-9]{24})$/;
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const valid = (value, pattern) => typeof value === 'string' && pattern.test(value);
export const HISTORY_LIMITS = Object.freeze({ hits: 20, query: 128, snippet: 320, length: 8192,
  message: 1024 * 1024, scan: 8 * 1024 * 1024, entries: 20000, ref: 205, cursor: 230 });
const L = HISTORY_LIMITS;
export const unavailable = code => ({ ok: false, code, incomplete: true, more: false });

export function splitRef(ref) {
  if (typeof ref !== 'string' || ref.length > L.ref) return null;
  const [source, entryId, version, ...rest] = ref.split('/');
  return valid(source, SOURCE) && valid(entryId, ENTRY) && valid(version, VERSION) && !rest.length
    ? { source, entryId, version } : null;
}

function splitCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length > L.cursor) return null;
  const [position, manifest, ...rest] = cursor.split('~');
  if (rest.length || manifest !== undefined && !valid(manifest, VERSION)) return null;
  const ref = splitRef(position);
  if (ref) return { ...ref, manifest };
  return manifest && valid(position, SOURCE) ? { source: position, manifest } : null;
}

// Hash only material that can affect the quote or its provenance, including
// text beyond our display cap. Avoid concatenating the full tool result.
function entryRef(source, entry) {
  const message = entry.type === 'message' ? entry.message : null;
  const hash = createHash('sha256');
  const block = text => {
    hash.update(':' + text.length + ':');
    for (let i = 0; i < text.length; i += 65536) hash.update(text.slice(i, i + 65536), 'utf16le');
  };
  for (const value of [source, entry.id, entry.type, entry.parentId, entry.timestamp, message?.role,
    message?.toolName, message?.toolCallId, message?.isError, entry.firstKeptEntryId, entry.fromId]) {
    if (typeof value === 'string') block(value);
    else hash.update(value === true ? ':true' : value === false ? ':false' : ':missing');
  }
  const content = message ? message.content : entry.summary;
  if (typeof content === 'string') block(content);
  else if (Array.isArray(content)) for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string') block(part.text);
  }
  return source + '/' + entry.id + '/' + hash.digest('hex').slice(0, 24);
}

export function validInput(action, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  if (action === 'read') {
    if (Object.keys(input).some(k => !['ref', 'entryId', 'toolCallId', 'offset', 'length'].includes(k))) return false;
    return (!('ref' in input) || Boolean(splitRef(input.ref))) && (!('entryId' in input) || valid(input.entryId, ENTRY))
      && (!('toolCallId' in input) || valid(input.toolCallId, CALL)) && Boolean(input.ref || input.entryId || input.toolCallId)
      && !(input.ref && input.entryId) && integer(input.offset ?? 0, 0, L.message) && integer(input.length ?? 1, 1, L.length);
  }
  if (action !== 'search' || Object.keys(input).some(k => !['scope', 'project', 'kind', 'query', 'limit', 'cursor'].includes(k))) return false;
  const { scope = 'branch', kind = 'messages', query = '', limit = 8, cursor, project } = input;
  const position = splitCursor(cursor);
  return ['branch', 'session', 'project', 'project_all'].includes(scope) && ['messages', 'summaries', 'tools', 'projects'].includes(kind)
    && typeof query === 'string' && query.length <= L.query && (kind !== 'messages' || Boolean(query.trim()))
    && integer(limit, 1, L.hits) && (project === undefined || scope.startsWith('project') && valid(project, /^[a-f0-9]{24}$/))
    && (kind === 'projects' ? project === undefined && (cursor === undefined || valid(cursor, /^[a-f0-9]{24}$/))
      : cursor === undefined || Boolean(position && Boolean(position.manifest) === scope.startsWith('project')));
}

// Mask common credential formats before searching or applying offsets. Never
// walk tool arguments, details, thinking, images, system messages or custom data.
function quotes(entry) {
  const content = entry.type === 'message' ? entry.message.content : entry.summary;
  let raw = '', clipped = false;
  if (typeof content === 'string') {
    raw = content.slice(0, L.message); clipped = raw.length < content.length;
  } else if (Array.isArray(content)) {
    for (const part of content) {
      if (part?.type !== 'text' || typeof part.text !== 'string' || !part.text) continue;
      const available = L.message - raw.length - (raw ? 1 : 0);
      if (available <= 0) { clipped = true; break; }
      raw += (raw ? '\n' : '') + part.text.slice(0, available);
      if (part.text.length > available) { clipped = true; break; }
    }
  }
  if (clipped && /[\uD800-\uDBFF]$/.test(raw)) raw = raw.slice(0, -1);
  const text = raw.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(/\b(?:bearer|basic)\s+[^\s"'<>]+/gi, '[redacted]')
    .replace(/\b(?:[\w-]{1,50}[-_])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret|authorization|cookie)\b["']?\s*[:=]\s*(?:"[^"\r\n]*"?|'[^'\r\n]*'?|[^\s,;]+)/gi, '[redacted]')
    .replace(/\b(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_]{10,}|github_pat_[a-z0-9_]{10,}|AKIA[A-Z0-9]{16})/gi, '[redacted]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@');
  // A replacement can be longer than its input. Keep search hits and all
  // continuation offsets within the same readable projection.
  let end = Math.min(text.length, L.message);
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--;
  return { text: text.slice(0, end), clipped: clipped || end < text.length, redacted: text !== raw, scanned: raw.length };
}

function describe(entry) {
  if (!entry || !valid(entry.id, ENTRY)) return null;
  const base = { entryId: entry.id,
    ...(valid(entry.parentId, ENTRY) ? { parentId: entry.parentId } : {}),
    ...(valid(entry.timestamp, /^\d{4}-\d\d-\d\dT[\d:.+-]{8,24}Z?$/) ? { timestamp: entry.timestamp } : {}) };
  if (entry.type === 'compaction' || entry.type === 'branch_summary') {
    if (typeof entry.summary !== 'string') return null;
    const key = entry.type === 'compaction' ? 'firstKeptEntryId' : 'fromId';
    return { ...base, role: entry.type, ...(valid(entry[key], ENTRY) ? { [key]: entry[key] } : {}) };
  }
  const message = entry.type === 'message' && entry.message;
  if (!message) return null;
  if (message.role === 'user' || message.role === 'assistant') return { ...base, role: message.role };
  if (message.role !== 'toolResult') return null;
  return { ...base, role: 'toolResult',
    ...(valid(message.toolCallId, CALL) ? { toolCallId: message.toolCallId } : { toolCallIdUnavailable: true }),
    ...(valid(message.toolName, /^[\w.:-]{1,128}$/) ? { toolName: message.toolName } : { toolNameUnavailable: true }),
    ...(typeof message.isError === 'boolean' ? { isError: message.isError } : {}) };
}

export function hasHistoryText(entry) {
  const content = entry.message?.content;
  return typeof content === 'string' ? content.length > 0 : Array.isArray(content)
    && content.some(part => part?.type === 'text' && typeof part.text === 'string' && part.text.length > 0);
}

function excerpt(quote, offset, length) {
  const { text, clipped, redacted } = quote;
  let start = Math.min(offset, text.length);
  if (start && /[\uDC00-\uDFFF]/.test(text[start])) start--;
  let end = Math.min(text.length, start + length);
  // A one-unit request for an astral character still needs to advance.
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end += end - start === 1 ? 1 : -1;
  return { quote: text.slice(start, end), start, end, truncatedBefore: start > 0,
    truncatedAfter: clipped || end < text.length, ...(redacted ? { redacted: true } : {}),
    ...(clipped ? { sourceClipped: true } : {}) };
}

/** A cursor identifies the last examined entry. Appends between pages cannot
 * shift offsets. A reader always reselects the allowed source before lookup. */
export function queryHistory(action, input, { source, entries, scanBudget = L.scan, entryBudget = L.entries } = {}) {
  if (!validInput(action, input) || !valid(source, SOURCE) || !Array.isArray(entries)) return unavailable('invalid_request');
  const scope = { b: 'branch', s: 'session', p: 'project', a: 'project_all' }[source[0]];
  const target = action === 'read' ? splitRef(input.ref) : splitCursor(input.cursor);
  if (target && target.source !== source) return unavailable('stale_reference');
  const coverage = { entries: 0, characters: 0, clipped: 0, skipped: 0 };
  const base = { ok: true, scope, source, coverage };
  if (action === 'read') {
    const id = target?.entryId || input.entryId;
    let found;
    for (const entry of entries) {
      if (id ? entry?.id !== id : entry?.type !== 'message' || entry.message?.role !== 'toolResult' || entry.message.toolCallId !== input.toolCallId) continue;
      if (found) return unavailable('ambiguous_reference');
      found = entry;
    }
    if (target && (!found || entryRef(source, found) !== input.ref)) return unavailable('stale_reference');
    const meta = describe(found);
    if (!meta || input.toolCallId && meta.toolCallId !== input.toolCallId) return unavailable('entry_unavailable');
    const quote = quotes(found);
    if (!quote.text) return unavailable('text_unavailable');
    const slice = excerpt(quote, input.offset ?? 0, input.length ?? 4096);
    const more = slice.end < quote.text.length;
    coverage.entries = 1; coverage.characters = quote.scanned; coverage.clipped = +quote.clipped;
    if (meta.toolCallIdUnavailable || meta.toolNameUnavailable) coverage.skipped++;
    return { ...base, ...meta, ref: input.ref || entryRef(source, found), ...slice, more,
      incomplete: Boolean(quote.clipped || coverage.skipped), ...(more ? { nextOffset: slice.end } : {}) };
  }
  const { kind = 'messages', limit = 8 } = input, needle = (input.query || '').trim();
  const pattern = new RegExp(needle.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'iu');
  const hits = [];
  let index = target?.entryId ? entries.findIndex(e => e?.id === target.entryId) : entries.length;
  if (index < 0 || target?.entryId && entryRef(source, entries[index]) !== input.cursor.split('~')[0]) return unavailable('stale_reference');
  while (index && hits.length < limit && coverage.entries < entryBudget && coverage.characters < scanBudget) {
    const entry = entries[--index];
    coverage.entries++;
    if (!valid(entry?.id, ENTRY)) { coverage.skipped++; continue; }
    const meta = describe(entry);
    if (!meta) {
      if (kind === 'summaries' && ['compaction', 'branch_summary'].includes(entry.type)) coverage.skipped++;
      continue;
    }
    if (kind === 'tools') {
      if (meta.role !== 'toolResult') continue;
      if (meta.toolCallIdUnavailable || meta.toolNameUnavailable) coverage.skipped++;
      if (pattern.test((meta.toolName || '') + ' ' + (meta.toolCallId || ''))) hits.push({ ...meta, ref: entryRef(source, entry) });
      continue;
    }
    if (kind === 'messages' ? !['user', 'assistant'].includes(meta.role) : !['compaction', 'branch_summary'].includes(meta.role)) continue;
    const quote = quotes(entry);
    coverage.characters += quote.scanned;
    if (quote.clipped) coverage.clipped++;
    const match = quote.text && pattern.exec(quote.text);
    if (match) hits.push({ ...meta, ref: entryRef(source, entry), ...excerpt(quote, Math.max(0, match.index - 80), L.snippet) });
  }
  const more = index > 0, cursor = more && entries[index]?.id;
  return { ...base, kind, hits, more: Boolean(more && valid(cursor, ENTRY)),
    ...(more && valid(cursor, ENTRY) ? { nextCursor: entryRef(source, entries[index]) } : {}),
    incomplete: Boolean(coverage.skipped || coverage.clipped || more) };
}

// Keep the server entry self-contained without duplicating the tool contract.
Object.assign(queryHistory, { validInput, splitRef, splitCursor, limits: HISTORY_LIMITS });
