import { createStoreDisk } from './store-fs.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const STATES = new Set(['accepted','preparing','starting','running','stopping','completed','failed','cancelled','cleanup_pending']);
const KEYS = ['version','attemptId','taskId','conversationId','nativeSessionId','messageDigest','state','cleanup','revision'];
const fail = code => { throw Object.assign(Error('Child conversation journal unavailable.'), { code }); };
function validate(row, id) {
  if (!row || Object.keys(row).length !== KEYS.length || Object.keys(row).some(key => !KEYS.includes(key))
    || row.version !== 1 || row.attemptId !== id || !UUID.test(id) || !UUID.test(row.taskId) || !UUID.test(row.conversationId)
    || typeof row.nativeSessionId !== 'string' || !row.nativeSessionId || row.nativeSessionId.length > 200
    || !/^[a-f0-9]{64}$/.test(row.messageDigest) || !STATES.has(row.state)
    || !['not_started','pending','confirmed','unknown'].includes(row.cleanup)
    || !Number.isSafeInteger(row.revision) || row.revision < 1) fail('subagent_storage_corrupt');
  return row;
}

// A new explicit user turn has its own durable identity. The original task,
// result and delivery ledger are never rewritten to make that turn runnable.
// Only a digest is journaled here; message text belongs to Pi's native history.
export function createSubagentConversationStore(options) {
  const disk = createStoreDisk({ ...options, directoryName: 'subagent-conversations', maxBytes: 8192 });
  function read(id) {
    if (!UUID.test(id)) fail('invalid_request');
    const snapshot = disk.read(id);
    if (!snapshot) return null;
    try { return structuredClone(validate(JSON.parse(snapshot.bytes.toString('utf8')), id)); }
    catch (error) { if (error?.code) throw error; fail('subagent_storage_corrupt'); }
  }
  function save(row, expected = null) {
    validate(row, row.attemptId);
    return disk.withLock(row.attemptId, verify => {
      const snapshot = disk.read(row.attemptId);
      const previous = snapshot ? validate(JSON.parse(snapshot.bytes.toString('utf8')), row.attemptId) : null;
      if (expected === null ? previous !== null : previous?.revision !== expected) fail('subagent_conflict');
      if (previous && ['attemptId','taskId','conversationId','nativeSessionId','messageDigest'].some(key => previous[key] !== row[key])) fail('subagent_conflict');
      if (row.revision !== (previous?.revision || 0) + 1) fail('subagent_conflict');
      disk.write(row.attemptId, Buffer.from(JSON.stringify(row) + '\n'), snapshot, verify);
      return structuredClone(row);
    }, true);
  }
  return Object.freeze({ read, save, list: () => disk.ids().map(read) });
}
