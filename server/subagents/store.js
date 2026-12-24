import { createHash, randomUUID } from 'node:crypto';
import { validateParentAnchor } from './protocol.js';
import { createStoreDisk } from './store-fs.js';
import { clone, decodeRoot, fail, normalizeIntent, reviseDraft, sameRequestPayload, validUuid, validateRoot } from './store-records.js';

export const SUBAGENT_STORE_LIMITS = Object.freeze({ inputBytes: 64 * 1024, rootBytes: 64 * 1024 * 1024 });
const validRevision = value => Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
const encode = value => Buffer.from(JSON.stringify(value) + '\n', 'utf8');
const modelFields = ['requestedModel', 'actualModel'];
const marker = (root, task, field) => createHash('sha256').update(JSON.stringify([
  root.rootJobId, task.taskId, task.requestDigest, task.createdAt, field, task[field].provider, task[field].modelId,
])).digest('hex');

/** Private task/root/outbox ledger, not a Registry or an execution queue.
 * Mutators are synchronous, pure in-memory edits. Only a returned commit may
 * authorize the service's next external effect; a write failure needs reload. */
export function createSubagentStore(options = {}) {
  const disk = createStoreDisk({ ...options, maxBytes: SUBAGENT_STORE_LIMITS.rootBytes });
  // Older v1 readers reject the entire ledger if a model has level "max".
  // Keep these immutable selections separately, under the same root lock.
  // A marker alone cannot create a task or supply a missing actual model.
  const levels = createStoreDisk({ ...options, directoryName: 'subagent-thinking', maxBytes: SUBAGENT_STORE_LIMITS.rootBytes });
  function restoreModels(root) {
    if (!root.tasks.some(task => modelFields.some(key => task[key] && task[key].thinkingLevel === undefined))) return root;
    const snapshot = levels.read(root.rootJobId);
    if (!snapshot) return root;
    let data;
    try { data = JSON.parse(snapshot.bytes.toString('utf8')); } catch { fail('subagent_storage_corrupt'); }
    if (data?.version !== 1 || !Array.isArray(data.max) || data.max.some(key => typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key))) {
      fail('subagent_storage_corrupt');
    }
    const keys = new Set(data.max);
    for (const task of root.tasks) for (const field of modelFields) {
      const model = task[field];
      if (model && model.thinkingLevel === undefined && keys.has(marker(root, task, field))) model.thinkingLevel = 'max';
    }
    return root;
  }
  function writeRoot(next, snapshot, verify) {
    const id = next.rootJobId, max = [];
    const durable = { ...next, tasks: next.tasks.map(task => {
      const stored = { ...task };
      for (const field of modelFields) {
        if (task[field]?.thinkingLevel !== 'max') continue;
        max.push(marker(next, task, field));
        const { provider, modelId } = task[field];
        stored[field] = { provider, modelId };
      }
      return stored;
    }) };
    // Write markers first. A failed root commit leaves only inert markers for
    // absent tasks/models and never removes a previously committed selection.
    if (max.length) {
      const bytes = encode({ version: 1, max });
      const previous = levels.read(id);
      if (!previous?.bytes.equals(bytes)) levels.withLock(id, verifyLevels => {
        levels.write(id, bytes, previous, () => { verify(); verifyLevels(); });
      }, true);
    }
    disk.write(id, encode(durable), snapshot, verify);
  }
  function idFor(id) {
    if (!validUuid(id)) fail('subagent_invalid_root');
    return id.toLowerCase();
  }
  function readRoot(rootJobId) {
    try {
      const id = idFor(rootJobId);
      const root = decodeRoot(disk.read(id), id);
      return root ? restoreModels(root) : null;
    } catch (error) {
      if (typeof error?.code === 'string' && error.code.startsWith('subagent_')) throw error;
      fail('subagent_storage_unavailable');
    }
  }
  function listRoots() {
    try { return disk.ids().map(id => {
      const root = decodeRoot(disk.read(id), id);
      return root ? restoreModels(root) : null;
    }); }
    catch (error) {
      if (typeof error?.code === 'string' && error.code.startsWith('subagent_')) throw error;
      fail('subagent_storage_unavailable');
    }
  }
  function createRoot({ rootJobId = randomUUID(), parentAnchor } = {}) {
    const id = idFor(rootJobId), anchor = validateParentAnchor(parentAnchor);
    return disk.withLock(id, verify => {
      if (decodeRoot(disk.read(id), id)) fail('subagent_root_exists');
      const root = { version: 1, rootJobId: id, parentAnchor: anchor, revision: 1, closed: false, tasks: [], deliveries: [] };
      disk.write(id, encode(root), null, verify);
      return clone(root);
    }, true);
  }
  function transact(rootJobId, expectedRevision, mutate) {
    const id = idFor(rootJobId);
    if (!validRevision(expectedRevision) || typeof mutate !== 'function' || mutate.constructor?.name === 'AsyncFunction') fail('subagent_invalid_transaction');
    return disk.withLock(id, verify => {
      const snapshot = disk.read(id), decoded = decodeRoot(snapshot, id), current = decoded && restoreModels(decoded);
      if (!current) fail('subagent_root_missing');
      if (current.revision !== expectedRevision) fail('subagent_conflict');
      const draft = clone(current);
      let returned;
      try { returned = mutate(draft); }
      catch (error) {
        if (typeof error?.code === 'string' && error.code.startsWith('subagent_')) throw error;
        fail('subagent_invalid_transaction');
      }
      if (returned && typeof returned.then === 'function') fail('subagent_invalid_transaction');
      const next = reviseDraft(current, draft);
      if (next === current) return clone(current);
      writeRoot(next, snapshot, verify);
      return clone(next);
    });
  }
  function acceptIntents(rootJobId, expectedRevision, intents) {
    const id = idFor(rootJobId);
    if (!validRevision(expectedRevision) || !Array.isArray(intents) || !intents.length) fail('subagent_invalid_intents');
    // The wire validator owns the 64 KiB JSON budget. Here count task material,
    // not backend-only anchors/hashes/policy expansion as an implicit item cap.
    let inputBytes = 0;
    for (const intent of intents) {
      for (const field of ['name', 'task']) {
        if (typeof intent?.[field] !== 'string') fail('subagent_invalid_intent');
        inputBytes += Buffer.byteLength(intent[field], 'utf8');
      }
      if (inputBytes > SUBAGENT_STORE_LIMITS.inputBytes) fail('subagent_input_too_large');
    }
    return disk.withLock(id, verify => {
      const snapshot = disk.read(id), decoded = decodeRoot(snapshot, id), current = decoded && restoreModels(decoded);
      if (!current) fail('subagent_root_missing');
      if (current.revision !== expectedRevision) fail('subagent_conflict');
      if (current.closed) fail('subagent_root_closed');
      const existing = new Map(current.tasks.map(task => [task.requestKey, task])), batch = new Map();
      // Construct/validate every item and every replay conflict before writing
      // any intent. Mutable execution fields are deliberately not replay input.
      for (const intent of intents) {
        const task = normalizeIntent(intent, current);
        const previous = existing.get(task.requestKey) || batch.get(task.requestKey);
        if (previous) {
          if (task.requestDigest !== previous.requestDigest || !sameRequestPayload(task, previous)
            || intent.taskId !== undefined && task.taskId !== previous.taskId) fail('subagent_idempotency_conflict');
          batch.set(task.requestKey, previous);
        } else batch.set(task.requestKey, task);
      }
      const additions = [...batch.values()].filter(task => !existing.has(task.requestKey));
      const tasks = intents.map(intent => clone(batch.get(intent.requestKey)));
      if (!additions.length) return { root: clone(current), tasks, replayed: true };
      const next = clone(current);
      next.tasks.push(...additions); next.revision = current.revision + 1;
      validateRoot(next, id);
      writeRoot(next, snapshot, verify);
      return { root: clone(next), tasks, replayed: false };
    });
  }
  function closeRoot(rootJobId, expectedRevision) {
    return transact(rootJobId, expectedRevision, draft => {
      draft.closed = true;
      for (const item of draft.deliveries) if (['pending', 'inflight', 'delivery_unknown'].includes(item.state)) item.state = 'disposed';
    });
  }
  return Object.freeze({ readRoot, listRoots, createRoot, transact, acceptIntents, closeRoot });
}
