// Shared wire limits. No model-owned object is merged into a host object.
export const WIDGET_JSON_BYTES = 64 * 1024;
export const widgetRequestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export const widgetRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function widgetJson(value, limit = 64 * 1024) {
  let nodes = 0;
  function visit(item, depth) {
    if (++nodes > 65536 || depth > 32) throw new Error('widget_invalid_json');
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object' || !item) throw new Error('widget_invalid_json');
    if (Array.isArray(item)) { for (const entry of item) visit(entry, depth + 1); return; }
    const proto = Object.getPrototypeOf(item);
    if (proto !== Object.prototype && proto !== null) throw new Error('widget_invalid_json');
    for (const key of Object.keys(item)) visit(item[key], depth + 1);
  }
  visit(value, 0);
  const text = JSON.stringify(value);
  if (new TextEncoder().encode(text).length > limit) throw new Error('widget_payload_too_large');
  return JSON.parse(text);
}

export function validWidgetState(value) {
  if (!widgetRecord(value) || !widgetRecord(value.state) || !Number.isSafeInteger(value.revision) || value.revision < 0) return false;
  try { widgetJson(value.state); return true; } catch { return false; }
}

export function validWidgetErrors(value) {
  if (!Array.isArray(value) || !value.length || value.length > 20 || !value.every(item => widgetRecord(item)
    && Object.keys(item).every(key => ['kind', 'message', 'stack'].includes(key))
    && ['error', 'rejection', 'resource', 'initialization'].includes(item.kind)
    && typeof item.message === 'string' && item.message.length > 0 && item.message.length <= 1000
    && (item.stack === undefined || typeof item.stack === 'string' && item.stack.length <= 3000))) return false;
  try { widgetJson(value); return true; } catch { return false; }
}

const actions = Object.freeze({
  'state-set': ['requestId', 'value'], 'state-update': ['requestId', 'patch'],
  submit: ['requestId', 'summary', 'data'], telemetry: ['errors'],
  'run-result': ['requestId', 'result'], scroll: ['requestId', 'scroll'],
});
export function validWidgetMessage(value) {
  if (!widgetRecord(value) || !Object.hasOwn(actions, value.action)) return false;
  const fields = ['schemaVersion', 'type', 'id', 'nonce', 'action', ...actions[value.action]];
  if (value.schemaVersion !== 1 || value.type !== 'widget' || Object.keys(value).length !== fields.length
    || fields.some(key => !Object.hasOwn(value, key))) return false;
  if (value.action === 'telemetry') return validWidgetErrors(value.errors);
  if (!widgetRequestId(value.requestId)) return false;
  if (value.action === 'scroll') return widgetRecord(value.scroll)
    && Object.keys(value.scroll).length === 2 && ['left', 'top'].every(key => Number.isFinite(value.scroll[key])
      && value.scroll[key] >= 0 && value.scroll[key] <= 10000000);
  if (value.action === 'submit' && (typeof value.summary !== 'string' || !value.summary.trim()
    || value.summary.length > 240 || /[\x00-\x1f\x7f]/.test(value.summary))) return false;
  const data = value.action === 'submit' ? value.data : value.action === 'run-result' ? value.result
    : value.action === 'state-set' ? value.value : value.patch;
  if (['state-set', 'state-update'].includes(value.action) && !widgetRecord(data)) return false;
  try { widgetJson(data); return true; } catch { return false; }
}
