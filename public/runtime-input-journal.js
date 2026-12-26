// Recovery storage is shared between renderers. localStorage has no atomic
// read/modify/write operation. Keep old :unsettled arrays readable, but never
// replace one. Each new input has its own immutable key, even when two
// windows append the same text to the same request.
import { DRAFT_MAX_CHARS } from './draft.js';

let revision = 0;
export function pendingRunRevision() { return revision; }
export function invalidateJournal() { revision++; }

// Chromium batches localStorage writes. This is a durability hint, not an
// OS-level disk barrier or evidence that a request was (or wasn't) delivered.
let flushScheduled = false;
function changed() {
  invalidateJournal();
  const storage = globalThis.piGuiDesktop?.runtimeStorage;
  if (flushScheduled || !storage?.flush) return;
  flushScheduled = true;
  queueMicrotask(async () => {
    flushScheduled = false;
    try { await storage.flush(); } catch { /* Keep the normal browser storage path. */ }
  });
}

// The Registry accepts a caller ID for prompts. Non-secure LAN origins
// may not expose randomUUID.
export function runtimePromptId() {
  const random = globalThis.crypto;
  if (random?.randomUUID) return random.randomUUID();
  const bytes = random.getRandomValues(new Uint8Array(16));
  return 'prompt-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

const validId = id => typeof id === 'string' && id.trim() && id.length <= 512;
function parseRunRows(raw) {
  if (raw === null) return [];
  if (!raw) return null;
  const rows = JSON.parse(raw);
  return Array.isArray(rows) && rows.every(row => validId(row?.backend)
    && validId(row?.writer) && Array.isArray(row.texts)
    && row.texts.every(text => typeof text === 'string' && text.length <= DRAFT_MAX_CHARS)) ? rows : null;
}

function readDiscardedRows(key, names) {
  try {
    const prefix = key + ':discarded:';
    const discarded = new Set(), omitted = new Map();
    for (const name of names) {
      const value = localStorage.getItem(name);
      if (value === null) continue;
      const marker = JSON.parse(value);
      const single = marker?.v === 2;
      if (!marker || (!single && marker.v !== 1) || marker.key !== key || !validId(marker.id)
        || name !== prefix + marker.id || Object.keys(marker).length !== (single ? 5 : 4)
        || single && (!Number.isSafeInteger(marker.index) || marker.index < 0 || marker.rows?.length !== 1)
        || !Array.isArray(marker.rows) || !marker.rows.length) return null;
      for (const serialized of marker.rows) {
        if (typeof serialized !== 'string') return null;
        const rows = parseRunRows('[' + serialized + ']');
        if (rows?.length !== 1 || JSON.stringify(rows[0]) !== serialized) return null;
        if (single) {
          if (marker.index >= rows[0].texts.length) return null;
          if (!omitted.has(serialized)) omitted.set(serialized, new Set());
          omitted.get(serialized).add(marker.index);
        } else discarded.add(serialized);
      }
    }
    return { discarded, omitted };
  } catch { return null; }
}

function inputKey(key, slot) { return key + ':input:' + slot + ':unsettled'; }

function validWriter(value) {
  try {
    const parts = JSON.parse(value);
    return Array.isArray(parts) && (parts.length === 3 || parts.length === 4)
      && parts.every(validId) && (parts.length !== 4 || /^[A-Za-z0-9_.:-]{1,160}$/.test(parts[3]));
  } catch { return false; }
}

function validMarkerWriter(value) {
  try { return validWriter(decodeURIComponent(value)); } catch { return false; }
}

function validAttemptMarker(name, key, value) {
  const prefix = key + ':attempted:';
  if (!name.startsWith(prefix) || !validMarkerWriter(name.slice(prefix.length))) return false;
  return value === '1' || typeof value === 'string'
    && value.startsWith('queued:')
    && /^[A-Za-z0-9_.:-]{1,160}$/.test(value.slice(7));
}

function validInterruptedMarker(name, key, value) {
  const prefix = key + ':interrupted:', suffix = name.slice(prefix.length);
  return name.startsWith(prefix) && value === '1'
    && (/^[0-9]{10}-[A-Za-z0-9-]{1,80}$/.test(suffix) || validMarkerWriter(suffix));
}

// Ordering is local to a scope. Concurrent appends can have the same ordinal,
// but independent random suffixes keep both rows and provide a stable tie-break.
export function readRunState(key) {
  if (!key) return null;
  const value = localStorage.getItem(key), rows = parseRunRows(value);
  if (!rows) return null;
  const inputs = new Set(), names = new Set(), attempts = new Set(), interruptions = new Set(), locations = new Map();
  let order = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (name?.startsWith(key + ':input:')) inputs.add(name);
      if (name?.startsWith(key + ':discarded:')) names.add(name);
      if (name?.startsWith(key + ':attempted:')) attempts.add(name);
      if (name?.startsWith(key + ':interrupted:')) interruptions.add(name);
    }
    for (const name of [...inputs].sort()) {
      const raw = localStorage.getItem(name);
      if (raw === null) continue;
      const saved = parseRunRows(raw), row = saved?.[0];
      if (saved?.length !== 1 || !/^[0-9]{10}-[a-zA-Z0-9-]{1,80}$/.test(row.slot)
        || inputKey(key, row.slot) !== name || JSON.stringify(saved) !== raw) return { known: false, rows };
      order = Number(row.slot.slice(0, 10));
      locations.set(row, name);
      rows.push(row);
    }
    for (const name of attempts) {
      if (!validAttemptMarker(name, key, localStorage.getItem(name))) return { known: false, rows };
    }
    for (const name of interruptions) {
      if (!validInterruptedMarker(name, key, localStorage.getItem(name))) return { known: false, rows };
    }
  } catch { return { known: false, rows }; }
  const markers = readDiscardedRows(key, names);
  // A failed read may reveal raw inputs but cannot authorize a mutation.
  return { value, known: markers !== null, omitted: markers?.omitted, locations, order,
    version: JSON.stringify(rows), rows: markers ? rows.filter(row => !markers.discarded.has(JSON.stringify(row))) : rows };
}

export function appendRun(key, state, row) {
  if (!key || !state?.known || state.order >= 9999999999) return false;
  try {
    const slot = String(state.order + 1).padStart(10, '0') + '-' + runtimePromptId();
    const name = inputKey(key, slot), raw = JSON.stringify([{ ...row, slot }]);
    if (localStorage.getItem(name) !== null) return false;
    localStorage.setItem(name, raw);
    if (localStorage.getItem(name) !== raw) return false;
    changed();
    return true;
  } catch { return false; }
}

export function writeDiscard(key, rows, index = null) {
  let markerKey = null;
  try {
    const id = runtimePromptId(), name = key + ':discarded:' + id;
    if (localStorage.getItem(name) !== null) return false;
    markerKey = name;
    const marker = JSON.stringify({ v: index === null ? 1 : 2, key, id, rows, ...(index === null ? {} : { index }) });
    localStorage.setItem(name, marker);
    if (localStorage.getItem(name) !== marker) throw new Error('discard-unconfirmed');
    changed();
    return true;
  } catch {
    if (markerKey) { try { localStorage.removeItem(markerKey); } catch { /* Never change the source. */ } }
    return false;
  }
}

export function attemptKey(key, writer) { return key + ':attempted:' + encodeURIComponent(writer); }
export function recordAttempt(key, writer, value) {
  const name = attemptKey(key, writer);
  let confirmed = false;
  try {
    if (localStorage.getItem(name) !== null) return false;
    localStorage.setItem(name, value);
    confirmed = localStorage.getItem(name) === value;
    return confirmed;
  } catch { return false; }
  finally { if (confirmed) changed(); else invalidateJournal(); }
}

// A full store may reject even a marker update. Keep bounded identifiers in
// memory; the text remains in the original row.
const interrupted = new Set();
function interruptKey(key, row) {
  return key + ':interrupted:' + (row.slot || encodeURIComponent(row.writer));
}
export function isInterrupted(key, row) {
  if (row.interrupted === true) return true;
  const name = interruptKey(key, row);
  if (interrupted.has(name)) return true;
  const value = localStorage.getItem(name);
  if (value !== null && value !== '1') throw new Error('invalid-interruption-marker');
  return value === '1';
}
export function interruptRow(key, row) {
  const name = interruptKey(key, row);
  try {
    localStorage.setItem(name, '1');
    if (localStorage.getItem(name) === '1') { changed(); return; }
  } catch { /* Preserve the original even if the marker store is full. */ }
  if (interrupted.size >= 256) interrupted.delete(interrupted.values().next().value);
  interrupted.add(name);
  invalidateJournal();
}

// Remove only slots that were positively identified in this read. Legacy
// arrays may still have an older renderer appending, so hide exact rows with
// the same immutable marker as an explicit discard instead of rewriting them.
export function retireRuns(key, state, rows) {
  if (!state?.known) return false;
  const legacy = rows.filter(row => !state.locations.has(row));
  if (legacy.length && !writeDiscard(key, legacy.map(row => JSON.stringify(row)))) return false;
  for (const row of rows) {
    const name = state.locations.get(row);
    if (!name) continue;
    if (localStorage.getItem(name) !== JSON.stringify([row])) return false;
    try { localStorage.removeItem(name); } catch { /* Try an exact logical retirement below. */ }
    const remaining = localStorage.getItem(name);
    if (remaining !== null) {
      if (remaining !== JSON.stringify([row]) || !writeDiscard(key, [JSON.stringify(row)])) return false;
      continue;
    }
    changed();
    const flag = interruptKey(key, row);
    interrupted.delete(flag);
    try {
      localStorage.removeItem(flag);
      if (row.delivery === 'held') localStorage.removeItem(attemptKey(key, row.writer));
    } catch { /* Already retired. An orphaned flag cannot recreate text. */ }
  }
  return true;
}
