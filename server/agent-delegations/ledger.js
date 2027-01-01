import { rememberRevision } from '../../lib/agent-revisions.js';
import fs from 'node:fs';
import path from 'node:path';
import { sameStatIdentity } from '../../lib/file-identity.js';
import { check, DelegationError, digest } from './contract.js';

const limit = 16 * 1024 * 1024;

// A reply may contain 32 KiB of quotes, backslashes or line breaks. JSON
// doubles those bytes. Reserve IDs, digests, receipt references and space
// for one cleanup claim too, before any external effect can be admitted.
function reserveBytes(data) {
  let reserved = 0;
  for (const { members } of data.items) {
    for (const member of members) {
      // Only newly admitted turns can still publish to a v2 ledger. A
      // different process cannot reclaim their reservation by reading it.
      // A v1 orphan has no v2 writer or recoverable answer.
      if (member.status === 'dispatching' && member.resultReserved === true) reserved += 68 * 1024;
      else if (member.cleanupPending) reserved += member.cleanupClaim ? 32 : 512;
    }
  }
  return reserved;
}

// The disk primitive takes UUID filenames. Derive one v8 UUID for the writer
// lock and snapshot, and compare the entire parent tuple on every read.
function rootId(scope) {
  const key = digest(scope);
  return [key.slice(0, 8), key.slice(8, 12), '8' + key.slice(13, 16),
    'a' + key.slice(17, 20), key.slice(20, 32)].join('-');
}

// v2 readers would return stopped members' late answers and resume roles
// without checking for revocation. Only advance ledgers that need these fences.
const needsV3 = data => data.items.some(item => item.members.some(m => m.role || m.stopRequested));
function decode(snapshot, scope) {
  if (!snapshot) return { version: 2, scope, revision: 0, items: [], commands: [] };
  const { data, checksum } = JSON.parse(snapshot.bytes.toString('utf8'));
  check([1, 2, 3].includes(data?.version) && checksum === digest(data) && digest(data.scope) === digest(scope)
    && Number.isSafeInteger(data.revision) && data.revision > 0
    && Array.isArray(data.items) && Array.isArray(data.commands), 'ledger_corrupt');
  check(data.version === 3 ? data.memberControls === 1 && needsV3(data)
    : data.memberControls === undefined && !needsV3(data), 'ledger_corrupt');
  return data;
}

function guarded(work) {
  try { return work(); }
  catch (error) {
    if (error instanceof DelegationError) throw error;
    if (error?.code === 'subagent_storage_limit') throw new DelegationError('ledger_full');
    if (error?.code === 'subagent_storage_busy') throw new DelegationError('ledger_busy');
    if (error?.code === 'subagent_storage_private_unavailable') throw new DelegationError('privacy_unavailable');
    if (error instanceof SyntaxError || error?.code === 'subagent_storage_corrupt') throw new DelegationError('ledger_corrupt');
    throw new DelegationError('ledger_unavailable');
  }
}

// Isolate the filesystem adapter under a distinct data root. Never enumerate,
// decode, migrate or modify native subagent records. No lock spans an await.
export function createLedger(dataDir, createStoreDisk) {
  check(typeof dataDir === 'string' && path.isAbsolute(dataDir), 'ledger_unavailable');
  const root = path.join(dataDir, 'agent-delegations');
  let disk;
  let base, directory;
  const revisions = new Map();
  function checked(snapshot, scope, key) {
    const data = decode(snapshot, scope);
    check(rememberRevision(revisions, key, data.revision, digest(data)), 'ledger_corrupt');
    return data;
  }
  function available(create) {
    check(typeof createStoreDisk === 'function', 'ledger_unavailable');
    disk ??= createStoreDisk({ dataDir: root, maxBytes: limit, recheckPrivacy: true });
    const parent = fs.lstatSync(dataDir);
    check(parent.isDirectory() && (!base || sameStatIdentity(parent, base)), 'ledger_unavailable');
    base ??= parent;
    let current = fs.lstatSync(root, { throwIfNoEntry: false });
    if (!current && !directory) {
      if (!create) return false;
      try { fs.mkdirSync(root, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      current = fs.lstatSync(root);
    }
    check(current?.isDirectory() && (!directory || sameStatIdentity(current, directory)), 'ledger_unavailable');
    directory ??= current;
    return true;
  }

  function read(scope) {
    const key = rootId(scope);
    return guarded(() => checked(available(false) ? disk.read(key) : null, scope, key));
  }

  function update(scope, mutate) {
    return guarded(() => {
      available(true);
      const key = rootId(scope);
      // The disk adapter intentionally maps foreign exceptions. Preserve only
      // our own closed error codes, never raw IO details or untrusted messages.
      let rejection;
      const result = disk.withLock(key, verify => {
        const snapshot = disk.read(key);
        let data, changed, checksum, bytes;
        try {
          data = checked(snapshot, scope, key);
          changed = mutate(data);
          check(typeof changed === 'boolean', 'invalid_transaction');
          if (!changed) return data;
          // Upgrade only on a real write. A v1 writer must never resume a
          // completed thread while its original lease is still outstanding.
          data.version = needsV3(data) ? 3 : 2;
          if (data.version === 3) data.memberControls = 1;
          data.revision++;
          check(data.commands.length <= 4096 && data.items.length <= 512, 'ledger_full');
          checksum = digest(data);
          bytes = Buffer.from(JSON.stringify({ data, checksum }));
          check(bytes.length + reserveBytes(data) <= limit, 'ledger_full');
        } catch (error) { rejection = error; return null; }
        disk.write(key, bytes, snapshot, verify);
        check(rememberRevision(revisions, key, data.revision, checksum), 'ledger_corrupt');
        return data;
      }, true);
      if (rejection) throw rejection;
      return result;
    });
  }
  return { read, update };
}
