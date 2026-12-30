import { hash, describe, manifest, sides, check } from './material.js';

const equal = (a, b) => a === b || Boolean(a && b && a.equals(b));
function difference(name, before, after) {
  const oldFile = describe(before), newFile = describe(after);
  const change = { path: name, before: oldFile, after: newFile,
    kind: !before ? 'added' : !after ? 'deleted' : 'modified' };
  if (oldFile?.binary || newFile?.binary) return change;
  const a = before?.toString('utf8') ?? '', b = after?.toString('utf8') ?? '';
  // Bound the displayed excerpt independently of the byte evidence.
  let start = 0, line = 1;
  while (start < a.length && a[start] === b[start]) {
    if (a[start++] === '\n') line++;
  }
  const offset = start ? a.lastIndexOf('\n', start - 1) + 1 : 0;
  return { ...change, line, removed: a.slice(offset, offset + 1024), added: b.slice(offset, offset + 1024),
    truncated: Math.max(a.length, b.length) - offset > 1024 };
}

// Only equal-length, unambiguous line edits compose within a file. Concurrent
// insertion/deletion, opaque bytes and delete/modify need a human decision.
function overlap(base, a, b) {
  if (equal(a, b)) return { bytes: a };
  if (!base || !a || !b) return { reason: 'structural_conflict' };
  if ([base, a, b].some(x => describe(x).binary)) return { reason: 'binary_conflict' };
  const [original, left, right] = [base, a, b].map(x => x.toString('utf8').split('\n'));
  if (original.length !== left.length || original.length !== right.length) return { reason: 'structural_conflict' };
  const lines = [];
  let count = 0;
  const result = original.map((line, i) => {
    if (line === left[i]) return right[i];
    if (line === right[i] || left[i] === right[i]) return left[i];
    if (++count <= 100) lines.push(i + 1);
    return line;
  });
  if (count > lines.length) return { reason: 'line_conflict', lines, totalLines: count };
  return lines.length ? { reason: 'line_conflict', lines } : { bytes: Buffer.from(result.join('\n')) };
}

export function compareTrees(run, base, trees, observed) {
  const joined = new Map(base), overlaps = [], conflicts = [];
  const implementations = sides.map(side => {
    const changes = [];
    for (const { path } of run.files) {
      const before = base.get(path), after = trees[side].get(path);
      if (!equal(before, after)) changes.push(difference(path, before, after));
    }
    const authorId = run.authors[side];
    if (!observed.has(side)) return { side, assignedAuthorId: authorId, status: 'not_started', resultId: null, changes };
    const resultId = hash([run.id, run.baselineId, side, authorId, run.trees[side], manifest(trees[side])]);
    return { side, authorId, status: 'observed', resultId, changes };
  });
  for (const { path } of run.files) {
    const before = base.get(path), a = trees.left.get(path), b = trees.right.get(path);
    let value;
    if (equal(before, a)) value = b;
    else if (equal(before, b)) value = a;
    else {
      overlaps.push(path);
      const result = overlap(before, a, b);
      if (result.reason) {
        conflicts.push({ path, ...result });
        continue;
      }
      value = result.bytes;
    }
    if (value) joined.set(path, value);
    else joined.delete(path);
  }
  const comparisonId = hash([run.id, run.baselineId, ...implementations.map(item => item.resultId)]);
  const comparison = { id: run.id, baselineId: run.baselineId, comparisonId, implementations, overlaps, conflicts };
  return { comparison, joined, trees };
}

export function trial(current, order) {
  check(Array.isArray(order) && order.length === 2 && sides.every(side => order.includes(side)));
  const { comparison, trees, joined } = current;
  check(!comparison.conflicts.length, 'integration_conflict');
  check(comparison.implementations.every(item => item.resultId && item.changes.length > 0), 'missing_implementation');
  const steps = order.map((side, n) => ({
    resultId: comparison.implementations.find(item => item.side === side).resultId,
    materialId: hash(manifest(n ? joined : trees[side])),
  }));
  return { comparisonId: comparison.comparisonId, order, steps, files: manifest(joined) };
}
