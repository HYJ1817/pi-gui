/* Native Pi 1.7 JSONL: message entries wrap assistant/toolResult under message.
 * Sources: session-manager.appendMessage; pi-agent-core.createToolResultMessage.
 * This module only checks evidence; it never loads Pi or executes a workload. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { readLocal, assertLocalPath } = require('./native-subagent-live-privacy.cjs');
const fail = code => { throw Object.assign(Error(code), { safeCode: code }); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hashJson = value => sha(JSON.stringify(value));
function nativeEntries(world, file) {
  const text = readLocal(world, file).toString('utf8');
  let entries;
  try { entries = text.trim().split('\n').map(line => JSON.parse(line)); } catch { fail('native_history_invalid'); }
  if (entries[0]?.type !== 'session' || !entries[0].id || typeof entries[0].cwd !== 'string') fail('native_history_invalid');
  assertLocalPath(world, entries[0].cwd);
  return { entries, text, cwd: entries[0].cwd };
}
function findFixtureSession(world, sessionsDir, sessionId) {
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(sessionId || '')) fail('child_session_identity_changed');
  if (!fs.existsSync(sessionsDir)) return null;
  const root = assertLocalPath(world, sessionsDir);
  const matches = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = assertLocalPath(world, path.join(root, entry.name));
    for (const name of fs.readdirSync(directory)) {
      if (name.endsWith('_' + sessionId + '.jsonl')) matches.push(path.join(directory, name));
    }
  }
  if (matches.length > 1) fail('child_session_identity_changed');
  return matches[0] || null;
}
function toolEvidence(entries) {
  const calls = [], results = new Map(), ids = new Set();
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index], message = entry.type === 'message' ? entry.message : null;
    if (message?.role === 'assistant' && Array.isArray(message.content)) {
      for (const part of message.content) if (part.type === 'toolCall') {
        if (typeof part.id !== 'string' || !part.id || ids.has(part.id) || !part.arguments || typeof part.arguments !== 'object') fail('native_tool_call_invalid');
        ids.add(part.id); calls.push({ ...part, index, at: Date.parse(entry.timestamp), messageId: entry.id });
      }
    }
    if (message?.role === 'toolResult') {
      if (results.has(message.toolCallId)) fail('native_tool_result_duplicate');
      results.set(message.toolCallId, { ...message, index, at: Date.parse(entry.timestamp) });
    }
  }
  function result(call, { allowError = false } = {}) {
    const value = results.get(call.id);
    if (!value || value.toolName !== call.name || value.index <= call.index || !Number.isFinite(call.at) || !Number.isFinite(value.at)
      || value.at < call.at || !allowError && value.isError !== false || !Array.isArray(value.content)) fail('native_tool_result_unproven');
    return value;
  }
  return { calls, results, result };
}
const textContent = result => result.content.filter(part => part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n');
function transientHistory(code) {
  // A newly created parent turn can return this until its native session file
  // is persisted; polling must retry rather than fail the acceptance batch.
  return code === 'history_unavailable' || code === 'native_history_unavailable';
}
function mapBatch(labels, rows, { ledgerTasks, parentEntries, inputs, beforeTaskIds = new Set() }) {
  if (rows.length !== labels.length || new Set(rows.map(row => row.taskId)).size !== labels.length) fail('batch_identity_invalid');
  const byLabel = new Map(), anchors = new Set();
  const candidates = toolEvidence(parentEntries).calls.filter(call => call.name === 'gui_subagent_spawn'
    && Array.isArray(call.arguments.tasks) && call.arguments.tasks.length === inputs.length
    && Object.keys(call.arguments).length === 1 && new Set(call.arguments.tasks.map(item => item.key)).size === inputs.length
    && inputs.every(input => isDeepStrictEqual(call.arguments.tasks.find(item => item.key === input.key), input)));
  const sessionId = parentEntries[0]?.type === 'session' ? parentEntries[0].id : null;
  const isControlCall = entry => entry?.type === 'message' && entry.message?.role === 'assistant'
    && Array.isArray(entry.message.content)
    && entry.message.content.some(part => part?.type === 'toolCall' && /^gui_subagent_(spawn|status|wait|cancel)$/.test(part.name));
  for (const label of labels) {
    const input = inputs.find(item => item.key === label);
    const matching = rows.filter(row => row.name === input?.name);
    if (!input || matching.length !== 1) fail('batch_label_invalid');
    const row = matching[0], records = ledgerTasks.filter(task => task.taskId === row.taskId);
    if (records.length !== 1 || beforeTaskIds.has(row.taskId)) fail('batch_identity_invalid');
    const record = records[0], anchor = record.parentAnchor;
    // One parent scope keeps the first verified control-call anchor for its
    // launch, so a later spawn legitimately reuses an earlier message id.
    // requestKey still binds that stable anchor to the exact spawn call id.
    const anchorIndex = parentEntries.findIndex(entry => entry?.type === 'message' && entry.id === anchor?.branchId);
    const anchorValid = anchorIndex >= 0 && isControlCall(parentEntries[anchorIndex]);
    const anchorTurn = anchorValid
      ? parentEntries.slice(0, anchorIndex + 1).findLast(entry => entry.type === 'message' && entry.message?.role === 'user') : null;
    if (!anchorValid || anchor.kind !== 'classic' || anchor.nativeSessionId !== sessionId
      || anchor.turnId !== (anchorTurn?.id || parentEntries[anchorIndex]?.id)) fail('batch_key_unproven');
    const call = candidates.find(item => item.index >= anchorIndex
      && record.requestKey === hashJson([anchor, item.id, label]));
    if (!call || record.name !== input.name || record.task !== input.task || record.access !== input.access || record.isolation !== input.workspace
      || row.task !== input.task || !row.childConversationId || record.childConversationId !== row.childConversationId) fail('batch_key_unproven');
    anchors.add(JSON.stringify(anchor));
    byLabel.set(label, row);
  }
  if (anchors.size !== 1) fail('batch_key_unproven');
  if (new Set([...byLabel.values()].map(row => row.childConversationId)).size !== labels.length) fail('batch_conversation_duplicate');
  return byLabel;
}
function phaseObject(text, label, phase, bash = false) {
  let value;
  try {
    const prefix = 'PHASE_' + label + '_' + phase + '_VERIFIED ';
    if (bash && !text.startsWith(prefix)) fail('native_phase_result_invalid');
    value = JSON.parse(bash ? text.slice(prefix.length).trim() : text);
  } catch { fail('native_phase_result_invalid'); }
  if (value.label !== label || value.phase !== phase || value.verified !== true || !/^[a-f0-9]{64}$/.test(value.digest)
    || !Number.isSafeInteger(value.rounds) || !Number.isSafeInteger(value.transactions) || value.transactions !== value.rounds * 128
    || !Number.isFinite(value.elapsedMs) || !Number.isFinite(value.activeMs) || !Number.isFinite(value.phaseRuntimeMs)
    || value.phaseRuntimeMs < 15000 || !Number.isFinite(Date.parse(value.phaseStartedAt)) || !Number.isFinite(Date.parse(value.endedAt))) fail('native_phase_result_invalid');
  return value;
}
function workloadBashCalls(evidence, label) {
  const calls = evidence.calls.filter(call => call.name === 'bash');
  const first = calls.findIndex(call => call.arguments?.command === 'node workload.cjs ' + label + ' soak 1');
  if (first < 0) return calls;
  const firstResult = evidence.result(calls[first]);
  for (const call of calls.slice(0, first)) {
    // The model may inspect the fixture first, including several read-only
    // calls issued in one assistant turn. Tool calls in a turn execute and
    // append results in order, so a preflight result index before the first
    // phase result proves it finished before the workload started. A preflight
    // may not execute the workload itself, or the phase sequence is unprovable.
    const command = call.arguments?.command || '';
    if (/\bnode(?:\.exe)?\b[^\n;&|]*\bworkload\.cjs\b/i.test(command)
      || evidence.result(call).index >= firstResult.index) fail('native_workload_preflight_unproven');
  }
  return calls.slice(first);
}
function liveHoldCall(entries, label) {
  const evidence = toolEvidence(entries);
  const calls = evidence.calls.filter(call => call.name === 'bash');
  const current = calls.at(-1);
  const command = 'node workload.cjs ' + label + ' hold 1';
  if (!current || current.arguments.command !== command || current.arguments.timeout !== 960
    || evidence.results.has(current.id) || calls.filter(call => call.arguments.command === command).length !== 1) fail('hold_tool_call_unproven');
  for (const previous of calls.slice(0, -1)) {
    if (evidence.result(previous, { allowError: true }).index >= current.index) fail('hold_tool_call_unproven');
  }
  return { id: current.id, completedPriorShellCalls: calls.length - 1 };
}
function validatePhases(entries, { label, cwd, sourceDigest, finalOutput, workloadDigest }) {
  if (sourceDigest !== workloadDigest) fail('workload_source_changed');
  const evidence = toolEvidence(entries), bash = workloadBashCalls(evidence, label);
  if (bash.length !== 12) fail('native_phase_call_count');
  // Final bytes alone cannot prove the model did not edit and later restore
  // the workload. Exact bash commands plus no other mutation tool close that
  // evidence gap, while harmless additional read-only calls remain allowed.
  const writes = evidence.calls.filter(call => call.name === 'write');
  if (writes.length !== 1 || evidence.calls.some(call => !['bash', 'read', 'ls', 'find', 'grep', 'write'].includes(call.name))) fail('native_workload_mutation_unproven');
  let previousResultIndex = -1, activeMs = 0, toolWallMs = 0, nativeToolDurationMs = 0, final;
  const ids = [], modelMessages = new Set();
  for (let phase = 1; phase <= 12; phase++) {
    const call = bash[phase - 1];
    if (call.arguments.command !== 'node workload.cjs ' + label + ' soak ' + phase || call.arguments.timeout !== 60
      || call.index <= previousResultIndex) fail('native_phase_command_invalid');
    const result = evidence.result(call), value = phaseObject(textContent(result), label, phase, true);
    if (value.workloadSha256 !== sourceDigest || value.phaseRuntimeMs < 26000 || value.activeMs < activeMs + 26000 || value.activeMs > activeMs + value.phaseRuntimeMs + 5) fail('native_phase_timing_invalid');
    const next = bash[phase]?.index ?? Infinity;
    const reads = evidence.calls.filter(item => item.name === 'read' && typeof item.arguments.path === 'string'
      && path.resolve(cwd, item.arguments.path) === path.join(cwd, 'result-' + label + '.json') && item.index > result.index && item.index < next);
    const read = reads.find(item => {
      const output = evidence.result(item);
      if (output.index >= next) return false;
      try { return isDeepStrictEqual(phaseObject(textContent(output), label, phase), value); } catch { return false; }
    });
    if (!read) fail('native_phase_read_unproven');
    const readResult = evidence.result(read);
    previousResultIndex = readResult.index;
    activeMs = value.activeMs;
    toolWallMs += result.at - call.at + readResult.at - read.at;
    nativeToolDurationMs += (Number.isFinite(result.durationMs) ? result.durationMs : 0) + (Number.isFinite(readResult.durationMs) ? readResult.durationMs : 0);
    ids.push(call.id); modelMessages.add(call.messageId); modelMessages.add(read.messageId); final = value;
  }
  if (!isDeepStrictEqual(finalOutput, final) || final.elapsedMs <= 300000 || final.activeMs <= 300000 || final.transactions <= 100000) fail('native_final_output_unproven');
  const reportText = 'NATIVE_' + label + '_VERIFIED\n';
  const write = evidence.calls.find(call => call.name === 'write' && call.index > previousResultIndex
    && typeof call.arguments.path === 'string' && path.resolve(cwd, call.arguments.path) === path.join(cwd, 'report-' + label + '.txt') && call.arguments.content === reportText);
  if (!write) fail('native_report_write_unproven');
  const written = evidence.result(write);
  if (!entries.some((entry, index) => index > written.index && entry.type === 'message' && entry.message?.role === 'assistant'
    && entry.message.content?.some(part => part.type === 'text' && part.text?.includes('NATIVE_' + label + '_VERIFIED')))) fail('native_followup_turn_unproven');
  return { phases: 12, independentBashCalls: ids.length, modelToolMessages: modelMessages.size, workloadActiveMs: activeMs,
    nativeToolWallMs: toolWallMs, nativeToolDurationMs, toolAndResourceWaitEstimateMs: Math.max(0, toolWallMs - activeMs),
    taskWallMs: final.elapsedMs, modelInferenceMs: null, workloadSha256: sourceDigest };
}
function observedWaiting(transitions, taskId, terminalAt) {
  const rows = transitions.filter(row => row.taskId === taskId);
  let resourceMs = 0, otherMs = 0;
  for (let i = 0; i < rows.length; i++) if (rows[i].state === 'waiting') {
    const ms = Math.max(0, Date.parse(rows[i + 1]?.at || terminalAt) - Date.parse(rows[i].at));
    if (rows[i].waitReason === 'resource') resourceMs += ms; else otherMs += ms;
  }
  return { observedResourceWaitingMs: resourceMs, observedOtherWaitingMs: otherMs };
}
async function coordinateCancellation({ labels, waitAnyStarted, waitStarted, capture, cancel, cancelled, verifyExited, stop }) {
  // Shared Git common-dir writers serialize. Do not wait for both holds: the
  // second cannot enter its shell while the first owns that resource.
  const first = await waitAnyStarted(labels), other = labels.find(label => label !== first);
  if (!labels.includes(first) || !other) fail('cancel_label_invalid');
  const beforeCancel = await capture(first); // must be BEFORE cancellation
  await cancel(first); await cancelled(first);
  const firstExit = await verifyExited(beforeCancel);
  if (!firstExit.confirmed) fail('cancel_process_exit_unconfirmed');
  await waitStarted(other); // prove the queued writer actually acquired the lock
  const beforeStop = await capture(other); // must be BEFORE parent abort
  await stop(); await cancelled(other);
  const secondExit = await verifyExited(beforeStop);
  if (!secondExit.confirmed) fail('stop_process_exit_unconfirmed');
  return { cancelledLabel: first, stoppedLabel: other, cancel: firstExit, parentStop: secondExit };
}
module.exports = { sha, hashJson, nativeEntries, findFixtureSession, toolEvidence, liveHoldCall, mapBatch, phaseObject, validatePhases, observedWaiting, coordinateCancellation, transientHistory };
