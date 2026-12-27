import { createHmac, randomUUID } from 'node:crypto';

// Snapshot only the work this adapter would interrupt. No history reads,
// lifecycle calls, permission changes or global busy flags belong here.
export function createRestartImpactReader() {
  const key = randomUUID(), identities = new WeakMap();
  function identity(value) {
    if (typeof value === 'string' && value) return 'id:' + value;
    if (!value || !['object', 'function'].includes(typeof value)) throw Error('unknown_work');
    if (!identities.has(value)) identities.set(value, randomUUID());
    return identities.get(value);
  }
  const ids = list => list.map(identity).sort();
  return function read(live, owner) {
    const { adapter, compactRequest } = live;
    const unknown = [];
    const turn = live.agentActive || live.pendingTurns.size > 0 || live.queuedInputs > 0;
    if (live.queuedInputs === null) unknown.push('queue');
    const approvals = ids([...live.approvals.values()].filter(item =>
      !Number.isSafeInteger(item.approvalDeadline) || item.approvalDeadline > Date.now()));
    if (!adapter || live.lifecycle !== 'ready') unknown.push(live.lifecycle);
    if (live.activity === 'stopping' || live.stopAttempt) unknown.push('stop');
    if (compactRequest?.unconfirmed) unknown.push('compaction');
    if (live.editing || live.editTurn || live.editUnresolved) unknown.push('edit');
    let processes = [], writes = [], tasks = [], deliveries = [];
    if (adapter?.managed) {
      try {
        const result = adapter.managed.manager.restartImpact();
        processes = ids(result.runs);
        if (result.unknown !== false) unknown.push('process_cleanup');
      } catch { unknown.push('processes'); }
    }
    try {
      if (adapter?.restartWrites) {
        const outstanding = adapter.restartWrites();
        writes = ids(outstanding);
        if (outstanding.some(write => write.uncertain === true)) unknown.push('write_receipt');
      }
    } catch { unknown.push('writes'); }
    try {
      if (adapter?.restartChildren) {
        const result = adapter.restartChildren();
        tasks = ids(result.tasks);
        deliveries = ids(result.deliveries);
        if (result.unknown !== false) unknown.push('child_cleanup');
      }
    } catch { unknown.push('children'); }
    // The renderer receives neither work identities nor native parameters.
    // Progress, output and order are deliberately absent from this comparison.
    const version = createHmac('sha256', key).update(JSON.stringify([
      owner, live.executionBranchEpoch, live.bridgeRun, live.retirementRevision,
      turn ? live.turnRevision : null, compactRequest?.id, live.stopAttempt && identity(live.stopAttempt),
      approvals, processes, writes, tasks, deliveries, unknown,
    ])).digest('hex');
    return { ok: true, version, impact: { turn, compaction: Boolean(compactRequest), approvals: approvals.length,
      processes: processes.length, writes: writes.length > 0, children: tasks.length, deliveries: deliveries.length,
      unknown: unknown.length > 0 } };
  };
}
