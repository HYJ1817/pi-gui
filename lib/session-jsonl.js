/** Frame one bounded JSONL window. A tail window's first row is not evidence
 * of a complete entry. A malformed LF-terminated row is corruption, whereas
 * a malformed unterminated final row may be an append still in progress.
 * Valid final JSON without LF remains compatible with existing Pi histories.
 * Values parallel lines so consumers need not parse the same window twice. */
export function frameSessionJsonl(text, { offset = 0 } = {}) {
  const invalid = () => ({ ok: false, lines: [], values: [], incompleteTail: false });
  if (typeof text !== 'string' || !Number.isSafeInteger(offset) || offset < 0) return invalid();
  const lines = text.split('\n'), values = [];
  const finalTerminated = text.endsWith('\n');
  if (offset > 0) lines[0] = '';
  let incompleteTail = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) { values.push(null); continue; }
    try { values.push(JSON.parse(line)); }
    catch {
      if (index !== lines.length - 1 || finalTerminated) return invalid();
      lines.pop(); incompleteTail = true;
    }
  }
  return { ok: true, lines, values, incompleteTail };
}
