import { check, digest } from './journal.js';
import { selectionFor, validExecution } from './catalog.js';

const hash = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const bindingKey = ({ identity, threadId }) => digest([identity, threadId]);

// A legacy row has exactly one Codex binding. Its first successful change
// materializes the original attribution before the row's model changes.
function legacy(model, index) {
  return { ...selectionFor('codex', model), context: index ? 'resume' : 'fresh' };
}

export function executionAt(row, index) {
  return row.turns[index].execution ?? legacy(row.model, index);
}

export function checkSegments(row, threads) {
  const mark = key => {
    check(hash(key) && !threads.has(key), 'storage');
    threads.add(key);
  };
  check(row.retired === undefined || Array.isArray(row.retired) && row.retired.length <= 2048, 'storage');
  for (const key of row.retired ?? []) mark(key);
  if (row.reserved !== undefined) {
    check(row.pending, 'storage');
    mark(row.reserved);
  }
  if (row.threadId) mark(bindingKey(row));
  let previous;
  for (const [index, turn] of row.turns.entries()) {
    const execution = executionAt(row, index);
    check(validExecution(execution) && (execution.context === 'fresh' ||
      previous?.agent === execution.agent && previous.model === execution.model), 'storage');
    previous = execution;
  }
  check(!previous || previous.model === row.model, 'storage');
}

export function segmentFor(row, selection) {
  const resume = row.threadId && selection.agent === 'codex' && row.model === selection.model;
  // A rejected first command can leave a verified, empty native thread.
  // Reopening it still starts the first recorded segment of this chat.
  const execution = { ...selection, context: resume && row.turns.length ? 'resume' : 'fresh' };
  if (!resume) return { execution, native: { id: row.id, model: selection.model, turns: [], revision: 0 } };
  const start = Math.max(0, row.turns.findLastIndex(turn => turn.execution?.context === 'fresh'));
  return { execution, native: { ...row, turns: row.turns.slice(start), revision: row.revision - start } };
}

// Reserve before sending. A failed change leaves the previous segment intact.
// Keep only hashes of retired native bindings, never submit them for resume.
export function reserveBinding(row, data, binding) {
  const key = bindingKey(binding);
  check(!data.chats.some(other => other.threadId && bindingKey(other) === key ||
    other.reserved === key || other.retired?.includes(key)), 'conflict');
  if (!row.threadId) Object.assign(row, binding);
  else row.reserved = key;
}

export function finishBinding(row, binding, execution, succeeded) {
  if (row.reserved !== undefined) {
    check(row.reserved === bindingKey(binding), 'storage');
    (row.retired ??= []).push(succeeded ? bindingKey(row) : row.reserved);
    delete row.reserved;
  }
  if (!succeeded) return;
  if (row.model !== execution.model) {
    row.turns.forEach((turn, index) => { turn.execution ??= legacy(row.model, index); });
  }
  Object.assign(row, binding, { model: execution.model });
}
