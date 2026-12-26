import { uiText } from './ui-language.js';

// Durable receipts are untrusted business data. Render with textContent and
// materialize JSON only while the user explicitly opens its details.
export function createHtmlWidgetSubmissions(doc) {
  const node = doc.createElement('div'); node.className = 'html-widget-submissions'; node.hidden = true;
  const notice = doc.createElement('p'); notice.setAttribute('role', 'status'); notice.hidden = true;
  const list = doc.createElement('div'); node.append(notice, list);
  const rows = new Map();
  function update(items) {
    notice.textContent = uiText('上次提交的接收状态待确认，数据已保留。',
      'Delivery is unconfirmed. Your submission data has been kept.');
    const retained = new Set();
    for (const item of items) {
      retained.add(item.requestId);
      let row = rows.get(item.requestId);
      if (!row) {
        const details = doc.createElement('details'), summary = doc.createElement('summary');
        const title = doc.createElement('span'), status = doc.createElement('span');
        status.className = 'html-widget-submission-status'; summary.append(title, status); details.append(summary);
        row = { details, title, status, item, pre: null };
        details.ontoggle = () => {
          row.pre?.remove(); row.pre = null;
          if (!details.open) return;
          row.pre = doc.createElement('pre'); row.pre.textContent = JSON.stringify(row.item.data, null, 2); details.append(row.pre);
        };
        rows.set(item.requestId, row); list.append(details);
      }
      row.item = item; row.title.textContent = item.summary;
      row.status.textContent = item.status === 'unknown' ? uiText('待确认', 'Pending confirmation')
        : item.status === 'queued' ? uiText('排队中', 'Queued') : uiText('等待会话确认', 'Awaiting session confirmation');
      row.details.title = uiText('展开查看已保留的提交数据', 'Show saved submission data');
    }
    for (const [id, row] of rows) if (!retained.has(id)) { row.details.ontoggle = null; row.details.remove(); rows.delete(id); }
    notice.hidden = !items.some(item => item.status === 'unknown'); node.hidden = !items.length;
  }
  return { node, update, dispose() { for (const row of rows.values()) row.details.ontoggle = null; rows.clear(); node.remove(); } };
}
