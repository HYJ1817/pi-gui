'use strict';
const probes = [[7, 8], [9, 5], [6, 7]];
const question = ([left, right]) => 'What is ' + left + ' + ' + right + '? Give the equation with its numeric result.';
function correctSum(value, left, right) {
  if (typeof value !== 'string' || !Number.isSafeInteger(left) || !Number.isSafeInteger(right)) return false;
  const text = value.trim().replace(/[ \t]+/g, ' ').replace(/\.$/, '');
  const sum = String(left + right);
  // Accept only complete statements. A repeated question, an unrelated
  // equation, another number, or contradictory prose cannot pass.
  const expression = left + ' ?\\+ ?' + right + ' ?= ?';
  const bold = part => '\\*\\*' + part + '\\*\\*';
  const number = '(?:' + sum + '|' + bold(sum) + ')';
  const result = '(?:RESULT: |The result is |The answer is )?' + number;
  const equation = '(?:The equation is )?(?:' + expression + number + '|' + bold(expression + sum) + ')';
  return new RegExp('^(?:' + result + '|' + equation + ')$').test(text);
}
function recallResult(value, label, color) {
  if (typeof value !== 'string' || ![label, color].every(code => /^[0-9A-F]{8}$/.test(code))) return 'unsupported';
  if (!value.includes(label) || !value.includes(color)) {
    return value.includes(label) ? 'color_missing' : value.includes(color) ? 'label_missing' : 'both_missing';
  }
  const pair = value.trim().replace(/\.$/, '');
  const token = code => '(?:' + code + '|\\*\\*' + code + '\\*\\*|`' + code + '`)';
  const pattern = '(?:Label: *)?' + token(label) + '(?:\\s+|, *)' + '(?:Color code: *)?' + token(color);
  if (new RegExp('^' + pattern + '$').test(pair) ||
    ['**', '`'].some(mark => pair === mark + label + ' ' + color + mark)) return 'verified';
  return 'unexpected_format';
}
const codes = new Set(['accepted', 'not_sent', 'busy', 'closed', 'unavailable', 'protocol_mismatch',
  'version_mismatch', 'login_required', 'native_rejected', 'model_unavailable', 'qualification_required',
  'acceptance_unknown', 'cleanup_pending', 'history_mismatch', 'timeout', 'disconnected', 'storage']);
const diagnosticCode = value => codes.has(value) ? value : 'unknown';
module.exports = { probes, question, correctSum, recallResult, diagnosticCode };
