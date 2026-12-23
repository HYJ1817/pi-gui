import { parseWidgetSubmission, encodeWidgetSubmission, compactWidgetSubmission, widgetSubmissionText } from './html-widget-send-model.js';
export { parseWidgetSubmission, encodeWidgetSubmission, compactWidgetSubmission, widgetSubmissionText };
export function widgetSubmissionBody(text, doc = globalThis.document) {
  const value = parseWidgetSubmission(text);
  if (!value) return null;
  const node = doc.createElement('div'); node.className = 'html-widget-submission';
  const summary = doc.createElement('div'); summary.textContent = value.summary;
  if (value.dataOmitted === true) { node.append(summary); return node; }
  const detail = doc.createElement('details'), label = doc.createElement('summary');
  label.textContent = value.title + ' · 查看提交数据';
  const data = doc.createElement('pre'); data.textContent = JSON.stringify(value.data, null, 2);
  detail.append(label, data); node.append(summary, detail); return node;
}
