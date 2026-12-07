/* Explicit Classic edit isolation. This owns cleanup progress, not history.
 * A failed stage remains paused and retryable; a completed stage is never replayed.
 * The caller supplies only backend-resolved native session files. */
export function createClassicEditRecovery({ resolveSession, ownsSession, captureScope, scopeCurrent,
  pause, resume, resources = [], releaseLeases = [] } = {}) {
  let recovery = null;
  return async function isolate(transaction) {
    if (recovery?.pending) {
      return recovery.requestId === transaction.requestId && recovery.sessionId === transaction.sessionId
        ? recovery.pending : false;
    }
    if (recovery && (recovery.requestId !== transaction.requestId || recovery.sessionId !== transaction.sessionId)) return false;
    if (!recovery) {
      const target = resolveSession(transaction.sessionId);
      if (!target?.file || ownsSession(transaction.sessionId)) return false;
      recovery = { ...transaction, file: target.file, scope: captureScope(), paused: false, completed: new Set() };
    }
    const current = recovery;
    const valid = () => scopeCurrent(current.scope) && !ownsSession(current.sessionId)
      && resolveSession(current.sessionId)?.file === current.file;
    current.pending = (async () => {
      if (!valid()) return false;
      if (!current.paused) {
        const stopped = await pause();
        if (stopped?.ok !== true) return false;
        current.paused = true;
      }
      if (!valid()) return false;
      const results = await Promise.allSettled(resources.map(async (clean, index) => {
        if (current.completed.has(index)) return;
        await clean();
        current.completed.add(index);
      }));
      if (results.some(result => result.status === 'rejected') || !valid()) return false;
      for (const [index, release] of releaseLeases.entries()) {
        if (!valid()) return false;
        const key = 'lease-' + index;
        if (!current.completed.has(key)) {
          await release();
          current.completed.add(key);
        }
      }
      if (!valid()) return false;
      // Resume only the verified original file after all old channels are closed.
      if (resume({ sessionPath: current.file })?.ok !== true) return false;
      recovery = null;
      return true;
    })();
    try { return await current.pending; }
    finally { current.pending = null; }
  };
}
