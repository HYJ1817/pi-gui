/* Explicit Classic edit isolation. This owns cleanup progress, not history.
 * A failed stage remains paused and retryable; a completed stage is never replayed.
 * The caller supplies only backend-resolved native session files. */
export function createClassicEditRecovery({ resolveSession, resolveSessionAsync, ownsSession, captureScope, scopeCurrent,
  pause, resume, resources = [], releaseLeases = [] } = {}) {
  let recovery = null;
  return async function isolate(transaction) {
    if (recovery?.pending) {
      return recovery.requestId === transaction.requestId && recovery.sessionId === transaction.sessionId
        ? recovery.pending : false;
    }
    if (recovery && (recovery.requestId !== transaction.requestId || recovery.sessionId !== transaction.sessionId)) return false;
    if (!recovery) {
      // Reserve the recovery before the asynchronous locator yields, so a
      // duplicate shares this attempt and a different transaction cannot enter.
      recovery = { ...transaction, file: null, scope: captureScope(), paused: false, completed: new Set() };
    }
    const current = recovery;
    const resolve = resolveSessionAsync || resolveSession;
    const scopeValid = () => scopeCurrent(current.scope) && !ownsSession(current.sessionId);
    const valid = async () => {
      if (!scopeValid()) return false;
      const target = await resolve(current.sessionId);
      return scopeValid() && target?.file === current.file;
    };
    current.pending = (async () => {
      if (!current.file) {
        if (!scopeCurrent(current.scope) || ownsSession(current.sessionId)) return false;
        const target = await resolve(current.sessionId);
        if (!scopeCurrent(current.scope) || ownsSession(current.sessionId) || !target?.file) return false;
        current.file = target.file;
      }
      // The caller resumes in a separate microtask from valid(). Recheck the
      // synchronous owner proof immediately before each side effect as well.
      if (!await valid() || !scopeValid()) return false;
      if (!current.paused) {
        const stopped = await pause();
        if (stopped?.ok !== true) return false;
        current.paused = true;
      }
      if (!await valid() || !scopeValid()) return false;
      const results = await Promise.allSettled(resources.map(async (clean, index) => {
        if (current.completed.has(index)) return;
        if (!scopeValid()) throw new Error('classic_edit_recovery_stale');
        await clean();
        current.completed.add(index);
      }));
      if (results.some(result => result.status === 'rejected') || !await valid() || !scopeValid()) return false;
      for (const [index, release] of releaseLeases.entries()) {
        if (!await valid() || !scopeValid()) return false;
        const key = 'lease-' + index;
        if (!current.completed.has(key)) {
          await release();
          current.completed.add(key);
        }
      }
      if (!await valid() || !scopeValid()) return false;
      // Resume only the verified original file after all old channels are closed.
      if (resume({ sessionPath: current.file })?.ok !== true) return false;
      recovery = null;
      return true;
    })();
    try { return await current.pending; }
    finally {
      current.pending = null;
      if (!current.file && !current.paused && recovery === current) recovery = null;
    }
  };
}
