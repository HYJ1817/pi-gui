import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createHash } from 'node:crypto';
import processIdentity from '../lib/process-identity.cjs';

const busy = () => { throw Object.assign(Error('html_artifact_storage_busy'), { code: 'html_artifact_storage_busy' }); };
const record = value => value && typeof value === 'object' && !Array.isArray(value);

function validIdentity(value) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const parts = JSON.parse(value);
    if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== process.platform
      || JSON.stringify(parts) !== value) return false;
    if (parts[0] === 'win32') return typeof parts[1] === 'string' && /^\d{10,20}$/.test(parts[1])
      && typeof parts[2] === 'string' && path.win32.isAbsolute(parts[2])
      && processIdentity.normalizeImagePath(parts[2]) === parts[2];
    if (parts[0] === 'linux') return typeof parts[1] === 'string'
      && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(parts[1])
      && typeof parts[2] === 'string' && /^\d+$/.test(parts[2]);
  } catch { /* Unrecognized/torn/foreign identities never authorize recovery. */ }
  return false;
}

function windowsIdentity(value) {
  if (value.state !== 'found') return { state: value.state === 'gone' ? 'gone' : 'unknown' };
  const identity = JSON.stringify(['win32', value.creationTimeUtc, processIdentity.normalizeImagePath(value.imagePath)]);
  return validIdentity(identity) ? { state: 'found', identity } : { state: 'unknown' };
}

// Never infer identity from PID existence, wall-clock age, or a caller's string.
// Windows reuses the reviewed creation-time/image probe. Linux adds boot ID and
// /proc start ticks; unsupported/denied probes remain unknown (including ESRCH
// from a failed query, unless the OS explicitly reported a missing process).
export async function queryHtmlArtifactProcess(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return { state: 'unknown' };
  if (process.platform === 'win32') {
    try {
      return windowsIdentity(await processIdentity.queryProcessIdentity(pid));
    } catch { return { state: 'unknown' }; }
  }
  if (process.platform === 'linux') {
    let stat;
    try { stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); }
    catch (error) { return { state: error.code === 'ENOENT' ? 'gone' : 'unknown' }; }
    try {
      const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
      const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      const identity = JSON.stringify(['linux', boot, fields[19]]);
      return validIdentity(identity) ? { state: 'found', identity } : { state: 'unknown' };
    } catch { return { state: 'unknown' }; } // Missing boot evidence is NOT a missing process.
  }
  return { state: 'unknown' };
}

// Called only inside recovery, under the same physical-root gate as the writer.
export async function recoverableHtmlArtifactLock(owner, gateKey, query = queryHtmlArtifactProcess) {
  if (!record(owner) || !Number.isSafeInteger(owner.pid) || owner.pid < 1
    || typeof owner.nonce !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner.nonce)) return false;
  const keys = Object.keys(owner).sort().join(',');
  if (owner.version === 2) {
    if (keys !== 'nonce,pid,processIdentity,version' || !validIdentity(owner.processIdentity)) return false;
  } else if (owner.version !== 3 || keys !== 'gate,nonce,pid,version' || owner.gate !== gateKey) {
    return false;
  }
  try {
    const current = await query(owner.pid);
    // V3 records identify the writer's kernel gate, not its process birth.
    // Possession of that gate proves the critical section has ended. Also
    // veto recovery while the PID is occupied (even reused) or indeterminate.
    return current?.state === 'gone' || owner.version === 2 && current?.state === 'found'
      && validIdentity(current.identity) && current.identity !== owner.processIdentity;
  } catch { return false; }
}

// One kernel-owned gate for EVERY writer/read/collector/recoverer, not merely
// recovery contenders. Crash releases the kernel object, not a PID/age guess.
// Windows named pipes and Linux abstract sockets leave no stale filesystem
// socket to unlink. No HTTP, network proxy, or client commands are exposed.
// Other platforms fail closed rather than inventing a stale-socket protocol.
export async function acquireHtmlArtifactGate(root) {
  // Bind the kernel name to the physical directory, not its spelling. Case,
  // short-path aliases or a renamed root must not create independent recoverers.
  let key;
  try {
    const stat = fs.lstatSync(root, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n) busy();
    key = createHash('sha256').update(JSON.stringify([process.platform,
      stat.dev.toString(), stat.ino.toString(), stat.birthtimeNs.toString()])).digest('hex');
  } catch { busy(); }
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\pi-gui-html-${key}`
    : process.platform === 'linux' ? `\0pi-gui-html-${key}` : null;
  if (!endpoint) busy();
  const server = net.createServer(socket => socket.destroy());
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ path: endpoint, exclusive: true }, resolve);
    });
  } catch { server.close(); busy(); }
  server.unref();
  let closed = false;
  async function release() {
    if (closed) return;
    closed = true;
    await new Promise(resolve => server.close(resolve));
  }
  return { key, release };
}
