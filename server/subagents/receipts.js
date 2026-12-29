/* Read-only GUI projection. A tool reply, an extension ACK and a successful
 * child run are all insufficient to prove recording in the parent session. */
import { createHash } from 'node:crypto';
import { deliverySummary } from './result.js';

export function deliveryIndex(root) {
  const rows = new Map();
  for (const row of root.deliveries || []) {
    // Do not pick an arbitrary receipt if a task has ambiguous evidence.
    rows.set(row.taskId, rows.has(row.taskId) ? null : row);
  }
  return rows;
}

export function projectDelivery(task, row) {
  if (!row || row.version !== 1 || row.taskId !== task.taskId
    || !Number.isSafeInteger(row.revision) || row.revision < 1
    || !['completed', 'failed', 'cancelled', 'interrupted'].includes(task.state)
    || !['pending', 'inflight', 'delivery_unknown', 'recorded', 'disposed'].includes(row.state)
    || createHash('sha256').update(deliverySummary(task), 'utf8').digest('hex') !== row.contentDigest) return null;
  const state = row.state === 'inflight' ? 'pending' : row.state === 'delivery_unknown' ? 'unknown' : row.state;
  return { state, revision: row.revision };
}
