// Synchronous backend proof; existing scheduler/revert admission remain IO owners.
export function createSubagentCoordinationProof({ scheduler, admission, classic,
  registry, restrictedStarting, managers, blocked } = {}) {
  return () => {
    try {
      if (blocked() !== false) return false;
      // Existing writers drain before the first group. Once coordinated, the
      // external admission gate excludes new ones, not cooperating tool writers.
      if (!scheduler.coordinating() && admission.busy()) return false;
      for (const manager of managers()) {
        const state = manager.snapshot();
        if (state.activeCount !== 0 || state.cleanupPending !== false
          || !Array.isArray(state.processes) || state.processes.some(p => p.cleanupConfirmed !== true)) return false;
      }
      const primary = classic();
      if (!primary || typeof primary.running !== 'boolean' || primary.stopping !== false) return false;
      if (primary.running && primary.guard?.coordinationReady?.() !== true) return false;
      const current = registry(), snapshot = current.snapshot();
      if (snapshot.ok !== true || !Array.isArray(snapshot.items)) return false;
      for (const item of snapshot.items) {
        if (!item.owner) continue;
        if (item.error || item.stop?.pending || !['starting','ready'].includes(item.lifecycle)) return false;
        // Only a backend-known leaf launch can be temporarily unready. It cannot
        // receive its first prompt until Registry/model/tool verification ends.
        if (item.lifecycle === 'starting' && restrictedStarting(item.owner.conversationId) === true) continue;
        const adapter = current.getAdapter(item.owner);
        if (adapter?.toolGuard?.coordinationReady?.() !== true) return false;
      }
      return true;
    } catch { return false; }
  };
}
