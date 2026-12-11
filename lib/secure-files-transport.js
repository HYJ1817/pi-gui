import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

export function nativeBootstrap(script) {
  const digest = createHash('sha256').update(script).digest('hex');
  const command = `$ErrorActionPreference='Stop';[Console]::InputEncoding=[Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$l=[Console]::In.ReadLine();if($null -eq $l){exit 2};$b=[Convert]::FromBase64String($l);$h=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($b)).Replace('-','').ToLowerInvariant();if($h -cne '${digest}'){exit 2};& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($b)))`;
  return Buffer.from(command, 'utf16le').toString('base64');
}

export function invokeNativeSync(script, payload, timeout = 30000) {
  if (process.platform !== 'win32') throw Object.assign(new Error('secure_files_unsupported'), { code: 'secure_files_unsupported' });
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', nativeBootstrap(script)], {
    input: script.toString('base64') + '\n' + payload + '\n', encoding: 'utf8', windowsHide: true,
    cwd: path.dirname(shell), timeout, maxBuffer: 16 * 1024 * 1024,
  });
}

const defaultError = (code, detail = undefined) => {
  const error = new Error(code);
  error.code = code;
  if (detail !== undefined) error.detail = detail;
  return error;
};

// This table exists only while encoding/decoding one message. It compresses
// values, never captures a witness or authorizes a later native operation.
function encodeWitnessScopes(request) {
  const scopes = [], indices = new Map();
  const witness = value => {
    if (!value || !Object.hasOwn(value, 'root') || !Array.isArray(value.rootChain) || !Array.isArray(value.parents)
      || Object.keys(value).some(key => !['version', 'path', 'root', 'rootChain', 'parents', 'target', 'authorization'].includes(key))) return value;
    const scope = { root: value.root, rootChain: value.rootChain, parents: value.parents }, key = JSON.stringify(scope);
    let index = indices.get(key);
    if (index === undefined) { index = scopes.length; indices.set(key, index); scopes.push(scope); }
    return { version: value.version, path: value.path, scopeIndex: index, target: value.target, ...(Object.hasOwn(value, 'authorization') ? { authorization: value.authorization } : {}) };
  };
  return { request: { ...request, rootWitness: witness(request.rootWitness), witness: witness(request.witness),
    ...(Array.isArray(request.items) ? { items: request.items.map(item => ({ ...item, witness: witness(item.witness) })) } : {}) }, scopes };
}

function decodeWitnessScopes(response, item, metadataBytes, maxMetadataBytes) {
  const envelope = response.response;
  if (envelope.witnessFormat === undefined && envelope.witnessScopes === undefined) return;
  const invalid = () => { throw defaultError('secure_files_protocol_invalid'); };
  const scopes = envelope.witnessScopes;
  if (!item.witnessFormat || envelope.witnessFormat !== 'scopes-v1' || !envelope.ok
    || !Array.isArray(scopes) || scopes.length > 1025) invalid();
  for (const scope of scopes) if (!scope || typeof scope !== 'object' || Array.isArray(scope)
    || !scope.root || typeof scope.root !== 'object' || Array.isArray(scope.root)
    || !Array.isArray(scope.rootChain) || !Array.isArray(scope.parents)
    || Object.keys(scope).some(key => !['root', 'rootChain', 'parents'].includes(key))) invalid();
  metadataBytes -= Buffer.byteLength(`,"witnessFormat":"scopes-v1","witnessScopes":${JSON.stringify(scopes)}`);
  const sizes = scopes.map(scope => Buffer.byteLength(JSON.stringify(scope)) - 2);
  const witness = value => {
    if (!value || !Number.isSafeInteger(value.scopeIndex) || value.scopeIndex < 0 || value.scopeIndex >= scopes.length
      || Object.keys(value).some(key => !['version', 'path', 'scopeIndex', 'target', 'authorization'].includes(key))) invalid();
    metadataBytes += sizes[value.scopeIndex] - Buffer.byteLength(`"scopeIndex":${value.scopeIndex}`);
    if (metadataBytes > maxMetadataBytes) throw defaultError('secure_files_output_budget');
    return { version: value.version, path: value.path, ...scopes[value.scopeIndex], target: value.target, ...(Object.hasOwn(value, 'authorization') ? { authorization: value.authorization } : {}) };
  };
  if (item.operation === 'list') {
    const value = envelope.value;
    if (!value || !Array.isArray(value.entries)) invalid();
    value.witness = witness(value.witness);
    for (const entry of value.entries) { if (!entry || typeof entry !== 'object') invalid(); entry.witness = witness(entry.witness); }
  } else {
    const rows = item.readMany ? envelope.value : [envelope.value];
    if (!Array.isArray(rows) || rows.length !== item.readCount) invalid();
    for (const row of rows) { if (!row || typeof row !== 'object') invalid(); if (!row.failed) row.witness = witness(row.witness); }
  }
}

/**
 * Bounded JSON request/header framing with negotiated raw read bodies.
 * A lease is reused only for compiled code; every request still carries its
 * complete root/target witness and is executed in a fresh native operation.
 */
export function createNativeTransport({ launch, timeoutMs = 30_000, queueTimeoutMs = 30_000,
  idleMs = 30_000, maxLifetimeMs = 120_000, maxRequests = 1024,
  maxConcurrent = 2, maxQueue = 32, maxRequestBytes = 16 * 1024 * 1024,
  maxResponseBytes = 16 * 1024 * 1024, maxStderrBytes = 64 * 1024,
  maxMetadataBytes = 4 * 1024 * 1024, maxRawBytes = 8 * 1024 * 1024,
  maxQueuedBytes = 32 * 1024 * 1024, failureLimit = 3, cooldownMs = 1_000 } = {}) {
  if (typeof launch !== 'function') throw new TypeError('native transport launch required');
  const leases = new Set(), queue = [];
  let closed = false, pumping = false, queuedBytes = 0, failures = 0, unavailableUntil = 0;

  function uncertain(item, error) {
    if (!item?.writer || !item.sent || error.code === 'secure_files_commit_unknown') return error;
    return Object.assign(defaultError('secure_files_commit_unknown'), { commitState: 'unknown', reason: error.code });
  }

  function dequeue(index = 0) {
    const [item] = queue.splice(index, 1);
    if (item) queuedBytes -= item.encodedBytes;
    return item;
  }

  function finish(item, error, value) {
    if (item.done) return;
    item.done = true;
    if (item.timer) clearTimeout(item.timer);
    if (item.signal && item.abort) item.signal.removeEventListener('abort', item.abort);
    if (error) item.reject(error); else item.resolve(value);
  }

  function setReferenced(lease, referenced) {
    for (const handle of [lease.child, lease.child.stdin, lease.child.stdout, lease.child.stderr]) {
      try { handle?.[referenced ? 'ref' : 'unref']?.(); } catch {}
    }
  }

  function kill(lease) {
    if (lease.dead) return;
    // Explicit cleanup and uncertain writers must observe the real child exit.
    setReferenced(lease, true);
    lease.dead = true;
    lease.chunks = []; lease.raw = null;
    if (lease.idleTimer) clearTimeout(lease.idleTimer);
    try { lease.child.stdin.destroy(); } catch {}
    try { lease.child.kill(); } catch {}
  }

  function drop(lease) {
    leases.delete(lease);
    if (lease.idleTimer) clearTimeout(lease.idleTimer);
  }

  function recycle(lease) {
    if (lease.dead || closed || lease.busy || lease.requests >= maxRequests
      || Date.now() - lease.started >= maxLifetimeMs) { kill(lease); return; }
    if (lease.idleTimer) clearTimeout(lease.idleTimer);
    const remaining = Math.max(0, maxLifetimeMs - (Date.now() - lease.started));
    lease.idleTimer = setTimeout(() => { if (!lease.busy) kill(lease); }, Math.min(idleMs, remaining));
    lease.idleTimer.unref?.();
    setReferenced(lease, false);
  }

  function failLease(lease, error) {
    if (lease.dead) return;
    const item = lease.item;
    lease.item = null; lease.busy = false; kill(lease);
    if (item) {
      const failure = uncertain(item, error);
      if (item.writer && item.sent) lease.exited.then(() => finish(item, failure));
      else finish(item, failure);
    }
    if (++failures >= failureLimit) {
      unavailableUntil = Date.now() + cooldownMs;
      while (queue.length) finish(dequeue(), defaultError('secure_files_unavailable'));
    }
    pump();
  }

  function completeResponse(lease, response, raw = null) {
    const item = lease.item;
    if (!item || item.done) return failLease(lease, defaultError('secure_files_protocol_invalid'));
    if (raw) for (const row of response.response.value instanceof Array ? response.response.value : [response.response.value]) {
      if (row.failed) continue;
      row.bytes = raw.subarray(row.rawOffset, row.rawOffset + row.rawLength);
      delete row.rawOffset; delete row.rawLength;
    }
    lease.item = null; lease.busy = false; lease.requests++;
    failures = 0;
    if (response.response?.ok !== true) {
      const error = defaultError(response.response?.code || 'secure_files_native_refused', response.response?.detail);
      if (response.response?.stage) error.detail = { stage: response.response.stage, status: response.response.status };
      if (response.response?.stage) error.stage = response.response.stage;
      if (response.response?.reason) error.reason = response.response.reason;
      if (response.response?.commitState === 'unknown') Object.assign(error, { commitState: 'unknown' });
      finish(item, error);
    } else finish(item, null, response.response.value);
    recycle(lease); queueMicrotask(pump);
  }

  function parseHeader(lease, bytes) {
    const item = lease.item;
    let response;
    try { response = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw defaultError('secure_files_protocol_invalid'); }
    if (!item || item.done || response?.version !== 1 || response.id !== item.id
      || typeof response.response?.ok !== 'boolean') throw defaultError('secure_files_protocol_invalid');
    decodeWitnessScopes(response, item, bytes.length, maxMetadataBytes);
    if (response.format === undefined) {
      if (response.rawByteCount !== undefined || (item.responseFormat && response.response.ok)) throw defaultError('secure_files_protocol_invalid');
      return { response, size: 0, binary: false };
    }
    if (response.format !== 'raw-v1' || item.responseFormat !== 'raw-v1' || !response.response.ok) throw defaultError('secure_files_protocol_invalid');
    const size = response.rawByteCount;
    if (!Number.isSafeInteger(size) || size < 0) throw defaultError('secure_files_protocol_invalid');
    if (size > maxRawBytes || bytes.length + 1 + size > maxResponseBytes) throw defaultError('secure_files_output_budget');
    const value = response.response.value, rows = item.readMany ? value : [value];
    if (!Array.isArray(rows) || rows.length !== item.readCount) throw defaultError('secure_files_protocol_invalid');
    let offset = 0;
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || Object.hasOwn(row, 'bytes')) throw defaultError('secure_files_protocol_invalid');
      if (row.failed === true) {
        if (!item.readMany || row.rawLength !== undefined || row.rawOffset !== undefined || row.bytesRead !== undefined) throw defaultError('secure_files_protocol_invalid');
        continue;
      }
      if (!Number.isSafeInteger(row.rawOffset) || row.rawOffset !== offset || !Number.isSafeInteger(row.rawLength)
        || row.rawLength < 0 || row.rawLength !== row.bytesRead || row.rawLength > size - offset) throw defaultError('secure_files_protocol_invalid');
      offset += row.rawLength;
    }
    if (offset !== size) throw defaultError('secure_files_protocol_invalid');
    return { response, size, binary: true };
  }

  function spawnLease() {
    let child;
    try { child = launch(); } catch (error) { throw defaultError('secure_files_native_unavailable', error); }
    const lease = { child, started: Date.now(), requests: 0, busy: false, dead: false, chunks: [], bufferedBytes: 0, stderrBytes: 0 };
    lease.exited = new Promise(resolve => { lease.resolveExit = resolve; });
    leases.add(lease);
    child.stdout?.on('data', chunk => {
      if (lease.dead) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (!lease.item) return failLease(lease, defaultError('secure_files_protocol_invalid'));
      let offset = 0;
      while (offset < bytes.length) {
        if (lease.raw) {
          const pending = lease.raw, count = Math.min(pending.body.length - pending.used, bytes.length - offset);
          bytes.copy(pending.body, pending.used, offset, offset + count); pending.used += count; offset += count;
          if (pending.used < pending.body.length) break;
          if (offset !== bytes.length) return failLease(lease, defaultError('secure_files_protocol_invalid'));
          lease.raw = null; completeResponse(lease, pending.response, pending.body); break;
        }
        const at = bytes.indexOf(0x0a, offset), end = at < 0 ? bytes.length : at;
        lease.bufferedBytes += end - offset;
        if (lease.bufferedBytes > Math.min(maxMetadataBytes, maxResponseBytes)) return failLease(lease, defaultError('secure_files_output_budget'));
        lease.chunks.push(bytes.subarray(offset, end));
        if (at < 0) break;
        const line = Buffer.concat(lease.chunks, lease.bufferedBytes);
        lease.chunks = []; lease.bufferedBytes = 0; offset = at + 1;
        let header;
        try { header = parseHeader(lease, line); }
        catch (error) { return failLease(lease, error); }
        if (header.binary && header.size) {
          lease.raw = { response: header.response, body: Buffer.allocUnsafe(header.size), used: 0 }; continue;
        }
        if (offset !== bytes.length) return failLease(lease, defaultError('secure_files_protocol_invalid'));
        completeResponse(lease, header.response, header.binary ? Buffer.alloc(0) : null); break;
      }
    });
    child.stderr?.on('data', chunk => {
      if (lease.dead) return;
      lease.stderrBytes += Buffer.byteLength(chunk);
      if (lease.stderrBytes > maxStderrBytes) failLease(lease, defaultError('secure_files_stderr_budget'));
    });
    child.on('error', error => failLease(lease, defaultError('secure_files_communication_lost', error.code || error.message)));
    child.stdin.on('error', error => failLease(lease, defaultError('secure_files_communication_lost', error.code || error.message)));
    child.on('close', () => {
      if (!lease.dead) failLease(lease, defaultError('secure_files_communication_lost'));
      drop(lease); lease.resolveExit(); pump();
    });
    return lease;
  }

  function idleLease() {
    for (const lease of leases) {
      if (lease.dead || lease.busy) continue;
      // A delayed timer must not extend a lease or dispatch another request.
      if (lease.requests >= maxRequests || Date.now() - lease.started >= maxLifetimeMs) { kill(lease); continue; }
      return lease;
    }
  }
  function pump() {
    if (pumping || closed || Date.now() < unavailableUntil) return;
    pumping = true;
    try {
      while (queue.length) {
        let lease = idleLease();
        if (!lease && leases.size < maxConcurrent) {
          try { lease = spawnLease(); } catch (error) {
            finish(dequeue(), error);
            if (++failures >= failureLimit) { unavailableUntil = Date.now() + cooldownMs; while (queue.length) finish(dequeue(), defaultError('secure_files_unavailable')); break; }
            continue;
          }
        }
        if (!lease) break;
        const item = dequeue();
        try {
          const allowed = item.beforeDispatch?.();
          if (allowed && typeof allowed.then === 'function') throw defaultError('secure_files_dispatch_invalid');
        } catch (error) { finish(item, error); recycle(lease); continue; }
        if (lease.idleTimer) clearTimeout(lease.idleTimer);
        if (item.timer) clearTimeout(item.timer);
        setReferenced(lease, true);
        lease.busy = true; lease.item = item;
        item.timer = setTimeout(() => {
          failLease(lease, defaultError('secure_files_timeout'));
        }, timeoutMs);
        try {
          item.sent = true;
          lease.child.stdin.write(item.frame, error => {
            if (error) failLease(lease, defaultError('secure_files_communication_lost', error.code || error.message));
          });
        } catch (error) { failLease(lease, defaultError('secure_files_communication_lost', error.code || error.message)); }
      }
    } finally { pumping = false; }
  }

  function request(request, { writer = false, signal = null, beforeDispatch = null } = {}) {
    if (closed) return Promise.reject(defaultError('secure_files_closed'));
    if (Date.now() < unavailableUntil) return Promise.reject(defaultError('secure_files_unavailable'));
    const responseFormat = !writer && ['read', 'readMany'].includes(request?.op) ? 'raw-v1' : undefined;
    const witnessFormat = !writer && ['read', 'readMany', 'list'].includes(request?.op) ? 'scopes-v1' : undefined;
    // Compression does not expand the legal logical metadata capacity. This
    // snapshot is discarded; queued requests retain only their bounded frame.
    if (witnessFormat && Buffer.byteLength(JSON.stringify(request)) > maxMetadataBytes) return Promise.reject(defaultError('secure_files_input_too_large'));
    const wire = witnessFormat ? encodeWitnessScopes(request) : { request };
    const readMany = request?.op === 'readMany', readCount = readMany ? request.items?.length : 1;
    const id = randomUUID(), frame = `${JSON.stringify({ version: 1, id, responseFormat, witnessFormat,
      ...(witnessFormat ? { witnessScopes: wire.scopes } : {}), request: wire.request })}\n`;
    const encoded = Buffer.byteLength(frame);
    if (encoded > maxRequestBytes) return Promise.reject(defaultError('secure_files_input_too_large'));
    if (signal?.aborted) return Promise.reject(defaultError('secure_files_cancelled'));
    if (queue.length >= maxQueue && !idleLease() && leases.size >= maxConcurrent) return Promise.reject(defaultError('secure_files_busy'));
    if (queuedBytes + encoded > maxQueuedBytes && !idleLease() && leases.size >= maxConcurrent) return Promise.reject(defaultError('secure_files_busy'));
    return new Promise((resolve, reject) => {
      const item = { id, frame, responseFormat, witnessFormat, operation: request?.op, readMany, readCount, writer, resolve, reject, signal, beforeDispatch, done: false, sent: false, encodedBytes: encoded, timer: null, abort: null };
      item.abort = () => {
        const index = queue.indexOf(item);
        if (index >= 0) { dequeue(index); finish(item, defaultError('secure_files_cancelled')); return; }
        for (const lease of leases) if (lease.item === item) { failLease(lease, defaultError('secure_files_cancelled')); return; }
      };
      if (signal) signal.addEventListener('abort', item.abort, { once: true });
      item.timer = setTimeout(() => { const index = queue.indexOf(item); if (index >= 0) { dequeue(index); finish(item, defaultError('secure_files_queue_timeout')); } }, queueTimeoutMs);
      queue.push(item); queuedBytes += encoded; pump();
    });
  }

  async function close() {
    if (closed) return;
    closed = true;
    const error = defaultError('secure_files_closed');
    while (queue.length) finish(dequeue(), error);
    const pending = [...leases].map(lease => lease.exited);
    for (const lease of [...leases]) {
      if (lease.item) finish(lease.item, uncertain(lease.item, error));
      kill(lease);
    }
    await Promise.all(pending);
  }
  return { request, close, stats: () => ({ active: [...leases].filter(x => x.busy && !x.dead).length, queued: queue.length, queuedBytes, processes: leases.size }) };
}
