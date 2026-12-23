import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRuntime } from './runtime.js';
import { createRuntimeGitEdits } from './runtime-git-edits.js';
import { createPiLaunch } from './pi-launch.js';
import { createRpcBridge } from './rpc-bridge.js';
import { createPlanBridge } from './plan-bridge.js';
import { createMessageEditLaunch } from './message-edit-launch.js';
import { createMessageEditService } from './message-edit.js';
import { projectPlanArgs, projectPlanResult } from './plan-projection.js';
import { createPiSupervisor } from './pi-supervisor.js';
import { createProjectConfig, THINKING_LEVELS } from './project-config.js';
import { createProcessBridge } from './process-bridge.js';
import { createPiActivity } from './pi-activity.js';
import { createModelGeneration } from './model-generation.js';
import { createPullRequestObserver } from './runtime-pull-request.js';
import { currentLinuxHistory, resolveLinuxRuntimeHistory } from './runtime-history-source.js';
import { createSessions } from './sessions.js';
import { nativeHistoryLines, readSessionTextAsync } from './session-history.js';
import { sanitizeModelEvent } from './provider-auth-sdk.js';
import { projectProcessEvent } from './process-activity.js';
import { resolveExecutable } from './process-runner.js';
import { isSea } from '../lib/assets.js';
import { randomUUID } from 'node:crypto';
import { createSessionToolBridge } from './session-tool-bridge.js';
import { runtimeSessionWitnessAsync } from './provider-config-sync.js';
import { createExecutionToolProjection, executionSubmission, readExecutionBranch,
  projectRuntimeEntry, projectRuntimeEntryRead } from './execution-timeline.js';
import { projectRuntimeMessageImages } from './message-image-references.js';
import { captureNativeSessionBaseline, verifyFrozenFileStampSync, MAX_LIVE_DELTA_BYTES } from './runtime-message-images.js';
import { scrubInternalEnv } from './child-env.js';
import { safeToolName, usageProjection } from '../public/runtime-timeline.js';
import { normalizeSelectOptions } from '../lib/approval-model.js';
import { classifyGenerationError, safeFallbackFailure } from '../lib/model-fallback.js';
import { createHtmlRenderBridge } from './html-render-bridge.js';
import { projectHtmlArtifacts, projectHtmlToolResult } from './html-artifact-projection.js';
import { htmlArtifactFromToolResult, HTML_WIDGET_TOOL } from '../public/html-artifact-model.js';
import { HTML_PREVIEW_TOOL } from '../public/html-preview-model.js';
import { resolveExecutionProfile, createRestrictedExecutionPolicy } from './subagents/execution-profile.js';

const fail = code => Object.assign(Error(code), { code });
const EMPTY_EXPORT_ERRORS = new Set(['No session to export', 'Nothing to export yet - start a conversation first',
  'Cannot export in-memory session to HTML']);
const TASK_READ_COMMANDS = ['get_state', 'get_messages', 'get_entries', 'get_tree', 'get_session_stats',
  'get_available_models', 'get_available_thinking_levels', 'get_commands'];
const TREE_DISPLAY_LIMIT = 4096;
const SINCE_PROBE_LIMIT = 16;
const SINCE_PROBE_MAX_BYTES = 1024 * 1024;
const SINCE_PROBE_TIMEOUT_MS = 8000;
const SINCE_PROBE_TTL_MS = 5 * 60 * 1000;
const sinceCapabilityCache = new Map();
const inflightSinceProbes = new Map();

function getSinceCapability(key) {
  const entry = sinceCapabilityCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    sinceCapabilityCache.delete(key);
    return null;
  }
  sinceCapabilityCache.delete(key);
  sinceCapabilityCache.set(key, entry);
  return entry.supported;
}

function putSinceCapability(key, supported) {
  if (sinceCapabilityCache.has(key)) sinceCapabilityCache.delete(key);
  while (sinceCapabilityCache.size >= SINCE_PROBE_LIMIT) {
    const oldest = sinceCapabilityCache.keys().next().value;
    if (oldest === undefined) break;
    sinceCapabilityCache.delete(oldest);
  }
  sinceCapabilityCache.set(key, { supported: supported === true, expiresAt: Date.now() + SINCE_PROBE_TTL_MS });
}

function sinceProbeCacheKey(launch, node, entry) {
  const fileStat = target => {
    if (typeof target !== 'string' || !target) return null;
    try {
      const st = fs.statSync(target);
      return st.isFile() ? [st.dev, st.ino, st.size, st.mtimeMs] : null;
    } catch { return null; }
  };
  const pkgDir = typeof launch?.packageDir === 'function' ? launch.packageDir() : null;
  const pkgJson = pkgDir ? path.join(pkgDir, 'package.json') : null;
  const entryTarget = typeof entry?.entryPath === 'string' && entry.entryPath
    ? entry.entryPath
    : entry?.baseArgs?.find(arg => typeof arg === 'string' && !arg.startsWith('-')) || '';
  return JSON.stringify([
    launch?.identityKey?.() || '',
    node,
    entry?.version || '',
    entry?.baseArgs || [],
    fileStat(entryTarget),
    fileStat(pkgJson),
    fileStat(pkgDir ? path.join(pkgDir, 'dist', 'modes', 'rpc', 'rpc-mode.js') : null),
  ]);
}

/** Behavioral probe of Pi `get_entries({ since })` in an isolated `--no-session`
 * child with a 1 MiB output cap. Never touches the active working Pi process. */
function probeGetEntriesSince({ key, node, entry, cwd, env, supervisor, isDisposed = () => false }) {
  const cached = getSinceCapability(key);
  if (cached !== null) return Promise.resolve(cached);
  if (inflightSinceProbes.has(key)) return inflightSinceProbes.get(key);
  const run = (async () => {
    let child = null;
    let settled = false;
    let outcome = { supported: false, definitive: false };
    let timer = null;
    let closeWait = Promise.resolve();
    try {
      child = supervisor.spawnProcess(
        node,
        [...entry.baseArgs, '--mode', 'rpc', '--no-session', '--no-extensions', '--no-mcp'],
        {
          cwd,
          env: { ...scrubInternalEnv(env), ELECTRON_RUN_AS_NODE: '1', PI_NO_CONTINUE: '1', PI_OFFLINE: '1' },
          shell: false,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      closeWait = new Promise(resolve => {
        child.once('close', resolve);
        child.once('error', resolve);
      });
      outcome = await new Promise(resolve => {
        let stdoutBuf = '';
        let totalBytes = 0;
        let step1 = null;
        let step2Ok = false;
        let waitingStep3 = false;
        const finish = (supported, definitive = false) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          resolve({ supported: supported === true, definitive: definitive === true });
        };
        timer = setTimeout(() => finish(false, false), SINCE_PROBE_TIMEOUT_MS);
        if (typeof timer.unref === 'function') timer.unref();
        child.once('error', () => finish(false, false));
        child.once('close', () => finish(false, false));
        child.stdin?.on('error', () => {});
        child.stderr?.resume?.();
        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', chunk => {
          if (settled) return;
          totalBytes += Buffer.byteLength(chunk);
          if (totalBytes > SINCE_PROBE_MAX_BYTES) { finish(false, true); return; }
          stdoutBuf += chunk;
          let nl;
          while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
            const line = stdoutBuf.slice(0, nl).replace(/\r$/, '');
            stdoutBuf = stdoutBuf.slice(nl + 1);
            if (!line) continue;
            let msg;
            try { msg = JSON.parse(line); } catch { continue; }
            if (msg?.type !== 'response' || msg.command !== 'get_entries') continue;
            if (msg.id === 1) {
              if (msg.success !== true || !Array.isArray(msg.data?.entries)) { finish(false, true); return; }
              step1 = msg.data;
              const lastId = step1.entries.at(-1)?.id;
              if (typeof lastId === 'string' && lastId) {
                waitingStep3 = true;
                try { child.stdin.write(JSON.stringify({ type: 'get_entries', since: lastId, id: 3 }) + '\n'); }
                catch { finish(false, false); return; }
              }
              if (step2Ok && !waitingStep3) finish(true, true);
            } else if (msg.id === 2) {
              if (msg.success !== false) { finish(false, true); return; }
              step2Ok = true;
              if (step1 && !waitingStep3) finish(true, true);
            } else if (msg.id === 3 && waitingStep3) {
              const ok = msg.success === true && Array.isArray(msg.data?.entries)
                && msg.data.entries.length === 0 && msg.data.leafId === step1?.leafId;
              finish(step2Ok && ok, true);
            }
          }
        });
        child.once('spawn', () => {
          if (settled) return;
          try {
            child.stdin.write(JSON.stringify({ type: 'get_entries', id: 1 }) + '\n');
            child.stdin.write(JSON.stringify({ type: 'get_entries', since: '__pi_gui_since_probe__', id: 2 }) + '\n');
          } catch { finish(false, false); }
        });
      });
    } catch { outcome = { supported: false, definitive: false }; }
    finally {
      if (timer) clearTimeout(timer);
      if (child) {
        try { child.stdin?.end(); } catch {}
        try { await supervisor.killProcessTree(child); } catch {}
        await Promise.race([closeWait, new Promise(r => {
          const closeTimer = setTimeout(r, 1500);
          closeTimer.unref?.();
        })]);
      }
    }
    if (outcome.definitive && !isDisposed()) putSinceCapability(key, outcome.supported);
    return outcome.supported;
  })();
  inflightSinceProbes.set(key, run);
  return run.finally(() => {
    if (inflightSinceProbes.get(key) === run) inflightSinceProbes.delete(key);
  });
}
function safeTreeText(value, limit = 320) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, limit);
}
function treeText(content) {
  if (typeof content === 'string') return safeTreeText(content);
  if (!Array.isArray(content)) return '';
  return safeTreeText(content.filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join(' '));
}
function projectRuntimeTreeDisplay(rawTree, projectedTree) {
  if (!Array.isArray(rawTree) || !Array.isArray(projectedTree)) return;
  const source = new Map(), stack = [{ nodes: rawTree, depth: 0 }]; let sourceRemaining = TREE_DISPLAY_LIMIT;
  while (stack.length && sourceRemaining > 0) {
    const { nodes, depth } = stack.pop();
    for (const node of nodes) {
      if (sourceRemaining-- <= 0) break;
      const entry = node?.entry;
      if (validWireId(entry?.id) && entry.id.length <= 160) {
        source.set(entry.id, { entry, label: safeTreeText(node.label, 120) });
      }
      if (depth < 256 && Array.isArray(node?.children)) stack.push({ nodes: node.children, depth: depth + 1 });
    }
  }
  const todo = [...projectedTree]; let displayRemaining = TREE_DISPLAY_LIMIT;
  while (todo.length && displayRemaining-- > 0) {
    const node = todo.pop(), entry = node?.entry, detail = source.get(entry?.id);
    if (!detail) continue;
    if (detail.label) node.label = detail.label;
    const raw = detail.entry;
    if (entry.type === 'message' && ['user', 'assistant'].includes(raw.message?.role)) {
      const text = treeText(raw.message.content);
      if (text && entry.message) entry.message.content = [{ type: 'text', text }, ...(entry.message.content || [])];
    } else if (entry.type === 'custom_message') {
      const text = treeText(raw.content);
      if (text) entry.content = text;
    }
    if (Array.isArray(node.children)) todo.push(...node.children);
  }
}
// This narrow surface projects tool activity. Raw args/result/worker diagnostics
// stay in Pi; message text is intentional conversation content, not diagnostics.
// `message_edit` is also backend-authored only (never admitted from Pi stdout).
const EXECUTION_OBSERVATIONS = new Set(['execution_submission', 'execution_branch', 'execution_stop', 'message_edit', 'runtime_pull_request_observed']);

async function existingPreferences(file, expected) {
  if (!file) return { model: false, thinking: false };
  const source = await readSessionTextAsync(file, { expected });
  const lines = source.ok && !source.truncated ? nativeHistoryLines(source.text, false) : null;
  // Missing ancestors or a malformed history cannot prove absence of a selection.
  if (!lines) return { model: true, thinking: true };
  let model = false, thinking = false;
  try {
    for (const line of lines.slice(1)) {
      if (!line.trim()) continue;
      const entry = JSON.parse(line);
      const message = entry.type === 'message' ? entry.message : null;
      model ||= entry.type === 'model_change' || Boolean(message?.role === 'assistant' && message.provider && message.model);
      thinking ||= entry.type === 'thinking_level_change';
      if (model && thinking) break;
    }
  } catch { return { model: true, thinking: true }; }
  return { model, thinking };
}
const REPORTED_TEXT_PARTS = new Set(['text', 'thinking']);
const MESSAGE_ROLES = new Set(['assistant', 'user', 'toolResult', 'system', 'custom', 'bashExecution', 'compactionSummary', 'branchSummary']);
const ID = /^[A-Za-z0-9_.:/#-]{1,160}$/;
const validWireId = value => typeof value === 'string' && ID.test(value);
// Pi provider call identities (e.g. openai-responses call_id|item_id) are
// opaque structural keys. Keep host request/session IDs on the stricter rule.
const TOOL_CALL_ID = /^[A-Za-z0-9_.:/#|-]{1,160}$/;
const validToolCallId = value => typeof value === 'string' && TOOL_CALL_ID.test(value);
function projectedGenerationResult(result) {
  if (!validWireId(result?.requestId) || !['success', 'failed', 'unknown'].includes(result.outcome)) return null;
  return { requestId: result.requestId, outcome: result.outcome,
    ...(typeof result.hasVisibleOutput === 'boolean' ? { hasVisibleOutput: result.hasVisibleOutput } : {}),
    ...(result.outcome === 'failed' ? { failure: safeFallbackFailure(result.failure) } : {}) };
}

function compactionFailure(event) {
  const raw = event.errorMessage || event.error;
  if (!raw && event.success !== false) return {};
  // Pi wraps the provider failure first in a summary error, then in the
  // compaction error. Strip only these known prefixes, never search user text
  // for an HTTP code. The response frame may lack the outer wrapper.
  const message = typeof raw === 'string' ? raw
    .replace(/^(?:Compaction|Auto-compaction|Context overflow recovery) failed: /, '')
    .replace(/^(?:Summarization|Turn prefix summarization) failed: /, '') : '';
  if (message === 'Nothing to compact (session too small)') return { compactionCode: 'too_small' };
  if (message === 'Already compacted') return { compactionCode: 'already_compacted' };
  if (message === 'Compaction cancelled') return { aborted: true };
  const failure = classifyGenerationError({ message, source: 'pi-assistant' });
  return { errorMessage: '上下文压缩失败', ...(failure.class !== 'unknown' ? { failure } : {}) };
}
function projectedMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || !MESSAGE_ROLES.has(msg.role)) return null;
  if (msg.role === 'toolResult') {
    return { role: msg.role, toolCallId: validToolCallId(msg.toolCallId) ? msg.toolCallId : undefined,
      toolName: safeToolName(msg.toolName), isError: msg.isError === true, content: [],
      ...(['html_render', HTML_WIDGET_TOOL, HTML_PREVIEW_TOOL].includes(msg.toolName) ? projectHtmlToolResult(msg, msg.toolName) : {}) };
  }
  const out = { role: msg.role };
  if (msg.role !== 'assistant' && msg.role !== 'user') return out;
  if (typeof msg.content === 'string') out.content = msg.content;
  if (Array.isArray(msg.content)) out.content = msg.content.map(part => {
    const type = part?.type;
    if (type === 'toolCall' && validToolCallId(part.id)) return { type, id: part.id, name: safeToolName(part.name) };
    if (REPORTED_TEXT_PARTS.has(type) && typeof part[type] === 'string') return { type, [type]: part[type] };
    if (type === 'image' && typeof part.data === 'string' && /^image\/[a-z0-9.+-]{1,40}$/i.test(part.mimeType)) {
      return { type, data: part.data, mimeType: part.mimeType };
    }
    return null; // preserve source content indices for native anchors
  });
  /* Consumer model identity and the P3 usage fields remain available. Opaque
   * provider parameters, thinking signatures and worker-only fields do not. */
  for (const key of ['api', 'provider', 'model', 'stopReason', 'errorMessage']) {
    if (typeof msg[key] === 'string') out[key] = msg[key];
  }
  if (typeof msg.timestamp === 'number' && Number.isFinite(msg.timestamp)) out.timestamp = msg.timestamp;
  const usage = usageProjection(msg.usage);
  if (usage) {
    const cost = {};
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h']) {
      const value = msg.usage?.cost?.[key];
      if (Number.isFinite(value) && value >= 0) cost[key] = value;
    }
    if (Object.hasOwn(usage, 'costTotal')) {
      cost.total = usage.costTotal;
      delete usage.costTotal;
    }
    if (Object.keys(cost).length) usage.cost = cost;
    out.usage = usage;
  }
  if (validWireId(msg.id)) out.id = msg.id;
  if (msg.role === 'user') {
    const imageRefs = projectRuntimeMessageImages(msg.content);
    if (imageRefs.length) out.imageRefs = imageRefs;
  }
  return out;
}
export function projectRuntimeEvent(event, activity = null) {
  if (event?.type === 'queue_update') {
    // Pi's arrays contain full user prompts. Only the total belongs in SSE.
    const count = Array.isArray(event.steering) && Array.isArray(event.followUp)
      ? event.steering.length + event.followUp.length : null;
    return { type: 'queue_update', count, bridgeRun: event.bridgeRun };
  }
  /* Tool executions are allowlisted below, including the html completion
   * projection. The stateless pass cannot bind a nameless legacy completion to
   * its tool, so it would replace every ordinary `result` (e.g. the gui_plan
   * details contract) with an HTML placeholder. The tool-aware boundaries —
   * server.js classic publish and the history readers — hold that rewrite. */
  if (!event?.type?.startsWith('tool_execution_')) event = projectHtmlArtifacts(event);
  if (event?.type === 'response' && event.success === false && ['set_thinking_level', 'cycle_thinking_level'].includes(event.command)) {
    const response = { type: 'response', command: event.command, success: false, error: 'Pi 未能完成思考级别操作；请检查模型配置后重试。' };
    if (typeof event.id === 'string' || typeof event.id === 'number') response.id = event.id;
    if (Number.isInteger(event.bridgeRun)) response.bridgeRun = event.bridgeRun;
    return response;
  }
  if (['bridge_stderr', 'bridge_parse_error'].includes(event?.type)) return { type: event.type, bridgeRun: event.bridgeRun };
  if (event?.type === 'extension_error') return { type: event.type, error: '扩展执行或加载失败', bridgeRun: event.bridgeRun };
  if (event?.type === 'extension_ui_request') {
    const methods = new Set(['select', 'confirm', 'input', 'editor']);
    if (!methods.has(event.method) || !validWireId(event.id)) return { type: event.type, bridgeRun: event.bridgeRun };
    const text = (value, limit, multiline = false) => typeof value === 'string'
      ? value.replace(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, '').slice(0, limit)
      : '';
    const out = { type: event.type, id: event.id, method: event.method, bridgeRun: event.bridgeRun,
      title: text(event.title, 200), message: text(event.message, 600, true) };
    if (validWireId(event.generationRequestId)) out.generationRequestId = event.generationRequestId;
    if (event.method === 'select' && Array.isArray(event.options)) {
      // `response.value` is compared with the original option by Pi 1.10.
      // Keep the existing bounded Runtime window, but retain each exact value
      // and its order. Trimming or deduplicating labels changes the value that
      // Pi receives when a user selects a long or similarly-prefixed option.
      out.options = normalizeSelectOptions(event.options).values;
    }
    if (event.method === 'input' || event.method === 'editor') out.placeholder = text(event.placeholder, 200);
    if (event.method === 'editor') out.prefill = text(event.prefill, 2000, true);
    if (Number.isFinite(event.timeout) && event.timeout > 0) out.timeout = Math.min(Math.floor(event.timeout), 24 * 60 * 60 * 1000);
    if (Number.isSafeInteger(event.approvalDeadline) && event.approvalDeadline > 0) out.approvalDeadline = event.approvalDeadline;
    return out;
  }
  if (event?.type === 'extension_ui_expired') {
    if (!validWireId(event.id)) return { type: event.type, bridgeRun: event.bridgeRun };
    return { type: event.type, id: event.id, approvalDeadline: Number.isSafeInteger(event.approvalDeadline)
      ? event.approvalDeadline : null, bridgeRun: event.bridgeRun };
  }
  if (event?.type?.startsWith('tool_execution_')) {
    const out = { type: event.type, toolCallId: validToolCallId(event.toolCallId) ? event.toolCallId : undefined,
      toolName: typeof event.toolName === 'string' ? safeToolName(event.toolName) : undefined,
      isError: event.isError === true, bridgeRun: event.bridgeRun };
    if (event.type === 'tool_execution_end' && Number.isFinite(event.durationMs) && event.durationMs >= 0) {
      out.durationMs = Math.min(event.durationMs, 24 * 60 * 60 * 1000);
    }
    /* Structured plan fields and P5 tool facts are independent allowlists. */
    const plan = event.type === 'tool_execution_start'
      ? projectPlanArgs(event.toolName, event.args)
      : event.type === 'tool_execution_end' ? projectPlanResult(event.result) : null;
    if (plan) out.plan = plan;
    if (event.type === 'tool_execution_end' && (event.toolName === HTML_PREVIEW_TOOL
      || event.result?.details?.kind === 'html_preview')) {
      out.result = projectHtmlToolResult(event.isError === true ? { isError: true } : event.result, HTML_PREVIEW_TOOL);
    } else if (event.type === 'tool_execution_end' && event.isError !== true && htmlArtifactFromToolResult(event.result)) {
      out.result = projectHtmlToolResult(event.result);
    }
    if (activity) out.activity = activity;
    return out;
  }
  if (['agent_start', 'agent_end', 'agent_settled', 'turn_start', 'turn_end', 'message_start', 'message_update', 'message_end'].includes(event?.type)) {
    const out = { type: event.type, bridgeRun: event.bridgeRun };
    if (validWireId(event.generationRequestId)) out.generationRequestId = event.generationRequestId;
    if (validToolCallId(event.parentToolCallId)) out.parentToolCallId = event.parentToolCallId;
    if (event.type === 'agent_settled') {
      if (typeof event.aborted === 'boolean') out.aborted = event.aborted;
      const result = projectedGenerationResult(event.generationResult);
      if (result) out.generationResult = result;
    }
    if (typeof event.willRetry === 'boolean') out.willRetry = event.willRetry;
    if (event.message) out.message = projectedMessage(event.message);
    if (event.type === 'agent_end' && Array.isArray(event.messages)) out.messages = event.messages.map(projectedMessage);
    if (event.type === 'turn_end' && Array.isArray(event.toolResults)) out.toolResults = event.toolResults.map(projectedMessage);
    if (event.type === 'message_update') {
      const next = event.assistantMessageEvent;
      if (typeof next?.type === 'string' && /^(?:start|done|error|(?:text|thinking|toolcall)_(?:start|delta|end))$/.test(next.type)) {
        const update = { type: next.type };
        if (Number.isSafeInteger(next.contentIndex) && next.contentIndex >= 0) update.contentIndex = next.contentIndex;
        if (next.type.startsWith('toolcall_')) {
          if (validToolCallId(next.id)) update.id = next.id;
          if (typeof next.toolName === 'string') update.toolName = safeToolName(next.toolName);
        } else {
          if (typeof next.delta === 'string') update.delta = next.delta;
          if (typeof next.content === 'string') update.content = next.content;
          if (next.partial) update.partial = projectedMessage(next.partial);
          if (next.error) update.error = projectedMessage(next.error);
        }
        out.assistantMessageEvent = update;
      }
      const usage = usageProjection(event.usage);
      if (usage) out.usage = usage;
    }
    return out;
  }
  if (['compaction_start', 'compaction_end'].includes(event?.type)) {
    const type = event.type, reason = ['manual', 'threshold', 'overflow'].includes(event.reason) ? event.reason : undefined;
    const out = { type, reason, bridgeRun: event.bridgeRun, ...(activity ? { activity } : {}) };
    if (type === 'compaction_start') return out;
    const success = event.success ?? (typeof event.result?.summary === 'string' ? true : undefined);
    return { ...out, aborted: event.aborted === true, willRetry: event.willRetry === true,
      ...(typeof success === 'boolean' ? { success } : {}), ...compactionFailure(event) };
  }
  if (event?.type === 'response' && event.command === 'compact') {
    // The native response duplicates the entire summary and extension details.
    return { type: 'response', command: 'compact', bridgeRun: event.bridgeRun,
      ...(validWireId(event.id) || Number.isSafeInteger(event.id) ? { id: event.id } : {}),
      ...(typeof event.success === 'boolean' ? { success: event.success } : {}), ...compactionFailure(event) };
  }
  const out = { ...event };
  /* Older nested envelopes did not pass through the same tool-aware map. */
  delete out.activity;
  delete out.detailRef;
  delete out.execution;
  if (Object.hasOwn(out, 'generationResult')) {
    const result = projectedGenerationResult(out.generationResult);
    if (result) out.generationResult = result;
    else delete out.generationResult;
  }
  if (out.message) out.message = projectedMessage(out.message);
  if (Array.isArray(out.messages)) out.messages = out.messages.map(projectedMessage);
  if (Array.isArray(out.toolResults)) out.toolResults = out.toolResults.map(projectedMessage);
  if (out.type === 'entry_appended') return { type: out.type, bridgeRun: out.bridgeRun, entry: projectRuntimeEntry(out.entry) };
  if (out.type === 'response' && ['get_entries', 'get_tree'].includes(out.command)) {
    const nativeData = out.data;
    out.data = projectRuntimeEntryRead(out.command, nativeData);
    if (out.command === 'get_tree') projectRuntimeTreeDisplay(nativeData?.tree, out.data?.tree);
  } else if (Array.isArray(out.data?.messages)) out.data = { ...out.data, messages: out.data.messages.map(projectedMessage) };
  return out;
}

export async function createSessionRuntime({ context, emit, executionProfile = undefined, subagentLaunch = null,
  withParentStop = null, createSubagentParent = null, parentToolPolicy = null,
  createSubagentToolPolicy = null, bindToolPolicy = null, probeSubagentModelSelection = null, resolveToolCoordination = null,
  piBin = 'pi', piLaunch = null, env = process.env, dataDir,
  guiPort = () => null, browser = null, processAdmission = () => true, readModelsConfig = () => null,
  sessionDir = null, extraArgs = [], supervisorFactory = createPiSupervisor, createChanges = null, mutationAdmission = null, toolScheduler = null, candidateAudit = null,
  captureProviderLaunch = null, usesPromptAgentProfile = null, readPromptCredentialGeneration = null, htmlArtifactStore = null, htmlPublication = null, previewHtml = null, prepareHtml = null, htmlWidgets = null, logEvent = null,
  requireToolApproval = () => false, approvalRevision } = {}) {
  const profile = resolveExecutionProfile(context, executionProfile);
  const restricted = profile !== null;
  const childBrowser = restricted && typeof browser?.extensionPath === 'string' && path.isAbsolute(browser.extensionPath) ? browser : null;
  const runtimeBrowser = restricted ? childBrowser : browser;
  const restrictedPolicy = createRestrictedExecutionPolicy(profile, { toolScheduler, createSubagentToolPolicy, bindToolPolicy, browserExtension: childBrowser?.extensionPath });
  if (restricted && typeof probeSubagentModelSelection !== 'function') throw fail('model_contract_unavailable');
  const runtimeEnv = restricted ? { ...env } : env;
  if (restricted) for (const key of Object.keys(runtimeEnv)) {
    if (['PI_PROVIDER','PI_MODEL','PI_THINKING','PI_NO_SESSION'].includes(key.toUpperCase())) delete runtimeEnv[key];
  }
  const runtime = createRuntime({ initialCwd: context.cwd });
  const launch = piLaunch ?? createPiLaunch({ piBin, env: runtimeEnv, getCwd: () => context.cwd });
  const entry = launch.cliEntry();
  if (!entry?.ok || entry.kind !== 'node' || !fs.statSync(entry.entryPath).isFile()) throw fail('pi_entry_unproven');
  // SEA is not a Node script runner. Resolve the same Node executable the npm
  // launch uses; Electron backend already runs with ELECTRON_RUN_AS_NODE.
  const node = isSea() ? resolveExecutable('node', [], env).command : process.execPath;
  const supervisor = supervisorFactory({ node });
  const activity = createPiActivity(), generation = createModelGeneration(), approvals = new Map();
  const edits = restricted ? null : createRuntimeGitEdits(context);
  const executionTools = createExecutionToolProjection({ edits });
  const observePullRequest = restricted ? null : createPullRequestObserver();
  let rpc, disposed = false, cleanup = false, disposal = null, cleanupFailed = false;
  let promptAgentProfile = null, promptProfileProbe = null;
  const cleanedResources = new Map();
  function cleanResource(key, action) {
    if (!cleanedResources.has(key)) {
      const pending = Promise.resolve().then(action).catch(error => {
        cleanedResources.delete(key);
        throw error;
      });
      cleanedResources.set(key, pending);
    }
    return cleanedResources.get(key);
  }
  let taskSelectionReady = !restricted, taskSelectionWitness = null, taskSelectionRevision = 0;
  /* 迟到确认编辑 prompt 时恢复 toolGuard 的命令守卫：绑定发送时的 stopSeq/bridge，
   * 一旦中途触发过 Stop 或本轮已 settled / bridge 非 ready，立即作废，绝不解开 Stop 暂停。 */
  let lateEditAcceptGuard = null, pendingEditAcceptance = null;
  const ownerSnapshot = () => ({ ...(context.getOwner?.() || context.owner || {}) });
  const sameOwner = (a, b) => Object.keys(a).length === Object.keys(b).length
    && Object.entries(a).every(([key, value]) => b[key] === value);
  function captureGuard(sessionId) {
    const state = rpc.getState();
    return {owner:{...context.getOwner()},sessionId,cwd:context.cwd,bridgeInstance:state.bridgeInstance,bridgeRun:state.bridgeRun,pid:state.pid,
      sessionEpoch:rpc.providerSessionEpoch()};
  }
  function guardCurrent(witness, changing = false) {
    return guardOwnerMatches(witness, changing) && !rpc.getState().stop?.pending;
  }
  function guardOwnerMatches(witness, changing = false) {
    if (!witness || disposed || !context.isCurrent() || witness.cwd !== context.cwd) return false;
    const state = rpc.getState(), owner = context.getOwner();
    return ['starting','ready'].includes(state.state) && state.piRunning && rpc.providerSessionChanging() === changing
      && state.bridgeInstance === witness.bridgeInstance && state.bridgeRun === witness.bridgeRun && state.pid === witness.pid && rpc.providerSessionEpoch() === witness.sessionEpoch
      && (owner.sessionId === null || owner.sessionId === witness.sessionId)
      && Object.entries(witness.owner).every(([key,value]) => key === 'sessionId' && value === null
        ? owner.sessionId === null || owner.sessionId === witness.sessionId : owner[key] === value);
  }
  function guardAdvance(previous, witness) {
    // Runtime owners are authoritative (unlike Classic's readback cache). Do not
    // erase or rebind a known owner merely because Pi changed native sessions.
    return Boolean(previous && witness && witness.sessionEpoch > previous.sessionEpoch
      && previous.sessionId === witness.sessionId && previous.cwd === witness.cwd
      && previous.bridgeInstance === witness.bridgeInstance && previous.bridgeRun === witness.bridgeRun && previous.pid === witness.pid
      && Object.entries(previous.owner).every(([key,value]) => key === 'sessionId' && value === null
        ? witness.owner.sessionId === null || witness.owner.sessionId === witness.sessionId : witness.owner[key] === value));
  }
  let nativeParentPolicy = null;
  if (!restricted && parentToolPolicy && typeof bindToolPolicy === 'function') {
    try { bindToolPolicy(parentToolPolicy,launch); nativeParentPolicy = parentToolPolicy; }
    catch { /* Unknown native contracts disable delegation, not ordinary chat. */ }
  }
  const toolGuard = toolScheduler ? createSessionToolBridge({scheduler:toolScheduler,launch,getCwd:()=>context.cwd,getRoot:()=>context.workspace.root,
    readState:()=>rpc.request({type:'get_state'},{timeoutMs:1000,strict:true}),capture:captureGuard,isCurrent:guardCurrent,
    canRevalidate:(previous,witness) => guardAdvance(previous,witness) && guardCurrent(witness),onEvent:emit,audit:restricted ? null : candidateAudit,
    resolveCoordination:restrictedPolicy || nativeParentPolicy ? resolveToolCoordination : null,
    requireToolApproval:restricted ? () => false : requireToolApproval,
    approvalRevision,
    getPendingEditAcceptance: () => pendingEditAcceptance?.promise,
    isStoppingEdit: witness => rpc.getState().stop?.pending && guardOwnerMatches(witness),
    ...(restrictedPolicy ? { toolPolicy: restrictedPolicy.toolPolicy, bindToolPolicy: restrictedPolicy.bindToolPolicy }
      : nativeParentPolicy ? {toolPolicy:nativeParentPolicy,bindToolPolicy} : {})}) : null;
  const nativeParent = !restricted && typeof createSubagentParent === 'function' ? createSubagentParent({
    launch, kind:'runtime', conversationId:context.owner.conversationId, capture:captureGuard, workspace:context.workspace,
    isCurrent:guardCurrent, read:type=>rpc.request({type},{strict:true,timeoutMs:3000}),
    getToolGuard:()=>toolGuard,
  }) : null;
  const toolLaunch = restrictedPolicy ? {
    available: () => true,
    async prepare() {
      if (!toolGuard) throw fail('tool_policy_unavailable');
      const spec = await toolGuard.prepare();
      if (!spec || !Array.isArray(spec.args) || spec.args.length !== 6
        || spec.args[0] !== '--no-extensions' || spec.args[1] !== '--no-mcp' || spec.args[2] !== '--tools'
        || spec.args[4] !== '--extension' || typeof spec.args[5] !== 'string' || !path.isAbsolute(spec.args[5])
        || typeof spec.env?.PI_GUI_TOOL_POLICY_PROOF !== 'string' || !spec.env.PI_GUI_TOOL_POLICY_PROOF) {
        throw fail('tool_policy_unavailable');
      }
      return spec;
    },
    invalidate: (...args) => toolGuard?.invalidate(...args),
    pause: (...args) => toolGuard?.pause(...args),
    resume: (...args) => toolGuard?.resume(...args),
  } : toolGuard;
  const htmlBridge = !restricted && htmlArtifactStore ? createHtmlRenderBridge({ store: htmlArtifactStore, publication: htmlPublication,
    widgets: htmlWidgets,
    preview: previewHtml, prepareHtml,
    launch, getCwd: () => context.cwd, capture: captureGuard, isCurrent: guardCurrent,
    scopeForWitness: witness => ({ kind: 'runtime', owner: { ...witness.owner, sessionId: witness.sessionId } }),
    canRevalidate: (previous, witness) => guardAdvance(previous, witness) && guardCurrent(witness),
    readState: () => rpc.request({ type: 'get_state' }, { timeoutMs: 1500, strict: true }),
    readEntries: () => rpc.request({ type: 'get_entries' }, { timeoutMs: 1500, strict: true }),
  }) : null;
  const planBridge = restricted ? null : createPlanBridge();
  const editLaunch = restricted ? null : createMessageEditLaunch();
  const messageEdit = restricted ? null : createMessageEditService({
    publish: event => emit(event),
    ...(typeof logEvent === 'function' ? { logEvent: (event, details) => logEvent('runtime', event, details) } : {}),
  });
  const managed = restricted ? null : createProcessBridge({ runtime, launch, getRpcState: () => rpc?.getState() || {}, guiPort, processAdmission, mutationAdmission });
  const changes = !restricted ? createChanges?.({ runtime, launch, context, requestState: () => rpc.request({ type: 'get_state' }) }) || null : null;
  // Another session may be writing this same project. Its launch must not
  // synchronize a shared project instruction file outside the tool queue.
  const sessions = createSessions({ runtime, env: runtimeEnv, dataDir, extraSessionRoots: sessionDir ? [sessionDir] : [] });
  let resumeFile = null;
  let unflushedSessionId = null;
  let preSpawnBaseline = null;
  let verifiedBaseline = null;
  let spawnedLaunchKey = null;
  let verifiedLaunchKey = null;
  const linuxProject = process.platform === 'linux' && !restricted && context.workspace?.workspaceId?.startsWith('project-');
  let resumeIdentity = context.sessionIdentity;
  const resolveNative = async (sessionId, file, requireComplete = false) => {
    if (!linuxProject) return sessions.resolveByUuidAsync(sessionId, context.cwd, { requireComplete });
    const bound = sessionId === context.sessionId;
    return resolveLinuxRuntimeHistory({ root: sessionDir || sessions.artifactSessionRoots()[0], cwd: context.cwd, sessionId,
      file: file || (bound && (context.sessionLocator || resumeFile)) || null, sessionIdentity: bound ? resumeIdentity : null });
  };
  const resumeCurrent = async file => (await readSessionTextAsync(file, {
    expected: { ...context, sessionIdentity: resumeIdentity }, maxBytes: 0,
  })).ok;
  if (context.sessionId) {
    try {
      const target = await resolveNative(context.sessionId, context.sessionLocator);
      if (linuxProject && target) resumeIdentity = target.sessionIdentity;
      if (!target && context.unflushedBranch && !context.sessionLocator && !context.sessionIdentity
        && context.workspace?.workspaceId?.startsWith('project-')
        && /^[a-f\d-]{36}$/i.test(context.sessionId)) {
        unflushedSessionId = context.sessionId;
      } else {
        if (!target || !await resumeCurrent(target.file) || !context.isCurrent()
          || linuxProject && !currentLinuxHistory(target.file, target.sessionIdentity)
          || (context.sessionLocator && fs.realpathSync(target.file) !== context.sessionLocator)) throw fail('session_unavailable');
        resumeFile = target.file;
      }
    } catch {
      await managed?.dispose?.(); await supervisor.dispose(); throw fail('session_unavailable');
    }
  }
  // Child prompt material is always owned by this Runtime and isolated in TEMP;
  // never synchronize project instructions into the user's workspace.
  const promptDir = restricted || context.workspace?.workspaceId?.startsWith('project-') || candidateAudit ? fs.mkdtempSync(path.join(os.tmpdir(),'pi-gui-runtime-prompt-')) : null;
  const promptFile = promptDir ? path.join(promptDir,'instructions.md') : null;
  const config = createProjectConfig({ runtime, env: runtimeEnv, restartPi: () => rpc.restart(), instructionsFile:promptFile, instructionsRoot:promptDir });
  const ordinary = !restricted && context.workspace?.workspaceId?.startsWith('project-');
  let projectPreferences, initialProjectDetail = null;
  try {
    initialProjectDetail = ordinary ? await config.readAuthorizedAsync() : null;
    projectPreferences = initialProjectDetail?.public.config || null;
    if (!context.isCurrent()) throw fail('stale_runtime');
  } catch (error) {
    await Promise.allSettled([managed?.dispose?.(), supervisor.dispose(), changes?.dispose?.(), toolGuard?.dispose?.(), htmlBridge?.dispose?.()]);
    if (promptDir) fs.rmdirSync(promptDir);
    throw error;
  }
  const saved = projectPreferences?.model || projectPreferences?.thinking ? await existingPreferences(resumeFile, context) : null;
  const preferredModel = !saved?.model && !runtimeEnv.PI_MODEL && !runtimeEnv.PI_PROVIDER ? projectPreferences?.model : null;
  const preferredThinking = !saved?.thinking && !runtimeEnv.PI_THINKING ? projectPreferences?.thinking : null;
  const projectArgs = value => {
    if (!ordinary) return value.args;
    const index = value.args.indexOf('--thinking');
    return index < 0 ? value.args : value.args.toSpliced(index, 2);
  };
  const childExtraArgs = restricted ? [] : [...extraArgs, ...(unflushedSessionId ? ['--session-id', unflushedSessionId] : [])];
  const launchOptions = { ...config, launchArgs() { const value = config.launchArgs(); return { ...value, args: [...projectArgs(value), ...(sessionDir ? ['--session-dir', sessionDir] : []), ...childExtraArgs] }; },
    prepareLaunch() { const value = config.prepareLaunch(); return { ...value, args: [...projectArgs(value), ...(sessionDir ? ['--session-dir', sessionDir] : []), ...childExtraArgs] }; },
    async launchArgsAsync(options) { const value = await config.launchArgsAsync(options); return { ...value, args: [...projectArgs(value), ...(sessionDir ? ['--session-dir', sessionDir] : []), ...childExtraArgs] }; },
    async prepareLaunchAsync(options) {
      const detail = initialProjectDetail; initialProjectDetail = null;
      const value = await config.prepareLaunchAsync({ ...options, ...(detail ? { detail } : {}) });
      return { ...value, args: [...projectArgs(value), ...(sessionDir ? ['--session-dir', sessionDir] : []), ...childExtraArgs] };
    } };
  async function publishReadyAfterPreferences(event) {
    const current = () => !disposed && context.isCurrent() && rpc.getState().state === 'ready'
      && rpc.getState().bridgeRun === event.bridgeRun;
    const request = command => rpc.request(command, { timeoutMs: 3000, strict: true });
    // RPC selection is per session. A stale project model is rejected by Pi
    // without making startup diagnostics fatal or changing global defaults.
    try {
      if (preferredModel && current()) {
        const state = await request({ type: 'get_state' });
        if (state && current() && (state.model?.provider !== preferredModel.provider || state.model?.id !== preferredModel.id)) {
          await request({ type: 'set_model', provider: preferredModel.provider, modelId: preferredModel.id });
        }
      }
      if (preferredThinking && current()) await request({ type: 'set_thinking_level', level: preferredThinking });
    } finally {
      if (current()) emit(projectRuntimeEvent(event));
    }
  }
  // Supervisor 直接托管 Node。入口和扩展均属于构造时的安装，重启时仍须核对。
  const supervisedLaunch = {
    bin: node,
    identityKey: () => launch.identityKey() === entry.identityKey ? entry.identityKey : null,
    launcher(args) {
      spawnedLaunchKey = sinceProbeCacheKey(launch, node, entry);
      return { command: node, spawnArgs: [...entry.baseArgs, ...args], shell: false };
    },
  };
  rpc = createRpcBridge({ runtime, launch: supervisedLaunch, isWin: false,
    autoRestart: false,
    env: { ...runtimeEnv, ELECTRON_RUN_AS_NODE: '1', PI_NO_CONTINUE: '1' }, projectLaunch: launchOptions,
    browserLaunch: runtimeBrowser && { ...runtimeBrowser, prepare: () => runtimeBrowser.prepare(context.getOwner?.()) },
    processLaunch: restricted ? null : managed,
    sessionChangeLaunch: restricted ? null : changes, toolLaunch, planLaunch: planBridge,
    editLaunch, htmlLaunch: htmlBridge, subagentLaunch: restricted ? null : subagentLaunch || nativeParent,
    spawnProcess: supervisor.spawnProcess,
    killProcessTree: supervisor.killProcessTree,
    captureProviderLaunch: (captureProviderLaunch || usesPromptAgentProfile) && (async scope => {
      const probe = promptProfileProbe = {};
      promptAgentProfile = null;
      const identity = launch.identityKey();
      const [existing, generation] = await Promise.all([
        captureProviderLaunch?.(scope, launch, entry),
        !restricted && usesPromptAgentProfile?.(scope) ? readPromptCredentialGeneration?.() : null,
      ]);
      if (promptProfileProbe === probe && !disposed && context.isCurrent() && launch.identityKey() === identity && generation) {
        promptAgentProfile = { identity, ...generation };
      }
      return existing;
    }),
    publish(event) {
      if (disposed || !context.isCurrent() || EXECUTION_OBSERVATIONS.has(event.type)) return;
      managed?.observe?.(event); changes?.observe(event); activity.observe(event);
      toolGuard?.observe(event);
      /* 编辑事务的接受证据：request 应答不广播，事件是超时后确认归属的补充。 */
      try { messageEdit?.observe(event, context.getOwner?.()?.sessionId || null); } catch { /* observation only */ }
      if (event.type === 'extension_ui_request' && typeof event.id === 'string') {
        if (approvals.size >= 32) approvals.delete(approvals.keys().next().value);
        approvals.set(event.id, { method: event.method,
          deadline: Number.isSafeInteger(event.approvalDeadline) ? event.approvalDeadline : null });
      }
      if (event.type === 'extension_ui_expired') {
        const approval = approvals.get(event.id);
        if (approval && (event.approvalDeadline == null || approval.deadline === event.approvalDeadline)) approvals.delete(event.id);
      }
      if (event.type === 'agent_settled' || event.type === 'stop_state' || event.type === 'bridge_status' && event.state !== 'ready') {
        lateEditAcceptGuard = null;
        pendingEditAcceptance?.resolve(false);
        pendingEditAcceptance = null;
      }
      if (event.type === 'agent_settled' || event.type === 'bridge_status' && event.state !== 'ready') approvals.clear();
      if (event.type === 'bridge_status') {
        if (event.state === 'ready') {
          const readyLaunchKey = sinceProbeCacheKey(launch, node, entry);
          verifiedLaunchKey = spawnedLaunchKey && readyLaunchKey === spawnedLaunchKey
            ? { bridgeRun: event.bridgeRun, key: readyLaunchKey }
            : null;
          if (resumeFile && preSpawnBaseline) {
            const frozen = verifyFrozenFileStampSync(
              preSpawnBaseline.real, resumeFile,
              { sessionIdentity: context.sessionIdentity || null },
              preSpawnBaseline.fileIdentity, preSpawnBaseline.stamp,
            );
            verifiedBaseline = frozen ? { bridgeRun: event.bridgeRun, ...preSpawnBaseline } : null;
          } else if (!resumeFile) {
            verifiedBaseline = { bridgeRun: event.bridgeRun, empty: true };
          } else {
            verifiedBaseline = null;
          }
        } else {
          verifiedBaseline = null;
          verifiedLaunchKey = null;
        }
      }
      // Ownership fields are generated on this side of the child protocol.
      const projected = projectProcessEvent(event);
      const { generationRequestId: _request, generationResult: _result, ...native } = projected;
      if (event.type === 'bridge_status' && event.state === 'ready' && (preferredModel || preferredThinking)) {
        void publishReadyAfterPreferences(native).catch(() => {});
        return;
      }
      // Compaction has its own allowlist. Its two no-op reasons would otherwise
      // be lost to generic normalization of the assistant's errorMessage.
      const observed = native.type === 'compaction_end' ? native : generation.observe(sanitizeModelEvent(native,
        event.type === 'response' && ['get_state', 'get_available_models', 'set_model', 'cycle_model'].includes(event.command) ? readModelsConfig() : null));
      const { pendingPrompt, runActive } = activity.state();
      // The host must have admitted a submitted turn, independently of the
      // native start/tool events emitted on the child protocol. Still feed
      // boundaries to the observer so no candidate can straddle a reset.
      const pr = observePullRequest?.(event, pendingPrompt && runActive ? context.getOwner?.() : null);
      emit(projectRuntimeEvent(observed, executionTools.observe(event)));
      if (pr) emit({ type: 'runtime_pull_request_observed', url: pr.url, bridgeRun: event.bridgeRun });
    },
  });
  function parentStop(cmd = {}) {
    generation.revokeReplay();
    const stopOriginal = () => rpc.abortAndWait(cmd);
    const stopParent = withParentStop || nativeParent?.stop;
    if (restricted || typeof stopParent !== 'function') return stopOriginal();
    let result;
    try { result = stopParent(stopOriginal); }
    catch (error) { return Promise.reject(error); }
    return Promise.resolve(result).then(result => {
      if (!result || typeof result !== 'object' || Array.isArray(result)
        || !result.parent || !['fulfilled','rejected'].includes(result.parent.status)
        || !Array.isArray(result.children) || !Object.hasOwn(result, 'closure')) throw fail('subagent_stop_unconfirmed');
      if (result.parent.status === 'rejected') throw result.parent.reason;
      if (!Object.hasOwn(result.parent, 'value')) throw fail('subagent_stop_unconfirmed');
      // The orchestration result owns child failures/closure; the adapter preserves
      // the exact existing parent RPC value and rejection contract for callers.
      return result.parent.value;
    });
  }
  // Admission may follow open() before asynchronous launch preparation even
  // installs the guard. Wait only for this child's control-plane startup, never
  // for its model turn; source capability and native hello remain mandatory.
  async function assertToolGuardReady() {
    const expected = { ...context.getOwner() }, guardRevision = toolGuard?.revision();
    const current = () => {
      const owner = context.getOwner();
      return !disposed && context.isCurrent() && guardRevision === toolGuard?.revision() && Object.entries(expected).every(([key, value]) =>
        key === 'sessionId' && value === null || owner[key] === value);
    };
    const deadline = Date.now() + 30000;
    while (current() && Date.now() < deadline && (rpc.getState().state === 'starting'
      || rpc.getState().state === 'ready' && !context.getOwner().sessionId)) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (!current()) throw fail('stale_runtime');
    if (!toolGuard || rpc.getState().state !== 'ready') throw fail('tool_guard_unavailable');
    const proof = await toolGuard.assertReady();
    if (!current() || typeof proof !== 'function' || !proof()) throw fail('stale_runtime');
    if (!toolGuard.ready(context.cwd, context.getOwner().sessionId)) throw fail('tool_guard_unavailable');
    const proven = captureGuard(context.getOwner().sessionId);
    return () => proof() && guardRevision === toolGuard.revision() && guardCurrent(proven) && rpc.getState().state === 'ready'
      && toolGuard.ready(context.cwd, proven.sessionId);
  }
  function sameProfile(left, right) {
    return left?.kind === right?.kind && left?.taskId === right?.taskId && left?.access === right?.access
      && left?.leaf === right?.leaf && Array.isArray(left?.builtinTools) && Array.isArray(right?.builtinTools)
      && left.builtinTools.length === right.builtinTools.length && left.builtinTools.every((tool, index) => tool === right.builtinTools[index]);
  }
  function taskSelectionCurrent(witness) {
    try {
      const state = rpc.getState();
      if (!restricted || disposed || witness.revision !== taskSelectionRevision || witness.callerCurrent() !== true
        || !context.isCurrent() || context.cwd !== witness.cwd
        || !sameOwner(ownerSnapshot(), witness.owner) || !sameProfile(resolveExecutionProfile(context, executionProfile), profile)
        || !witness.toolGuard() || witness.launchIdentity !== launch.identityKey()
        || witness.packageDir !== launch.packageDir() || witness.bridgeRun !== state.bridgeRun
        || witness.bridgeInstance !== state.bridgeInstance || witness.pid !== state.pid
        || state.state !== 'ready' || state.stop?.pending) return false;
      // captureCommandGuard binds the selection proof to the same Stop/run/session
      // generation as a future prompt. A Stop which starts and finishes between
      // two model RPC replies must still stale this proof.
      witness.stopGuard();
      const probe = probeSubagentModelSelection(witness.packageDir);
      return probe?.supported === true && probe.stamp === witness.stamp;
    } catch { return false; }
  }
  async function configureTaskSelection(selection, { isCurrent = () => true } = {}) {
    if (!restricted || !profile || typeof probeSubagentModelSelection !== 'function') throw fail('execution_profile_unavailable');
    // A failed or superseded reconfiguration may never leave an earlier model usable.
    const revision = ++taskSelectionRevision;
    taskSelectionReady = false;
    taskSelectionWitness = null;
    if (!selection || typeof selection !== 'object' || Array.isArray(selection)
      || Object.keys(selection).some(key => !['provider','modelId','thinkingLevel'].includes(key))
      || typeof selection.provider !== 'string' || !selection.provider || selection.provider.length > 128
      || typeof selection.modelId !== 'string' || !selection.modelId || selection.modelId.length > 256
      || !THINKING_LEVELS.includes(selection.thinkingLevel) || typeof isCurrent !== 'function') throw fail('model_selection_invalid');
    const requested = Object.freeze({ provider: selection.provider, modelId: selection.modelId, thinkingLevel: selection.thinkingLevel });
    let callerCurrent = false;
    try { callerCurrent = isCurrent() === true; } catch { /* fail closed */ }
    if (!callerCurrent) throw fail('stale_runtime');
    const toolGuardProof = await assertToolGuardReady();
    try { callerCurrent = isCurrent() === true; } catch { callerCurrent = false; }
    if (!callerCurrent) throw fail('stale_runtime');
    const owner = ownerSnapshot(), cwd = context.cwd, state = rpc.getState(), packageDir = launch.packageDir();
    const launchIdentity = launch.identityKey();
    if (state.state !== 'ready' || !state.piRunning || state.stop?.pending
      || typeof packageDir !== 'string' || !packageDir || typeof launchIdentity !== 'string' || !launchIdentity) {
      throw fail('model_selection_unconfirmed');
    }
    const initial = probeSubagentModelSelection(packageDir);
    if (initial?.supported !== true || typeof initial.stamp !== 'string' || !initial.stamp) throw fail('model_contract_unavailable');
    const stopGuard = rpc.captureCommandGuard({ type: 'prompt', message: '' });
    if (typeof stopGuard !== 'function') throw fail('model_selection_unconfirmed');
    const witness = { owner, cwd, stamp: initial.stamp, toolGuard: toolGuardProof, launchIdentity, packageDir,
      stopGuard, callerCurrent: isCurrent, bridgeRun: state.bridgeRun, bridgeInstance: state.bridgeInstance, pid: state.pid, revision };
    const assertCurrent = () => {
      let callerCurrent = false;
      try { callerCurrent = isCurrent() === true; } catch { /* fail closed */ }
      if (revision !== taskSelectionRevision || !callerCurrent || !taskSelectionCurrent(witness)) throw fail('stale_runtime');
    };
    assertCurrent();
    async function request(command) {
      assertCurrent();
      const result = await rpc.request(command, { timeoutMs: 5000, strict: true });
      assertCurrent();
      if (!result || Object.hasOwn(result, '__error')) throw fail('model_selection_unconfirmed');
      return result;
    }
    const models = await request({ type: 'get_available_models' });
    if (!Array.isArray(models.models) || !models.models.some(model => model?.provider === requested.provider && model?.id === requested.modelId)) {
      throw fail('model_selection_unavailable');
    }
    await request({ type: 'set_model', provider: requested.provider, modelId: requested.modelId });
    await request({ type: 'set_thinking_level', level: requested.thinkingLevel });
    const stateAfter = await request({ type: 'get_state' });
    if (stateAfter.model?.provider !== requested.provider || stateAfter.model?.id !== requested.modelId
      || stateAfter.thinkingLevel !== requested.thinkingLevel) throw fail('model_selection_unconfirmed');
    assertCurrent();
    taskSelectionWitness = witness;
    taskSelectionReady = true;
    return { ok: true, provider: requested.provider, modelId: requested.modelId, thinkingLevel: requested.thinkingLevel };
  }
  function assertTaskCommand(cmd) {
    if (!restricted) return;
    const turns = ['prompt','steer','follow_up'];
    if (![...turns, 'abort', 'extension_ui_response', ...TASK_READ_COMMANDS].includes(cmd?.type)) {
      throw fail('execution_profile_unavailable');
    }
    if (turns.includes(cmd.type) && (!taskSelectionReady || !taskSelectionWitness || !taskSelectionCurrent(taskSelectionWitness))) {
      throw fail('task_selection_unconfigured');
    }
  }
  return {
    assertToolGuardReady,
    markSessionEdits(status, exclusions) {
      if (!disposed && context.isCurrent()) edits?.markStatus(status, exclusions);
    },
    configureTaskSelection,
    captureCommandGuard: rpc.captureCommandGuard,
    providerLaunch: rpc.providerLaunch,
    providerLaunchCurrent: witness => witness?.binding.identity === launch.identityKey(),
    async promptSuggestionRoute(sessionId) {
      const profile = promptAgentProfile;
      if (!profile || launch.identityKey() !== profile.identity
        || disposed || !context.isCurrent() || !sessionId) return null;
      const before = rpc.getState();
      if (!before.piRunning || before.bridgeState !== 'ready' || before.stop?.pending) return null;
      const data = await rpc.request({ type: 'get_state' }, { timeoutMs: 1200, strict: true });
      const after = rpc.getState();
      const model = data?.model;
      if (disposed || !context.isCurrent() || !after.piRunning || after.bridgeRun !== before.bridgeRun
        || after.bridgeState !== 'ready' || after.stop?.pending || profile !== promptAgentProfile || launch.identityKey() !== profile.identity
        || data?.sessionId !== sessionId || data.isStreaming !== false || data.isCompacting !== false || data.pendingMessageCount !== 0
        || typeof model?.provider !== 'string' || typeof model.id !== 'string' || typeof model.api !== 'string'
        || typeof model.baseUrl !== 'string') return null;
      return { providerId: model.provider, modelId: model.id, api: model.api, baseUrl: model.baseUrl, native: profile.native, stamp: profile.stamp };
    },
    providerRead: type => {
      if (restricted && !TASK_READ_COMMANDS.includes(type)) throw fail('execution_profile_unavailable');
      return rpc.request({ type }, { timeoutMs: 3000, strict: true });
    },
    providerSession: (state, identity) => runtimeSessionWitnessAsync(state, sessions.resolveByUuidAsync, identity),
    start: async () => {
      preSpawnBaseline = null;
      verifiedBaseline = null;
      if (resumeFile) {
        if (!context.isCurrent() || !await resumeCurrent(resumeFile) || !context.isCurrent()) throw fail('session_unavailable');
        preSpawnBaseline = await captureNativeSessionBaseline(resumeFile, {
          sessionId: context.sessionId, cwd: context.cwd, sessionIdentity: resumeIdentity,
        });
        if (!context.isCurrent()) { preSpawnBaseline = null; throw fail('session_unavailable'); }
        return rpc.restart({ sessionPath: resumeFile });
      }
      const result = await rpc.start();
      /* 新建会话的 HTTP start 等待这里；rpc.start() 对 spawn 失败给出结构化
       * 结果，不能让它继续以「已启动」返回。历史恢复仍走事件推进。 */
      if (result?.ok === false && result.code === 'runtime_start_failed') throw fail('runtime_start_failed');
    },
    executionBranch: (scope, branchEpoch, detailTarget, onVerifiedPath) => readExecutionBranch({
      scope, branchEpoch, detailTarget, onVerifiedPath,
      readState: () => rpc.request({ type: 'get_state' }, { timeoutMs: 3000, strict: true }),
      readEntries: options => rpc.request(
        typeof options?.since === 'string' && options.since
          ? { type: 'get_entries', since: options.since }
          : { type: 'get_entries' },
        { timeoutMs: 3000, strict: true },
      ),
      isCurrent: expected => !disposed && context.isCurrent() && expected.kind === 'runtime' &&
        Object.entries(expected.owner).every(([key, value]) => context.getOwner?.()?.[key] === value),
    }),
    readBranchState: () => {
      if (disposed || !context.isCurrent()) return Promise.resolve(null);
      return rpc.request({ type: 'get_state' }, { timeoutMs: 3000, strict: true });
    },
    probeEntriesSince: async () => {
      if (disposed || !context.isCurrent()) return false;
      const bridgeRun = rpc.getState().bridgeRun;
      const expectedKey = verifiedLaunchKey?.bridgeRun === bridgeRun ? verifiedLaunchKey.key : null;
      const currentKey = sinceProbeCacheKey(launch, node, entry);
      // Fail closed if Pi on disk drifted after this live process spawned.
      if (!expectedKey || !currentKey || currentKey !== expectedKey) return false;
      const supported = await probeGetEntriesSince({
        key: currentKey,
        node, entry, cwd: context.cwd, env: runtimeEnv, supervisor,
        isDisposed: () => disposed || !context.isCurrent(),
      });
      if (!supported || disposed || !context.isCurrent()) return false;
      return rpc.getState().bridgeRun === bridgeRun && sinceProbeCacheKey(launch, node, entry) === expectedKey;
    },
    getBranchBaseline: () => {
      if (disposed || !context.isCurrent() || !verifiedBaseline) return null;
      return verifiedBaseline.bridgeRun === rpc.getState().bridgeRun ? verifiedBaseline : null;
    },
    readInitialEntries: ({ maxResponseBytes = MAX_LIVE_DELTA_BYTES } = {}) => {
      if (disposed || !context.isCurrent()) return Promise.resolve(null);
      return rpc.request({ type: 'get_entries' }, { timeoutMs: 3000, strict: true, maxResponseBytes });
    },
    readEntriesSince: (since, { maxResponseBytes = MAX_LIVE_DELTA_BYTES } = {}) => {
      if (disposed || !context.isCurrent() || typeof since !== 'string' || !since || since.length > 160) {
        return Promise.resolve(null);
      }
      return rpc.request({ type: 'get_entries', since }, { timeoutMs: 3000, strict: true, maxResponseBytes });
    },
    confirmCompactionStop: rpc.confirmCompactionStop, retireCompaction: rpc.retireCompaction,
    prepareShutdown(active) {
      runtime.setShuttingDown(true);
      return rpc.prepareShutdown(active || Boolean(activity.busy()) || rpc.updateBusy());
    },
    lostRunner: rpc.lostRunner,
    getState: rpc.getState, request: async (cmd, options) => {
      if (disposed || !context.isCurrent()) throw fail('stale_runtime');
      if (cmd?.type === 'abort') return parentStop(cmd);
      assertTaskCommand(cmd);
      const result = await rpc.request(cmd, options);
      if (disposed || !context.isCurrent()) throw fail('stale_runtime');
      if (!result) throw fail('pi_request_unconfirmed');
      // Private RPC requests encode native failure as __error. Never turn that
      // object into a successful public model/state read or expose its text.
      if (Object.hasOwn(result, '__error')) {
        // Only this private export command may classify known empty sessions.
        // Keep native error text and paths inside the RPC adapter.
        throw fail(cmd.type === 'export_html' && EMPTY_EXPORT_ERRORS.has(result.__error) ? 'empty_session' : 'pi_request_failed');
      }
      const data = projectRuntimeEvent(generation.observe(sanitizeModelEvent({ type: 'response', command: cmd.type, success: true, data: result },
        ['get_state', 'get_available_models'].includes(cmd.type) ? readModelsConfig() : null))).data;
      // Registry and review authority still compare the native locator on the server.
      if (cmd.type === 'get_state' && typeof result.sessionFile === 'string') data.sessionFile = result.sessionFile;
      return data;
    },
    revokeFallback: generation.revokeReplay,
    async send(cmd, { requestConnected = () => true, beforeSend = () => {} } = {}) {
      if (disposed || !context.isCurrent()) throw fail('stale_runtime');
      if (!requestConnected()) throw fail('cancelled');
      if (cmd?.type === 'abort') return parentStop(cmd);
      assertTaskCommand(cmd);
      const admissionGuard = rpc.captureCommandGuard(cmd);
      let guardProof = null;
      if (context.workspace?.workspaceId?.startsWith('project-') && ['prompt','steer','follow_up'].includes(cmd.type)) {
        if (!toolGuard) throw fail('tool_guard_unavailable');
        guardProof = await assertToolGuardReady();
      }
      if (changes && cmd.type === 'prompt' && cmd.message?.trim() === '/gui-capture disable') {
        if (!requestConnected()) throw fail('cancelled');
        return changes.disable();
      }
      if (['prompt', 'steer', 'follow_up'].includes(cmd.type)) await changes?.assertReady();
      if (disposed || !context.isCurrent() || guardProof && !guardProof()) throw fail('stale_runtime');
      assertTaskCommand(cmd);
      admissionGuard?.();
      cmd = { ...cmd, id: typeof cmd.id === 'string' ? cmd.id : randomUUID() };
      let approvalResponse = null;
      const requirePendingApproval = () => {
        const approval = approvals.get(cmd.id);
        if (!approval || approval !== approvalResponse
          || approval.deadline !== (cmd.approvalDeadline ?? null)) throw fail('stale_approval');
        if (approval.deadline !== null && Date.now() >= approval.deadline) {
          if (approvals.get(cmd.id) === approval) approvals.delete(cmd.id);
          emit({ type: 'extension_ui_expired', id: cmd.id, approvalDeadline: approval.deadline,
            bridgeRun: rpc.getState().bridgeRun });
          throw fail('stale_approval');
        }
      };
      if (cmd.type === 'extension_ui_response') {
        approvalResponse = approvals.get(cmd.id);
        requirePendingApproval();
      }
      if (!requestConnected()) throw fail('cancelled');
      generation.guardCommand(cmd);
      if (['prompt', 'steer', 'follow_up'].includes(cmd.type)) mutationAdmission?.assertAllowed(context.cwd);
      const { __fallbackOwner, ...wire } = cmd;
      // The Registry promotes an unsent draft only after all asynchronous
      // admission finished. Keep this synchronous and adjacent to the write.
      beforeSend();
      if (approvalResponse) requirePendingApproval();
      const result = rpc.send(wire);
      if (approvalResponse && approvals.get(cmd.id) === approvalResponse) approvals.delete(cmd.id);
      generation.noteCommandAccepted(cmd); activity.noteCommandAccepted(cmd);
      const submission = executionSubmission(cmd);
      if (submission) emit({ ...submission, bridgeRun: rpc.getState().bridgeRun });
      if (['prompt','steer','follow_up'].includes(cmd.type)) toolGuard?.resume();
      return result;
    },
    abortAndWait: cmd => parentStop(cmd), activity, managed, changes, toolGuard,
    messageEdit,
    messageEditCommand: () => restricted ? null : editLaunch.command(),
    messageEditToken: () => restricted ? null : editLaunch.token(),
    async messageEditPrepareSend() {
      if (restricted) return { ok: false, code: 'execution_profile_unavailable' };
      if (disposed || !context.isCurrent()) return { ok: false, code: 'stale_runtime' };
      try {
        if (context.workspace?.workspaceId?.startsWith('project-') && toolGuard) await assertToolGuardReady();
        if (context.workspace?.workspaceId?.startsWith('project-') && !toolGuard) return { ok: false, code: 'tool_guard_unavailable' };
        await changes?.assertReady?.();
        if (disposed || !context.isCurrent()) throw fail('stale_runtime');
        mutationAdmission?.assertAllowed(context.cwd);
        return { ok: true };
      } catch (error) {
        return { ok: false, code: error?.code || 'edit_unavailable' };
      }
    },
    messageEditNoteAccepted(requestId, { active = false } = {}) {
      /* 仅当该次编辑 prompt 仍在运行（active===true）、当前没有 Stop 屏障、
       * 且发送时捕获的命令守卫仍有效（中间未发生过 Stop / bridge 换代）时，
       * 才恢复 toolGuard；已 settled 或经历过 Stop 时绝不解除暂停。 */
      const entry = lateEditAcceptGuard;
      if (!entry || entry.requestId !== requestId || !active || disposed || !context.isCurrent()) return false;
      if (rpc.getState().stop?.pending) { lateEditAcceptGuard = null; return false; }
      try {
        entry.guard?.();
      } catch {
        lateEditAcceptGuard = null;
        return false;
      }
      lateEditAcceptGuard = null;
      try { return toolGuard?.resume() === true; } catch { return false; }
    },
    async messageEditRequest(cmd, executionEdit = null) {
      if (restricted) return { ok: false, code: 'execution_profile_unavailable' };
      if (disposed || !context.isCurrent()) return { ok: false, code: 'stale_runtime', unknown: true };
      const { __messageEditNav, ...wire } = cmd || {};
      const nav = __messageEditNav === true;
      const admissionGuard = nav ? null : rpc.captureCommandGuard(wire);
      let guardProof = null;
      /* 导航命令只是移动 leaf，不开 run；真正的重发 prompt 必须走与普通
       * prompt 相同的工具闸门、变更采集闸门与互斥写入闸门，不能借编辑通道
       * 绕过权限/审批或与文件撤销并发。 */
      try {
        if (!nav && wire?.type === 'prompt') {
          if (context.workspace?.workspaceId?.startsWith('project-') && toolGuard) guardProof = await assertToolGuardReady();
          if (context.workspace?.workspaceId?.startsWith('project-') && !toolGuard) return { ok: false, code: 'tool_guard_unavailable' };
          await changes?.assertReady?.();
          if (disposed || !context.isCurrent() || guardProof && !guardProof()) throw fail('stale_runtime');
          admissionGuard?.();
          generation.guardCommand(wire);
          mutationAdmission?.assertAllowed(context.cwd);
        }
      } catch (error) {
        return { ok: false, code: error?.code || 'edit_unavailable' };
      }
      // A lost navigation response cannot prove the old leaf is still active.
      if (nav) {
        const boundary = { type: 'execution_branch', bridgeRun: rpc.getState().bridgeRun };
        executionTools.observe(boundary);
        emit(boundary);
      }
      if (!nav && wire?.type === 'prompt' && executionEdit?.requestId) {
        lateEditAcceptGuard = { requestId: executionEdit.requestId, guard: admissionGuard };
      }
      /* 重发 prompt 在真实 Pi 1.8 里会执行 auth 校验与 before_agent_start 钩子，
       * 给足 30s 超时（与 collab 生成一致），避免正常冷认证误超时进入 acceptance_unknown。 */
      const timeoutMs = !nav && wire?.type === 'prompt' ? 30000 : undefined;
      const ack = timeoutMs && guardProof ? Promise.withResolvers() : null;
      if (ack) pendingEditAcceptance = ack;
      try {
        const result = await rpc.request(wire, timeoutMs ? { timeoutMs } : undefined);
        if (disposed || !context.isCurrent()) return { ok: false, code: 'stale_runtime', unknown: true };
        if (result === null) return { ok: false, code: 'pi_timeout', unknown: true };
        if (Object.hasOwn(result, '__error')) {
          if (lateEditAcceptGuard?.requestId === executionEdit?.requestId) lateEditAcceptGuard = null;
          return { ok: false, code: result.__code || 'pi_request_failed', unknown: false };
        }
        if (!nav && wire?.type === 'prompt' && result.disposition === 'started') {
          if (lateEditAcceptGuard?.requestId === executionEdit?.requestId) lateEditAcceptGuard = null;
          const submission = executionSubmission({ ...wire, id: executionEdit?.requestId }, executionEdit?.targetEntryId);
          if (submission) emit({ ...submission, bridgeRun: rpc.getState().bridgeRun });
          generation.noteCommandAccepted(wire);
          activity.noteCommandAccepted(wire);
          if (!rpc.getState().stop?.pending && (!ack || pendingEditAcceptance === ack)) {
            try {
              admissionGuard?.();
              if ((!guardProof || guardProof()) && toolGuard?.resume()) ack?.resolve(true);
            } catch { /* Stop occurred during prompt reply */ }
          }
        }
        return { ok: true, data: result };
      } finally {
        if (pendingEditAcceptance === ack) pendingEditAcceptance = null;
        ack?.resolve(false);
      }
    },
    async sessionLocator(state, { requireExisting = false, onIdentity = null } = {}) {
      // Registry intentionally revokes ordinary commands while it owns a native
      // branch. Locate that branch under its own proof, without allowing a
      // normal lookup already waiting on I/O to acquire branch authority.
      const normal = context.isCurrent() === true, branching = context.isBranchCurrent?.() === true;
      const expectedOwner = { ...(context.getOwner?.() || context.owner) };
      const current = () => !disposed && normal !== branching
        && context.isCurrent() === normal && (context.isBranchCurrent?.() === true) === branching
        && Object.entries(expectedOwner).every(([key, value]) => (context.getOwner?.() || context.owner)?.[key] === value);
      if (!current()) return null;
      const { sessionId, sessionFile } = state;
      const target = await resolveNative(sessionId, sessionFile, true);
      if (!current()) return null;
      let file = null;
      if (target && (!sessionFile || path.resolve(target.file) === path.resolve(sessionFile))) {
        if (linuxProject) {
          if (!currentLinuxHistory(target.file, target.sessionIdentity)) throw fail('session_unavailable');
          onIdentity?.(target.sessionIdentity);
          file = target.file;
        } else file = fs.realpathSync(target.file);
      }
      // Normal binding can precede Pi's first flush. Explicit restart cannot
      // abandon the current child if the next launch would require a file.
      if (requireExisting && !file) throw fail('session_unavailable');
      return file;
    },
    async branchNative(command, source) {
      if (restricted || !context.isBranchCurrent?.() || rpc.updateBusy()) return { unchanged: true, code: 'runtime_busy' };
      const request = cmd => rpc.request(cmd, { timeoutMs: 8000 });
      const before = await request({ type: 'get_state' });
      if (!context.isBranchCurrent() || before?.sessionId !== source.sessionId
        || !before.sessionFile || path.resolve(before.sessionFile) !== source.sessionLocator
        || before.isStreaming || before.isCompacting || before.pendingMessageCount > 0) return { unchanged: true, code: 'stale_session' };
      const result = await request(command);
      const after = await request({ type: 'get_state' });
      if (!context.isBranchCurrent() || !after?.sessionId || !after.sessionFile) throw fail('branch_unconfirmed');
      if (after.sessionId === before.sessionId && after.sessionFile === before.sessionFile) {
        if (result?.cancelled === true) return { unchanged: true, code: 'cancelled' };
        if (result?.__error) return { unchanged: true, code: 'pi_request_failed' };
      }
      if (!result || result.__error || result.cancelled
        || !/^[a-f\d-]{36}$/i.test(after.sessionId)
        || after.sessionId === before.sessionId || after.sessionFile === before.sessionFile
        || path.dirname(after.sessionFile) !== path.dirname(before.sessionFile)) throw fail('branch_unconfirmed');
      return { state: after };
    },
    cleanupConfirmed: () => cleanup,
    cleanupState: () => cleanup ? 'completed' : disposal ? 'cleaning' : cleanupFailed ? 'failed' : 'idle',
    updateBusy: () => rpc.updateBusy(),
    dispose() {
      if (disposal) return disposal;
      if (!disposed) {
        disposed = true; taskSelectionRevision++; taskSelectionReady = false; taskSelectionWitness = null;
        runtime.setShuttingDown(true);
        // The original transaction remains the only recovery authority after owner revocation.
        messageEdit?.dispose?.({ preserveTransactions: true });
      }
      cleanupFailed = false;
      disposal = (async () => {
        // Wait for every sibling before permitting a retry; never overlap two cleanup attempts.
        const results = await Promise.allSettled([
          cleanResource('rpc', () => rpc.stop()),
          cleanResource('supervisor', () => supervisor.dispose()),
          cleanResource('managed', () => managed?.dispose?.()),
          cleanResource('browser', () => restricted ? null : browser?.dispose?.()),
          cleanResource('changes', () => changes?.dispose()),
          cleanResource('toolGuard', () => toolGuard?.dispose()),
          cleanResource('html', () => htmlBridge?.dispose()),
        ]);
        if (results.some(result => result.status === 'rejected')) throw fail('cleanup_pending');
        await cleanResource('writers', () => changes?.confirmWritersStopped());
        await cleanResource('toolLeases', () => toolGuard?.confirmCleanup());
        await cleanResource('prompt', () => {
          if (promptFile) { fs.rmSync(promptFile, { force: true }); fs.rmdirSync(promptDir); }
        });
        cleanup = true;
      })().catch(() => {
        cleanupFailed = true; disposal = null;
        throw fail('cleanup_pending');
      });
      return disposal;
    },
  };
}
