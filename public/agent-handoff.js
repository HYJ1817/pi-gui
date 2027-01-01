import { uiText as t } from './ui-language.js';

export function validHandoff(value, through, agent) {
  if (!value || value.version !== 1 || value.through !== through || !through) return false;
  const { mode, from, included, answers, omitted, withheld, bytes, missing = [], missingAnswers = [], recovered = [] } = value;
  const refs = (list, end) => Array.isArray(list) && list.length <= end &&
    list.every((id, i) => Number.isSafeInteger(id) && id > (list[i - 1] ?? 0) && id <= end);
  if (!refs(missingAnswers, through) || value.verifyRelay !== undefined && value.verifyRelay !== true ||
      !refs(missing, through) || !refs(recovered, from) || recovered.length > included ||
      recovered.length && !['delta', 'resume'].includes(mode)) return false;
  if (![from, included, answers, omitted, withheld, bytes].every(n => Number.isSafeInteger(n) && n >= 0) ||
    included + omitted !== through - from + recovered.length || answers + withheld > included ||
    bytes > 48 * 1024 || !!bytes !== !!included) return false;
  if (mode === 'empty') return from === through;
  if (mode === 'full') return from < through;
  return agent === 'codex' && (mode === 'resume' && from === through ||
    mode === 'delta' && from > 0 && from < through);
}

export function validPreview(value, request) {
  if (!validHandoff(value, request.revision, request.selection.agent)) return false;
  const { proof, text, bytes, mode } = value;
  return typeof text === 'string' && new TextEncoder().encode(text).length === bytes &&
    proof?.version === 1 && proof.policy === request.policy && typeof proof.digest === 'string' &&
    /^[0-9a-f]{64}$/.test(proof.digest) && Object.keys(proof).length === 3 &&
    (request.policy === 'empty' ? mode === 'empty' : request.policy === 'rebuild' ? mode === 'full' : mode !== 'empty');
}

export function handoffLabel({ mode, included }) {
  if (mode === 'empty') return t('仅发送本轮', 'This request only');
  if (mode === 'resume') return t('续接原会话', 'Resume native chat');
  return (mode === 'delta' ? t('增量交接', 'Incremental handoff') : t('上下文交接', 'Context handoff')) +
    t(' ' + included + ' 轮', ' · ' + included + ' exchange' + (included === 1 ? '' : 's'));
}

export function handoffSummary(value, status) {
  const { mode, included, omitted, answers, missing = [], missingAnswers = [], recovered = [] } = value;
  const label = handoffLabel(value);
  if (status && status !== 'completed') return label + t(' · 本轮未完成，交接未生效。',
    ' · This turn did not complete. Context changes were not applied.');
  if (mode === 'empty') return label + t('和当前所选材料。此前消息仍可查看，之后的交接从本轮开始。',
    ' with selected material. Older messages stay visible. Future handoffs start here.');
  const pieces = [label];
  if (mode === 'resume' || mode === 'delta') pieces.push(t('核验后续接原线程，可能包含该线程先前授权的材料。',
    'After verification the original thread may include material previously shared with it.'));
  if (recovered.length) pieces.push(t('补回第 ' + recovered.join('、') + ' 轮', 'Restored turns ' + recovered.join(', ')));
  if (missing.length) pieces.push(t('尚未交接第 ' + missing.join('、') + ' 轮', 'Missing turns ' + missing.join(', ')));
  if (missingAnswers.length) pieces.push(t('尚未交接第 ' + missingAnswers.join('、') + ' 轮的回复',
    'Missing replies for turns ' + missingAnswers.join(', ')));
  if (value.verifyRelay && !status) pieces.push(t('发送前将核对原生历史的实际大小。',
    'The exact native history size will be checked before sending.'));
  if (mode !== 'resume' || recovered.length) {
    if (omitted) pieces.push(t('省略 ' + omitted + ' 轮', 'Omitted exchanges ' + omitted));
    if (included > answers) pieces.push(t('未附 ' + (included - answers) + ' 条回复', 'Answers excluded ' + (included - answers)));
    if (!included) pieces.push(t('没有可交接的已完成消息。', 'No eligible completed exchanges.'));
  }
  return pieces.join(' · ');
}

// The host supplies the exact outbound text. The readable view is optional
// and must never replace the ability to inspect that text verbatim.
function messages(value, el) {
  const rows = [];
  for (const line of value.text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let item;
    try { item = JSON.parse(line); } catch { return []; }
    if (!Number.isSafeInteger(item?.turn) || (item.user === undefined ? !item.assistant : typeof item.user !== 'string') ||
      (item.assistant !== undefined && typeof item.assistant !== 'string')) return [];
    const row = el('div', 'ac-transfer-turn');
    if (item.user) row.append(el('div', 'ac-hint', t('第 ' + item.turn + ' 轮 · 你', 'Turn ' + item.turn + ' · You')),
      el('div', '', item.user));
    else row.append(el('div', 'ac-hint', t('补回第 ' + item.turn + ' 轮', 'Restored turn ' + item.turn)));
    if (item.assistant) row.append(el('div', 'ac-hint', t('回复', 'Reply')), el('div', '', item.assistant));
    rows.push(row);
  }
  return rows.length === value.included ? rows : [];
}

export function handoffDetails({ value, el, button, preview, current }) {
  const { mode, text, proof, bytes, from, through } = value;
  const body = el('details', 'ac-details ac-handoff');
  const title = text ? t('查看交接内容', 'Review handoff') : t('上下文选项', 'Context options');
  body.append(el('summary', '', title));
  if (text) {
    const range = [...(value.recovered ?? []), ...(from < through ?
      [from + 1 === through ? String(through) : from + 1 + '–' + through] : [])].join(', ');
    body.append(el('div', 'ac-hint', t('来源轮次 ' + range, 'Source turns ' + range) + ' · ' + bytes + ' B'));
    const raw = el('pre', 'ac-material', text);
    raw.tabIndex = 0;
    const rows = messages(value, el);
    if (rows.length) {
      const exact = el('details', 'ac-transfer-source');
      exact.append(el('summary', 'ac-hint', t('查看发送原文', 'View exact text')), raw);
      body.append(...rows, exact);
    } else body.append(raw);
  }
  const actions = el('div', 'ac-row');
  const option = (name, label, policy) => {
    const item = button(name, () => { if (current()) void preview(policy); }, 'tiny ghost');
    item.textContent = label;
    actions.append(item);
  };
  if (mode === 'resume' || mode === 'delta') option('rebuild',
    t('改用新线程交接', 'Rebuild in a new thread'), 'rebuild');
  if (mode !== 'empty') option('without-history', t('仅发本轮，重置上下文', 'Send without history and reset context'), 'empty');
  if (proof.policy !== 'auto') option('restore-history', t('恢复自动交接', 'Restore automatic handoff'), 'auto');
  body.append(actions);
  return body;
}
