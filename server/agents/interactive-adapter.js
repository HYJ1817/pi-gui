import { randomUUID } from 'node:crypto';
import { consumeExternalProfile, cliLaunch } from './external-profile.js';
import { check, fault, hash } from './pi-interactive-scope.js';

const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const fields = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).every(key => keys.includes(key));

// Project only assistant text. Native tools run inside the CLI; their arguments,
// results, system prompts and thinking do not become chat text or diagnostics.
export function cliEvents(agent, model, emit, version, { fullAccess = false, resumeThreadId } = {}) {
  let session, observedModel, stepTerminal, answer = '', terminal, user = false, reportedError = false;
  const matchesModel = observed => observedModel ? observed === observedModel : observed === model ||
    fullAccess && typeof observed === 'string' && observed.trim() &&
      (['native/default', 'default'].includes(model) || agent === 'claude' &&
        // Claude aliases can resolve to a custom provider's model ID.
        // Subsequent events remain bound to the model reported at init.
        (['sonnet', 'opus', 'haiku'].includes(model.replace(/\[1m\]$/, '')) ||
          model.endsWith('[1m]') && observed === model.slice(0, -4)));
  const matchesVersion = observed => version === null
    ? fullAccess ? typeof observed === 'string' && !!observed : /^2\.1\.\d+$/.test(observed)
    : !observed || observed === version;
  function append(text) {
    check(typeof text === 'string' && !text.includes('\0') &&
      Buffer.byteLength(answer + text) <= (fullAccess ? 1024 * 1024 : 32768), 'output_limit');
    answer += text;
    if (text) emit('delta', { text });
  }
  function line(raw) {
    const frame = JSON.parse(raw);
    const { type } = frame;
    const id = agent === 'opencode' ? frame.sessionID : frame.session_id;
    check(!id || !session || session === id, 'unexpected_event');
    if (terminal && fullAccess && agent === 'claude' &&
        ['rate_limit_event', 'system', 'tool_progress', 'tool_use_summary', 'prompt_suggestion'].includes(type)) return;
    check(!terminal, 'unexpected_event');
    if (!session) {
      check(identifier(id) && (!resumeThreadId || id === resumeThreadId), 'binding_mismatch');
      if (agent === 'opencode') check(type === 'step_start', 'unexpected_event');
      else {
        check(matchesModel(frame.model) && (agent === 'gemini' ? type === 'init' :
          type === 'system' && frame.subtype === 'init' &&
          matchesVersion(frame.claude_code_version) &&
          Array.isArray(frame.tools) && (fullAccess || !frame.tools.length)), 'binding_mismatch');
      }
      session = id;
      observedModel = frame.model;
      emit('accepted');
      return;
    }
    if (agent === 'gemini') {
      if (type === 'message' && frame.role === 'user' && !user && !answer) { user = true; return; }
      if (type === 'message' && frame.role === 'assistant' && user && frame.delta === true) return append(frame.content);
      if (fullAccess && ['tool_use', 'tool_result'].includes(type)) return;
      if (type === 'result' && ['success', 'error'].includes(frame.status)) {
        check(!reportedError || frame.status === 'error', 'unexpected_event');
        terminal = frame.status === 'success' ? 'completed' : 'failed';
        return;
      }
      if (type === 'error' && frame.severity === 'warning') return;
      if (type === 'error' && frame.severity === 'error') { reportedError = true; return; }
    } else if (agent === 'claude') {
      check(id === session, 'binding_mismatch');
      if (type === 'assistant') {
        check(matchesModel(frame.message?.model) && Array.isArray(frame.message.content), 'binding_mismatch');
        for (const part of frame.message.content) {
          if (part.type === 'text') append(part.text);
          else check(['thinking', 'redacted_thinking', ...(fullAccess ? ['tool_use', 'server_tool_use',
            'web_search_tool_result', 'web_fetch_tool_result'] : [])].includes(part.type), 'unexpected_event');
        }
        return;
      }
      if (type === 'rate_limit_event') return;
      if (fullAccess && ['user', 'system', 'tool_progress', 'tool_use_summary', 'auth_status',
        'prompt_suggestion'].includes(type)) return;
      if (type === 'result') {
        if (frame.is_error === true) { terminal = 'failed'; return; }
        check(frame.subtype === 'success' && frame.is_error === false &&
          typeof frame.result === 'string' && (fullAccess || !answer || frame.result === answer), 'binding_mismatch');
        if (!answer) append(frame.result);
        terminal = 'completed';
        return;
      }
    } else if (agent === 'opencode') {
      check(id === session && (!frame.part?.sessionID || frame.part.sessionID === session), 'binding_mismatch');
      if (type === 'text' && frame.part?.type === 'text') return append(frame.part.text);
      if (fullAccess && type === 'step_start') { stepTerminal = undefined; return; }
      if (fullAccess && ['tool_use', 'reasoning'].includes(type)) return;
      if (fullAccess && type === 'step_finish') {
        const { reason } = frame.part ?? {};
        check(['stop', 'length', 'tool-calls', 'content-filter', 'error', 'unknown'].includes(reason), 'unexpected_event');
        stepTerminal = reason === 'error' ? 'failed' :
          ['stop', 'length', 'content-filter'].includes(reason) ? 'completed' : undefined;
        return;
      }
      if (type === 'step_finish' && frame.part?.reason === 'stop') { terminal = 'completed'; return; }
      if (type === 'error') { terminal = 'failed'; return; }
    }
    check(false, 'unexpected_event');
  }
  return { line, finish(code, cancelled) {
    check(session, 'unknown');
    if (fullAccess && agent === 'opencode') terminal ??= stepTerminal;
    const binding = fullAccess ? { nativeThreadId: session } : {};
    if (cancelled && code !== 0) return { status: 'interrupted', text: '', ...binding };
    if (terminal === 'failed') return { status: 'failed', text: '', ...binding };
    check(code === 0 && terminal === 'completed' && (fullAccess || answer.trim()), 'unknown');
    return { status: terminal, text: answer, ...binding };
  } };
}

// Local IDs correlate a fresh turn until the CLI proves its native session.
// Main chat keeps that native binding for subsequent turns and process restarts.
export function createAdapterInteractive(agent, { cwd, profile, instanceId, onEvent },
  { supervisorFactory, launchOwnedProcess, prepare = cliLaunch } = {}) {
  check(identifier(instanceId), 'invalid_instance');
  const owner = consumeExternalProfile(agent, profile, cwd);
  const { model, fullAccess } = owner;
  let nativeThreadId = owner.resumeThreadId;
  let threadId, active, closing, supervisor, closed = false, used = false, seq = 0;
  const guard = (action, extra) => owner.authorize(action, instanceId, extra);
  async function probe() {
    if (closed) return { available: false, reason: 'closed', models: [] };
    guard('catalog');
    return { available: true, models: [{ id: model, name: model }], evidence: {
      source: agent, transport: 'cli', scope: 'dedicated', configured: true, production: true,
      account: 'unknown', handshake: 'unknown', version: owner.entry.version, ...(fullAccess && { fullAccess: true }) } };
  }
  async function start(input) {
    check(!closed && !threadId && fields(input, ['model', 'threadId']), 'invalid_input');
    check(fullAccess ? (input.threadId ?? undefined) === owner.resumeThreadId : input.threadId == null, 'thread_mismatch');
    check(input.model === model, 'model_unavailable');
    guard('start');
    threadId = input.threadId ?? randomUUID();
    return { model, threadId };
  }
  async function run(work, text) {
    const emit = (type, details) => {
      try {
        const observed = onEvent?.({ source: agent, scope: 'dedicated', instanceId, threadId,
          turnId: work.turnId, seq: ++seq, type, ...details });
        if (observed?.then) Promise.resolve(observed).catch(() => {});
      } catch { /* The receipt and process lifetime belong to the driver. */ }
    };
    const events = cliEvents(agent, model, emit, owner.entry.version, { fullAccess, resumeThreadId: nativeThreadId });
    let spec, child;
    try {
      spec = prepare({ ...owner, resumeThreadId: nativeThreadId });
      guard('launch');
      supervisor ??= supervisorFactory({ inputLimit: fullAccess ? 1024 * 1024 : 64000,
        launch: (launchSpec, options) => launchOwnedProcess(launchSpec, { ...options, envSource: spec.env }) });
      child = supervisor.spawnProcess(spec.command, spec.args, { cwd, inputEOF: true, env: spec.child });
    } catch { throw fault('cli_not_sent'); }
    const exit = Promise.withResolvers();
    const stop = () => supervisor.killProcessTree(child).catch(() => exit.reject(fault('cleanup_pending', 'unknown')));
    let buffer = '', bytes = 0, failure, sent = false;
    let commandExited = false;
    const fail = () => { if (!commandExited && !failure) { failure = true; void stop(); } };
    child.once('spawn', () => {
      if (work.cancelled || closing || failure) return void stop();
      try {
        guard('turn', { threadId, turnId: work.turnId, inputDigest: hash(text) });
        sent = true;
        child.stdin.end(text);
      } catch { fail(); }
    });
    child.on('error', fail);
    child.stderr.resume();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (failure || work.cancelled) return;
      try {
        bytes += Buffer.byteLength(chunk);
        check(sent && bytes <= (fullAccess ? 32 * 1024 * 1024 : 1024 * 1024), 'output_limit');
        buffer += chunk;
        let split;
        while ((split = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, split);
          buffer = buffer.slice(split + 1);
          if (line.trim()) events.line(line);
        }
      } catch { fail(); }
    });
    child.once('commandExit', code => { commandExited = true; exit.resolve(code); });
    child.once('close', () => exit.resolve(null));
    work.stop = stop;
    const timer = fullAccess ? undefined : setTimeout(fail, 120000);
    try {
      const code = await exit.promise;
      check(!failure && sent, 'unavailable');
      if (buffer.trim() && !work.cancelled) events.line(buffer);
      const result = events.finish(code, work.cancelled);
      if (result.nativeThreadId) nativeThreadId = result.nativeThreadId;
      emit('terminal', { status: result.status });
      return { ...result, turnId: work.turnId };
    } catch {
      throw fault(sent ? 'unknown' : 'cli_not_sent', sent ? 'unknown' : 'not_sent');
    } finally { clearTimeout(timer); }
  }
  async function turn(input) {
    check(threadId && !closed && !active && (fullAccess || !used), 'turn_consumed');
    check(fields(input, ['text']) && typeof input.text === 'string' && input.text.trim() &&
      (fullAccess || !/^\s*[/!@]/.test(input.text)) && !input.text.includes('\0') &&
      Buffer.byteLength(input.text) <= (fullAccess ? 1024 * 1024 : 64000), 'invalid_input');
    // Gemini expands @ references before its policy engine sees a tool.
    check(fullAccess || agent !== 'gemini' || !input.text.includes('@'), 'permission_denied');
    guard('interactive');
    used = true;
    const work = active = { turnId: randomUUID() };
    work.done = run(work, input.text).finally(() => { active = null; });
    return work.done;
  }
  async function interrupt() {
    const work = active;
    if (!work) return { status: 'idle' };
    work.cancelled = true;
    void work.stop?.();
    const { turnId, status } = await work.done;
    return { turnId, status };
  }
  function close() {
    closed = true;
    closing ??= Promise.resolve().then(async () => {
      if (active) await interrupt().catch(() => {});
      try {
        await supervisor?.dispose();
        return { instanceId, cleanup: 'confirmed', exited: true };
      } catch { closing = null; throw fault('cleanup_pending', 'unknown'); }
    });
    return closing;
  }
  return { probe, start, turn, interrupt, close };
}
