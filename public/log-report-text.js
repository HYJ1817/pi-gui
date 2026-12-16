/* 用户可读文本中的高熵/凭据形态只做保守替换；不能确定的自由文本宁可省略。
 * 这里的规则与日志事件字段白名单不同：事件字段根本不允许自由文本。 */
export function redactUnsafeTokens(text) {
  return String(text ?? '')
    .replace(/\bhttps?:\/\/[^\s"']+[?#][^\s"']*/gi, '<url>')
    .replace(/\b(?:cookie|set-cookie|authorization|session|oauth|access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|password|passwd)\s*[=:]\s*[^\s,;]+/gi, (m) => m.split(/[=:]/)[0] + '=<redacted>')
    .replace(/\b(?:secret|token|oauth|api[_-]?key|cookie)[-_:=][A-Za-z0-9_-]{6,}/gi, '<redacted>')
    .replace(/\b(?=[A-Za-z0-9_-]{20,}\b)(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]+/g, '<redacted>')
    .replace(/\b[A-Z][A-Z0-9_]{12,}\b/g, '<redacted>')
    .replace(/\b[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+){2,}\b/g, '<redacted>');
}

export function scrubShortText(value, max = 2000) {
  let s = String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  s = s.slice(0, max);
  s = s
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer <redacted>')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '<redacted>')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{8,}\b/g, '<redacted>')
    .replace(/\bnpm_[A-Za-z0-9]{8,}\b/g, '<redacted>')
    .replace(/\b([A-Z0-9_]*(?:API_KEY|TOKEN|SECRET|PASSWORD|PASSWD))\s*=\s*\S+/gi, '$1=<redacted>')
    .replace(/[A-Za-z]:\\[^\s"']+/g, '<path>')
    .replace(/\/(?:home|Users|root)\/[^\s"']+/g, '<path>');
  return redactUnsafeTokens(s);
}

function looksSensitive(text) {
  const s = String(text ?? '');
  return /\bsk-[A-Za-z0-9_-]{8,}|\bBearer\s+|\b(?:api[_-]?key|oauth|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|cookie|authorization|session)\s*[=:]/i.test(s)
    || /\bhttps?:\/\/[^\s"'\`]+[?#]/i.test(s)
    || (/[A-Za-z]:/.test(s) && s.includes(String.fromCharCode(92)))
    || /\/(?:home|Users|root)\//.test(s)
    || /\b[A-Z][A-Z0-9_]{12,}\b/.test(s)
    || /\b[A-Za-z0-9_-]{20,}\b/.test(s)
    || /\b[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+){2,}\b/.test(s);
}

export function safeUserText(value) {
  const text = String(value ?? '').slice(0, 2000);
  if (!text.trim()) return { text: '', omitted: false };
  if (looksSensitive(text)) {
    return { text: '[用户填写内容包含疑似敏感信息，已省略；请重新填写后再发送。]', omitted: true };
  }
  return { text: text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ''), omitted: false };
}

// Match server/logging.js (first scrub) → log-core.cjs (final omission).
// The preview request does not transmit the draft; only the local UI uses this result.
export function prepareReportTextPreview(value) {
  const text = String(value ?? '');
  const safe = safeUserText(scrubShortText(text));
  if (safe.omitted) return { disposition: 'omitted' };
  if (text.trim() && safe.text !== text) return { disposition: 'redacted', text: safe.text };
  return { disposition: 'unchanged' };
}
