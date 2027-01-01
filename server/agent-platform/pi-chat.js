import { createHash } from 'node:crypto';
import path from 'node:path';
import { check } from './journal.js';

const nativeId = id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id);
const terminal = status => ['completed', 'interrupted', 'failed'].includes(status);
const actions = new Set(['launch', 'handshake', 'catalog', 'current', 'interactive', 'start', 'resume', 'turn']);

function verifyCatalog(catalog, model, agent) {
  const e = catalog?.evidence;
  check(catalog?.available === true && e?.source === agent &&
    (agent === 'pi' ? e.transport === 'rpc' && e.handshake === 'yes' : e.transport === 'cli' && e.configured === true) &&
    e.scope === 'dedicated' && e.production === true, 'qualification_required');
  check(Array.isArray(catalog.models) && catalog.models.some(item => item?.id === model), 'model_unavailable');
}

// One fresh, isolated RPC or CLI instance per command. The driver's inputDigest covers the
// exact UTF-8 prompt (including any confirmed material), not journal JSON.
export async function runFreshChat({ agent = 'pi', scope, job, model, text, registry, createDriver, profileFor,
  guard, settleGuard, release, releaseTemporary = dispose => dispose(), verifyRoot, native, fullAccess: nativeAccess = false }) {
  check(!job.driver && !job.sent && !job.turnId && !job.freshAnswer && !job.failure, 'conflict');
  let profile, lease, driver, disposed = false;
  try {
    check(guard() === true, 'stale_workspace');
    check(!job.stopped, 'stopped');
    check(typeof text === 'string' && text.trim() && !text.includes('\0'), 'invalid_request');
    check(nativeAccess || !/^\s*[/!@]/.test(text), 'invalid_request');
    check(Buffer.byteLength(text) <= (nativeAccess ? 1024 * 1024 : 64000), 'input_limit');
    const inputDigest = createHash('sha256').update(text).digest('hex');
    profile = profileFor(scope, inputDigest);
    check(profile, 'qualification_required');
    const fullAccess = profile.fullAccess === true;
    check(!nativeAccess || fullAccess, 'qualification_required');
    check(fullAccess || !/^\s*[/!@]/.test(text), 'permission_denied');
    check(Buffer.byteLength(text) <= (fullAccess ? 1024 * 1024 : 64000), 'input_limit');
    check(!native?.identity || fullAccess && native.identity === profile.identity, 'profile_changed');
    const { identity, cwd } = profile;
    check(typeof identity === 'string' && /^[a-f0-9]{64}$/.test(identity) &&
      typeof cwd === 'string' && path.isAbsolute(cwd) && profile.threadId == null &&
      profile.model === model && profile.materialDigest === inputDigest &&
      typeof profile.claim === 'function' && typeof profile.dispose === 'function', 'isolation_unverified');
    const root = fullAccess ? profile.root : path.dirname(cwd);
    verifyRoot(root);
    const cleanup = ({ instanceId }) => driver ? driver.close() : { instanceId, cleanup: 'confirmed', exited: true };
    // Registry retains this exact disposer across shutdown and cleanup retries.
    cleanup.disposeTemporary = async () => {
      const proof = await profile.dispose();
      disposed = true;
      return proof;
    };
    lease = await registry.reserveExternal({ id: job.id, cwd, cleanup, ...(fullAccess && { shared: true }) });
    const { instanceId } = lease;
    function live(accepted = false) {
      check((accepted ? settleGuard() : guard()) === true, 'stale_workspace');
      if (!accepted) check(!job.stopped, 'stopped');
      lease.assertCurrent();
      check(lease.cwd === cwd, 'profile_changed');
      verifyRoot(root);
    }
    let pendingTurn, ended, last = 0;
    function authorize(proof) {
      if (proof.scope !== 'dedicated' || !actions.has(proof.action) ||
          proof.instanceId !== instanceId || proof.identity !== identity ||
          proof.materialDigest !== inputDigest || proof.model !== model) return false;
      // After native acceptance only a current-state read may use the new
      // owner. A launch or another prompt can never inherit that permission.
      if (job.turnId && proof.action !== 'current') return false;
      live(!!job.turnId);
      if (proof.action !== 'turn') return true;
      if (!job.sent || pendingTurn || proof.threadId !== job.threadId ||
          proof.inputDigest !== inputDigest || !nativeId(proof.turnId)) return false;
      pendingTurn = proof.turnId;
      return true;
    }
    function onEvent(event) {
      if (!job.driver || !job.sent || ended || event?.source !== agent || event.scope !== 'dedicated' ||
          event.instanceId !== instanceId || event.threadId !== job.threadId ||
          !Number.isSafeInteger(event.seq) || event.seq <= last || !nativeId(event.turnId) ||
          pendingTurn && pendingTurn !== event.turnId) return;
      if (event.type === 'accepted' && !job.turnId) job.turnId = event.turnId;
      if (event.turnId !== job.turnId) return;
      last = event.seq;
      if (event.type === 'delta' && typeof event.text === 'string') job.text = (job.text + event.text).slice(0, 65536);
      if (event.type === 'approval_denied') job.denied++;
      if (event.type === 'terminal') ended = event;
    }
    live();
    const capability = profile.claim({ authorize, ...(fullAccess && native?.threadId && { resumeThreadId: native.threadId }) });
    check(capability?.identity === identity, 'profile_changed');
    driver = createDriver({ cwd, instanceId, profile: capability, onEvent });
    job.driver = driver;
    const catalog = await driver.probe();
    live();
    verifyCatalog(catalog, model, agent);
    job.driverScope = 'dedicated';
    const binding = await driver.start({ model, ...(fullAccess && native?.threadId && { threadId: native.threadId }) });
    live();
    check(binding?.model === model && nativeId(binding.threadId) && binding.threadId !== scope.owner?.sessionId &&
      binding.threadId !== scope.nativeSessionId, 'thread_mismatch');
    job.threadId = binding.threadId;
    job.sent = true;
    const answer = await driver.turn({ text });
    check(terminal(answer?.status) && nativeId(answer.turnId) && answer.turnId === job.turnId &&
      (!ended || ended.status === answer.status) && typeof answer.text === 'string' &&
      !answer.text.includes('\0') && Buffer.byteLength(answer.text) <= (fullAccess ? 1024 * 1024 : 32768) &&
      (fullAccess || answer.status !== 'completed' || answer.text.trim()), 'unknown');
    const nativeThreadId = fullAccess ? answer.nativeThreadId : undefined;
    check(!nativeThreadId || nativeId(nativeThreadId) &&
      (!native?.threadId || nativeThreadId === native.threadId), 'thread_mismatch');
    live(true);
    job.freshAnswer = { threadId: nativeThreadId ?? job.threadId, turnId: answer.turnId, status: answer.status, text: answer.text, identity };
    return job.freshAnswer;
  } catch (error) {
    // Preserve the native acceptance classification even if release also fails.
    job.failure = error;
    throw error;
  } finally {
    job.driver = null;
    if (lease) await release(lease);
    // A failed reservation has no Registry owner. A failed release, in
    // contrast, must leave the profile in the original slot for retry.
    if (!disposed && profile?.dispose) {
      // A rejection before Registry admission still owns a pinned profile.
      // The conversation retains this disposer on failure, never a path.
      await releaseTemporary(async () => {
        let proof;
        try { proof = await profile.dispose(); }
        catch { check(false, 'cleanup_pending'); }
        check(proof?.temporaryRemoved === true, 'cleanup_pending');
      });
    }
  }
}
