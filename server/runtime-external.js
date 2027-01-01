import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { syncGitCoordination, gitCoordinationUnknown } from '../lib/git-common.js';
import { normalizeForCompare } from '../lib/safe-path.js';

const fail = code => Object.assign(Error(code), { code });
const CLEANUP_WAIT_MS = 10000;

function directoryIdentity(root) {
  const stat = fs.statSync(root, { bigint: true });
  if (!stat.isDirectory()) throw fail('stale_workspace');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

// Capture physical names and identities, including linked worktrees' shared
// admin directory. Never use a coordination key as permission to write.
export function workspaceClaim(cwd) {
  try {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw fail('stale_workspace');
    const root = fs.realpathSync.native(cwd);
    const { key: gitCommon, common, gitdir } = syncGitCoordination(root);
    const identity = directoryIdentity(root);
    const commonIdentity = common && directoryIdentity(common);
    const adminIdentity = gitdir && (gitdir === common ? commonIdentity : directoryIdentity(gitdir));
    return { root, gitCommon, identity, commonIdentity, adminIdentity };
  } catch {
    return { root: null, gitCommon: 'error:workspace' };
  }
}

export function sameClaim(a, b) {
  return Boolean(a.root && b.root && normalizeForCompare(a.root) === normalizeForCompare(b.root)
    && a.identity === b.identity && a.gitCommon === b.gitCommon && a.commonIdentity === b.commonIdentity
    && a.adminIdentity === b.adminIdentity);
}

// Only the backend driver owns this capability. The Registry owns the slot
// and removes it only on a matching receipt from the original cleanup closure.
export function externalSlot({ id, cwd, cleanup, shared = false }, { admit, current, remove }) {
  if (typeof id !== 'string' || !id.trim() || id.length > 256 || /[\x00-\x1f]/.test(id)
    || typeof cleanup !== 'function') throw fail('invalid_request');
  const claim = workspaceClaim(cwd);
  if (!claim.root || gitCoordinationUnknown(claim.gitCommon)) throw fail('stale_workspace');
  const instanceId = randomUUID();
  const slot = { external: true, shared, id, claim, retired: false, release };
  // Capture the backend disposer at admission. A driver receipt alone never
  // authorizes dropping the workspace identity check.
  const disposeTemporary = Object.hasOwn(cleanup, 'disposeTemporary') ? cleanup.disposeTemporary : undefined;
  if (disposeTemporary !== undefined && typeof disposeTemporary !== 'function') throw fail('invalid_request');
  let pending = null, attempt = null, stopped = null;
  function assertCurrent() {
    if (slot.retired || !current(slot)) throw fail('stale_runtime');
    if (!sameClaim(claim, workspaceClaim(cwd))) throw fail('stale_workspace');
    admit(slot);
  }
  function confirmed(receipt) {
    return current(slot) && receipt?.instanceId === instanceId && receipt.cleanup === 'confirmed'
      && (!Object.hasOwn(receipt, 'exited') || receipt.exited === true)
      && (!Object.hasOwn(receipt, 'temporaryRemoved') || receipt.temporaryRemoved === true);
  }
  async function clean() {
    const receipt = stopped ?? await cleanup({ instanceId });
    if (!disposeTemporary) return { receipt };
    if (!confirmed(receipt) || receipt.exited !== true) throw fail('cleanup_pending');
    // A partial disposal can have removed cwd already. Only the original
    // disposer can prove that removal, and a replacement must be left alone.
    if ((!stopped || fs.lstatSync(cwd, { throwIfNoEntry: false })) && !sameClaim(claim, workspaceClaim(cwd))) {
      throw fail('cleanup_pending');
    }
    stopped = receipt;
    return { receipt, removal: await disposeTemporary() };
  }
  function release() {
    if (pending) return pending;
    slot.retired = true;
    // Stop waiting on timeout, but never start two cleanups of one instance.
    // A late result is usable only when the original owner is checked again.
    attempt ??= Promise.resolve().then(clean);
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(fail('cleanup_pending')), CLEANUP_WAIT_MS);
    });
    pending = Promise.race([attempt.finally(() => { attempt = null; }), timeout])
      .then(({ receipt, removal }) => {
        if (!confirmed(receipt)) throw fail('cleanup_pending');
        if (removal?.workspacePreserved === true) {
          if (!shared || removal.temporaryRemoved !== true || removal.cwdIdentity !== claim.identity ||
              !sameClaim(claim, workspaceClaim(cwd))) throw fail('cleanup_pending');
        } else if (removal?.temporaryRemoved === true) {
          if (!disposeTemporary || removal.cwdIdentity !== claim.identity || fs.lstatSync(cwd, { throwIfNoEntry: false })) {
            throw fail('cleanup_pending');
          }
        } else if (removal === false || removal?.temporaryRemoved === false || !sameClaim(claim, workspaceClaim(cwd))) {
          throw fail('cleanup_pending');
        }
        remove(slot);
      }).catch(() => {
        pending = null;
        throw fail('cleanup_pending');
      }).finally(() => clearTimeout(timer));
    return pending;
  }
  slot.lease = Object.freeze({ instanceId, cwd: claim.root, assertCurrent, release });
  return slot;
}
