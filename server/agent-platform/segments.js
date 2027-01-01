import { check, digest } from './journal.js';
import { piModel, selectionFor, validExecution } from './catalog.js';
import { validHandoff } from './handoff.js';

const hash = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const bindingKey = ({ identity, threadId }) => digest([identity, threadId]);
const failedFresh = turn => turn?.handoff && turn.execution?.context === 'fresh' && turn.status !== 'completed';
export const agentOf = row => row.agent ?? (piModel(row.model) ? 'pi' : 'codex');
const resumable = execution => execution.agent === 'codex' || execution.permission === 'full';
const route = execution => JSON.stringify([execution.agent ?? 'codex', execution.model, execution.permission ?? 'isolated']);
const lastRoute = row => row.turns.length ? executionAt(row, row.turns.length - 1) :
  { agent: agentOf(row), model: row.model, permission: row.permission ?? 'isolated' };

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
  const tips = new Map();
  let boundary = 0;
  for (const [index, turn] of row.turns.entries()) {
    const execution = executionAt(row, index);
    check(validExecution(execution), 'storage');
    const handoff = turn.handoff;
    if (handoff !== undefined) {
      check(validHandoff(handoff, index, execution), 'storage');
      if (handoff.mode === 'empty' && turn.status === 'completed') { tips.clear(); boundary = index; }
      if (handoff.mode === 'full') check(handoff.from === boundary, 'storage');
    }
    if (execution.context === 'resume') {
      const parent = handoff?.mode === 'delta' ? handoff.from : index;
      check(parent > boundary && tips.get(route(execution)) === parent &&
        resumable(executionAt(row, parent - 1)), 'storage');
    }
    if (resumable(execution) && !failedFresh(turn)) tips.set(route(execution), index + 1);
  }
  check(!row.turns.length || (executionAt(row, row.turns.length - 1).model === row.model &&
    executionAt(row, row.turns.length - 1).agent === agentOf(row)), 'storage');
  check(row.suspended === undefined || Array.isArray(row.suspended) && row.suspended.length <= row.turns.length, 'storage');
  const models = new Set(!resumable(lastRoute(row)) || failedFresh(row.turns.at(-1)) ? [] : [route(lastRoute(row))]);
  for (const saved of row.suspended ?? []) {
    check(saved && !models.has(route(saved)) && tips.get(route(saved)) === saved.at &&
      Number.isSafeInteger(saved.at) && saved.at > boundary && saved.at < row.turns.length &&
      resumable(executionAt(row, saved.at - 1)) && route(executionAt(row, saved.at - 1)) === route(saved) &&
      row.turns[saved.at - 1].status === 'completed' &&
      typeof saved.threadId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(saved.threadId) && hash(saved.identity) &&
      ['dedicated', 'native', 'simulation'].includes(saved.driverScope), 'storage');
    models.add(route(saved));
    mark(bindingKey(saved));
  }
}

// Native history follows a single binding. Delta handoffs jump back over
// turns run elsewhere, even after repeated A → B → A → B → A switches.
function transcript(row, at) {
  const turns = [];
  while (at > 0) {
    const turn = row.turns[at - 1];
    turns.push(turn);
    if (executionAt(row, at - 1).context === 'fresh') break;
    at = turn.handoff?.mode === 'delta' ? turn.handoff.from : at - 1;
  }
  return turns.reverse();
}

export function segmentFor(row, selection, policy) {
  const current = row.threadId && route(lastRoute(row)) === route(selection);
  const auto = policy === 'auto';
  const same = current && (!auto || row.turns.at(-1)?.status === 'completed');
  const binding = resumable(selection) && (!policy || auto) &&
    (same ? row : auto && row.suspended?.find(entry => route(entry) === route(selection)));
  const at = binding ? (binding === row ? row.revision : binding.at) : 0;
  // A rejected first command can leave a verified, empty native thread.
  const execution = { ...selection, context: at ? 'resume' : 'fresh' };
  if (!binding) return { execution, at, native: { id: row.id, agent: selection.agent, model: selection.model, turns: [], revision: 0 } };
  const { threadId, identity, driverScope } = binding;
  const turns = transcript(row, at);
  return { execution, at, native: { id: row.id, agent: selection.agent, model: selection.model, threadId, identity, driverScope,
    turns, revision: turns.length } };
}

// Reserve before sending. A new native binding must never alias another
// chat's active, suspended, rejected or retired instance.
export function reserveBinding(row, data, binding) {
  const key = bindingKey(binding);
  check(!data.chats.some(other => other.threadId && bindingKey(other) === key ||
    other.reserved === key || other.retired?.includes(key) ||
    other.suspended?.some(saved => bindingKey(saved) === key)), 'conflict');
  if (!row.threadId) Object.assign(row, binding);
  else row.reserved = key;
}

export function finishBinding(row, binding, execution, succeeded, handoff, status) {
  const retire = key => (row.retired ??= []).push(key);
  if (row.reserved !== undefined) {
    check(row.reserved === bindingKey(binding), 'storage');
    if (!succeeded) retire(row.reserved);
    delete row.reserved;
  }
  if (!succeeded) return;
  // A failed/interrupted turn is part of the native log, but its attempted
  // reset did not establish a new context for future turns.
  const reset = handoff?.mode === 'empty' && status === 'completed';
  const keepPrevious = handoff && status !== 'completed' && execution.context === 'fresh';
  if (handoff) {
    row.suspended = (row.suspended ?? []).filter(saved => {
      if ((!resumable(execution) || route(saved) !== route(execution) || keepPrevious) && !reset) return true;
      if (bindingKey(saved) !== bindingKey(binding)) retire(bindingKey(saved));
      return false;
    });
  }
  if (row.threadId && bindingKey(row) !== bindingKey(binding)) {
    const { model, threadId, identity, driverScope, revision } = row;
    const previous = row.turns.at(-1);
    const prior = lastRoute(row);
    if (handoff && !reset && (route(prior) !== route(execution) || keepPrevious) &&
        previous?.status === 'completed' && resumable(prior)) {
      row.suspended.push({ model, threadId, identity, driverScope, at: revision,
        ...(prior.permission === 'full' && { agent: prior.agent, permission: 'full' }) });
    } else retire(bindingKey(row));
  }
  if (row.model !== execution.model || agentOf(row) !== execution.agent) {
    row.turns.forEach((turn, index) => { turn.execution ??= legacy(row.model, index); });
  }
  Object.assign(row, binding, { agent: execution.agent, model: execution.model, permission: execution.permission });
}
