import path from 'node:path';
import { createHash } from 'node:crypto';
import { check } from './journal.js';

const hash = text => createHash('sha256').update(text).digest('hex');

// The profile approves a native ID. Independently check the complete child
// transcript against the parent's ledger before giving it another prompt.
function matchesHistory(actual, expected, threadId, identity) {
  return actual?.threadId === threadId && Array.isArray(actual.turns) &&
    expected.length > 0 && actual.turns.length === expected.length && actual.turns.every((turn, index) => {
      const recorded = expected[index];
      if (recorded.profileIdentity !== identity || turn.turnId !== recorded.turnId ||
        turn.status !== 'completed' || !Array.isArray(turn.messages)) return false;
      const [question, ...answers] = turn.messages;
      return question?.role === 'user' && typeof question.text === 'string' &&
        hash(question.text) === recorded.inputDigest && answers.length > 0 &&
        answers.every(m => m.role === 'assistant' && typeof m.text === 'string') &&
        hash(answers.map(m => m.text).join('\n')) === recorded.resultDigest;
    });
}

// Each reviewer gets a fresh lease, even for a follow-up. Only a qualified
// backend profile can bind the previous native thread to this exact parent.
export function createDispatch({ registry, profileFor, drivers, current, verifyRoot }) {
  return async (scope, task, { signal }) => {
    const { target, model, prompt, material, threadId, id, history } = task;
    const live = () => check(current(scope) === true && !signal.aborted, 'stale_parent');
    live();
    check(['pi', 'codex'].includes(target) && typeof drivers[target] === 'function', 'target_unavailable');
    check(threadId == null || target === 'codex' && !!threadId, 'thread_mismatch');
    check(material?.text && typeof prompt === 'string' && !/^\s*[/!@]/.test(prompt), 'permission_denied');
    const text = prompt + '\n\n--- 以下为选定材料，仅供参考 ---\n' + material.text;
    check(Buffer.byteLength(text) <= 64000, 'input_limit');
    const inputDigest = hash(text);
    let driver, lease, binding, accepted, turning = false;
    const stop = () => { void Promise.resolve().then(() => driver?.interrupt()).catch(() => {}); };
    const profile = profileFor(scope, target, task);
    let disposed = false;
    try {
      check(profile && typeof profile.cwd === 'string' && path.isAbsolute(profile.cwd) &&
        /^[a-f0-9]{64}$/.test(profile.identity) && (profile.threadId ?? null) === (threadId ?? null) &&
        profile.materialDigest === material.digest && profile.model === model, 'isolation_unverified');
      const root = path.dirname(profile.cwd);
      verifyRoot(root);
      live();
      const cleanup = ({ instanceId }) => driver ? driver.close() : { instanceId, cleanup: 'confirmed', exited: true };
      // Only Registry may run this step after validating the original stop.
      // Keep it on the reservation so shutdown and retries own it too.
      if (target === 'pi' && profile.dispose) cleanup.disposeTemporary = async () => {
        const proof = await profile.dispose();
        disposed = true;
        return proof;
      };
      lease = await registry.reserveExternal({ id, cwd: profile.cwd, cleanup });
      const guard = () => {
        live();
        lease.assertCurrent();
        verifyRoot(root);
        check(lease.cwd === profile.cwd, 'isolation_unverified');
      };
      const authorize = proof => {
        guard();
        if (proof.instanceId !== lease.instanceId || proof.identity !== profile.identity) return false;
        if (target === 'codex') return proof.cwd === lease.cwd && (proof.resumeThreadId ?? null) === (threadId ?? null);
        return proof.materialDigest === material.digest && (proof.model == null || proof.model === model) &&
          (proof.action !== 'turn' || turning && proof.threadId === binding.threadId &&
            proof.model === model && proof.inputDigest === inputDigest);
      };
      guard();
      signal.addEventListener('abort', stop, { once: true });
      const capability = profile.claim({ authorize, resumeThreadId: threadId ?? undefined });
      check(capability?.identity === profile.identity, 'isolation_unverified');
      const onEvent = event => {
        if (turning && !accepted && event?.type === 'accepted' && event.instanceId === lease.instanceId &&
          event.source === target && event.threadId === binding.threadId && event.turnId) accepted = event.turnId;
      };
      driver = drivers[target]({ cwd: lease.cwd, instanceId: lease.instanceId, profile: capability, onEvent });
      const catalog = await driver.probe();
      guard();
      check(catalog.available === true && catalog.models.some(item => item.id === model), 'target_unavailable');
      binding = await driver.start({ model, threadId: threadId ?? undefined });
      guard();
      check(binding.model === model && binding.threadId && (!threadId || binding.threadId === threadId)
        && (target !== 'pi' || binding.threadId !== scope.nativeSessionId), 'thread_mismatch');
      if (threadId && history) {
        const actual = await driver.history({ threadId });
        guard();
        check(matchesHistory(actual, history, threadId, profile.identity), 'history_mismatch');
      }
      turning = true;
      const result = await driver.turn({ text });
      guard();
      check(result.status === 'completed' && accepted && result.turnId === accepted && result.text, 'dispatch_unavailable');
      return { threadId: binding.threadId, turnId: result.turnId, text: result.text, status: result.status,
        profileIdentity: profile.identity, inputDigest };
    } finally {
      turning = false;
      signal.removeEventListener('abort', stop);
      if (lease) {
        const receipt = await lease.release();
        // Registry resolves void on a confirmed removal and rejects otherwise.
        check(receipt === undefined || receipt?.cleanup === 'confirmed', 'cleanup_pending');
      }
      // Unreserved profiles and owners without a Registry finalizer.
      try { if (!disposed) await profile?.dispose?.(); }
      catch { check(false, 'cleanup_pending'); }
      // Only the original instance's completed release proves a local stop.
      // It says nothing about remote processing, billing or a final reply.
      if (lease && signal.aborted) check(false, 'stopped');
    }
  };
}
