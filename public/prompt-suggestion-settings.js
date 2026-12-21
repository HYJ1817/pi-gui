import { getJSON, sendJSON } from './api.js';

const URL = '/api/prompt-suggestions/settings';
const listeners = new Set();
let snapshot = null, loading = null, era = 0, writes = 0, disabling = false;
const publish = (fromRead = false) => { for (const fn of listeners) { try { fn(snapshot, fromRead); } catch { /* presentation only */ } } };

export function applyPromptSuggestionSettings(value, fromRead = false) {
  if (!value?.ok || typeof value.enabled !== 'boolean' || !/^[0-9a-f-]{36}$/i.test(value.instance ?? '')
    || !Number.isSafeInteger(value.revision) || value.revision < 0) return false;
  if (snapshot?.instance === value.instance && value.revision <= snapshot.revision) return false;
  if (snapshot?.instance !== value.instance) era++;
  snapshot = { enabled: value.enabled, instance: value.instance, revision: value.revision,
    changedAt: Number.isSafeInteger(value.changedAt) ? value.changedAt : null };
  disabling = false;
  publish(fromRead);
  return true;
}

export const promptSuggestionSettings = () => snapshot;
export const promptSuggestionsEnabled = () => !disabling && snapshot?.enabled === true;
export function onPromptSuggestionSettings(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function resetPromptSuggestionSettings() {
  era++;
  snapshot = null;
  disabling = false;
  loading = null;
  publish();
}

export function loadPromptSuggestionSettings(force = false) {
  if (loading) return loading;
  if (snapshot && !force) return Promise.resolve(snapshot);
  const requestEra = era;
  const request = Promise.resolve().then(() => getJSON(URL))
    .then(value => { if (era === requestEra) applyPromptSuggestionSettings(value, true); return snapshot; })
    .catch(() => snapshot)
    .finally(() => { if (loading === request) loading = null; });
  loading = request;
  return request;
}

export async function setPromptSuggestionsEnabled(enabled) {
  if (!snapshot || typeof enabled !== 'boolean') return false;
  const { instance, revision } = snapshot, write = ++writes, requestEra = era;
  if (!enabled) { disabling = true; publish(); }
  try {
    const result = await sendJSON(URL, { method: 'PUT', body: { enabled, instance, revision }, applicationScoped: true });
    if (write !== writes || era !== requestEra || snapshot?.instance !== instance) return false;
    if (result?.ok && result.instance === instance) {
      const accepted = applyPromptSuggestionSettings(result);
      return accepted || snapshot?.revision >= result.revision && snapshot.enabled === enabled;
    }
    return false;
  } catch { return false; }
  finally {
    if (write === writes && era === requestEra && disabling) { disabling = false; publish(); }
    if (write === writes && era === requestEra) void loadPromptSuggestionSettings(true);
  }
}
