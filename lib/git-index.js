import { createHash } from 'node:crypto';

const restoreRefused = code => Object.assign(new Error(code), { code });

/* Git is only a bounded object reader in the restore chain. Its index is read
 * through the shared file boundary, checksum-verified, and never entrusted to an
 * external writer. Optional cache extensions can be rebuilt by Git and are
 * dropped because this writer cannot maintain their invalidation rules. REUC is
 * user-owned resolve-undo state, not a cache: it is structure-checked and copied
 * byte-for-byte, matching `git restore --staged`. Unknown extensions fail closed;
 * lowercase extensions are mandatory by the index format and remain unsupported. */
const REBUILDABLE_EXTENSIONS = new Set(['TREE', 'UNTR', 'FSMN', 'EOIE', 'IEOT']);

function decodeResolveUndo(data, hashBytes) {
  const entries = [];
  for (let at = 0; at < data.length;) {
    const nul = data.indexOf(0, at); if (nul < at || nul >= data.length) throw restoreRefused('git_index_extension_invalid');
    const name = data.subarray(at, nul);
    if (!name.length || name.length > 4096 || !Buffer.from(name.toString('utf8'), 'utf8').equals(name)) throw restoreRefused('git_index_extension_invalid');
    const modes = []; at = nul + 1;
    for (let stage = 0; stage < 3; stage++) {
      const end = data.indexOf(0, at); if (end < at || end > data.length) throw restoreRefused('git_index_extension_invalid');
      const text = data.subarray(at, end).toString('ascii');
      if (!/^[0-7]+$/.test(text)) throw restoreRefused('git_index_extension_invalid');
      modes.push(parseInt(text, 8)); at = end + 1;
    }
    const oids = [];
    for (const mode of modes) {
      if (!mode) { oids.push(null); continue; }
      if (at + hashBytes > data.length) throw restoreRefused('git_index_extension_invalid');
      oids.push(Buffer.from(data.subarray(at, at + hashBytes))); at += hashBytes;
    }
    entries.push({ name, modes, oids });
  }
  return entries;
}

export function decodeRestoreIndex(bytes, hashName) {
  const hashBytes = hashName === 'sha256' ? 32 : 20;
  const end = bytes.length - hashBytes;
  if (end < 12 || bytes.subarray(0, 4).toString('ascii') !== 'DIRC'
    || !createHash(hashName).update(bytes.subarray(0, end)).digest().equals(bytes.subarray(end))) throw restoreRefused('git_index_invalid');
  const version = bytes.readUInt32BE(4), count = bytes.readUInt32BE(8);
  if (![2, 3, 4].includes(version) || count > 100000) throw restoreRefused('git_index_unsupported');
  const entries = []; let at = 12, previous = Buffer.alloc(0);
  for (let n = 0; n < count; n++) {
    const start = at, base = 42 + hashBytes;
    if (at + base > end) throw restoreRefused('git_index_invalid');
    const flags = bytes.readUInt16BE(at + 40 + hashBytes);
    let header = base;
    if (flags & 0x4000) { if (version === 2 || at + base + 2 > end) throw restoreRefused('git_index_invalid'); header += 2; }
    const fixed = Buffer.from(bytes.subarray(at, at + header)); at += header;
    let prefix = Buffer.alloc(0);
    if (version === 4) {
      if (at >= end) throw restoreRefused('git_index_invalid');
      let value = bytes[at] & 0x7f, more = bytes[at++] & 0x80, rounds = 0;
      while (more) { if (++rounds > 5 || at >= end) throw restoreRefused('git_index_invalid'); value = (value + 1) * 128 + (bytes[at] & 0x7f); more = bytes[at++] & 0x80; }
      if (value > previous.length) throw restoreRefused('git_index_invalid');
      prefix = previous.subarray(0, previous.length - value);
    }
    const nul = bytes.indexOf(0, at); if (nul < at || nul >= end) throw restoreRefused('git_index_invalid');
    const name = Buffer.concat([prefix, bytes.subarray(at, nul)]);
    if (name.length > 4096 || !Buffer.from(name.toString('utf8'), 'utf8').equals(name)) throw restoreRefused('git_index_path_unsupported');
    at = version === 4 ? nul + 1 : start + Math.ceil((nul + 1 - start) / 8) * 8;
    if (at > end) throw restoreRefused('git_index_invalid');
    const mode = fixed.readUInt32BE(24), stage = (flags >> 12) & 3;
    if ((mode & 0xf000) === 0x4000) throw restoreRefused('git_sparse_index_unsupported');
    entries.push({ name, path: name.toString('utf8'), fixed, mode, stage, oid: fixed.subarray(40, 40 + hashBytes).toString('hex') }); previous = name;
  }
  const extensions = [];
  while (at < end) {
    if (at + 8 > end) throw restoreRefused('git_index_invalid');
    const tag = bytes.subarray(at, at + 4).toString('ascii'), size = bytes.readUInt32BE(at + 4);
    if (!/^[A-Z]/.test(tag)) throw restoreRefused('git_index_extension_unsupported');
    const start = at; at += 8 + size; if (at > end) throw restoreRefused('git_index_invalid');
    const data = Buffer.from(bytes.subarray(start + 8, at));
    if (tag === 'REUC') {
      if (extensions.some(item => item.tag === 'REUC')) throw restoreRefused('git_index_extension_invalid');
      decodeResolveUndo(data, hashBytes);
    }
    else if (!REBUILDABLE_EXTENSIONS.has(tag)) throw restoreRefused('git_index_extension_unsupported');
    extensions.push({ tag, data, raw: Buffer.from(bytes.subarray(start, at)) });
  }
  if (entries.some(item => !item.name.length)) throw restoreRefused('git_index_invalid');
  return { entries, hashName, hashBytes, version, extensions };
}

function encodePrefixLength(value) {
  const bytes = [value & 0x7f];
  while ((value = Math.floor(value / 128) - 1) >= 0) bytes.unshift((value & 0x7f) | 0x80);
  return Buffer.from(bytes);
}

/* Stat-cache encoding mirrors what real `git restore` leaves behind. On
 * Windows dev/ino/uid/gid are zero, while ctime/mtime/size decide whether
 * `git status` trusts the cached entry. A size mismatch is dirty without any
 * content comparison, so a CRLF-converting restore must publish the new
 * worktree size exactly; merely writing correct bytes is not enough. */
function writeStat(fixed, stat) {
  for (let n = 0; n < 40; n++) fixed[n] = 0;
  if (!stat) return;
  const writeTime = (offset, seconds, nanoseconds) => {
    fixed.writeUInt32BE(Math.max(0, Math.min(0xffffffff, Math.floor(seconds))), offset);
    fixed.writeUInt32BE(Math.max(0, Math.min(999999999, Math.floor(nanoseconds))), offset + 4);
  };
  writeTime(0, stat.ctimeSec, stat.ctimeNsec);
  writeTime(8, stat.mtimeSec, stat.mtimeNsec);
  fixed.writeUInt32BE(Math.max(0, Math.min(0xffffffff, stat.size)), 36);
  fixed.writeUInt32BE(stat.mode, 24);
}

export function encodeRestoreIndex(index, repoRel, target, { stat = null } = {}) {
  const entries = index.entries.filter(item => item.path !== repoRel);
  if (target) {
    const name = Buffer.from(repoRel, 'utf8');
    const existing = index.entries.find(item => item.path === repoRel);
    /* Preserve the source entry's fixed bytes (including extended v3 flags and
     * name-length bits) when one exists. Real refresh updates stat in place;
     * rebuilding from zero would silently drop skip-worktree/assume-valid. */
    const fixed = existing ? Buffer.from(existing.fixed) : Buffer.alloc(42 + index.hashBytes);
    Buffer.from(target.oid, 'hex').copy(fixed, 40);
    if (!existing) fixed.writeUInt16BE(Math.min(name.length, 0xfff), 40 + index.hashBytes);
    writeStat(fixed, stat && { ...stat, mode: target.mode });
    entries.push({ name, fixed });
  }
  entries.sort((a, b) => Buffer.compare(a.name, b.name));
  const head = Buffer.alloc(12); head.write('DIRC'); head.writeUInt32BE(index.version, 4); head.writeUInt32BE(entries.length, 8);
  const parts = [head];
  let previous = Buffer.alloc(0);
  for (const item of entries) {
    if (index.version === 4) {
      let common = 0;
      while (common < previous.length && common < item.name.length && previous[common] === item.name[common]) common++;
      parts.push(item.fixed, encodePrefixLength(previous.length - common), item.name.subarray(common), Buffer.from([0]));
      previous = item.name;
    } else {
      const length = item.fixed.length + item.name.length + 1;
      parts.push(item.fixed, item.name, Buffer.alloc(Math.ceil(length / 8) * 8 - item.fixed.length - item.name.length));
    }
  }
  for (const extension of index.extensions || []) if (extension.tag === 'REUC') parts.push(extension.raw);
  const body = Buffer.concat(parts); return Buffer.concat([body, createHash(index.hashName).update(body).digest()]);
}

