import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readPersistenceFile, replacePersistenceFile } from './persistence-file.js';
import { json, readJsonObject } from './http-utils.js';

const MAX_BYTES = 1024;
const FILE = 'prompt-suggestion-settings.json';
export function createPromptSuggestionSettings({ dataDir, publish = () => {}, now = Date.now } = {}) {
  const location = path.join(dataDir, FILE), instance = randomUUID();
  let revision = 0, changedAt = 0;
  const listeners = new Set();
  const snapshot = () => readPersistenceFile(location, MAX_BYTES);
  function get() {
    try {
      const file = snapshot();
      const payload = file.bytes === null ? { version: 1, enabled: false } : JSON.parse(file.bytes.toString('utf8'));
      if (!payload || Object.keys(payload).length !== 2 || payload.version !== 1 || typeof payload.enabled !== 'boolean') throw Error();
      return { ok: true, instance, revision, changedAt, enabled: payload.enabled };
    } catch { return { ok: false, code: 'prompt_settings_unavailable' }; }
  }
  function grant(observedAt) {
    if (observedAt !== undefined && !(observedAt > changedAt)) return null;
    const state = get();
    return state.ok && state.enabled ? instance + ':' + state.revision : null;
  }
  async function handle(req, res) {
    if (req.method === 'GET') {
      const state = get();
      return json(res, state.ok ? 200 : 503, state);
    }
    if (req.method !== 'PUT') return json(res, 405, { ok: false, code: 'method_not_allowed' });
    let body;
    try { body = await readJsonObject(req, MAX_BYTES, { allowEmpty: false }); }
    catch { return json(res, 400, { ok: false, code: 'invalid_request' }); }
    if (Object.keys(body).length !== 3 || typeof body.enabled !== 'boolean'
      || !Number.isSafeInteger(body.revision) || typeof body.instance !== 'string') return json(res, 400, {ok:false,code:'invalid_request'});
    const current = get();
    if (body.instance !== current.instance || body.revision !== current.revision) return json(res, 409, { ok: false, code: 'prompt_settings_stale' });
    try {
      const previous = snapshot();
      replacePersistenceFile(location, Buffer.from(JSON.stringify({ version: 1, enabled: body.enabled })), { previous, maxBytes: MAX_BYTES });
      revision++;
      changedAt = now();
      const updated = { ok: true, instance, revision, changedAt, enabled: body.enabled };
      for (const fn of listeners) { try { fn(); } catch { /* observer only */ } }
      try { publish({ type: 'prompt_suggestion_settings', ...updated }); } catch { /* observer only */ }
      return json(res, 200, updated);
    } catch { return json(res, 503, { ok: false, code: 'prompt_settings_unavailable' }); }
  }
  return { get, grant, handle, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } };
}
