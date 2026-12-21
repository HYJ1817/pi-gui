import path from 'node:path';
import { readPersistenceFile, replacePersistenceFile } from './persistence-file.js';
import { json, readJsonObject } from './http-utils.js';

const FILE_NAME = 'tool-approval-settings.json';
const MAX_BYTES = 4096;
const unavailable = () => Object.assign(new Error('approval_settings_unavailable'), { code: 'approval_settings_unavailable' });

function decode(snapshot) {
  if (snapshot.bytes === null) return { enabled: false };
  let stored;
  try { stored = JSON.parse(snapshot.bytes.toString('utf8')); } catch { throw unavailable(); }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)
    || stored.version !== 1 || typeof stored.enabled !== 'boolean'
    || Object.keys(stored).some(key => !['version', 'enabled'].includes(key))) throw unavailable();
  return { enabled: stored.enabled };
}

export function createToolApprovalSettings({ dataDir } = {}) {
  if (typeof dataDir !== 'string' || !dataDir) throw new Error('tool-approval-settings: dataDir required');
  const file = path.join(dataDir, FILE_NAME);
  let revision = 0;

  function snapshot() {
    return readPersistenceFile(file, MAX_BYTES);
  }

  function get() {
    try { return { ok: true, ...decode(snapshot()) }; }
    catch { return { ok: false, code: 'approval_settings_unavailable' }; }
  }

  function requireApproval() {
    const result = get();
    if (!result.ok) throw unavailable();
    return result.enabled;
  }

  function set(enabled) {
    if (typeof enabled !== 'boolean') return { ok: false, code: 'invalid_request' };
    try {
      const previous = snapshot();
      const bytes = Buffer.from(JSON.stringify({ version: 1, enabled }), 'utf8');
      replacePersistenceFile(file, bytes, { previous, maxBytes: MAX_BYTES });
      revision++;
      return { ok: true, enabled };
    } catch {
      return { ok: false, code: 'approval_settings_unavailable' };
    }
  }

  async function handle(req, res) {
    if (req.method === 'GET') {
      const result = get();
      return json(res, result.ok ? 200 : 503, result.ok ? result : {
        ...result, error: '工具审批设置不可用。可以重置为关闭后重试。', resetAvailable: true,
      });
    }
    if (req.method !== 'PUT') return json(res, 405, { ok: false, code: 'method_not_allowed' });
    let body;
    try { body = await readJsonObject(req, 1024, { allowEmpty: false }); }
    catch { return json(res, 400, { ok: false, code: 'invalid_request' }); }
    if (Object.keys(body).length !== 1 || typeof body.enabled !== 'boolean') {
      return json(res, 400, { ok: false, code: 'invalid_request' });
    }
    const result = set(body.enabled);
    return json(res, result.ok ? 200 : 503, result.ok ? result : {
      ...result, error: '工具审批设置未能保存，请重试。',
    });
  }

  return { get, requireApproval, set, handle, revision: () => revision };
}
