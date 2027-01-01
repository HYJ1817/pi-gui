// App Server 0.180.0 stdio uses LF-delimited JSON-RPC without a jsonrpc field.
// Never copy stderr, remote error text, IDs from unknown methods or payloads to diagnostics.
import { jobProof } from './codex-windows-job.js';

export function fault(code, acceptance = 'not_sent') {
  return Object.assign(new Error(code), { code, acceptance });
}

const MAX_FRAME = 2 * 1024 * 1024;
const MAX_PENDING_BYTES = 512 * 1024;
const own = (o, k) => Object.hasOwn(o, k);

export function createCodexStdio(child, { onMessage, onFailure, timeoutMs = 10000, instanceId, maxInputBytes = 0 }) {
  const pending = new Map();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  // Each input byte can become six JSON bytes (\u0000). Native terminal and
  // history frames can echo that input alongside the existing frame budget.
  const inputAllowance = 6 * maxInputBytes;
  const maxPendingBytes = MAX_PENDING_BYTES + inputAllowance;
  const maxFrameBytes = MAX_FRAME + inputAllowance;
  let sequence = 0;
  let tail = '';
  let stopped = '';
  let exited = false;
  let closing;
  let resolveClose;
  const closed = new Promise(resolve => { resolveClose = resolve; });

  function stop(reason = 'closed') {
    if (stopped) return;
    stopped = reason;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(fault(reason, entry.writeStarted ? 'unknown' : 'not_sent'));
    }
    pending.clear();
    onFailure(reason);
    // A process handle identifies this direct child. Neither EOF nor child close
    // proves that a Windows process tree has been reclaimed (R3).
    child.stdin.end();
    const timer = setTimeout(() => {
      if (!exited) {
        try { child.kill('SIGKILL'); } catch { /* remains unconfirmed */ }
      }
    }, 4500);
    closing = new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        clearTimeout(deadline);
        const proof = jobProof(child);
        resolve({ instanceId, exited, cleanup: proof ? 'confirmed' : 'unknown', ...(proof && { proof }) });
      };
      const deadline = setTimeout(finish, 7000);
      closed.then(finish);
    });
  }

  function send(message, onWrite) {
    if (stopped) throw fault(stopped);
    const frame = JSON.stringify(message) + '\n';
    if (!child.stdin.writable || child.stdin.writableLength + Buffer.byteLength(frame) > maxPendingBytes) {
      stop('transport_blocked');
      throw fault(stopped);
    }
    onWrite?.();
    try {
      child.stdin.write(frame);
    } catch {
      stop('transport_error');
      throw fault(stopped, 'unknown');
    }
  }

  function request(method, params, onResult, onWrite) {
    if (stopped) return Promise.reject(fault(stopped));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => stop('request_timeout'), timeoutMs);
      const entry = { resolve, reject, timer, onResult, writeStarted: false };
      pending.set(id, entry);
      try {
        send({ id, method, params }, () => { entry.writeStarted = true; onWrite?.(); });
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  function receive(frame) {
    if (Buffer.byteLength(frame) > maxFrameBytes) throw fault('frame_limit');
    const message = JSON.parse(frame);
    if (!message || typeof message !== 'object' || Array.isArray(message)) throw fault('invalid_frame');
    if (own(message, 'method')) {
      if (typeof message.method !== 'string' || own(message, 'result') || own(message, 'error')) {
        throw fault('invalid_frame');
      }
      onMessage(message);
      return;
    }
    if (own(message, 'result') === own(message, 'error')) throw fault('invalid_frame');
    const entry = pending.get(message.id);
    if (!entry) return; // Late response. IDs are never reused within this child.
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (own(message, 'error')) {
      const error = message.error;
      const valid = Number.isInteger(error?.code) && typeof error.message === 'string';
      entry.reject(fault(valid ? 'native_rejected' : 'invalid_frame', valid ? 'rejected' : 'unknown'));
    } else {
      // Commit acknowledgement before parsing the next notification in the same chunk.
      try {
        entry.onResult?.(message.result);
        entry.resolve(message.result);
      } catch (error) {
        entry.reject(error?.acceptance ? error : fault('protocol_mismatch', 'unknown'));
      }
    }
  }

  child.stdout.on('data', chunk => {
    if (stopped) return;
    try {
      const lines = (tail + decoder.decode(chunk, { stream: true })).split('\n');
      tail = lines.pop();
      if (Buffer.byteLength(tail) > maxFrameBytes) return stop('frame_limit');
      for (const line of lines) {
        if (stopped) break;
        if (line.trim()) receive(line);
      }
    } catch (error) {
      stop(error?.acceptance ? error.code : 'invalid_frame');
    }
  });
  child.stderr.resume();
  for (const stream of [child, child.stdin, child.stdout, child.stderr]) {
    stream.on('error', () => stop('transport_error'));
  }
  child.stdout.once('end', () => stop('disconnected'));
  child.once('exit', () => { exited = true; });
  child.once('close', () => {
    exited = true;
    resolveClose();
    stop('disconnected');
  });
  return {
    send, request, stop,
    check() { if (stopped) throw fault(stopped); },
    close() { stop(); return closing; },
  };
}
