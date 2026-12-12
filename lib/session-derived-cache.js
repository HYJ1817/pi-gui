// In-memory derived facts only. This cache never authorizes a filesystem read.
// Charges conservatively count UTF-16 strings and containers, not V8 heap bytes.
function retainedBytes(value) {
  const pending = [value], seen = new Set(); let bytes = 0;
  while (pending.length) {
    const current = pending.pop();
    if (typeof current === 'string') { bytes += 24 + current.length * 2; continue; }
    if (!current || typeof current !== 'object') { bytes += 16; continue; }
    if (seen.has(current)) continue;
    seen.add(current); bytes += 64;
    if (Array.isArray(current)) {
      bytes += current.length * 16; for (const item of current) pending.push(item);
    } else {
      for (const [key, item] of Object.entries(current)) { bytes += 40 + key.length * 2; pending.push(item); }
    }
  }
  return bytes;
}

// Cache takes ownership of these plain derived records. Materialize strings in
// place, without cloning their object graph or a full original read window.
function detachStrings(value) {
  if (typeof value === 'string') return structuredClone(value);
  const pending = [value], seen = new Set();
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    for (const [key, item] of Object.entries(current)) {
      if (typeof item === 'string') current[key] = structuredClone(item);
      else if (item && typeof item === 'object') pending.push(item);
    }
  }
  return value;
}

/** Lazy TTL avoids timers retaining discarded factories. Idle caches stay within
 * their hard budget; expired values are refused on get and pruned on activity. */
export function createSessionDerivedCache({ maxBytes, maxEntries = 8192, ttlMs = 5 * 60 * 1000, now = () => performance.now() } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || !Number.isSafeInteger(maxEntries) || maxEntries < 0
    || !Number.isSafeInteger(ttlMs) || ttlMs < 0) throw new RangeError('invalid derived-cache limits');
  const entries = new Map(); let bytes = 0, nextSweep = 0;
  const remove = key => { const entry = entries.get(key); if (entry) { bytes -= entry.bytes; entries.delete(key); } };
  const prune = time => {
    if (time < nextSweep) return;
    nextSweep = time + Math.min(ttlMs, 1000);
    for (const [key, entry] of entries) if (entry.expiresAt <= time) remove(key);
  };
  return {
    get(key) {
      const time = now(); prune(time); const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= time) { remove(key); return undefined; }
      entries.delete(key); entries.set(key, entry);
      return entry.value;
    },
    set(key, value) {
      const time = now(); prune(time); remove(key);
      const charge = 128 + retainedBytes(key) + retainedBytes(value);
      if (charge > maxBytes || !maxEntries || !ttlMs) return false;
      while (entries.size && (bytes + charge > maxBytes || entries.size >= maxEntries)) remove(entries.keys().next().value);
      // Parsed JSON strings can be slices of a much larger read window.
      const retained = detachStrings(value);
      entries.set(typeof key === 'string' ? structuredClone(key) : key,
        { value: retained, bytes: charge, expiresAt: time + ttlMs }); bytes += charge;
      return true;
    },
    delete: remove,
    clear() { entries.clear(); bytes = 0; nextSweep = 0; },
    stats: () => ({ entries: entries.size, bytes, maxBytes, maxEntries, ttlMs }),
    get bytes() { prune(now()); return bytes; },
    get size() { prune(now()); return entries.size; },
  };
}

const witnessIdentity = witness => {
  const info = value => value && [value.name, value.type, value.identity];
  return witness && [witness.version, witness.path, info(witness.root), witness.rootChain?.map(info),
    witness.parents?.map(info), info(witness.target)];
};

/** secure-files already checked SHA against the current returned Buffer. Reuse
 * that proof only after a fresh read; metadata and old witnesses are not proof. */
export function sessionReadCacheVersion(read, maxBytes, { rootWitness = null, owner = null } = {}) {
  const window = read?.readVersion;
  if (read?.readState !== 'complete' || window?.kind !== 'ntfs-oplock-v1'
    || !read.witness || window.identity !== read.witness.target?.identity
    || !Number.isSafeInteger(window.size) || window.size < 0 || window.size !== read.size
    || window.offset !== 0 || window.offset !== read.offset || window.bytes !== read.bytesRead
    || !Number.isSafeInteger(window.bytes) || window.bytes < 0 || window.bytes > maxBytes || window.bytes > window.size
    || typeof window.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(window.sha256)) return null;
  return JSON.stringify([witnessIdentity(read.witness), witnessIdentity(rootWitness), owner, maxBytes,
    window.identity, window.size, window.offset, window.bytes, window.sha256]);
}
