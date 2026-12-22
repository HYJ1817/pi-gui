const PREFIX = '[pi-gui-widget-submission:v1]\n';
const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function parseWidgetSubmission(text) {
  if (typeof text !== 'string' || !text.startsWith(PREFIX) || text.length > 100000) return null;
  try {
    const value = JSON.parse(text.slice(PREFIX.length));
    if (value?.kind !== 'widget_submission' || !id(value.widgetId) || !id(value.artifactId)
      || !Number.isSafeInteger(value.version) || value.version < 1 || typeof value.requestId !== 'string'
      || !/^[A-Za-z0-9_-]{16,80}$/.test(value.requestId) || typeof value.title !== 'string' || value.title.length > 160
      || typeof value.summary !== 'string' || !value.summary.trim() || value.summary.length > 240
      || !Object.hasOwn(value, 'data')) return null;
    return value;
  } catch { return null; }
}
export const encodeWidgetSubmission = value => PREFIX + JSON.stringify(value);
// Keep the summary and a small valid envelope in bounded timeline projections.
// Full native content remains available to the agent and execution-message UI.
export function compactWidgetSubmission(text) {
  const value = parseWidgetSubmission(text);
  if (!value) return null;
  return encodeWidgetSubmission({ kind: value.kind, widgetId: value.widgetId, artifactId: value.artifactId,
    version: value.version, requestId: value.requestId, title: value.title, summary: value.summary,
    ...(new TextEncoder().encode(JSON.stringify(value.data)).length <= 8192 && value.dataOmitted !== true
      ? { data: value.data } : { data: null, dataOmitted: true }) });
}
export const widgetSubmissionText = text => parseWidgetSubmission(text)?.summary ?? text;
