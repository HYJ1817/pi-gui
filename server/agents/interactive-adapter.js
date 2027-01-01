import { randomUUID } from 'node:crypto';
import { consumeExternalProfile, cliLaunch } from './external-profile.js';
import { check, fault, hash } from './pi-interactive-scope.js';

const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const fields = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).every(key => keys.includes(key));

// Project only assistant text. Never expose raw JSON, system prompts, user
// echoes, stderr, tool arguments, thinking or the provider's native session ID.
export function cliEvents(agent, model, emit, version) {
  let session, answer = '', terminal, user = false, reportedError = false;
  function append(text) {
    check(typeof text === 'string' && !text.includes('\0') && Buffer.byteLength(answer + text) <= 32768, 'output_limit');
    answer += text;
    if (text) emit('delta', { text });
  }
  function line(raw) {
    const frame = JSON.parse(raw);
    const { type } = frame;
    const id = agent === 'opencode' ? frame.sessionID : frame.session_id;
    check(!terminal && (!id || !session || session === id), 'unexpected_event');
    if (!session) {
      check(identifier(id), 'binding_mismatch');
      if (agent === 'opencode') check(type === 'step_start', 'unexpected_event');
      else {
        check(frame.model === model && (agent === 'gemini' ? type === 'init' :
          type === 'system' && frame.subtype === 'init' &&
          (version === null ? /^2\.1\.\d+$/.test(frame.claude_code_version) :
            !frame.claude_code_version || frame.claude_code_version === version) && Array.isArray(frame.tools) && !frame.tools.length), 'binding_mismatch');
      }
      session = id;
      emit('accepted');
      return;
    }
    if (agent === 'gemini') {
      if (type === 'message' && frame.role === 'user' && !user && !answer) { user = true; return; }
      if (type === 'message' && frame.role === 'assistant' && user && frame.delta === true) return append(frame.content);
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
        check(frame.message?.model === model && Array.isArray(frame.message.content), 'binding_mismatch');
        for (const part of frame.message.content) {
          if (part.type === 'text') append(part.text);
          else check(['thinking', 'redacted_thinking'].includes(part.type), 'unexpected_event');
        }
        return;
      }
      if (type === 'rate_limit_event') return;
      if (type === 'result') {
        if (frame.is_error === true) { terminal = 'failed'; return; }
        check(frame.subtype === 'success' && frame.is_error === false &&
          typeof frame.result === 'string' && (!answer || frame.result === answer), 'binding_mismatch');
        if (!answer) append(frame.result);
        terminal = 'completed';
        return;
      }
    } else if (agent === 'opencode') {
      check(id === session && (!frame.part?.sessionID || frame.part.sessionID === session), 'binding_mismatch');
      if (type === 'text' && frame.part?.type === 'text') return append(frame.part.text);
      if (type === 'step_finish' && frame.part?.reason === 'stop') { terminal = 'completed'; return; }
      if (type === 'error') { terminal = 'failed'; return; }
    }
    check(false, 'unexpected_event');
  }
  return { line, finish(code, cancelled) {
    check(session, 'unknown');
    if (cancelled && code !== 0) return { status: 'interrupted', text: '' };
    if (terminal === 'failed') return { status: 'failed', text: '' };
    check(code === 0 && terminal === 'completed' && answer.trim(), 'unknown');
    return { status: terminal, text: answer };
  } };
}

// A one-shot CLI has no resumable native binding. Local IDs correlate this
// isolated turn. Acceptance is emitted only after a native protocol frame.
export function createAdapterInteractive(agent, { cwd, profile, instanceId, onEvent },
  { supervisorFactory, launchOwnedProcess, prepare = cliLaunch } = {}) {
  check(identifier(instanceId), 'invalid_instance');
  const owner = consumeExternalProfile(agent, profile, cwd);
  const { model } = owner;
  let threadId, active, closing, supervisor, closed = false, used = false, seq = 0;
  const guard = (action, extra) => owner.authorize(action, instanceId, extra);
  async function probe() {
    if (closed) return { available: false, reason: 'closed', models: [] };
    guard('catalog');
    return { available: true, models: [{ id: model, name: model }], evidence: {
      source: agent, transport: 'cli', scope: 'dedicated', configured: true, production: true,
      account: 'unknown', handshake: 'unknown', version: owner.entry.version } };
  }
  async function start(input) {
    check(!closed && !threadId && fields(input, ['model', 'threadId']), 'invalid_input');
    check(input.threadId == null, 'thread_mismatch');
    check(input.model === model, 'model_unavailable');
    guard('start');
    threadId = randomUUID();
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
    const events = cliEvents(agent, model, emit, owner.entry.version);
    let spec, child;
    try {
      spec = prepare(owner);
      guard('launch');
      supervisor = supervisorFactory({ inputLimit: 64000,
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
        check(sent && bytes <= 1024 * 1024, 'output_limit');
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
    const timer = setTimeout(fail, 120000);
    try {
      const code = await exit.promise;
      check(!failure && sent, 'unavailable');
      if (buffer.trim() && !work.cancelled) events.line(buffer);
      const result = events.finish(code, work.cancelled);
      emit('terminal', { status: result.status });
      return { ...result, turnId: work.turnId };
    } catch {
      throw fault(sent ? 'unknown' : 'cli_not_sent', sent ? 'unknown' : 'not_sent');
    } finally { clearTimeout(timer); }
  }
  async function turn(input) {
    check(threadId && !closed && !used, 'turn_consumed');
    check(fields(input, ['text']) && typeof input.text === 'string' && input.text.trim() &&
      !/^\s*[/!@]/.test(input.text) && !input.text.includes('\0') && Buffer.byteLength(input.text) <= 64000, 'invalid_input');
    // Gemini expands @ references before its policy engine sees a tool.
    check(agent !== 'gemini' || !input.text.includes('@'), 'permission_denied');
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
